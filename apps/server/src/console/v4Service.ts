import { randomUUID } from 'node:crypto';
import {
  V4_COMPLEXITY_PRESETS,
  V4_INCUBATION_MS,
  V4_INCUBATION_STAGES,
  V4_KNOW_PERMISSIONS,
  V4_PLATFORM_KEYS,
  V4_RELATION_TEMPLATES,
  V4_SECRET_TEMPLATES,
  V4_STYLE_PACKS,
  defaultV4Config,
  type V4Complexity,
  type V4Config,
  type V4InitialRelation,
  type V4SourceMode,
} from '@almost-real/shared';
import type { IdentityManager } from './identityManager';
import type { SqliteDb } from '../db/client';
import { extractFileText, runWorkshop, type WorkshopFile } from './workshop';
import { extractEntities } from '../state/retrieval';
import { classifyScene, emotionLabel } from '../distill/classify';
import { upsertBinding } from './platform';
import { seedPersonaCard } from '../persona/card';
import { defaultFlaws } from '../v5/model';
import fs from 'node:fs';
import { resolveSourceFiles, setPersonaSecret } from './v4Store';
import { sealShard } from '../state/memory';
import { dayKey } from '../time';

export class V4Error extends Error {
  readonly status: number;
  constructor(code: string, status = 400) {
    super(code);
    this.name = 'V4Error';
    this.status = status;
  }
}

export interface V4ModelsInput {
  frontstage: {
    provider: 'mock' | 'openai-compat';
    baseUrl?: string;
    model?: string;
    apiKey?: string;
    apiKeyEnv?: string;
    thinkingOff?: boolean;
    temperatures?: { decide?: number; express?: number };
    maxTokens?: number;
    timeoutMs?: number;
    retries?: number;
  };
  backstage?: {
    provider: 'mock' | 'openai-compat';
    baseUrl?: string;
    model?: string;
    apiKey?: string;
    apiKeyEnv?: string;
    thinkingOff?: boolean;
    temperatures?: { decide?: number; express?: number };
    maxTokens?: number;
    timeoutMs?: number;
    retries?: number;
  } | null;
}

export interface V4CreateInput {
  basic: { name: string; age: number; gender: 'female' | 'male' | 'other' | 'unspecified' };
  complexity: V4Complexity;
  models: V4ModelsInput;
  relation: { initial: V4InitialRelation; originText: string; template?: string };
  platform: {
    platform: string;
    mode: 'official' | 'unofficial';
    acknowledgements?: Record<string, boolean>;
    config?: Record<string, unknown>;
  };
  source: {
    mode: V4SourceMode;
    stylePack?: string;
    files?: WorkshopFile[];
    uploadIds?: string[];
    path?: string;
    permissions?: Record<string, boolean>;
    rawDeleteAfterParse?: boolean;
  };
  agency?: Partial<V4Config['agency']>;
}

function styleBankForPack(
  packKey: string,
): { stage: string; emotion: string; scene: string; text: string; length: number; has_emoji: boolean }[] {
  const pack = V4_STYLE_PACKS.find((p) => p.key === packKey) ?? V4_STYLE_PACKS[4]!;
  return pack.lines.map((text) => ({
    stage: '默认',
    emotion: 'neutral',
    scene: '日常',
    text,
    length: text.length,
    has_emoji: /[\p{Extended_Pictographic}]/u.test(text),
  }));
}

const SENSITIVE_RULES: { category: string; re: RegExp }[] = [
  { category: 'address', re: /(住址|地址|门牌|小区|几号楼|住在哪|住在|路\d+号|号院)/u },
  { category: 'id', re: /(身份证|护照号|证件号|社保号)/u },
  { category: 'bank', re: /(银行卡|卡号|支付宝账号|微信支付|转账|收款码)/u },
  { category: 'salary', re: /(工资|薪资|年薪|月薪|收入|奖金|存款|欠债|贷款)/u },
  { category: 'medical', re: /(病历|诊断|住院|手术|吃药|抑郁|焦虑症|癌症|生病|去世|家暴|自杀)/u },
  { category: 'family', re: /(爸爸|妈妈|父亲|母亲|父母|老婆|老公|前任|离婚|出轨|孩子|家里人)/u },
  { category: 'employer', re: /(单位|工号|公司名|公司在|老板|领导|同事)/u },
  { category: 'contact', re: /(手机号|电话号码|微信号|联系方式)/u },
];

export function sensitiveCategories(text: string): string[] {
  return SENSITIVE_RULES.filter((r) => r.re.test(text)).map((r) => r.category);
}

function isSensitive(text: string): boolean {
  return sensitiveCategories(text).length > 0;
}

export function splitKnowledge(
  text: string,
  source: string,
  permission = 'files',
): {
  kind: string;
  title: string;
  content: string;
  sensitivity: string;
  source: string;
  permission: string;
}[] {
  const blocks = text
    .split(/\n\s*\n|\r?\n/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 4);
  const out: {
    kind: string;
    title: string;
    content: string;
    sensitivity: string;
    source: string;
    permission: string;
  }[] = [];
  for (const block of blocks.slice(0, 200)) {
    for (let i = 0; i < block.length; i += 600) {
      const chunk = block.slice(i, i + 600);
      out.push({
        kind: /聊天|微信|对话/.test(source) ? 'chat' : 'fact',
        title: `${source} #${out.length + 1}`,
        content: chunk,
        sensitivity: isSensitive(chunk) ? 'high' : 'normal',
        source,
        permission,
      });
    }
  }
  return out;
}

function normalizeFrontModel(input: V4ModelsInput['frontstage']): Record<string, unknown> {
  const provider = input.provider === 'openai-compat' ? 'openai-compat' : 'mock';
  return {
    provider,
    baseUrl: input.baseUrl ?? 'https://api.deepseek.com',
    model: input.model || (provider === 'mock' ? 'mock-frontstage' : 'deepseek-flash'),
    apiKeyEnv: input.apiKeyEnv || 'LLM_API_KEY',
    thinkingOff: input.thinkingOff ?? true,
    temperatures: { decide: input.temperatures?.decide ?? 0.2, express: input.temperatures?.express ?? 1.15 },
    maxTokens: input.maxTokens ?? 200,
    timeoutMs: input.timeoutMs ?? 20000,
    retries: input.retries ?? 1,
    fallbackModel: '',
    dailyCostCapCny: 5,
  };
}

