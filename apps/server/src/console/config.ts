import { defaultV4Config } from '@almost-real/shared';
import { randomUUID } from 'node:crypto';
import type { IdentityConfig, PersonaCard, Stage } from '@almost-real/shared';
import { MASK_PRIVATE, MASK_PUBLIC } from '../persona/mask';
import { config as envConfig } from '../config';
import { loadPersonaCard } from '../db/seed';
import type { SqliteDb } from '../db/client';

export interface FeedInfo {
  files?: string[];
  chatMessages?: number;
  sourceDate?: string;
  summary?: string;
  [key: string]: unknown;
}

export interface LoadedConfig {
  personaId: string;
  config: IdentityConfig;
  defaults: IdentityConfig;
  deviations: string[];
  sources: Record<string, string>;
  feed: FeedInfo;
  version: number;
  updatedAt: number;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function defaultIdentityConfig(card: PersonaCard): IdentityConfig {
  const maskPublic = clone(MASK_PUBLIC);
  const maskPrivate = clone(MASK_PRIVATE);
  const opinions = new Map(card.opinions.map((o) => [o.topic, o.stance]));
  return {
    version: 1,
    v4: defaultV4Config(card.name),
    image: {
      nickname: card.name,
      id: card.id,
      signature: '',
      avatarUrl: null,
      avatarHistory: [],
      avatarAutoChangeFrequency: 'never',
      momentsCover: '',
      moments: {
        frequencyPerDay: 1,
        imageTextRatio: 0.2,
        style: 'life',
        withImages: true,
        photoTopics: ['咖啡', '街景', '宠物'],
      },
      photoStyle: { themes: ['咖啡', '街景', '宠物', '自拍'], filter: 'none', composition: 'auto' },
      voice: { ttsVoice: 'default', speed: 1, pitch: 1, catchphrasePronunciation: '' },
      typingSpeed: 3.5,
      emojiSet: ['😊', '🙂', '😅'],
      punctuationHabits: '句末不用句号',
      typoLevel: 'off',
      onlineStatus: 'visible',
    },
    personality: {
      sliders: { extraversion: 0.45, emotionality: 0.55, dominance: 0.4, adventure: 0.5, spontaneity: 0.45 },
      relationshipSliders: {
        clinginess: 0.4,
        proactiveFrequency: 0.5,
        jealousySensitivity: 0.5,
        sarcasmIntensity: 0.5,
        apologyDifficulty: 0.6,
      },
      toneSliders: { sentenceLength: 0.35, particleDensity: 0.25 },
      attachment: 'secure',
      conflictStyle: 'reason',
      values: [...card.values],
      taboos: [...card.taboos],
      boundaries: ['不替我做决定', '不查岗'],
      catchphrases: [...card.catchphrases],
      moneyView: opinions.get('钱') ?? '',
      familyView: '家人要放在心上，但不用天天黏在一起',
      workView: opinions.get('工作') ?? '',
      preset: 'default',
    },
    tone: {
      enforced: false,
      lengthDistribution: { short: 70, mid: 25, long: 5 },
      particleDensity: { 呢: 0.05, 哦: 0.1, 呀: 0.03, 嘛: 0.03, 啦: 0.02, 嗯呐: 0 },
      emojiFrequency: 0,
      emojiSet: ['😊', '🙂', '😅'],
      punctuation: { period: 0, ellipsis: 0.05, exclamation: 0.02, question: 0.2 },
      burstDistribution: { one: 0.8, two: 0.15, three: 0.04, more: 0.01 },
      typoLevel: 'off',
      addressByStage: { '0': '你', '1': '你', '2': '你', '3': '晚晚', '4': '晚晚', '5': '晚晚' },
      dialect: [],
      formality: { public: 0.7, private: 0.3 },
      typingSpeed: 3.5,
    },
    life: {
      city: card.city,
      district: card.district,
      radiusKm: 8,
      job: card.job,
      companyType: '媒体',
      commute: '地铁',
      commuteMinutes: 35,
      schedule: {
        wake: card.schedule.wake,
        workStart: card.schedule.workStart,
        lunchStart: '12:00',
        lunchEnd: '13:00',
        workEnd: card.schedule.workEnd,
        sleep: card.schedule.sleep,
      },
      workdays: [...card.schedule.workdays],
      cycle: { length: 28, startDate: '2026-01-05', allergies: [], coldProbability: 0.02 },
      social: card.friends.map((f) => ({ alias: f.alias, relation: f.relation, frequency: 0.5 })),
      eventFrequency: { dinner: 0.4, overtime: 0.25, shopping: 0.3, movie: 0.15, home: 0.5 },
      momentsPerDay: 1,
      phoneCheck: { awakeMin: 8, awakeMax: 25, workMin: 40, workMax: 90 },
      weekendMode: 'normal',
    },
    interests: {
      deep: card.interests.deep.map((name) => ({ name, weight: 0.8, related: [] })),
      shallow: [...card.interests.shallow],
      blacklist: ['基金', '股票', '宏观经济'],
    },
    relation: {
      initialStage: 0,
      upgradeSpeed: 'medium',
      gates: [],
      unresolved: [],
      address: '你',
      clinginess: 0.4,
      proactiveFrequency: 0.5,
      jealousySensitivity: 0.5,
      sarcasmIntensity: 0.5,
      apologyDifficulty: 0.6,
      masks: { public: maskPublic, private: maskPrivate },
    },
    platform: { primaryPlatform: 'local' },
    model: {
      provider: envConfig.llm.provider === 'mock' ? 'mock' : 'openai-compat',
      baseUrl: envConfig.llm.baseUrl,
      model: envConfig.llm.model,
      apiKeyEnv: 'LLM_API_KEY',
      thinkingOff: true,
      temperatures: { decide: 0.2, express: 1.15 },
      maxTokens: 200,
      timeoutMs: envConfig.llm.timeoutMs,
      retries: envConfig.llm.retries,
      fallbackModel: '',
      dailyCostCapCny: 5,
    },
    prompts: {
      constitutionOverride: '',
      expressTemplateOverride: '',
      reviewRulesEnabled: {},
    },
    onboarding: {
      completed: false,
      skippedFeed: false,
      feedSummary: '',
      startedAt: null,
      habitatConnected: false,
    },
  };
}

export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(patch)) return clone((patch === undefined ? base : patch) as T);
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (isPlainObject(v) && isPlainObject(out[k])) out[k] = deepMerge(out[k], v);
    else out[k] = clone(v);
  }
  return out as T;
}

