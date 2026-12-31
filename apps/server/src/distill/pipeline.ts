import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { StringDecoder } from 'node:string_decoder';
import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import yaml from 'yaml';
import type {
  DistillQualityReport,
  DistillResult,
  StyleBankEntry,
  StyleProfileMetrics,
} from '@almost-real/shared';
import type { SqliteDb } from '../db/client';
import { logJson } from '../logger';
import { dayKey } from '../time';
import { seededRng } from '../rng';
import { Anonymizer, countLeaks, countPhoneLeaks } from './anonymize';
import {
  MetricsAccumulator,
  StreamingCsv,
  basicTextMetrics,
  candidateFromText,
  isPlaceholderOnly,
  visibleLength,
  type StyleCandidate,
} from './classify';

export interface DistillDateRange {
  from: string;
  to: string;
  stage: string;
}

export interface DistillOptions {
  input: string;
  me: string;
  her: string;
  out: string;
  format?: 'wechat-sqlite' | 'jsonl' | 'csv';
  dateRanges?: DistillDateRange[];
  db?: SqliteDb;
  personaId?: string;
  knownNames?: string[];
  sft?: boolean;
  evalSamplesPath?: string;
  keepTemp?: boolean;
  purgeInput?: boolean;
  maxStyleBank?: number;
  onProgress?: (records: number, phase: string) => void;
}

interface NormalizedIn {
  ts: number;
  sender_id: string;
  type: string;
  text: string;
  reply_to?: string | null;
}

const CITIES = [
  '乌鲁木齐',
  '北京',
  '上海',
  '广州',
  '深圳',
  '成都',
  '西安',
  '兰州',
  '喀什',
  '杭州',
  '武汉',
  '重庆',
  '南京',
  '天津',
  '哈尔滨',
  '长春',
  '沈阳',
  '郑州',
  '长沙',
  '昆明',
  '贵阳',
  '南宁',
  '海口',
  '太原',
  '石家庄',
  '济南',
  '青岛',
  '合肥',
  '福州',
  '南昌',
  '厦门',
  '大连',
  '苏州',
  '无锡',
  '宁波',
  '温州',
  '珠海',
  '东莞',
  '佛山',
];
const JOBS = [
  '内容编辑',
  '编辑',
  '设计师',
  '设计',
  '老师',
  '医生',
  '护士',
  '会计',
  '销售',
  '运营',
  '程序员',
  '工程师',
  '经理',
  '客服',
  '主播',
  '摄影师',
  '自由职业',
  '学生',
  '律师',
  '警察',
  '文案',
  '策划',
];
const REPORT_TMP = '.distill-tmp.sqlite';

function log(level: 'info' | 'warn' | 'error', msg: string, fields: Record<string, unknown> = {}): void {
  logJson(level, msg, fields);
  if (level === 'error') console.error(msg, fields);
}

function detectFormat(
  input: string,
  explicit?: 'wechat-sqlite' | 'jsonl' | 'csv',
): 'wechat-sqlite' | 'jsonl' | 'csv' {
  if (explicit) return explicit;
  const ext = path.extname(input).toLowerCase();
  if (ext === '.jsonl' || ext === '.ndjson') return 'jsonl';
  if (ext === '.csv') return 'csv';
  if (['.db', '.sqlite', '.sqlite3'].includes(ext)) return 'wechat-sqlite';
  throw new Error(`无法识别输入格式：${ext || input}，请用 --format 指定`);
}

