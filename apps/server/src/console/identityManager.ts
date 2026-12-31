import { randomUUID } from 'node:crypto';
import type { IdentityConfig, PersonaCard, Stage } from '@almost-real/shared';
import { STAGE_XP_THRESHOLDS, UPGRADE_GATES } from '@almost-real/shared';
import { config as envConfig } from '../config';
import type { DbHandle, SqliteDb } from '../db/client';
import { seedPersonaCard, seedRegionPack, relationLabelForStage } from '../persona/card';
import { seedDatabase } from '../db/seed';
import { Runtime } from '../engine/runtime';
import { LlmClient, OpenAiCompatBackend } from '../llm/client';
import { createMockBackend } from '../llm/mock';
import {
  deepMerge,
  defaultIdentityConfig,
  ensureIdentityConfig,
  loadConfig,
  patchConfig,
  resetConfig,
  buildSources,
  type FeedInfo,
  type LoadedConfig,
  type PatchResult,
} from './config';
import { ensureLocalBinding, getBinding } from './platform';
import { getPersonaSecret } from './v4Store';
import type { Adapter } from '../adapters/types';
import { dayKey } from '../time';

const HARD_DEFAULT = [
  'AI',
  '人工智能',
  '大模型',
  '语言模型',
  '机器人',
  '数字人',
  '虚拟角色',
  '程序',
  '算法',
  '训练',
  '模型',
];
const SOFT_DEFAULT = ['前任', '体重', '家里的事'];
const TABOO_DEFAULT = ['随便你', '你别闹', '你胖了'];

export interface IdentitySummary {
  id: string;
  name: string;
  nickname: string;
  onboardingCompleted: boolean;
  active: boolean;
  stage: number;
  stageName: string;
  avatarUrl: string | null;
  provider: string;
  model: string;
  createdAt: number;
}

export interface CreateIdentityOptions {
  name: string;
  id?: string;
  cardOverride?: PersonaCard;
  configPatch?: unknown;
  feed?: FeedInfo;
  onboardingCompleted?: boolean;
  skippedFeed?: boolean;
  styleBank?: {
    stage: string;
    emotion: string;
    scene: string;
    text: string;
    length: number;
    has_emoji: boolean;
  }[];
  activate?: boolean;
  now?: number;
  cloneFrom?: string;
}

function genericCard(id: string, name: string): PersonaCard {
  const base = seedPersonaCard();
  return {
    ...base,
    id,
    name,
    relation: '刚认识的人',
    summary: `${name}，一个刚搬进聊天窗口的人；慢热，嘴硬心软，有自己的生活。`,
  };
}

function stageGates(stage: number): string[] {
  const gates: string[] = [];
  for (let s = 1; s <= stage; s++) gates.push(...(UPGRADE_GATES[s] ?? []));
  return gates;
}

export class IdentityManager {
  readonly db: DbHandle;
  readonly sqlite: SqliteDb;
  private runtimes = new Map<string, Runtime>();
  adapterFactory?: (personaId: string) => Adapter | null;

  constructor(db: DbHandle, opts: { adapterFactory?: (personaId: string) => Adapter | null } = {}) {
    this.db = db;
    this.sqlite = db.sqlite;
    this.adapterFactory = opts.adapterFactory;
    this.ensureSeedIdentity();
  }

  // ---------- seed / identity records ----------

  ensureSeedIdentity(): void {
    const now = Date.now();
    const row = this.sqlite.prepare("SELECT id FROM personas WHERE id = 'linwan'").get();
    if (!row) {
      // 兼容旧库：若没有 personas，至少确保 seed
      seedDatabase(this.db, now);
    }
    this.ensureBaseForPersona('linwan', now);
    if (!this.getActiveId()) this.setActiveId('linwan');
  }

  private ensureBaseForPersona(personaId: string, now: number): LoadedConfig {
    const loaded = ensureIdentityConfig(this.sqlite, personaId, now);
    const existingRelation = this.sqlite
      .prepare('SELECT 1 FROM relations WHERE persona_id = ?')
      .get(personaId);
    if (!existingRelation) {
      this.insertRelation(personaId, loaded.config, now);
    }
    this.seedSensitive(personaId, now);
    ensureLocalBinding(this.sqlite, personaId, now);
    return loaded;
  }