function normalizeBackModel(input: NonNullable<V4ModelsInput['backstage']>): V4Config['models']['backstage'] {
  const provider = input.provider === 'openai-compat' ? 'openai-compat' : 'mock';
  return {
    provider,
    baseUrl: input.baseUrl ?? 'https://api.deepseek.com',
    model: input.model || (provider === 'mock' ? 'mock-backstage' : 'deepseek-flash'),
    apiKeyEnv: input.apiKeyEnv || 'LLM_BACKSTAGE_API_KEY',
    thinkingOff: input.thinkingOff ?? true,
    temperatures: { decide: input.temperatures?.decide ?? 0.2, express: input.temperatures?.express ?? 0.3 },
    maxTokens: input.maxTokens ?? 300,
    timeoutMs: input.timeoutMs ?? 20000,
    retries: input.retries ?? 1,
  };
}

export function validateV4Create(input: any): V4CreateInput {
  const missing: string[] = [];
  if (!input || typeof input !== 'object') throw new V4Error('invalid_body');
  if (!input.basic?.name || !String(input.basic.name).trim()) missing.push('basic.name');
  if (
    !Number.isFinite(Number(input.basic?.age)) ||
    Number(input.basic.age) < 1 ||
    Number(input.basic.age) > 120
  )
    missing.push('basic.age');
  if (!['female', 'male', 'other', 'unspecified'].includes(input.basic?.gender)) missing.push('basic.gender');
  if (!['simple', 'medium', 'complex', 'ultra'].includes(input.complexity)) missing.push('complexity');
  if (!input.models?.frontstage?.provider) missing.push('models.frontstage');
  if (!input.relation?.initial || !['stranger', 'friend', 'lover'].includes(input.relation.initial))
    missing.push('relation.initial');
  if (!String(input.relation?.originText ?? '').trim()) missing.push('relation.originText');
  if (!input.platform?.platform || !(V4_PLATFORM_KEYS as readonly string[]).includes(input.platform.platform))
    missing.push('platform.platform');
  if (!['official', 'unofficial'].includes(input.platform?.mode)) missing.push('platform.mode');
  if (!['auto', 'persona', 'know_everything'].includes(input.source?.mode)) missing.push('source.mode');
  if (missing.length) throw new V4Error(`missing_fields:${missing.join(',')}`);
  if (input.platform.mode === 'unofficial') {
    const ack = input.platform.acknowledgements ?? {};
    if (!['own_account', 'accept_risk', 'read_warmup'].every((k) => ack[k] === true)) {
      throw new V4Error('unofficial_requires_acknowledgements');
    }
  }
  const hasSourceFiles =
    (Array.isArray(input.source.files) && input.source.files.length > 0) ||
    (Array.isArray(input.source.uploadIds) && input.source.uploadIds.length > 0) ||
    Boolean(input.source.path);
  if (input.source.mode === 'persona' && !hasSourceFiles) {
    throw new V4Error('persona_files_required');
  }
  if (input.source.mode === 'know_everything') {
    const perms = input.source.permissions ?? {};
    if (!V4_KNOW_PERMISSIONS.some((p) => perms[p.key] === true))
      throw new V4Error('know_everything_permission_required');
  }
  if (input.relation.initial !== 'stranger' && input.source.mode !== 'know_everything') {
    throw new V4Error('friend_lover_requires_know_everything');
  }
  const allowedEnvNames = ['LLM_API_KEY', 'LLM_FRONTSTAGE_API_KEY', 'LLM_BACKSTAGE_API_KEY'];
  if (input.models.frontstage.apiKeyEnv && !allowedEnvNames.includes(input.models.frontstage.apiKeyEnv)) {
    throw new V4Error('invalid_api_key_env');
  }
  if (input.models.backstage?.apiKeyEnv && !allowedEnvNames.includes(input.models.backstage.apiKeyEnv)) {
    throw new V4Error('invalid_api_key_env');
  }
  if (input.models.frontstage.provider === 'openai-compat') {
    if (!input.models.frontstage.model || !input.models.frontstage.baseUrl)
      throw new V4Error('frontstage_model_incomplete');
    const key =
      input.models.frontstage.apiKey || process.env.LLM_API_KEY || process.env.LLM_FRONTSTAGE_API_KEY;
    if (!key) throw new V4Error('frontstage_api_key_required');
  }
  if (input.models.backstage?.provider === 'openai-compat') {
    if (!input.models.backstage.model || !input.models.backstage.baseUrl)
      throw new V4Error('backstage_model_incomplete');
    const key = input.models.backstage.apiKey || process.env.LLM_BACKSTAGE_API_KEY || process.env.LLM_API_KEY;
    if (!key) throw new V4Error('backstage_api_key_required');
  }
  return input as V4CreateInput;
}

export function v4Home(manager: IdentityManager): Record<string, unknown> {
  const active = manager.getActiveId();
  const rows = manager.listIdentities().filter((i) => {
    const loaded = manager.getLoadedConfig(i.id);
    return loaded.config.v4?.enabled === true;
  });
  return {
    brand: 'Almost Real',
    tagline: 'a most real',
    identities: rows.map((i) => {
      const loaded = manager.getLoadedConfig(i.id);
      const job = latestJob(manager.sqlite, i.id);
      const latest = manager.sqlite
        .prepare(
          "SELECT bubbles_json FROM messages WHERE persona_id = ? AND role = 'assistant' AND meta_json NOT LIKE '%\"noReply\":true%' ORDER BY sent_at DESC, rowid DESC LIMIT 1",
        )
        .get(i.id) as { bubbles_json: string } | undefined;
      return {
        ...i,
        deviationCount: loaded.deviations.length,
        latestLine: latest ? (JSON.parse(latest.bubbles_json) as string[]).join(' ') : '',
        incubation: job ? jobView(manager.sqlite, job.id) : null,
        active: i.id === active,
        v4: loaded.config.v4,
      };
    }),
    activeId: active,
  };
}