function normalizeTs(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === 'string' && raw.trim()) {
    if (/^\d+(\.\d+)?$/.test(raw.trim())) return normalizeTs(Number(raw));
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function wechatType(type: number): string {
  if (type === 1) return 'text';
  if (type === 3) return 'image';
  if (type === 34) return 'voice';
  if (type === 43 || type === 62) return 'video';
  if (type === 47) return 'emoji';
  if (type === 10000) return 'system';
  return 'other';
}

function cleanTypeAndText(type: string, textIn: string): { type: string; text: string } | null {
  const typeNorm = type || 'text';
  let text = (textIn ?? '').replace(/\u0000/g, '').trim();
  if (typeNorm === 'system') return null;
  if (typeNorm === 'image' || typeNorm === 'video') {
    return { type: typeNorm, text: '[图片]' };
  }
  if (typeNorm === 'voice') {
    return { type: 'voice', text: text || '[语音]' };
  }
  if (typeNorm === 'emoji') {
    return { type: 'text', text: text || '[表情]' };
  }
  // 微信 XML / appmsg：红包、链接、文件一律过滤
  if (/^<msg|<appmsg/u.test(text) || /<(?:title|url|des|type)>/u.test(text)) {
    if (/红包|redpacket|wxpay/u.test(text)) return null;
    if (/<url>|https?:\/\//u.test(text)) return null;
    const title = text.match(/<title>([\s\S]*?)<\/title>/u)?.[1];
    if (title) return { type: 'text', text: title };
    return null;
  }
  text = text.replace(/https?:\/\/\S+/gu, '').trim();
  if (/红包|\[转账\]|转账给你/u.test(text)) return null;
  if (!text) return null;
  return { type: typeNorm === 'other' ? 'text' : typeNorm, text };
}

function stageOf(ts: number, ranges?: DistillDateRange[]): string {
  const date = dayKey(ts);
  if (ranges) {
    for (const r of ranges) {
      if (date >= r.from && date <= r.to) return r.stage;
    }
  }
  return `year:${date.slice(0, 4)}`;
}

function findWeChatTable(src: Database.Database): { table: string; columns: Set<string> } {
  const tables = src
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as { name: string }[];
  for (const { name } of tables) {
    const cols = src.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all() as { name: string }[];
    const set = new Set(cols.map((c) => c.name));
    if (set.has('StrContent') && set.has('CreateTime') && set.has('StrTalker')) {
      return { table: name, columns: set };
    }
  }
  throw new Error(
    '未找到微信 MSG 表（需要 StrContent / CreateTime / StrTalker 字段）；请确认已解密并选择正确的 MSG.db',
  );
}

function loadEvalSamples(p: string): string[] {
  try {
    const lines = fs
      .readFileSync(p, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim());
    const out: string[] = [];
    for (const line of lines.slice(0, 500)) {
      try {
        const obj = JSON.parse(line) as unknown;
        if (typeof obj === 'string') out.push(obj);
        else if (obj && typeof obj === 'object') {
          const rec = obj as Record<string, unknown>;
          const text = rec.text ?? rec.reply ?? rec.content ?? rec.bubbles;
          if (typeof text === 'string') out.push(text);
          else if (Array.isArray(text)) out.push(text.filter((x) => typeof x === 'string').join(' '));
        }
      } catch {
        out.push(line);
      }
    }
    return out;
  } catch {
    return [];
  }
}

function normalizeOutRecord(raw: Record<string, unknown>, format: string): NormalizedIn | null {
  const ts = normalizeTs(raw.ts ?? raw.time ?? raw.CreateTime ?? raw.createTime ?? raw.timestamp);
  if (ts === null) return null;
  let sender = raw.sender_id ?? raw.senderId ?? raw.sender;
  if (typeof sender !== 'string' && format === 'wechat-sqlite') sender = '';
  if (typeof sender !== 'string') return null;
  const typeRaw = raw.type ?? 'text';
  const type = typeof typeRaw === 'number' ? wechatType(typeRaw) : String(typeRaw);
  const textRaw = raw.text ?? raw.content ?? raw.message ?? '';
  const text = typeof textRaw === 'string' ? textRaw : '';
  const replyTo = typeof raw.reply_to === 'string' ? raw.reply_to : null;
  return { ts, sender_id: sender, type, text, reply_to: replyTo };
}

function buildDistributionErrors(
  real: ReturnType<typeof basicTextMetrics>,
  generated: ReturnType<typeof basicTextMetrics>,
): Record<string, { real: number; generated: number; error: number }> {
  const keys: { name: string; pick: (m: ReturnType<typeof basicTextMetrics>) => number }[] = [
    { name: 'avgLength', pick: (m) => m.avgLength },
    { name: 'lengthP50', pick: (m) => m.lengthP50 },
    { name: 'lengthP90', pick: (m) => m.lengthP90 },
    { name: 'singleCharRatio', pick: (m) => m.singleCharRatio },
    { name: 'periodRate', pick: (m) => m.periodRate },
    { name: 'questionRate', pick: (m) => m.questionRate },
    { name: 'emojiRate', pick: (m) => m.emojiRate },
    { name: 'particles.呢', pick: (m) => m.particles['呢'] ?? 0 },
    { name: 'particles.哦', pick: (m) => m.particles['哦'] ?? 0 },
    { name: 'particles.呀', pick: (m) => m.particles['呀'] ?? 0 },
  ];
  const out: Record<string, { real: number; generated: number; error: number }> = {};
  for (const k of keys) {
    const r = k.pick(real);
    const g = k.pick(generated);
    const error = r === 0 ? (g === 0 ? 0 : 1) : Math.abs(g - r) / Math.abs(r);
    out[k.name] = {
      real: Math.round(r * 1000) / 1000,
      generated: Math.round(g * 1000) / 1000,
      error: Math.round(error * 1000) / 1000,
    };
  }
  return out;
}

function eightGrams(text: string): string[] {
  const clean = text.replace(/\[[^\]]+\]/gu, '').replace(/[\s，。！？,.!?]/gu, '');
  const chars = Array.from(clean);
  const out: string[] = [];
  for (let i = 0; i + 8 <= chars.length; i++) out.push(chars.slice(i, i + 8).join(''));
  return out;
}

function writeOutputs(args: {
  out: string;
  profile: StyleProfileMetrics;
  profileRows: { stage: string; metrics: StyleProfileMetrics }[];
  styleBank: StyleBankEntry[];
  personaYaml: string;
  sftRows: unknown[] | null;
}): void {
  fs.mkdirSync(args.out, { recursive: true });
  fs.writeFileSync(
    path.join(args.out, 'style_profiles.json'),
    `${JSON.stringify(args.profileRows, null, 2)}\n`,
    'utf8',
  );
  fs.writeFileSync(
    path.join(args.out, 'style_bank.jsonl'),
    args.styleBank.map((e) => JSON.stringify(e)).join('\n') + (args.styleBank.length ? '\n' : ''),
    'utf8',
  );
  fs.writeFileSync(path.join(args.out, 'persona.yaml'), args.personaYaml, 'utf8');
  if (args.sftRows) {
    fs.writeFileSync(
      path.join(args.out, 'sft.jsonl'),
      args.sftRows.map((r) => JSON.stringify(r)).join('\n') + (args.sftRows.length ? '\n' : ''),
      'utf8',
    );
  }
}

function importToDb(
  db: SqliteDb,
  personaId: string,
  profileRows: { stage: string; metrics: StyleProfileMetrics }[],
  styleBank: StyleBankEntry[],
): void {
  const now = Date.now();
  const insertProfile = db.prepare(
    'INSERT INTO style_profiles (id, persona_id, stage, metrics_json, created_at) VALUES (?, ?, ?, ?, ?)',
  );
  const insertBank = db.prepare(
    `INSERT INTO style_bank (id, persona_id, stage, emotion, scene, text, length, has_emoji)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM style_profiles WHERE persona_id = ?').run(personaId);
    db.prepare('DELETE FROM style_bank WHERE persona_id = ?').run(personaId);
    for (const row of profileRows) {
      insertProfile.run(
        `styleprofile-${randomUUID()}`,
        personaId,
        row.stage,
        JSON.stringify(row.metrics),
        now,
      );
    }
    for (const entry of styleBank) {
      insertBank.run(
        `stylebank-${randomUUID()}`,
        personaId,
        entry.stage,
        entry.emotion,
        entry.scene,
        entry.text,
        entry.length,
        entry.hasEmoji ? 1 : 0,
      );
    }
  });
  tx();
}

function extractPersona(args: {
  name: string;
  herMessages: string[];
  metrics: StyleProfileMetrics;
  ageCounts: Map<string, number>;
  cityCounts: Map<string, number>;
  jobCounts: Map<string, number>;
  sleepTimes: Map<string, number>;
  wakeTimes: Map<string, number>;
  catchphrases: Map<string, number>;
  opinions: string[];
  taboos: string[];
  stories: string[];
  friends: string[];
  topics: Record<string, number>;
}): string {
  const top = (m: Map<string, number>, n = 3): string[] =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map(([k]) => k);
  const data = {
    name: args.name,
    source: {
      messages: args.herMessages.length,
      generated_at: new Date().toISOString(),
      needs_manual_review: true,
    },
    basic_info: {
      age: Number(top(args.ageCounts, 1)[0] ?? 0) || null,
      city: top(args.cityCounts, 1)[0] ?? null,
      occupation: top(args.jobCounts, 1)[0] ?? null,
      schedule: {
        wake: top(args.wakeTimes, 1)[0] ? `${top(args.wakeTimes, 1)[0]}点起` : null,
        sleep: top(args.sleepTimes, 1)[0] ? `${top(args.sleepTimes, 1)[0]}点睡` : null,
      },
    },
    friends: args.friends.slice(0, 10),
    interests: Object.keys(args.topics).slice(0, 8),
    opinions: args.opinions.slice(0, 5),
    catchphrases: top(args.catchphrases, 8),
    taboos: args.taboos.slice(0, 5),
    stories: args.stories.slice(0, 5),
    language_habits: [
      `单条中位 ${args.metrics.lengthP50} 字`,
      `平均 ${args.metrics.avgLength} 字`,
      `句号率 ${args.metrics.periodRate}`,
      `问号率 ${args.metrics.questionRate}`,
      `emoji 率 ${args.metrics.emojiRate}`,
      `一次发 1 条占比 ${args.metrics.burstDistribution.one}`,
      `主动发起占比 ${args.metrics.initiationRatio}`,
    ],
  };
  return `# 由聊天记录自动抽取，生成的事实必须人工过一遍再用于人格卡\n${yaml.stringify(data)}`;
}

export async function runDistill(opts: DistillOptions): Promise<DistillResult> {
  const started = Date.now();
  const format = detectFormat(opts.input, opts.format);
  fs.mkdirSync(opts.out, { recursive: true });
  const tmpPath = path.join(opts.out, REPORT_TMP);
  if (fs.existsSync(tmpPath)) fs.rmSync(tmpPath, { force: true });
  const tmp = new Database(tmpPath);
  tmp.pragma('journal_mode = OFF');
  tmp.pragma('synchronous = OFF');
  tmp.exec(`
    CREATE TABLE messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ts INTEGER NOT NULL,
      sender_id TEXT NOT NULL,
      type TEXT NOT NULL,
      text TEXT NOT NULL,
      normalized TEXT NOT NULL,
      reply_to TEXT,
      stage TEXT NOT NULL
    );
  `);
  const insert = tmp.prepare(
    'INSERT INTO messages (ts, sender_id, type, text, normalized, reply_to, stage) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const anon = new Anonymizer({ knownNames: opts.knownNames });
  const rng = seededRng('distill', opts.her, path.basename(opts.input));

  let rawCount = 0;
  let targetRaw = 0;
  let inputMessages = 0;
  let keptHer = 0;
  let peakRss = process.memoryUsage().rss;
  let batch: NormalizedIn[] = [];
  const duplicateSeen = new Map<string, { text: string; ts: number }>();
  let seenHer = false;
  let meSeen = false;

  const flushBatch = (): void => {
    if (batch.length === 0) return;
    const tx = tmp.transaction((rows: NormalizedIn[]) => {
      for (const r of rows) {
        const ts = r.ts;
        const sender = r.sender_id;
        const isHer = sender === opts.her;
        if (isHer) {
          seenHer = true;
          targetRaw += 1;
        }
        if (sender === opts.me) meSeen = true;
        if (sender !== opts.me && sender !== opts.her) continue;
        const clean = cleanTypeAndText(r.type, r.text);
        if (!clean) continue;
        let text = clean.text.trim();
        if (!text) continue;
        if (clean.type === 'image' || clean.type === 'video' || clean.type === 'voice') {
          // 占位消息保留为上下文，但不参与风格统计
        }
        const prev = duplicateSeen.get(sender);
        if (prev && prev.text === text && ts - prev.ts < 5 * 60 * 1000) {
          const visible = visibleLength(text);
          if (visible >= 6 || text.includes('转发')) continue;
        }
        duplicateSeen.set(sender, { text, ts });
        text = anon.mask(text);
        const normalized = text.replace(/[\p{Extended_Pictographic}]/gu, (ch) => {
          const cp = ch.codePointAt(0);
          return cp ? `[emoji:${cp.toString(16)}]` : '[emoji]';
        });
        insert.run(
          ts,
          sender === opts.her ? opts.her : opts.me,
          clean.type,
          text,
          normalized,
          r.reply_to ?? null,
          stageOf(ts, opts.dateRanges),
        );
        inputMessages += 1;
        if (sender === opts.her) keptHer += 1;
      }
    });
    tx(batch);
    batch = [];
  };

  const consume = (rec: NormalizedIn | null): void => {
    rawCount += 1;
    if (rec) batch.push(rec);
    if (batch.length >= 3000) {
      flushBatch();
      const rss = process.memoryUsage().rss;
      if (rss > peakRss) peakRss = rss;
      if (rawCount % 100000 < 3000) {
        log('info', 'distill_progress', {
          phase: 'etl',
          records: rawCount,
          target: targetRaw,
          kept: inputMessages,
          rssMb: Math.round(rss / 1048576),
        });
        opts.onProgress?.(rawCount, 'etl');
      }
    }
  };

  const progressTick = (): void => {
    if (rawCount % 100000 === 0) {
      log('info', 'distill_progress', {
        phase: 'etl',
        records: rawCount,
        target: targetRaw,
        kept: inputMessages,
      });
      opts.onProgress?.(rawCount, 'etl');
    }
  };

  if (format === 'jsonl') {
    const rl = readline.createInterface({
      input: fs.createReadStream(opts.input, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });
    for await (const line of rl) {
      if (!line.trim()) continue;
      progressTick();
      let raw: Record<string, unknown>;
      try {
        raw = JSON.parse(line) as Record<string, unknown>;
      } catch {
        consume(null);
        continue;
      }
      consume(normalizeOutRecord(raw, 'jsonl'));
    }
  } else if (format === 'csv') {
    const stream = fs.createReadStream(opts.input, { highWaterMark: 1024 * 256 });
    const parser = new StreamingCsv();
    const decoder = new StringDecoder('utf8');
    for await (const chunk of stream) {
      for (const row of parser.push(decoder.write(chunk as Buffer))) {
        progressTick();
        consume(normalizeOutRecord(row, 'csv'));
      }
    }
    for (const row of parser.flush()) consume(normalizeOutRecord(row, 'csv'));
  } else {
    const src = new Database(opts.input, { readonly: true, fileMustExist: true });
    src.pragma('busy_timeout = 5000');
    const { table, columns } = findWeChatTable(src);
    const orderCol = columns.has('CreateTime') ? 'CreateTime' : 'rowid';
    const rows = src
      .prepare(`SELECT * FROM "${table.replace(/"/g, '""')}" ORDER BY ${orderCol} ASC`)
      .iterate() as IterableIterator<Record<string, unknown>>;
    for (const row of rows) {
      progressTick();
      const talker = String(row.StrTalker ?? row.strTalker ?? row.talker ?? '');
      if (opts.her && talker && talker !== opts.her) {
        rawCount += 1;
        continue;
      }
      const isSender = Number(row.IsSender ?? row.isSender ?? 0) === 1;
      const sender = isSender ? opts.me : opts.her;
      const ts = normalizeTs(row.CreateTime ?? row.createTime);
      if (ts === null) {
        rawCount += 1;
        continue;
      }
      const typeNum = Number(row.Type ?? row.type ?? 1);
      const record = normalizeOutRecord(
        {
          ts,
          sender_id: sender,
          type: wechatType(typeNum),
          text: String(row.StrContent ?? row.strContent ?? row.Content ?? ''),
          reply_to: null,
        },
        'wechat-sqlite',
      );
      consume(record);
    }
    src.close();
  }
  flushBatch();

  if (!seenHer) {
    tmp.close();
    throw new Error(`未找到目标发送者 her=${opts.her} 的消息（me=${opts.me}）`);
  }
  if (!meSeen) {
    log('warn', 'distill_me_not_found', { me: opts.me });
  }

  tmp.exec('CREATE INDEX IF NOT EXISTS idx_messages_ts ON messages(ts, id)');

  // 第二遍：流式游标
  const evalSamples = opts.evalSamplesPath ? loadEvalSamples(opts.evalSamplesPath) : [];
  const evalGramMap = new Map<string, number[]>();
  evalSamples.forEach((sample, idx) => {
    for (const gram of eightGrams(sample)) {
      const arr = evalGramMap.get(gram) ?? [];
      if (!arr.includes(idx)) arr.push(idx);
      evalGramMap.set(gram, arr);
    }
  });
  const evalHit = new Set<number>();

  const globalAcc = new MetricsAccumulator();
  const stageAccs = new Map<string, MetricsAccumulator>();
  const stageSession = new Map<string, number>();
  const buckets = new Map<string, { items: StyleCandidate[]; count: number }>();
  const bankSeen = new Set<string>();
  const sftRes: unknown[] = [];
  const sftCount = { n: 0 };
  const herTextsForPersona: string[] = [];
  const ageCounts = new Map<string, number>();
  const cityCounts = new Map<string, number>();
  const jobCounts = new Map<string, number>();
  const sleepTimes = new Map<string, number>();
  const wakeTimes = new Map<string, number>();
  const catchphrases = new Map<string, number>();
  const opinions: string[] = [];
  const taboos: string[] = [];
  const stories: string[] = [];
  const friends = new Set<string>();
  const context: { role: 'user' | 'assistant'; content: string }[] = [];
  let sessionId = 0;
  let prevTs: number | null = null;
  let sessions = 0;

  const cursor = tmp.prepare('SELECT * FROM messages ORDER BY ts ASC, id ASC').iterate() as IterableIterator<
    Record<string, any>
  >;
  let processed = 0;
  for (const row of cursor) {
    processed += 1;
    const ts = Number(row.ts);
    const senderHer = String(row.sender_id) === opts.her;
    const text = String(row.text);
    const type = String(row.type);
    const stage = String(row.stage);
    const isNewSession = prevTs === null || ts - prevTs > 30 * 60 * 1000;
    if (isNewSession) {
      sessionId += 1;
      sessions += 1;
      context.length = 0;
    }
    const stylistic = senderHer && type === 'text' && !isPlaceholderOnly(text) && visibleLength(text) > 0;
    globalAcc.addMessage({ ts, senderIsHer: senderHer, text, stage, sessionId, isNewSession, stylistic });
    let stageAcc = stageAccs.get(stage);
    if (!stageAcc) {
      stageAcc = new MetricsAccumulator();
      stageAccs.set(stage, stageAcc);
    }
    const stageSessionChanged = stageSession.get(stage) !== sessionId;
    stageSession.set(stage, sessionId);
    stageAcc.addMessage({
      ts,
      senderIsHer: senderHer,
      text,
      stage,
      sessionId,
      isNewSession: stageSessionChanged,
      stylistic,
    });

    if (senderHer && stylistic) {
      const hour = new Date(ts + 8 * 3600 * 1000).getUTCHours();
      const candidate = candidateFromText(text, stage, hour);
      if (candidate && !bankSeen.has(candidate.text)) {
        const key = `${candidate.stage}|${candidate.scene}|${candidate.emotion}`;
        const bucket = buckets.get(key) ?? { items: [], count: 0 };
        if (bucket.items.length < 100) {
          bucket.items.push(candidate);
          bucket.count += 1;
        } else {
          bucket.count += 1;
          if (rng() < 100 / bucket.count) {
            bucket.items[Math.floor(rng() * bucket.items.length)] = candidate;
          }
        }
        buckets.set(key, bucket);
      }
      if (herTextsForPersona.length < 5000) herTextsForPersona.push(text);

      const age = text.match(/(?:^|[^\d])(\d{2})岁/u);
      if (age && Number(age[1]) >= 18 && Number(age[1]) <= 60) {
        ageCounts.set(age[1]!, (ageCounts.get(age[1]!) ?? 0) + 1);
      }
      for (const city of CITIES)
        if (text.includes(city)) cityCounts.set(city, (cityCounts.get(city) ?? 0) + 1);
      for (const job of JOBS) if (text.includes(job)) jobCounts.set(job, (jobCounts.get(job) ?? 0) + 1);
      for (const m of text.matchAll(/(\d{1,2})点(?:睡|睡觉)/gu)) {
        if (m[1]) sleepTimes.set(m[1]!, (sleepTimes.get(m[1]!) ?? 0) + 1);
      }
      for (const m of text.matchAll(/(\d{1,2})点(?:起|起床)/gu)) {
        if (m[1]) wakeTimes.set(m[1]!, (wakeTimes.get(m[1]!) ?? 0) + 1);
      }
      if (visibleLength(text) >= 2 && visibleLength(text) <= 6) {
        if (catchphrases.has(text) || catchphrases.size < 3000) {
          catchphrases.set(text, (catchphrases.get(text) ?? 0) + 1);
        }
      }
      if (/(我觉得|我认为|我不喜欢|我不信|在我看来|我受不了|我最讨厌)/u.test(text) && text.length >= 6) {
        if (opinions.length < 8) opinions.push(text.slice(0, 80));
      }
      if (/(讨厌|受不了|最烦|别跟我|不喜欢|生气)/u.test(text) && text.length >= 4) {
        if (taboos.length < 8) taboos.push(text.slice(0, 80));
      }
      if (visibleLength(text) >= 30 && text.includes('我')) {
        if (stories.length < 8) stories.push(text.slice(0, 160));
      }
      for (const m of text.matchAll(/\{朋友[^}]+\}/gu)) friends.add(m[0]);

      const grams = eightGrams(text);
      for (const gram of grams) {
        const hits = evalGramMap.get(gram);
        if (hits) for (const idx of hits) evalHit.add(idx);
      }
    }

    // SFT 上下文
    if (opts.sft !== false) {
      const isEligibleReply =
        senderHer &&
        type === 'text' &&
        !isPlaceholderOnly(text) &&
        visibleLength(text) >= 2 &&
        visibleLength(text) <= 25;
      if (isEligibleReply && context.length > 0) {
        const pair = {
          ts,
          stage,
          context: context.slice(-6),
          reply: text,
        };
        if (sftCount.n < 50000) {
          sftRes.push(pair);
        } else {
          const idx = Math.floor(rng() * sftCount.n);
          if (idx < 50000) sftRes[idx] = pair;
        }
        sftCount.n += 1;
      }
      context.push({ role: senderHer ? 'assistant' : 'user', content: text });
      if (context.length > 6) context.shift();
    }
    prevTs = ts;
    if (processed % 100000 === 0) {
      const rss = process.memoryUsage().rss;
      if (rss > peakRss) peakRss = rss;
      log('info', 'distill_progress', {
        phase: 'profile',
        processed,
        sessions,
        rssMb: Math.round(rss / 1048576),
      });
      opts.onProgress?.(processed, 'profile');
    }
  }

  // 风格库：跨桶轮转，保证场景/阶段/情绪覆盖
  const bank: StyleBankEntry[] = [];
  const bucketLists = [...buckets.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, v]) => ({ items: [...v.items], idx: 0 }));
  const seenText = new Set<string>();
  const maxBank = Math.min(2000, Math.max(0, opts.maxStyleBank ?? 2000));
  let added = true;
  while (added && bank.length < maxBank) {
    added = false;
    for (const b of bucketLists) {
      if (bank.length >= maxBank) break;
      while (b.idx < b.items.length && seenText.has(b.items[b.idx]!.text)) b.idx += 1;
      if (b.idx >= b.items.length) continue;
      const item = b.items[b.idx]!;
      b.idx += 1;
      seenText.add(item.text);
      bank.push({
        stage: item.stage,
        emotion: item.emotion,
        scene: item.scene,
        text: item.text,
        length: item.length,
        hasEmoji: item.hasEmoji,
      });
      added = true;
    }
  }

  const profile = globalAcc.finalize();
  const profileRows: { stage: string; metrics: StyleProfileMetrics }[] = [
    { stage: 'all', metrics: profile },
    ...[...stageAccs.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([stage, acc]) => ({
        stage,
        metrics: acc.finalize(),
      })),
  ];

  const personaYaml = extractPersona({
    name: '她',
    herMessages: herTextsForPersona,
    metrics: profile,
    ageCounts,
    cityCounts,
    jobCounts,
    sleepTimes,
    wakeTimes,
    catchphrases,
    opinions,
    taboos,
    stories,
    friends: [...friends],
    topics: profile.topicDistribution,
  });

  const sftRows = opts.sft === false ? null : sftRes;
  writeOutputs({ out: opts.out, profile, profileRows, styleBank: bank, personaYaml, sftRows });

  const bankTexts = bank.map((b) => b.text);
  const sftTexts = sftRows
    ? sftRows.flatMap((p) => {
        const pair = p as { context: { content: string }[]; reply: string };
        return [...pair.context.map((c) => c.content), pair.reply];
      })
    : [];
  const outputTexts = [...bankTexts, ...sftTexts, personaYaml];
  const allKnown = [...(opts.knownNames ?? []), ...anon.mappedNames];
  const realNameLeaks = countLeaks(outputTexts, allKnown);
  const privacyLeaks = countPhoneLeaks(outputTexts);

  const realBasic = {
    avgLength: profile.avgLength,
    lengthP50: profile.lengthP50,
    lengthP90: profile.lengthP90,
    singleCharRatio: profile.singleCharRatio,
    periodRate: profile.periodRate,
    questionRate: profile.questionRate,
    emojiRate: profile.emojiRate,
    particles: profile.particles,
  };
  const evalBasic = evalSamples.length > 0 ? basicTextMetrics(evalSamples) : basicTextMetrics(bankTexts);
  const distributionErrors = buildDistributionErrors(realBasic, evalBasic);
  const repetitionRate =
    evalSamples.length > 0 ? Math.round((evalHit.size / evalSamples.length) * 1000) / 1000 : null;

  let qualityVerdict: DistillQualityReport['qualityVerdict'] = 'unverified';
  const notes: string[] = [];
  if (evalSamples.length > 0) {
    const worst = Math.max(...Object.values(distributionErrors).map((d) => d.error));
    const pass = worst < 0.2 && (repetitionRate ?? 1) < 0.05 && realNameLeaks === 0 && privacyLeaks === 0;
    qualityVerdict = pass ? 'pass' : 'fail';
    notes.push(
      `分布误差最大 ${worst.toFixed(3)}；复述率 ${repetitionRate}；真名泄漏 ${realNameLeaks}；隐私泄漏 ${privacyLeaks}`,
    );
  } else {
    notes.push(
      '未提供生成样本（--eval-samples），分布误差使用“风格库 vs 真实消息”作为代理；生成质量（像她 >70%、复述率 <5%）需接真实模型后抽样评估',
    );
    notes.push('抽检 100 条“像她”需要人工或 LLM 评审，本报告不伪造该指标');
  }
  if (bank.length < 500) notes.push(`风格库仅 ${bank.length} 条（目标 500–2000），语料不足或过滤过多`);
  notes.push(
    '单字消息未被当作噪声过滤（否则无法计算单字占比/连发风格）；仅过滤系统、红包、链接、占位与重复转发',
  );

  const report: DistillQualityReport = {
    mode: format,
    inputMessages: rawCount,
    targetMessages: targetRaw,
    keptMessages: keptHer,
    sessions,
    styleBankSize: bank.length,
    sftSize: sftRows ? sftRows.length : null,
    distributionErrors,
    repetitionRate,
    realNameLeaks,
    privacyLeaks,
    peakMemoryMb: Math.round((peakRss / 1048576) * 10) / 10,
    qualityVerdict,
    notes,
    stageCounts: Object.fromEntries(
      profileRows.filter((r) => r.stage !== 'all').map((r) => [r.stage, r.metrics.totalMessages]),
    ),
    evalSamples: evalSamples.length,
    generatedSamples: evalSamples.length,
  };

  fs.writeFileSync(
    path.join(opts.out, 'distill_report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  );
  const md = [
    '# 蒸馏质量报告',
    '',
    `- 输入格式：${format}`,
    `- 原始记录：${rawCount}`,
    `- 她的消息（原始/保留）：${targetRaw} / ${keptHer}`,
    `- 会话数：${sessions}`,
    `- 风格库：${bank.length} 条`,
    `- SFT：${sftRows ? sftRows.length : '未生成'} 条`,
    `- 峰值内存：${report.peakMemoryMb} MB`,
    `- 质量结论：${qualityVerdict}`,
    '',
    '## 分布对比',
    '| 指标 | 真实 | 生成/代理 | 误差 |',
    '| --- | --- | --- | --- |',
    ...Object.entries(distributionErrors).map(
      ([k, v]) => `| ${k} | ${v.real} | ${v.generated} | ${v.error} |`,
    ),
    '',
    '## 说明',
    ...notes.map((n) => `- ${n}`),
    '',
  ].join('\n');
  fs.writeFileSync(path.join(opts.out, 'distill_report.md'), md, 'utf8');

  if (opts.db && opts.personaId) {
    importToDb(opts.db, opts.personaId, profileRows, bank);
  }

  tmp.close();
  if (!opts.keepTemp) fs.rmSync(tmpPath, { force: true });
  if (opts.purgeInput) {
    log('warn', 'distill_purge_input', { input: opts.input });
    fs.unlinkSync(opts.input);
  }
  log('info', 'distill_done', {
    ms: Date.now() - started,
    bank: bank.length,
    sft: sftRows?.length ?? null,
    records: rawCount,
    peakMemoryMb: report.peakMemoryMb,
  });

  return {
    profile,
    styleBank: bank,
    personaYaml,
    sftPath: sftRows ? path.join(opts.out, 'sft.jsonl') : null,
    report,
  };
}