  private seedSensitive(personaId: string, now: number): void {
    const ins = this.sqlite.prepare(
      'INSERT OR IGNORE INTO sensitive_words (id, persona_id, category, word, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    for (const w of HARD_DEFAULT) ins.run(`sw-${randomUUID()}`, personaId, 'hard', w, now);
    for (const w of SOFT_DEFAULT) ins.run(`sw-${randomUUID()}`, personaId, 'soft', w, now);
    for (const w of TABOO_DEFAULT) ins.run(`sw-${randomUUID()}`, personaId, 'taboo', w, now);
  }

  private insertRelation(personaId: string, cfg: IdentityConfig, _now: number): void {
    const stage = Math.min(5, Math.max(0, Math.floor(cfg.relation.initialStage))) as Stage;
    this.sqlite
      .prepare(
        `INSERT OR REPLACE INTO relations
         (persona_id, user_id, stage, xp, trust, security, irritation, gates_json, unresolved_json, last_seen_at, pet_name, cooldown_until)
         VALUES (?, 'me', ?, ?, 0.2, 0.5, 0, ?, ?, NULL, ?, NULL)`,
      )
      .run(
        personaId,
        stage,
        STAGE_XP_THRESHOLDS[stage] ?? 0,
        JSON.stringify(stageGates(stage)),
        JSON.stringify(cfg.relation.unresolved ?? []),
        stage >= 3 ? cfg.image.nickname : null,
      );
  }

  getActiveId(): string | null {
    const row = this.sqlite
      .prepare("SELECT value FROM app_settings WHERE key = 'active_persona_id'")
      .get() as { value: string } | undefined;
    if (row?.value) {
      const exists = this.sqlite.prepare('SELECT 1 FROM personas WHERE id = ?').get(row.value);
      if (exists) return row.value;
    }
    const first = this.sqlite.prepare('SELECT id FROM personas ORDER BY created_at ASC LIMIT 1').get() as
      { id: string } | undefined;
    return first?.id ?? null;
  }

  setActiveId(personaId: string): void {
    if (!this.sqlite.prepare('SELECT 1 FROM personas WHERE id = ?').get(personaId))
      throw new Error('persona_not_found');
    this.sqlite
      .prepare(
        "INSERT INTO app_settings (key, value) VALUES ('active_persona_id', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(personaId);
  }

  listIdentities(): IdentitySummary[] {
    const active = this.getActiveId();
    const rows = this.sqlite
      .prepare(
        `SELECT p.id, p.name, p.created_at,
                COALESCE(c.config_json, '{}') AS config_json,
                COALESCE(r.stage, 0) AS stage
         FROM personas p
         LEFT JOIN identity_configs c ON c.persona_id = p.id
         LEFT JOIN relations r ON r.persona_id = p.id AND r.user_id = 'me'
         ORDER BY p.created_at ASC`,
      )
      .all() as Record<string, unknown>[];
    return rows.map((row) => {
      const cfg = JSON.parse(String(row.config_json ?? '{}')) as Partial<IdentityConfig>;
      return {
        id: String(row.id),
        name: String(row.name),
        nickname: cfg.image?.nickname ?? String(row.name),
        onboardingCompleted: cfg.onboarding?.completed === true,
        active: row.id === active,
        stage: Number(row.stage ?? 0),
        stageName: relationLabelForStage(Number(row.stage ?? 0) as Stage),
        avatarUrl: cfg.image?.avatarUrl ?? null,
        provider: cfg.model?.provider ?? 'mock',
        model: cfg.model?.model ?? 'unknown',
        createdAt: Number(row.created_at ?? 0),
      };
    });
  }

  // ---------- create / clone ----------

  createIdentity(opts: CreateIdentityOptions): IdentitySummary {
    const now = opts.now ?? Date.now();
    const name = opts.name.trim();
    if (!name) throw new Error('name_required');
    const id = opts.id ?? `id-${randomUUID().slice(0, 8)}`;
    const card = opts.cardOverride ? { ...opts.cardOverride, id, name } : genericCard(id, name);
    const defaults = defaultIdentityConfig(card);
    let cfg = deepMerge(defaults, opts.configPatch ?? {});
    cfg = deepMerge(cfg, {
      image: { nickname: name, id },
      platform: { primaryPlatform: cfg.platform?.primaryPlatform ?? 'local' },
      onboarding: {
        completed: opts.onboardingCompleted ?? true,
        skippedFeed: opts.skippedFeed ?? false,
        feedSummary: opts.feed?.summary ?? '',
        startedAt: now,
        habitatConnected: true,
      },
    });
    cfg.version = 1;
    // 让 card 与调校保持一致
    card.name = name;
    card.schedule = {
      wake: cfg.life.schedule.wake,
      sleep: cfg.life.schedule.sleep,
      workStart: cfg.life.schedule.workStart,
      workEnd: cfg.life.schedule.workEnd,
      workdays: cfg.life.workdays,
    };
    card.city = cfg.life.city;
    card.district = cfg.life.district;
    card.job = cfg.life.job;
    const region = { ...seedRegionPack(), city: cfg.life.city };
    this.sqlite
      .prepare(
        'INSERT INTO personas (id, name, card_json, region_json, lexicon_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, name, JSON.stringify(card), JSON.stringify(region), JSON.stringify(region.lexicon), now);
    this.sqlite
      .prepare(
        `INSERT OR REPLACE INTO persona_masks (persona_id, mask_type, params_json) VALUES (?, 'public', ?), (?, 'private', ?)`,
      )
      .run(id, JSON.stringify(cfg.relation.masks.public), id, JSON.stringify(cfg.relation.masks.private));
    this.sqlite
      .prepare(
        `INSERT OR REPLACE INTO memory_cards (id, persona_id, kind, content, importance, half_life_days, last_used_at)
         VALUES (?, ?, 'user', ?, 0.9, 3650, NULL), (?, ?, 'relation', ?, 0.8, 3650, NULL)`,
      )
      .run(
        `card-${id}-user`,
        id,
        JSON.stringify({ name: '他', city: null, profile: ['工作忙', '说话直接'] }),
        `card-${id}-relation`,
        id,
        JSON.stringify({ note: '刚认识，还在互相试探' }),
      );
    for (const name2 of card.interests.deep) {
      this.sqlite
        .prepare(
          `INSERT OR IGNORE INTO interest_graph (id, persona_id, node, depth, weight, source, last_touched)
           VALUES (?, ?, ?, 3, 0.8, 'persona', ?)`,
        )
        .run(`interest-${id}-${name2}`, id, name2, now);
    }
    for (const name2 of card.interests.shallow) {
      this.sqlite
        .prepare(
          `INSERT OR IGNORE INTO interest_graph (id, persona_id, node, depth, weight, source, last_touched)
           VALUES (?, ?, ?, 2, 0.4, 'persona', ?)`,
        )
        .run(`interest-${id}-${name2}`, id, name2, now);
    }
    for (const op of card.opinions) {
      this.sqlite
        .prepare(
          `INSERT OR IGNORE INTO opinions (id, persona_id, topic, stance, confidence, evidence_json, updated_at)
           VALUES (?, ?, ?, ?, 0.7, '[]', ?)`,
        )
        .run(`opinion-${id}-${op.topic}`, id, op.topic, op.stance, now);
    }
    this.insertRelation(id, cfg, now);
    this.sqlite
      .prepare(
        `INSERT INTO identity_configs
         (persona_id, config_json, default_config_json, deviations_json, sources_json, feed_json, version, updated_at)
         VALUES (?, ?, ?, '[]', ?, ?, 1, ?)`,
      )
      .run(
        id,
        JSON.stringify(cfg),
        JSON.stringify(cfg),
        JSON.stringify(buildSources(cfg, opts.feed ?? {})),
        JSON.stringify(opts.feed ?? {}),
        now,
      );
    this.sqlite
      .prepare(
        'INSERT INTO config_versions (id, persona_id, version, config_json, summary, created_at) VALUES (?, ?, 1, ?, ?, ?)',
      )
      .run(`cfgv-${randomUUID()}`, id, JSON.stringify(cfg), 'initial/default', now);
    this.seedSensitive(id, now);
    ensureLocalBinding(this.sqlite, id, now);
    if (opts.styleBank?.length) {
      const ins = this.sqlite.prepare(
        `INSERT INTO style_bank (id, persona_id, stage, emotion, scene, text, length, has_emoji)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const b of opts.styleBank) {
        ins.run(
          `stylebank-${randomUUID()}`,
          id,
          b.stage,
          b.emotion,
          b.scene,
          b.text,
          b.length,
          b.has_emoji ? 1 : 0,
        );
      }
    }
    if (opts.cloneFrom) this.copyConfigAssets(opts.cloneFrom, id, now);
    if (opts.activate) this.setActiveId(id);
    this.runtimes.delete(id);
    return this.listIdentities().find((i) => i.id === id)!;
  }

  private copyConfigAssets(sourceId: string, newId: string, now: number): void {
    const bank = this.sqlite
      .prepare('SELECT stage, emotion, scene, text, length, has_emoji FROM style_bank WHERE persona_id = ?')
      .all(sourceId) as Record<string, unknown>[];
    const insBank = this.sqlite.prepare(
      `INSERT INTO style_bank (id, persona_id, stage, emotion, scene, text, length, has_emoji) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const b of bank) {
      insBank.run(
        `stylebank-${randomUUID()}`,
        newId,
        b.stage,
        b.emotion,
        b.scene,
        b.text,
        b.length,
        b.has_emoji,
      );
    }
    const prompts = this.sqlite
      .prepare('SELECT kind, content, active FROM prompt_versions WHERE persona_id = ?')
      .all(sourceId) as Record<string, unknown>[];
    const insPrompt = this.sqlite.prepare(
      'INSERT INTO prompt_versions (id, persona_id, kind, content, active, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const p of prompts) insPrompt.run(`pv-${randomUUID()}`, newId, p.kind, p.content, p.active, now);
    const assoc = this.sqlite
      .prepare(
        `SELECT 'interest' AS t, node AS k, depth, weight, source, last_touched FROM interest_graph WHERE persona_id = ?
         UNION ALL SELECT 'opinion', topic, 0, confidence, stance, updated_at FROM opinions WHERE persona_id = ?`,
      )
      .all(sourceId, sourceId) as Record<string, unknown>[];
    for (const row of assoc) {
      if (row.t === 'interest') {
        this.sqlite
          .prepare(
            `INSERT OR IGNORE INTO interest_graph (id, persona_id, node, depth, weight, source, last_touched)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            `interest-${newId}-${row.k}`,
            newId,
            row.k,
            row.depth,
            row.weight,
            row.source,
            row.last_touched,
          );
      } else {
        this.sqlite
          .prepare(
            `INSERT OR IGNORE INTO opinions (id, persona_id, topic, stance, confidence, evidence_json, updated_at)
             VALUES (?, ?, ?, ?, ?, '[]', ?)`,
          )
          .run(`opinion-${newId}-${row.k}`, newId, row.k, row.s, row.weight, row.last_touched);
      }
    }
    const sensitive = this.sqlite
      .prepare('SELECT category, word FROM sensitive_words WHERE persona_id = ?')
      .all(sourceId) as { category: string; word: string }[];
    const insSensitive = this.sqlite.prepare(
      'INSERT OR IGNORE INTO sensitive_words (id, persona_id, category, word, created_at) VALUES (?, ?, ?, ?, ?)',
    );
    for (const s of sensitive) insSensitive.run(`sw-${randomUUID()}`, newId, s.category, s.word, now);
    void stageGates;
  }

  cloneIdentity(sourceId: string, newName: string): IdentitySummary {
    const loaded = loadConfig(this.sqlite, sourceId);
    const sourceCard = JSON.parse(
      (
        this.sqlite.prepare('SELECT card_json FROM personas WHERE id = ?').get(sourceId) as {
          card_json: string;
        }
      ).card_json,
    ) as PersonaCard;
    const now = Date.now();
    const newId = `id-${randomUUID().slice(0, 8)}`;
    return this.createIdentity({
      id: newId,
      name: newName,
      cardOverride: sourceCard,
      configPatch: loaded.config,
      onboardingCompleted: true,
      now,
      cloneFrom: sourceId,
    });
  }

  // ---------- config update ----------

  getLoadedConfig(personaId: string): LoadedConfig {
    this.ensureIdentityConfigRow(personaId);
    return loadConfig(this.sqlite, personaId);
  }

  private ensureIdentityConfigRow(personaId: string): void {
    if (!this.sqlite.prepare('SELECT 1 FROM personas WHERE id = ?').get(personaId))
      throw new Error('persona_not_found');
    this.ensureBaseForPersona(personaId, Date.now());
  }

  updateConfig(personaId: string, patch: unknown, now = Date.now(), summary?: string): PatchResult {
    this.ensureIdentityConfigRow(personaId);
    const previous = loadConfig(this.sqlite, personaId).config;
    const result = patchConfig(this.sqlite, personaId, patch, now, summary);
    this.applyConfigSideEffects(personaId, result.loaded.config, previous, now);
    this.runtimes.delete(personaId);
    return result;
  }

  resetConfig(personaId: string, now = Date.now()): LoadedConfig {
    this.ensureIdentityConfigRow(personaId);
    const previous = loadConfig(this.sqlite, personaId).config;
    const loaded = resetConfig(this.sqlite, personaId, now);
    this.applyConfigSideEffects(personaId, loaded.config, previous, now);
    this.runtimes.delete(personaId);
    return loaded;
  }

  private applyConfigSideEffects(
    personaId: string,
    cfg: IdentityConfig,
    previous: IdentityConfig,
    now: number,
  ): void {
    const card = JSON.parse(
      (
        this.sqlite.prepare('SELECT card_json FROM personas WHERE id = ?').get(personaId) as {
          card_json: string;
        }
      ).card_json,
    ) as PersonaCard;
    const nameChanged = card.name !== cfg.image.nickname;
    card.name = cfg.image.nickname;
    card.city = cfg.life.city;
    card.district = cfg.life.district;
    card.job = cfg.life.job;
    card.schedule = {
      wake: cfg.life.schedule.wake,
      sleep: cfg.life.schedule.sleep,
      workStart: cfg.life.schedule.workStart,
      workEnd: cfg.life.schedule.workEnd,
      workdays: cfg.life.workdays,
    };
    card.values = cfg.personality.values;
    card.taboos = cfg.personality.taboos;
    card.catchphrases = cfg.personality.catchphrases;
    card.interests = {
      deep: cfg.interests.deep.map((d) => d.name),
      shallow: cfg.interests.shallow,
    };
    this.sqlite
      .prepare('UPDATE personas SET name = ?, card_json = ? WHERE id = ?')
      .run(cfg.image.nickname, JSON.stringify(card), personaId);
    this.sqlite
      .prepare("UPDATE persona_masks SET params_json = ? WHERE persona_id = ? AND mask_type = 'public'")
      .run(JSON.stringify(cfg.relation.masks.public), personaId);
    this.sqlite
      .prepare("UPDATE persona_masks SET params_json = ? WHERE persona_id = ? AND mask_type = 'private'")
      .run(JSON.stringify(cfg.relation.masks.private), personaId);
    const scheduleChanged =
      JSON.stringify(previous.life.schedule) !== JSON.stringify(cfg.life.schedule) ||
      JSON.stringify(previous.life.workdays) !== JSON.stringify(cfg.life.workdays) ||
      JSON.stringify(previous.life.phoneCheck) !== JSON.stringify(cfg.life.phoneCheck);
    if (scheduleChanged) {
      const today = dayKey(now);
      this.sqlite.prepare('DELETE FROM schedules WHERE persona_id = ? AND date >= ?').run(personaId, today);
      this.sqlite
        .prepare('DELETE FROM phone_checks WHERE persona_id = ? AND date >= ?')
        .run(personaId, today);
    }
    for (const d of cfg.interests.deep) {
      const existing = this.sqlite
        .prepare('SELECT id FROM interest_graph WHERE persona_id = ? AND node = ?')
        .get(personaId, d.name) as { id: string } | undefined;
      if (existing) {
        this.sqlite
          .prepare('UPDATE interest_graph SET depth = 3, weight = ?, last_touched = ? WHERE id = ?')
          .run(d.weight, now, existing.id);
      } else {
        this.sqlite
          .prepare(
            `INSERT INTO interest_graph (id, persona_id, node, depth, weight, source, last_touched)
             VALUES (?, ?, ?, 3, ?, 'console', ?)`,
          )
          .run(`interest-${personaId}-${d.name}`, personaId, d.name, d.weight, now);
      }
    }
    for (const name of cfg.interests.shallow) {
      const existing = this.sqlite
        .prepare('SELECT id FROM interest_graph WHERE persona_id = ? AND node = ?')
        .get(personaId, name) as { id: string } | undefined;
      if (!existing) {
        this.sqlite
          .prepare(
            `INSERT INTO interest_graph (id, persona_id, node, depth, weight, source, last_touched)
             VALUES (?, ?, ?, 2, 0.4, 'console', ?)`,
          )
          .run(`interest-${personaId}-${name}`, personaId, name, now);
      }
    }
    if (nameChanged) {
      this.sqlite
        .prepare('UPDATE relations SET pet_name = ? WHERE persona_id = ? AND stage >= 3')
        .run(cfg.image.nickname, personaId);
    }
  }

  // ---------- runtime ----------

  runtimeFor(personaId?: string): Runtime {
    const id = personaId ?? this.getActiveId();
    if (!id) throw new Error('no_identity');
    const cached = this.runtimes.get(id);
    if (cached) return cached;
    this.ensureIdentityConfigRow(id);
    const { config: cfg } = loadConfig(this.sqlite, id);
    const v4Enabled = cfg.v4?.enabled === true;
    const frontKey = v4Enabled
      ? getPersonaSecret(this.sqlite, id, 'frontstage') ||
        process.env.LLM_API_KEY ||
        process.env.LLM_FRONTSTAGE_API_KEY ||
        ''
      : (process.env[cfg.model.apiKeyEnv] ?? '');
    const backend =
      cfg.model.provider === 'mock'
        ? createMockBackend({ model: cfg.model.model || 'mock' })
        : new OpenAiCompatBackend({
            baseUrl: cfg.model.baseUrl,
            apiKey: frontKey,
            model: cfg.model.model,
            timeoutMs: cfg.model.timeoutMs,
            thinkingOffJson: cfg.model.thinkingOff ? '{"thinking":{"type":"disabled"}}' : '',
            inputPricePerM: envConfig.llm.inputPricePerM,
            outputPricePerM: envConfig.llm.outputPricePerM,
          });
    const llm = new LlmClient(this.sqlite, {
      backend,
      retries: cfg.model.retries,
      personaId: id,
      dailyCostCapCny: cfg.model.dailyCostCapCny,
    });
    let backstageLlm: LlmClient | null = null;
    const bs = cfg.v4?.models?.backstage;
    if (bs) {
      const backKey =
        getPersonaSecret(this.sqlite, id, 'backstage') ||
        process.env.LLM_BACKSTAGE_API_KEY ||
        process.env[bs.apiKeyEnv] ||
        process.env.LLM_API_KEY ||
        '';
      const bsBackend =
        bs.provider === 'mock'
          ? createMockBackend({ model: bs.model || 'mock-backstage' })
          : new OpenAiCompatBackend({
              baseUrl: bs.baseUrl,
              apiKey: backKey,
              model: bs.model,
              timeoutMs: bs.timeoutMs,
              thinkingOffJson: bs.thinkingOff ? '{"thinking":{"type":"disabled"}}' : '',
              inputPricePerM: envConfig.llm.inputPricePerM,
              outputPricePerM: envConfig.llm.outputPricePerM,
            });
      backstageLlm = new LlmClient(this.sqlite, {
        backend: bsBackend,
        retries: bs.retries,
        personaId: id,
        dailyCostCapCny: cfg.model.dailyCostCapCny,
      });
    }
    const runtime = new Runtime({
      db: this.db,
      llm,
      backstageLlm,
      personaId: id,
      modelReview: cfg.model.provider !== 'mock' && process.env.MODEL_REVIEW !== 'false',
      adapter: this.adapterFactory?.(id) ?? null,
    });
    this.runtimes.set(id, runtime);
    return runtime;
  }

  refreshRuntime(personaId?: string): void {
    if (personaId) this.runtimes.delete(personaId);
    else this.runtimes.clear();
  }

  // ---------- onboarding ----------

  completeOnboarding(
    personaId: string,
    opts: {
      name: string;
      model?: Partial<IdentityConfig['model']>;
      createNew?: boolean;
      skipFeed?: boolean;
      feed?: FeedInfo;
      habitatPlatform?: string;
      apiKey?: string;
      now?: number;
    },
  ): IdentitySummary {
    const now = opts.now ?? Date.now();
    let id = personaId;
    if (opts.createNew) {
      const created = this.createIdentity({
        name: opts.name,
        configPatch: { model: opts.model ?? {} },
        onboardingCompleted: true,
        skippedFeed: opts.skipFeed ?? true,
        now,
        activate: true,
      });
      id = created.id;
    }
    const loaded = this.getLoadedConfig(id);
    if (loaded.config.onboarding.completed && !opts.createNew) {
      // 已完成过则按新身份处理
      return this.createIdentity({
        name: opts.name,
        configPatch: { model: opts.model ?? {} },
        onboardingCompleted: true,
        skippedFeed: opts.skipFeed ?? true,
        now,
        activate: true,
      });
    }
    const platform = opts.habitatPlatform ?? 'local';
    if (platform !== 'local' && platform !== 'pwa') {
      const binding = getBinding(this.sqlite, id, platform);
      if (!binding || binding.status !== 'connected') throw new Error('habitat_not_connected');
    }
    const patch: Record<string, unknown> = {
      image: { nickname: opts.name },
      onboarding: {
        completed: true,
        skippedFeed: opts.skipFeed ?? !opts.feed,
        feedSummary: opts.feed?.summary ?? '',
        startedAt: loaded.config.onboarding.startedAt ?? now,
        habitatConnected: platform === 'local' || platform === 'pwa' ? true : true,
      },
      platform: { primaryPlatform: platform },
      model: opts.model ?? {},
    };
    const merged = deepMerge(loaded.config, patch);
    merged.version = loaded.version + 1;
    if (opts.apiKey) {
      const envName = merged.model.apiKeyEnv || 'LLM_API_KEY';
      process.env[envName] = opts.apiKey;
    }
    this.sqlite
      .prepare(
        `UPDATE identity_configs SET config_json = ?, default_config_json = ?, deviations_json = '[]',
         sources_json = ?, feed_json = ?, version = ?, updated_at = ? WHERE persona_id = ?`,
      )
      .run(
        JSON.stringify(merged),
        JSON.stringify(merged),
        JSON.stringify(buildSources(merged, opts.feed ?? loaded.feed)),
        JSON.stringify(opts.feed ?? loaded.feed),
        merged.version,
        now,
        id,
      );
    this.sqlite
      .prepare(
        'INSERT INTO config_versions (id, persona_id, version, config_json, summary, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(`cfgv-${randomUUID()}`, id, merged.version, JSON.stringify(merged), 'onboarding complete', now);
    this.applyConfigSideEffects(id, merged, loaded.config, now);
    this.runtimes.delete(id);
    this.setActiveId(id);
    return this.listIdentities().find((i) => i.id === id)!;
  }
}

export function loadPersonaConfig(sqlite: SqliteDb, personaId: string): IdentityConfig {
  return loadConfig(sqlite, personaId).config;
}