export function latestJob(sqlite: SqliteDb, personaId: string): { id: string } | null {
  return (
    (sqlite
      .prepare('SELECT id FROM incubation_jobs WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(personaId) as { id: string } | undefined) ?? null
  );
}

export function jobView(sqlite: SqliteDb, jobId: string): Record<string, unknown> | null {
  const row = sqlite.prepare('SELECT * FROM incubation_jobs WHERE id = ?').get(jobId) as
    Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: row.id,
    personaId: row.persona_id,
    mode: row.mode,
    status: row.status,
    stage: Number(row.stage),
    stageName: V4_INCUBATION_STAGES[Math.min(4, Number(row.stage))] ?? '解析',
    progress: Number(row.progress),
    startedAt: Number(row.started_at),
    endsAt: Number(row.ends_at),
    pausedAt: row.paused_at === null ? null : Number(row.paused_at),
    completedAt: row.completed_at === null ? null : Number(row.completed_at),
    durationMs: Number(row.duration_ms),
    degraded: Number(row.degraded) === 1,
    logs: JSON.parse(String(row.logs_json ?? '[]')),
    plan: JSON.parse(String(row.plan_json ?? '{}')),
    processedBytes: Number(row.processed_bytes ?? 0),
    totalBytes: Number(row.total_bytes ?? 0),
    // 兼容 v3.5 的 incubate 结构
    paused: row.status === 'paused',
    remainingMs: Math.max(0, Number(row.ends_at) - Date.now()),
    platformStatus: (() => {
      try {
        const cfg = sqlite
          .prepare('SELECT config_json FROM identity_configs WHERE persona_id = ?')
          .get(row.persona_id) as { config_json: string } | undefined;
        const primary = cfg
          ? (JSON.parse(cfg.config_json) as { platform?: { primaryPlatform?: string } }).platform
              ?.primaryPlatform
          : undefined;
        if (!primary) return null;
        const b = sqlite
          .prepare('SELECT status FROM platform_bindings WHERE persona_id = ? AND platform = ?')
          .get(row.persona_id, primary) as { status: string } | undefined;
        return b?.status ?? null;
      } catch {
        return null;
      }
    })(),
  };
}

export function incubationBlocked(
  sqlite: SqliteDb,
  personaId: string,
): { blocked: boolean; jobId: string | null; status: string | null } {
  const job = latestJob(sqlite, personaId);
  if (!job) return { blocked: false, jobId: null, status: null };
  const row = sqlite.prepare('SELECT status FROM incubation_jobs WHERE id = ?').get(job.id) as
    { status: string } | undefined;
  const status = row?.status ?? null;
  return { blocked: status !== 'completed', jobId: job.id, status };
}

export function pauseIncubation(
  sqlite: SqliteDb,
  personaId: string,
  now: number,
): Record<string, unknown> | null {
  const job = latestJob(sqlite, personaId);
  if (!job) return null;
  const row = sqlite.prepare('SELECT status FROM incubation_jobs WHERE id = ?').get(job.id) as {
    status: string;
  };
  if (row.status !== 'running') return jobView(sqlite, job.id);
  const logs = JSON.parse(
    String(
      (
        sqlite.prepare('SELECT logs_json FROM incubation_jobs WHERE id = ?').get(job.id) as {
          logs_json: string;
        }
      ).logs_json,
    ),
  ) as string[];
  logs.push(`${new Date(now).toISOString()} 孵化已暂停`);
  sqlite
    .prepare(
      "UPDATE incubation_jobs SET status = 'paused', paused_at = ?, logs_json = ?, updated_at = ? WHERE id = ?",
    )
    .run(now, JSON.stringify(logs.slice(-100)), now, job.id);
  return jobView(sqlite, job.id);
}

export function resumeIncubation(
  sqlite: SqliteDb,
  personaId: string,
  now: number,
): Record<string, unknown> | null {
  const job = latestJob(sqlite, personaId);
  if (!job) return null;
  const row = sqlite.prepare('SELECT * FROM incubation_jobs WHERE id = ?').get(job.id) as Record<
    string,
    unknown
  >;
  if (row.status !== 'paused') return jobView(sqlite, job.id);
  const pausedAt = Number(row.paused_at ?? now);
  const logs = JSON.parse(String(row.logs_json ?? '[]')) as string[];
  logs.push(`${new Date(now).toISOString()} 孵化继续`);
  sqlite
    .prepare(
      "UPDATE incubation_jobs SET status = 'running', paused_at = NULL, ends_at = ends_at + ?, logs_json = ?, updated_at = ? WHERE id = ?",
    )
    .run(Math.max(0, now - pausedAt), JSON.stringify(logs.slice(-100)), now, job.id);
  return jobView(sqlite, job.id);
}

export function cancelIncubation(
  sqlite: SqliteDb,
  personaId: string,
  now: number,
): Record<string, unknown> | null {
  const job = latestJob(sqlite, personaId);
  if (!job) return null;
  sqlite
    .prepare(
      "UPDATE incubation_jobs SET status = 'cancelled', updated_at = ? WHERE id = ? AND status IN ('running','paused')",
    )
    .run(now, job.id);
  return jobView(sqlite, job.id);
}

/** 孵化推进状态（R3）：由真实解析/蒸馏工作驱动，不再按时间倒计时 */
interface IncubationCheckpoint {
  stage: number;
  fileIndex: number;
  offset: number;
  pending: string;
  processedBytes: number;
  totalBytes: number;
  styleLines: string[];
  sample: string;
  kbCount: number;
  kbChars: number;
  parseNotes: string[];
  openingCandidates: string[];
  memoryBuilt?: boolean;
  familiarized?: boolean;
  degraded?: boolean;
}

function emptyCheckpoint(): IncubationCheckpoint {
  return {
    stage: 0,
    fileIndex: 0,
    offset: 0,
    pending: '',
    processedBytes: 0,
    totalBytes: 0,
    styleLines: [],
    sample: '',
    kbCount: 0,
    kbChars: 0,
    parseNotes: [],
    openingCandidates: [],
  };
}

function readTextSlice(
  filePath: string,
  offset: number,
  maxBytes: number,
): { text: string; nextOffset: number } {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const size = stat.size;
    const length = Math.min(maxBytes, Math.max(0, size - offset));
    const buf = Buffer.allocUnsafe(length);
    fs.readSync(fd, buf, 0, length, offset);
    let consumed = length;
    // 避免把 UTF-8 多字节字符切在 chunk 边界
    if (offset + consumed < size && consumed > 0) {
      let i = consumed - 1;
      let cont = 0;
      while (i >= 0 && (buf[i]! & 0xc0) === 0x80) {
        cont += 1;
        i -= 1;
      }
      if (i >= 0) {
        const b = buf[i]!;
        const need = b < 0x80 ? 1 : b >> 5 === 0x06 ? 2 : b >> 4 === 0x0e ? 3 : 4;
        if (cont + 1 < need) consumed -= cont + 1;
      }
    }
    return { text: buf.subarray(0, consumed).toString('utf8'), nextOffset: offset + consumed };
  } finally {
    fs.closeSync(fd);
  }
}