export function flattenLeaves(obj: unknown, prefix = ''): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (isPlainObject(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${k}` : k;
      if (isPlainObject(v)) Object.assign(out, flattenLeaves(v, path));
      else out[path] = v;
    }
  } else {
    out[prefix] = obj;
  }
  return out;
}

export function getByPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of path.split('.')) {
    if (!isPlainObject(cur)) return undefined;
    cur = cur[key];
  }
  return cur;
}

export function setByPath(obj: any, path: string, value: unknown): void {
  const keys = path.split('.');
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]!;
    if (!isPlainObject(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  cur[keys[keys.length - 1]!] = value;
}

export function diffPaths(a: unknown, b: unknown): string[] {
  const la = flattenLeaves(a);
  const lb = flattenLeaves(b);
  const paths = new Set([...Object.keys(la), ...Object.keys(lb)]);
  const changed: string[] = [];
  for (const p of paths) {
    if (JSON.stringify(la[p]) !== JSON.stringify(lb[p])) changed.push(p);
  }
  return changed.sort();
}

export function buildSources(cfg: IdentityConfig, feed: FeedInfo): Record<string, string> {
  const feedLabel =
    (feed.chatMessages ?? 0) > 0
      ? `来自：投喂聊天记录（${feed.chatMessages} 条${feed.sourceDate ? `，${feed.sourceDate}` : ''}）`
      : (feed.files?.length ?? 0) > 0
        ? `来自：投喂资料（${feed.files!.length} 个文件）`
        : '来自：系统默认';
  const leaves = flattenLeaves(cfg);
  const out: Record<string, string> = {};
  const derivedSections = ['personality', 'tone', 'life', 'interests', 'relation'];
  for (const path of Object.keys(leaves)) {
    const section = path.split('.')[0] ?? '';
    out[path] =
      derivedSections.includes(section) && feedLabel !== '来自：系统默认' ? feedLabel : '来自：系统默认';
  }
  return out;
}

export function ensureIdentityConfig(
  sqlite: SqliteDb,
  personaId: string,
  now: number,
  opts: { feed?: FeedInfo; defaultConfig?: IdentityConfig } = {},
): LoadedConfig {
  const existing = sqlite.prepare('SELECT * FROM identity_configs WHERE persona_id = ?').get(personaId) as
    Record<string, unknown> | undefined;
  if (existing) return rowToLoaded(existing);
  const card = cardFor(sqlite, personaId);
  const defaults = opts.defaultConfig ?? defaultIdentityConfig(card);
  const feed = opts.feed ?? {};
  const sources = buildSources(defaults, feed);
  const config = clone(defaults);
  sqlite
    .prepare(
      `INSERT INTO identity_configs
       (persona_id, config_json, default_config_json, deviations_json, sources_json, feed_json, version, updated_at)
       VALUES (?, ?, ?, '[]', ?, ?, 1, ?)`,
    )
    .run(
      personaId,
      JSON.stringify(config),
      JSON.stringify(defaults),
      JSON.stringify(sources),
      JSON.stringify(feed),
      now,
    );
  sqlite
    .prepare(
      'INSERT INTO config_versions (id, persona_id, version, config_json, summary, created_at) VALUES (?, ?, 1, ?, ?, ?)',
    )
    .run(`cfgv-${randomUUID()}`, personaId, JSON.stringify(config), 'initial/default', now);
  return {
    personaId,
    config,
    defaults,
    deviations: [],
    sources,
    feed,
    version: 1,
    updatedAt: now,
  };
}

function cardFor(sqlite: SqliteDb, personaId: string): PersonaCard {
  return loadPersonaCard(sqlite, personaId);
}

export function rowToLoaded(row: Record<string, unknown>): LoadedConfig {
  return {
    personaId: String(row.persona_id),
    config: JSON.parse(String(row.config_json)) as IdentityConfig,
    defaults: JSON.parse(String(row.default_config_json)) as IdentityConfig,
    deviations: JSON.parse(String(row.deviations_json ?? '[]')) as string[],
    sources: JSON.parse(String(row.sources_json ?? '{}')) as Record<string, string>,
    feed: JSON.parse(String(row.feed_json ?? '{}')) as FeedInfo,
    version: Number(row.version ?? 1),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function loadConfig(sqlite: SqliteDb, personaId: string): LoadedConfig {
  const row = sqlite.prepare('SELECT * FROM identity_configs WHERE persona_id = ?').get(personaId) as
    Record<string, unknown> | undefined;
  if (row) return rowToLoaded(row);
  return ensureIdentityConfig(sqlite, personaId, Date.now());
}

export interface PatchResult {
  loaded: LoadedConfig;
  changedPaths: string[];
  version: number;
}

/** 局部更新：按叶子字段计算偏离度，写版本历史，并为每个变更生成一行版本记录 */
export function patchConfig(
  sqlite: SqliteDb,
  personaId: string,
  patch: unknown,
  now: number,
  summary?: string,
): PatchResult {
  const loaded = loadConfig(sqlite, personaId);
  const merged = deepMerge(loaded.config, patch);
  merged.version = loaded.version + 1;
  const changedPaths = diffPaths(loaded.config, merged).filter((p) => p !== 'version');
  const deviations = new Set(loaded.deviations);
  const defaultLeaves = flattenLeaves(loaded.defaults);
  const newLeaves = flattenLeaves(merged);
  for (const path of changedPaths) {
    if (JSON.stringify(newLeaves[path]) === JSON.stringify(defaultLeaves[path])) deviations.delete(path);
    else deviations.add(path);
  }
  const devList = [...deviations].sort();
  sqlite
    .prepare(
      `UPDATE identity_configs SET config_json = ?, deviations_json = ?, version = ?, updated_at = ? WHERE persona_id = ?`,
    )
    .run(JSON.stringify(merged), JSON.stringify(devList), merged.version, now, personaId);
  sqlite
    .prepare(
      'INSERT INTO config_versions (id, persona_id, version, config_json, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      `cfgv-${randomUUID()}`,
      personaId,
      merged.version,
      JSON.stringify(merged),
      summary ?? `修改 ${changedPaths.slice(0, 6).join(', ')}${changedPaths.length > 6 ? ' …' : ''}`,
      now,
    );
  return {
    loaded: {
      ...loaded,
      config: merged,
      deviations: devList,
      version: merged.version,
      updatedAt: now,
    },
    changedPaths,
    version: merged.version,
  };
}

export function resetConfig(sqlite: SqliteDb, personaId: string, now: number): LoadedConfig {
  const loaded = loadConfig(sqlite, personaId);
  const config = clone(loaded.defaults);
  config.version = loaded.version + 1;
  sqlite
    .prepare(
      `UPDATE identity_configs SET config_json = ?, deviations_json = '[]', version = ?, updated_at = ? WHERE persona_id = ?`,
    )
    .run(JSON.stringify(config), config.version, now, personaId);
  sqlite
    .prepare(
      'INSERT INTO config_versions (id, persona_id, version, config_json, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(
      `cfgv-${randomUUID()}`,
      personaId,
      config.version,
      JSON.stringify(config),
      '让她自己长回去（恢复默认）',
      now,
    );
  return { ...loaded, config, deviations: [], version: config.version, updatedAt: now };
}

export function listConfigVersions(sqlite: SqliteDb, personaId: string): Record<string, unknown>[] {
  const rows = sqlite
    .prepare(
      'SELECT id, version, config_json, summary, created_at FROM config_versions WHERE persona_id = ? ORDER BY version DESC',
    )
    .all(personaId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id,
    version: Number(r.version),
    summary: String(r.summary),
    createdAt: Number(r.created_at),
  }));
}

export function getConfigVersion(
  sqlite: SqliteDb,
  personaId: string,
  version: number,
): { config: IdentityConfig; summary: string; createdAt: number } | null {
  const row = sqlite
    .prepare(
      'SELECT config_json, summary, created_at FROM config_versions WHERE persona_id = ? AND version = ?',
    )
    .get(personaId, version) as Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    config: JSON.parse(String(row.config_json)) as IdentityConfig,
    summary: String(row.summary),
    createdAt: Number(row.created_at),
  };
}

/** 回滚到某个配置版本（生成新版本，不改历史） */
export function rollbackConfig(
  sqlite: SqliteDb,
  personaId: string,
  version: number,
  now: number,
): PatchResult | null {
  const target = getConfigVersion(sqlite, personaId, version);
  if (!target) return null;
  const loaded = loadConfig(sqlite, personaId);
  const config = deepMerge(loaded.config, target.config);
  return patchConfig(sqlite, personaId, config, now, `回滚到 v${version}`);
}

/** 默认字段来源（缺失时补齐） */
export function ensureSources(sqlite: SqliteDb, personaId: string): Record<string, string> {
  const loaded = loadConfig(sqlite, personaId);
  if (Object.keys(loaded.sources).length > 0) return loaded.sources;
  const sources = buildSources(loaded.config, loaded.feed);
  sqlite
    .prepare('UPDATE identity_configs SET sources_json = ? WHERE persona_id = ?')
    .run(JSON.stringify(sources), personaId);
  return sources;
}

export function maskParamsForConfig(cfg: IdentityConfig, face: 'public' | 'private') {
  return cfg.relation.masks[face];
}

export function upgradeSpeedMultiplier(speed: IdentityConfig['relation']['upgradeSpeed']): number {
  if (speed === 'slow') return 0.7;
  if (speed === 'fast') return 1.35;
  return 1;
}

export function defaultStageAddress(stage: Stage): string {
  return stage >= 3 ? '晚晚' : '你';
}

export type { IdentityConfig };