function insertKbLine(
  sqlite: SqliteDb,
  personaId: string,
  text: string,
  file: { name: string; path: string },
  permission: string,
  cp: IncubationCheckpoint,
  now: number,
): void {
  if (cp.kbCount >= 2000 || !text.trim()) return;
  for (const entry of splitKnowledge(text, file.name, permission)) {
    if (cp.kbCount >= 2000) break;
    sqlite
      .prepare(
        `INSERT INTO user_knowledge (id, persona_id, kind, title, content, sensitivity, source, permission, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `uk-${randomUUID()}`,
        personaId,
        entry.kind,
        entry.title,
        entry.content,
        entry.sensitivity,
        entry.source,
        entry.permission,
        now,
      );
    cp.kbCount += 1;
    cp.kbChars += entry.content.length;
  }
}

function processSourceLine(
  sqlite: SqliteDb,
  personaId: string,
  file: { name: string; path: string },
  line: string,
  jsonl: boolean,
  sourceMode: V4SourceMode,
  cp: IncubationCheckpoint,
  now: number,
): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  let text = trimmed;
  let isHer = false;
  if (jsonl) {
    try {
      const rec = JSON.parse(trimmed) as Record<string, unknown>;
      const rawText = rec.text ?? rec.content ?? rec.message;
      const sender = String(rec.sender_id ?? rec.sender ?? rec.role ?? '');
      if (typeof rawText === 'string') {
        text = rawText.trim();
        isHer = /her|assistant|她|target/i.test(sender);
      }
    } catch {
      // 不是 JSON 行，当普通文本
    }
  }
  if (!text) return;
  if (cp.sample.length < 50000) cp.sample = `${cp.sample}${text.slice(0, 500)}\n`.slice(0, 50000);
  if (isHer && Array.from(text).length >= 2 && Array.from(text).length <= 25 && cp.styleLines.length < 500) {
    if (!cp.styleLines.includes(text)) cp.styleLines.push(text);
  }
  if (sourceMode === 'know_everything') {
    const permission = /chat|聊天|微信|wechat/i.test(file.name) ? 'chats' : 'files';
    insertKbLine(sqlite, personaId, text, file, permission, cp, now);
  }
}

function saveJob(
  sqlite: SqliteDb,
  jobId: string,
  cp: IncubationCheckpoint,
  now: number,
  opts: { status?: string; progress: number; logs: string[]; completedAt?: number | null },
): void {
  sqlite
    .prepare(
      `UPDATE incubation_jobs SET stage = ?, progress = ?, processed_bytes = ?, total_bytes = ?, checkpoint_json = ?,
       logs_json = ?, status = COALESCE(?, status), completed_at = COALESCE(?, completed_at), updated_at = ? WHERE id = ?`,
    )
    .run(
      cp.stage,
      Math.max(0, Math.min(1, opts.progress)),
      cp.processedBytes,
      cp.totalBytes,
      JSON.stringify(cp),
      JSON.stringify(opts.logs.slice(-120)),
      opts.status ?? null,
      opts.completedAt ?? null,
      now,
      jobId,
    );
}

/** 真正执行孵化五步：流式解析 → 蒸馏 → 建忆 → 熟悉 → 备话；每次推进一个工作单元，暂停即停，状态存 checkpoint */
export function advanceIncubationJob(
  manager: IdentityManager,
  job: Record<string, unknown>,
  now: number,
  maxBytes = 16 * 1024 * 1024,
): boolean {
  if (job.status !== 'running') return false;
  const sqlite = manager.sqlite;
  const jobId = String(job.id);
  const personaId = String(job.persona_id);
  const source = JSON.parse(String(job.source_json ?? '{}')) as {
    sourceMode: V4SourceMode;
    stylePack: string;
    files: { name: string; path: string; size: number }[];
    permissions: Record<string, boolean>;
    rawDeleteAfterParse: boolean;
    name: string;
    age: number;
    gender: 'female' | 'male' | 'other' | 'unspecified';
    originText: string;
  };
  const cp: IncubationCheckpoint = {
    ...emptyCheckpoint(),
    ...(JSON.parse(String(job.checkpoint_json ?? '{}')) as Partial<IncubationCheckpoint>),
  };
  if (cp.totalBytes === 0) cp.totalBytes = (source.files ?? []).reduce((a, f) => a + Number(f.size ?? 0), 0);
  const logs = JSON.parse(String(job.logs_json ?? '[]')) as string[];
  const pushLog = (msg: string): void => {
    logs.push(`${new Date(now).toISOString()} ${msg}`);
  };

  let progress = Number(job.progress ?? 0);
  let completedNow = false;

  if (cp.stage === 0) {
    const files = source.files ?? [];
    if (files.length === 0) {
      cp.stage = 1;
      progress = 0.5;
      pushLog('解析：没有可解析文件（自动化/仅权限模式）');
    } else {
      let remaining = Math.max(0, maxBytes);
      while (remaining > 0 && cp.fileIndex < files.length) {
        const file = files[cp.fileIndex]!;
        if (/\.(png|jpe?g|webp|gif|heic)$/i.test(file.name)) {
          pushLog(`图片 OCR 暂不支持：${file.name}`);
          cp.processedBytes += Number(file.size ?? 0);
          cp.fileIndex += 1;
          continue;
        }
        if (/\.(mp3|wav|m4a|ogg|flac|aac)$/i.test(file.name)) {
          pushLog(`录音 ASR 暂不支持：${file.name}`);
          cp.processedBytes += Number(file.size ?? 0);
          cp.fileIndex += 1;
          continue;
        }
        if (/\.docx$/i.test(file.name)) {
          if (cp.offset === 0) {
            try {
              const base64 = fs.readFileSync(file.path).toString('base64');
              const text = extractFileText({ name: file.name, content: base64, encoding: 'base64' });
              for (const line of text.split(/\r?\n/u)) {
                processSourceLine(sqlite, personaId, file, line, false, source.sourceMode, cp, now);
              }
            } catch (err) {
              pushLog(`解析失败：${file.name} ${(err as Error).message}`);
              cp.degraded = true;
            }
            cp.processedBytes += Number(file.size ?? 0);
            cp.fileIndex += 1;
            cp.offset = 0;
            cp.pending = '';
            remaining -= 1;
          }
          continue;
        }
        const size = Number(file.size ?? 0);
        const slice = readTextSlice(file.path, cp.offset, remaining);
        if (slice.nextOffset <= cp.offset) {
          cp.fileIndex += 1;
          cp.offset = 0;
          cp.pending = '';
          continue;
        }
        const consumed = slice.nextOffset - cp.offset;
        remaining -= consumed;
        cp.processedBytes += consumed;
        cp.offset = slice.nextOffset;
        const jsonl = /\.(jsonl|json)$/i.test(file.name);
        const combined = cp.pending + slice.text;
        const parts = combined.split(/\r?\n/u);
        cp.pending = parts.pop() ?? '';
        for (const part of parts) {
          processSourceLine(sqlite, personaId, file, part, jsonl, source.sourceMode, cp, now);
        }
        if (cp.offset >= size) {
          if (cp.pending)
            processSourceLine(sqlite, personaId, file, cp.pending, jsonl, source.sourceMode, cp, now);
          cp.pending = '';
          cp.fileIndex += 1;
          cp.offset = 0;
        } else {
          // 每次推进最多读一个 chunk；UTF-8 边界回退后的几个字节不再单独读，避免误判文件结束
          break;
        }
      }
      if (cp.fileIndex >= files.length) {
        cp.stage = 1;
        progress = 0.5;
        pushLog(
          `解析完成：${files.length} 个文件，处理 ${cp.processedBytes} 字节，风格样本 ${cp.styleLines.length} 条，知识 ${cp.kbCount} 条`,
        );
      } else {
        const ratio = cp.totalBytes > 0 ? cp.processedBytes / cp.totalBytes : 0;
        progress = Math.max(progress, 0.02 + 0.46 * Math.min(1, ratio));
      }
    }
    saveJob(sqlite, jobId, cp, now, { progress, logs });
    return false;
  }

  if (cp.stage === 1) {
    const pack = V4_STYLE_PACKS.find((p) => p.key === source.stylePack) ?? V4_STYLE_PACKS[4]!;
    let card = {
      ...seedPersonaCard(),
      id: personaId,
      name: source.name,
      age: Number(source.age ?? 26),
      gender: source.gender,
    };
    let bank: {
      stage: string;
      emotion: string;
      scene: string;
      text: string;
      length: number;
      has_emoji: boolean;
    }[];
    let usedPack = source.sourceMode === 'auto';
    if (source.sourceMode === 'auto') {
      bank = styleBankForPack(pack.key);
      card = { ...card, catchphrases: pack.lines.slice(0, 5) };
      pushLog(`蒸馏：使用内置语气包「${pack.name}」`);
    } else if (cp.sample.trim().length > 0 || cp.styleLines.length > 0) {
      try {
        const ws = runWorkshop(
          { name: source.name, files: [{ name: 'source.txt', content: cp.sample.slice(0, 50000) }] },
          now,
        );
        card = {
          ...ws.card,
          id: personaId,
          name: source.name,
          age: Number(source.age ?? ws.card.age),
          gender: source.gender,
        };
        bank =
          cp.styleLines.length >= 3
            ? cp.styleLines.map((text) => ({
                stage: '默认',
                emotion: emotionLabel(text),
                scene: classifyScene(text, 20),
                text,
                length: text.length,
                has_emoji: /[\p{Extended_Pictographic}]/u.test(text),
              }))
            : ws.styleBank;
        if (bank.length === 0) bank = ws.styleBank;
        if (ws.notes.length) cp.parseNotes.push(...ws.notes);
        pushLog(`蒸馏：从 ${cp.processedBytes} 字节原料抽取人格与风格库（${bank.length} 条）`);
      } catch (err) {
        usedPack = true;
        cp.parseNotes.push(`人格解析失败，降级自动化：${(err as Error).message}；她只能长成一个通用的人`);
        bank = styleBankForPack(pack.key);
        card = { ...card, catchphrases: pack.lines.slice(0, 5) };
        pushLog('蒸馏：失败，降级到自动化语气包');
      }
    } else {
      usedPack = true;
      cp.parseNotes.push('没有可用人格语料，降级自动化：她只能长成一个通用的人');
      bank = styleBankForPack(pack.key);
      card = { ...card, catchphrases: pack.lines.slice(0, 5) };
      pushLog('蒸馏：无可用语料，降级到自动化语气包');
    }
    if (bank.length === 0) {
      usedPack = true;
      bank = styleBankForPack(pack.key);
    }
    // 写回人物卡 / 风格库 / 兴趣 / 观点 / 配置（系统初始化，不计作用户偏离）
    sqlite
      .prepare('UPDATE personas SET name = ?, card_json = ? WHERE id = ?')
      .run(source.name, JSON.stringify(card), personaId);
    sqlite.prepare('DELETE FROM style_bank WHERE persona_id = ?').run(personaId);
    const insBank = sqlite.prepare(
      'INSERT INTO style_bank (id, persona_id, stage, emotion, scene, text, length, has_emoji) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (const b of bank.slice(0, 500)) {
      insBank.run(
        `sb-${randomUUID()}`,
        personaId,
        b.stage,
        b.emotion,
        b.scene,
        b.text,
        b.length,
        b.has_emoji ? 1 : 0,
      );
    }
    sqlite.prepare('DELETE FROM interest_graph WHERE persona_id = ?').run(personaId);
    sqlite.prepare('DELETE FROM opinions WHERE persona_id = ?').run(personaId);
    for (const node of card.interests.deep) {
      sqlite
        .prepare(
          'INSERT INTO interest_graph (id, persona_id, node, depth, weight, source, last_touched) VALUES (?, ?, ?, 3, 0.8, ?, ?)',
        )
        .run(`interest-${personaId}-${node}`, personaId, node, 'persona', now);
    }
    for (const node of card.interests.shallow) {
      sqlite
        .prepare(
          'INSERT INTO interest_graph (id, persona_id, node, depth, weight, source, last_touched) VALUES (?, ?, ?, 2, 0.4, ?, ?)',
        )
        .run(`interest-${personaId}-${node}`, personaId, node, 'persona', now);
    }
    for (const op of card.opinions) {
      sqlite
        .prepare(
          "INSERT INTO opinions (id, persona_id, topic, stance, confidence, evidence_json, source, updated_at) VALUES (?, ?, ?, ?, 0.7, '[]', 'fact', ?)",
        )
        .run(`opinion-${personaId}-${op.topic}`, personaId, op.topic, op.stance, now);
    }
    if ((card.flaws?.bias ?? 0) >= 0.35) {
      const bias = [
        { topic: '男人', stance: '男的都那样，嘴上说得好听，真到要负责的时候先躲' },
        { topic: '外地人', stance: '有些地方的人就是会来事，嘴上热情，心里不一定' },
      ];
      for (const b of bias) {
        sqlite
          .prepare(
            "INSERT OR IGNORE INTO opinions (id, persona_id, topic, stance, confidence, evidence_json, source, updated_at) VALUES (?, ?, ?, ?, 0.78, '[]', 'bias', ?)",
          )
          .run(`opinion-${personaId}-bias-${b.topic}`, personaId, b.topic, b.stance, now);
      }
    }
    const loaded = manager.getLoadedConfig(personaId);
    const currentV4 = loaded.config.v4 ?? defaultV4Config(source.name);
    const coverage: 'none' | 'some' | 'rich' =
      source.sourceMode === 'know_everything'
        ? cp.kbCount === 0
          ? 'none'
          : cp.kbChars > 1200
            ? 'rich'
            : 'some'
        : 'none';
    const nextConfig = {
      ...loaded.config,
      image: { ...loaded.config.image, nickname: source.name },
      personality: {
        ...loaded.config.personality,
        sliders: usedPack
          ? { ...loaded.config.personality.sliders, ...pack.personality }
          : loaded.config.personality.sliders,
      },
      v4: {
        ...currentV4,
        basic: { name: source.name, age: Number(source.age ?? 26), gender: source.gender },
        source: {
          ...currentV4.source,
          stylePack: source.sourceMode === 'auto' || usedPack ? pack.key : currentV4.source.stylePack,
          knowledgeCoverage: coverage,
          parseNotes: [...new Set([...currentV4.source.parseNotes, ...cp.parseNotes])].slice(0, 40),
        },
      },
    };
    sqlite
      .prepare(
        'UPDATE identity_configs SET config_json = ?, default_config_json = ?, updated_at = ? WHERE persona_id = ?',
      )
      .run(JSON.stringify(nextConfig), JSON.stringify(nextConfig), now, personaId);
    cp.stage = 2;
    progress = 0.68;
    pushLog(`建忆开始：${source.originText.slice(0, 40)}`);
    saveJob(sqlite, jobId, cp, now, { progress, logs });
    manager.refreshRuntime(personaId);
    return false;
  }

  if (cp.stage === 2) {
    const origin = String(source.originText ?? '');
    const hasShard = sqlite.prepare('SELECT 1 FROM topic_shards WHERE persona_id = ? LIMIT 1').get(personaId);
    if (!hasShard && origin) {
      sealShard(
        sqlite,
        personaId,
        [
          {
            id: `origin-u-${personaId}`,
            role: 'user',
            bubbles: [origin],
            sentAt: now,
            readAt: null,
            meta: {},
          },
          {
            id: `origin-a-${personaId}`,
            role: 'assistant',
            bubbles: ['嗯 记下了'],
            sentAt: now + 1,
            readAt: null,
            meta: {},
          },
        ],
        now,
      );
    }
    sqlite
      .prepare('UPDATE memory_cards SET content = ? WHERE id = ?')
      .run(JSON.stringify({ note: origin }), `card-${personaId}-relation`);
    cp.memoryBuilt = true;
    cp.stage = 3;
    progress = 0.82;
    pushLog('建忆完成：认识经过写入初始分片与关系卡');
    saveJob(sqlite, jobId, cp, now, { progress, logs });
    return false;
  }

  if (cp.stage === 3) {
    try {
      manager.refreshRuntime(personaId);
      const rt = manager.runtimeFor(personaId);
      rt.ensureDay(dayKey(now), now);
      pushLog('熟悉完成：作息、手机检查、话题种子与首批朋友圈');
    } catch (err) {
      pushLog(`熟悉阶段警告：${(err as Error).message}`);
    }
    cp.familiarized = true;
    cp.stage = 4;
    progress = 0.94;
    saveJob(sqlite, jobId, cp, now, { progress, logs });
    return false;
  }

  if (cp.stage === 4) {
    const rows = sqlite
      .prepare('SELECT text FROM style_bank WHERE persona_id = ? LIMIT 80')
      .all(personaId) as { text: string }[];
    const candidates = [
      ...rows.map((r) => r.text),
      '在吗',
      '今天好冷',
      '你是……吧',
      '刚下班',
      '在干嘛',
    ].filter((t) => t && Array.from(t).length <= 25 && !/AI|人工智能|准备好了|我是你的|你好，我是/.test(t));
    const unique = [...new Set(candidates)].slice(0, 5);
    cp.openingCandidates = unique;
    const firstText = unique[0] ?? '在吗';
    const exists = sqlite
      .prepare('SELECT 1 FROM messages WHERE persona_id = ? AND meta_json LIKE \'%"incubationFirst":true%\'')
      .get(personaId);
    if (!exists) {
      manager.refreshRuntime(personaId);
      const rt = manager.runtimeFor(personaId);
      void rt.scheduleIncubationFirstMessage(firstText, now);
    }
    const binding = sqlite
      .prepare('SELECT status FROM platform_bindings WHERE persona_id = ? ORDER BY updated_at DESC LIMIT 1')
      .get(personaId) as { status: string } | undefined;
    pushLog(
      binding?.status === 'connected'
        ? '备话完成：第一条消息进入投递队列（平台已连接）'
        : '备话完成：第一条消息进入投递队列（平台未连接：仅网页可收到）',
    );
    cp.stage = 4;
    completedNow = true;
    saveJob(sqlite, jobId, cp, now, { status: 'completed', progress: 1, logs, completedAt: now });
    manager.refreshRuntime(personaId);
    return true;
  }
  void completedNow;
  return false;
}

/** 推进所有运行中的孵化任务；暂停状态不会被动；进度来自真实工作而非时间 */
export function tickIncubations(
  sqlite: SqliteDb,
  now: number,
  manager?: IdentityManager,
  maxBytes = 16 * 1024 * 1024,
): { completed: string[]; active: boolean } {
  if (!manager) return { completed: [], active: false };
  const jobs = sqlite.prepare("SELECT * FROM incubation_jobs WHERE status = 'running'").all() as Record<
    string,
    unknown
  >[];
  const completed: string[] = [];
  for (const job of jobs) {
    try {
      const done = advanceIncubationJob(manager, job, now, maxBytes);
      if (done) completed.push(String(job.persona_id));
    } catch (err) {
      const logs = JSON.parse(String(job.logs_json ?? '[]')) as string[];
      logs.push(`${new Date(now).toISOString()} worker 错误：${(err as Error).message}`);
      sqlite
        .prepare('UPDATE incubation_jobs SET logs_json = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(logs.slice(-120)), now, job.id);
    }
  }
  return { completed, active: jobs.length > 0 };
}

export function createV4Identity(
  manager: IdentityManager,
  rawInput: unknown,
  now = Date.now(),
): { identity: ReturnType<IdentityManager['listIdentities']>[number]; job: Record<string, unknown> } {
  const input = validateV4Create(rawInput);
  const sqlite = manager.sqlite;
  const name = input.basic.name.trim();
  const preset = V4_COMPLEXITY_PRESETS.find((p) => p.key === input.complexity)!;
  const front = normalizeFrontModel(input.models.frontstage);
  const backstage = input.models.backstage ? normalizeBackModel(input.models.backstage) : null;
  const jobId = `inc-${randomUUID()}`;
  const stylePackKey = input.source.stylePack || 'gentle';
  const files = resolveSourceFiles(sqlite, input.source, jobId);
  if (input.source.mode === 'persona' && files.length === 0) throw new V4Error('persona_files_required');
  const totalBytes = files.reduce((a, f) => a + f.size, 0);

  const card = {
    ...seedPersonaCard(),
    id: '',
    name,
    age: Number(input.basic.age),
    gender: input.basic.gender,
    flaws: defaultFlaws(input.complexity),
  };
  const relationStage = input.relation.initial === 'friend' ? 2 : input.relation.initial === 'lover' ? 4 : 0;
  const v4: V4Config = defaultV4Config(name);
  v4.enabled = true;
  v4.basic = { name, age: Number(input.basic.age), gender: input.basic.gender };
  v4.complexity = input.complexity;
  v4.complexityParams = {
    concealment: preset.concealment,
    subtextDepth: preset.subtextDepth,
    secretCount: preset.secretCount,
    backstory: preset.backstory,
    precocity: preset.precocity,
    socialMasking: preset.socialMasking,
  };
  v4.relationOrigin = { template: input.relation.template ?? 'custom', text: input.relation.originText };
  v4.source = {
    mode: input.source.mode,
    stylePack: stylePackKey,
    permissions: input.source.permissions ?? {},
    rawDeleteAfterParse: input.source.rawDeleteAfterParse !== false,
    knowledgeCoverage: 'none',
    parseNotes: ['孵化中：解析、蒸馏、建忆、熟悉、备话将在后台执行'],
  };
  v4.models.backstage = backstage;
  if (input.agency) v4.agency = { ...v4.agency, ...input.agency };
  v4.responseCurve = true;
  v4.incubationJobId = jobId;

  const identity = manager.createIdentity({
    name,
    cardOverride: card,
    configPatch: {
      model: front,
      v4,
      relation: { initialStage: relationStage },
      platform: { primaryPlatform: input.platform.platform },
      onboarding: {
        completed: true,
        skippedFeed: input.source.mode === 'auto',
        feedSummary: input.source.mode === 'auto' ? '自动化语气包' : `${files.length} 个文件（后台孵化）`,
        startedAt: now,
        habitatConnected: true,
      },
    },
    onboardingCompleted: true,
    skippedFeed: input.source.mode === 'auto',
    feed: {
      files: files.map((f) => f.name),
      summary: input.source.mode === 'auto' ? '自动化语气包' : `${files.length} 个文件（后台孵化）`,
    },
    styleBank: [],
    activate: true,
    now,
  });

  if (input.models.frontstage.apiKey)
    setPersonaSecret(sqlite, identity.id, 'frontstage', input.models.frontstage.apiKey, now);
  if (input.models.backstage?.apiKey)
    setPersonaSecret(sqlite, identity.id, 'backstage', input.models.backstage.apiKey, now);

  for (const secret of V4_SECRET_TEMPLATES.slice(0, preset.secretCount)) {
    sqlite
      .prepare(
        `INSERT OR REPLACE INTO identity_secrets
         (id, persona_id, topic, keywords_json, content, min_stage, min_trust, trigger_event, reveal_style, version_note, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'v1', ?)`,
      )
      .run(
        `secret-${randomUUID()}`,
        identity.id,
        secret.topic,
        JSON.stringify(secret.keywords),
        secret.content,
        secret.minStage,
        secret.minTrust,
        secret.triggerEvent,
        secret.revealStyle,
        now,
      );
  }
  sqlite
    .prepare('UPDATE memory_cards SET content = ? WHERE id = ?')
    .run(JSON.stringify({ note: input.relation.originText }), `card-${identity.id}-relation`);
  try {
    upsertBinding(
      sqlite,
      identity.id,
      {
        platform: input.platform.platform,
        mode: input.platform.mode,
        acknowledgements: input.platform.acknowledgements,
        config: input.platform.config,
        status: 'unverified',
      },
      now,
    );
  } catch (err) {
    throw new V4Error((err as Error).message);
  }
  const duration = V4_INCUBATION_MS[input.source.mode];
  const sourceJson = {
    sourceMode: input.source.mode,
    stylePack: stylePackKey,
    files,
    permissions: input.source.permissions ?? {},
    rawDeleteAfterParse: input.source.rawDeleteAfterParse !== false,
    name,
    age: Number(input.basic.age),
    gender: input.basic.gender,
    originText: input.relation.originText,
  };
  sqlite
    .prepare(
      `INSERT INTO incubation_jobs
       (id, persona_id, mode, duration_ms, started_at, ends_at, status, stage, progress, logs_json, plan_json, degraded,
        created_at, updated_at, processed_bytes, total_bytes, checkpoint_json, source_json)
       VALUES (?, ?, ?, ?, ?, ?, 'running', 0, 0, ?, ?, 0, ?, ?, 0, ?, ?, ?)`,
    )
    .run(
      jobId,
      identity.id,
      input.source.mode,
      duration,
      now,
      now + duration,
      JSON.stringify([
        `${new Date(now).toISOString()} 已创建并开始后台孵化（${files.length} 个文件，${totalBytes} 字节）`,
      ]),
      JSON.stringify({
        sourceMode: input.source.mode,
        stylePack: stylePackKey,
        files: files.map((f) => f.name),
        checks: ['解析', '蒸馏', '建忆', '熟悉', '备话'],
      }),
      now,
      now,
      totalBytes,
      JSON.stringify(emptyCheckpoint()),
      JSON.stringify(sourceJson),
    );
  manager.refreshRuntime(identity.id);
  return {
    identity: manager.listIdentities().find((i) => i.id === identity.id)!,
    job: jobView(sqlite, jobId)!,
  };
}

export function secretsForPersona(sqlite: SqliteDb, personaId: string): Record<string, unknown>[] {
  const rows = sqlite
    .prepare('SELECT * FROM identity_secrets WHERE persona_id = ? ORDER BY min_stage ASC')
    .all(personaId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    topic: r.topic,
    keywords: JSON.parse(String(r.keywords_json ?? '[]')),
    content: r.content,
    minStage: Number(r.min_stage),
    minTrust: Number(r.min_trust),
    triggerEvent: r.trigger_event,
    revealStyle: r.reveal_style,
    revealedAt: r.revealed_at === null ? null : Number(r.revealed_at),
  }));
}

/** R2：按当前消息检索 top 3–5 条知识，不再固定取最早 8 条；早期不引用高敏感条目 */
export function knowledgeForPrompt(
  sqlite: SqliteDb,
  personaId: string,
  stage: number,
  query = '',
): Record<string, unknown>[] {
  const rows = sqlite
    .prepare('SELECT * FROM user_knowledge WHERE persona_id = ? ORDER BY created_at ASC')
    .all(personaId) as Record<string, unknown>[];
  const queryEntities = query ? extractEntities(query, { limit: 40 }) : [];
  const scored = rows
    .filter((r) => {
      const sensitive = r.sensitivity === 'high';
      return !(sensitive && stage < 3);
    })
    .map((r) => {
      const content = String(r.content ?? '');
      const title = String(r.title ?? '');
      const hay = `${title} ${content}`;
      const overlap = queryEntities.filter((e) => e.length >= 2 && hay.includes(e)).length;
      const exact = query && (hay.includes(query) || query.includes(title)) ? 3 : 0;
      return {
        r,
        score: overlap + exact,
        createdAt: Number(r.created_at ?? 0),
      };
    })
    .sort((a, b) => b.score - a.score || b.createdAt - a.createdAt);
  const positive = scored.filter((x) => x.score > 0);
  const picked =
    positive.length > 0 ? positive.slice(0, 5) : queryEntities.length > 0 ? [] : scored.slice(-3);
  return picked.map(({ r }) => ({
    kind: r.kind,
    title: r.title,
    content: String(r.content ?? '').slice(0, 160),
    sensitivity: r.sensitivity,
    permission: r.permission,
  }));
}

export function listKnowledge(sqlite: SqliteDb, personaId: string): Record<string, unknown>[] {
  const rows = sqlite
    .prepare('SELECT * FROM user_knowledge WHERE persona_id = ? ORDER BY created_at DESC')
    .all(personaId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    content: r.content,
    sensitivity: r.sensitivity,
    source: r.source,
    permission: r.permission,
    createdAt: Number(r.created_at),
  }));
}

export function clearKnowledge(sqlite: SqliteDb, personaId: string): number {
  const res = sqlite.prepare('DELETE FROM user_knowledge WHERE persona_id = ?').run(personaId);
  return res.changes;
}

export function selfModelFor(
  sqlite: SqliteDb,
  personaId: string,
): { summary: string; week: string; sourceModel: string; detail: any } | null {
  const row = sqlite
    .prepare('SELECT * FROM self_models WHERE persona_id = ? ORDER BY week DESC LIMIT 1')
    .get(personaId) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    summary: String(row.summary).slice(0, 150),
    week: String(row.week),
    sourceModel: String(row.source_model),
    detail: JSON.parse(String(row.detail_json ?? '{}')),
  };
}

export function moodCauseStats(
  sqlite: SqliteDb,
  personaId: string,
  days = 7,
): { dates: { date: string; cause: string }[]; nonUserDays: number } {
  const rows = sqlite
    .prepare('SELECT date, cause FROM mood_causes WHERE persona_id = ? ORDER BY date DESC LIMIT ?')
    .all(personaId, days) as { date: string; cause: string }[];
  return { dates: rows.reverse(), nonUserDays: rows.filter((r) => r.cause !== 'user').length };
}

export function relationTemplates(): { key: string; name: string; text: string }[] {
  return V4_RELATION_TEMPLATES;
}

export function sourceOptions(): Record<string, unknown> {
  return {
    complexities: V4_COMPLEXITY_PRESETS,
    stylePacks: V4_STYLE_PACKS.map((p) => ({
      key: p.key,
      name: p.name,
      description: p.description,
      lines: p.lines,
    })),
    permissions: V4_KNOW_PERMISSIONS,
    relationTemplates: V4_RELATION_TEMPLATES,
    platforms: V4_PLATFORM_KEYS,
    incubation: V4_INCUBATION_MS,
    initialRelations: [
      { key: 'stranger', name: '陌生人', stage: 0 },
      { key: 'friend', name: '朋友', stage: 2 },
      { key: 'lover', name: '恋人', stage: 4 },
    ],
  };
}
