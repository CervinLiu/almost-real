import { randomUUID } from 'node:crypto';
import {
  STAGE_XP_THRESHOLDS,
  XP_RULES,
  type AntiDesignKind,
  type Decision,
  type Mood,
  type PersonaCard,
  type RegionPack,
  type Relation,
  type ReviewResult,
  type ScheduleBlock,
  type Stage,
  type XpEventName,
  type IdentityConfig,
  V4_STAGE_CURVE,
  v4ConfigOf,
  type V4Config,
} from '@almost-real/shared';
import type { DbHandle, SqliteDb } from '../db/client';
import { CYCLE_ANCHOR, loadPersonaCard, loadRegionPack, loadRelation } from '../db/seed';
import type { LlmClient } from '../llm/client';
import { estimateTokens, extractJson } from '../llm/json';
import {
  buildConstitution,
  buildDecideSystem,
  buildDecideUser,
  buildExpressSystem,
  buildExpressUser,
  buildReviewPrompt,
  type BasePromptInput,
  type DecidePromptInput,
  type ExpressPromptInput,
} from '../llm/prompts';
import {
  loadConfig,
  maskParamsForConfig,
  upgradeSpeedMultiplier,
  type LoadedConfig,
} from '../console/config';
import { activeCapabilities, guardOutgoing, recordPlatformEvent, recordSend } from '../console/platform';
import { runGoalEngine } from '../console/goals';
import { raiseDueDemands } from '../console/demands';
import {
  incubationBlocked,
  knowledgeForPrompt,
  moodCauseStats,
  secretsForPersona,
  selfModelFor,
} from '../console/v4Service';
import { perceive, dictionaryFor } from './perceive';
import { makeDecision, fallbackDecision, fallbackIntent } from './decide';
import { generateExpression } from './express';
import { rollAntiDesign } from './antiDesign';
import { planBubbleOffsets } from './bubbles';
import { clampDeliveryTime, humanBaseDelaySeconds, computeDelaySeconds, isSleeping } from './delay';
import { reviewBubbles } from './review';
import { buildV5Context, v5DecisionPrompt, v5ExpressPrompt, type V5Context } from '../v5/context';
import {
  bondSummary,
  clamp01 as clampV5,
  coldStartActive,
  propensityReason,
  redLineRequest,
  type InnerThought,
} from '../v5/model';
import {
  consumeInnerAction,
  lastConsumedInner,
  pendingInitiates,
  runInnerLoop,
  writeEventInner,
} from '../v5/inner';
import { addInnerThought, allClaims, listGoalsV5 } from '../v5/store';
import { baseStyleFewshots, mixStyleExamples } from '../v5/baseStyle';
import { ensureBaseStyle, ensureBond, ensureOwnerContact, getCrisis, recentInner } from '../v5/store';
import { applyBreakupEffects, type ContactChatContext } from '../v5/social';
import { searchBackstage } from '../v5/search';
import { EventBus, type StreamEvent } from './events';
import type { Adapter, OutgoingBubble } from '../adapters/types';
import {
  advanceSleepDebt,
  blockAt,
  computeLifeSnapshot,
  cycleDayAt,
  generateDaySchedule,
  generatePhoneChecks,
  isColdDay,
  phoneChecksFor,
  scheduleFor,
} from '../state/life';
import {
  applyMoodDelta,
  applyRepair,
  clampMood,
  decayMood,
  defaultMood,
  isInCooldown,
  progressSarcasm,
  triggerJealousy,
} from '../state/mood';
import { applyXpEvent, forceStage as forceStagePure, grantGate } from '../state/relation';
import {
  appendMessageStream,
  applyFuzzyForgotten,
  compressOldStream,
  maybeSealOnIncoming,
  retrieveMemory,
  type MemoryBundle,
} from '../state/memory';
import {
  generateDailySeeds,
  learnWord,
  loadInterests,
  loadOpinions,
  markSeedUsed,
  pickProactiveSeed,
  proactiveSlotsForDay,
  runWeeklyMaintenance,
  selectVocabForPrompt,
  type InterestView,
  type OpinionView,
} from '../state/growth';
import { relationLabelForStage } from '../persona/card';
import { isPrivateBlockType, selectFace, type MaskFace } from '../persona/mask';
import { extractEntities } from '../state/retrieval';
import { emotionOf, sentimentScore } from './sentiment';
import { addDays, dateAt, dayKey, endOfDay, minuteOfDay, startOfDay, weekdayOf, weekKey } from '../time';
import { seededRng } from '../rng';

export interface RuntimeOptions {
  db: DbHandle;
  llm: LlmClient;
  personaId?: string;
  userId?: string;
  modelReview?: boolean;
  adapter?: Adapter | null;
  backstageLlm?: LlmClient | null;
}

export interface TickSummary {
  now: number;
  ensured: string[];
  read: number;
  replied: number;
  delivered: number;
  proactive: number;
  sealed: number;
  compressed: number;
  fuzzy: number;
  weekly: boolean;
  goals?: number;
  demandsRaised?: number;
  busy?: boolean;
}

export interface StateMessage {
  id: string;
  role: string;
  bubbles: string[];
  sentAt: number | null;
  deliveredAt: number | null;
  readAt: number | null;
  meta: {
    proactive?: boolean;
    noReply?: boolean;
    mask?: string;
    generatedBy?: string;
    reviewOk?: boolean;
    antiDesign?: string | null;
    readNoReply?: boolean;
    goalMove?: boolean;
  };
}

export interface StateSnapshot {
  serverNow: number;
  persona: {
    id: string;
    name: string;
    age: number;
    city: string;
    district: string;
    job: string;
    relation: string;
  };
  relation: {
    stage: Stage;
    stageName: string;
    xp: number;
    trust: number;
    security: number;
    irritation: number;
    gates: string[];
    unresolved: string[];
    petName: string | null;
    nextStageXp: number | null;
  };
  mood: Mood;
  life: {
    ts: number;
    location: string;
    activity: string;
    energy: number;
    health: string;
    cycleDay: number;
    sleepDebt: number;
    mood: Mood;
  };
  messages: StateMessage[];
  pendingDeliveries: number;
  provider: string;
  version: string;
  platform: string;
  capabilities: {
    dm: boolean;
    group: boolean;
    media: boolean;
    voice: boolean;
    typing: boolean;
    readReceipt: boolean;
    proactive: boolean;
    addContact: boolean;
    moments: boolean;
  };
  deviationCount: number;
  onboardingCompleted: boolean;
  model: { provider: string; model: string; costCapReached: boolean; dailyCostCapCny: number };
}

interface DeliveryPlanEntry {
  text: string;
  at: number;
  index: number;
  total: number;
}

function sanitizeDecisionForStorage(decision: Decision): Decision {
  return { ...decision };
}

function relationEligible(stage: number, trust: number, minStage: number, minTrust: number): boolean {
  return stage >= minStage && trust >= minTrust;
}

/** 由实际拼装结果生成预览 sections，不硬编码（R1） */
function sectionsOf(system: string, user: string): string[] {
  const out: string[] = [];
  for (const m of system.match(/^## .+$/gm) ?? []) out.push(m.replace(/^##\s*/, '').trim());
  for (const m of user.match(/【[^】]{1,80}】/g) ?? []) out.push(m.replace(/^【|】$/g, ''));
  return [...new Set(out)];
}

function userCityFromCard(sqlite: SqliteDb, personaId: string): string | null {
  const row = sqlite
    .prepare("SELECT content FROM memory_cards WHERE persona_id = ? AND kind = 'user' LIMIT 1")
    .get(personaId) as { content: string } | undefined;
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.content) as { city?: string | null };
    return parsed.city ?? null;
  } catch {
    return null;
  }
}

export class Runtime {
  readonly db: DbHandle;
  readonly sqlite: SqliteDb;
  readonly llm: LlmClient;
  readonly personaId: string;
  readonly userId: string;
  readonly bus: EventBus;
  readonly adapter: Adapter | null;
  readonly modelReview: boolean;
  readonly backstageLlm: LlmClient | null;
  private readBusy = false;
  private dispatchBusy = false;
  private tickBusy = false;
  private typed = new Set<string>();
  private repliedInTick = 0;

  constructor(opts: RuntimeOptions) {
    this.db = opts.db;
    this.sqlite = opts.db.sqlite;
    this.llm = opts.llm;
    this.personaId = opts.personaId ?? 'linwan';
    this.userId = opts.userId ?? 'me';
    this.bus = new EventBus();
    this.adapter = opts.adapter ?? null;
    this.modelReview = opts.modelReview ?? false;
    this.backstageLlm = opts.backstageLlm ?? null;
    // v5.1：保证 owner 联系人/Bond/默认语气底座存在；旧身份也同样可回填
    ensureBaseStyle(this.sqlite, Date.now());
    ensureOwnerContact(this.sqlite, this.personaId, Date.now());
    ensureBond(this.sqlite, this.personaId, Date.now(), 'owner');
  }

  card(): PersonaCard {
    const card = loadPersonaCard(this.sqlite, this.personaId);
    const cfg = this.identityConfig();
    return {
      ...card,
      name: cfg.image.nickname || card.name,
      city: cfg.life.city || card.city,
      district: cfg.life.district || card.district,
      job: cfg.life.job || card.job,
      schedule: {
        ...card.schedule,
        wake: cfg.life.schedule.wake,
        sleep: cfg.life.schedule.sleep,
        workStart: cfg.life.schedule.workStart,
        workEnd: cfg.life.schedule.workEnd,
        workdays: cfg.life.workdays,
      },
    };
  }

  region(): RegionPack {
    return loadRegionPack(this.sqlite, this.personaId);
  }

  relation(): Relation {
    return loadRelation(this.sqlite, this.personaId, this.userId);
  }

  loadedConfig(): LoadedConfig {
    return loadConfig(this.sqlite, this.personaId);
  }

  identityConfig(): IdentityConfig {
    return this.loadedConfig().config;
  }

  sensitiveWords(): { hard: string[]; soft: string[]; taboo: string[] } {
    const rows = this.sqlite
      .prepare('SELECT category, word FROM sensitive_words WHERE persona_id = ?')
      .all(this.personaId) as { category: string; word: string }[];
    return {
      hard: rows.filter((r) => r.category === 'hard').map((r) => r.word),
      soft: rows.filter((r) => r.category === 'soft').map((r) => r.word),
      taboo: rows.filter((r) => r.category === 'taboo').map((r) => r.word),
    };
  }

  capabilityInfo() {
    return activeCapabilities(this.sqlite, this.personaId, this.identityConfig());
  }

  v4Config(): V4Config {
    return v4ConfigOf(this.identityConfig());
  }

  v4CurveActive(): boolean {
    const v4 = this.v4Config();
    return v4.enabled === true && v4.responseCurve === true;
  }

  private blockedSecretKeywords(stage: number, trust: number): string[] {
    return secretsForPersona(this.sqlite, this.personaId)
      .filter((s) => !(stage >= Number(s.minStage) && trust >= Number(s.minTrust)))
      .flatMap((s) => s.keywords as string[]);
  }

  private consumeForceNoReply(): boolean {
    const key = `force_no_reply:${this.personaId}`;
    const row = this.sqlite.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
      { value: string } | undefined;
    if (!row) return false;
    this.sqlite.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
    return row.value === '1';
  }

  private logIntervention(kind: string, detail: Record<string, unknown>): void {
    this.sqlite
      .prepare(
        'INSERT INTO mind_interventions (id, persona_id, kind, detail_json, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(`mi-${randomUUID()}`, this.personaId, kind, JSON.stringify(detail), Date.now());
  }

  private ensureMoodCause(now: number): void {
    if (!this.v4Config().enabled) return;
    const date = dayKey(now);
    const exists = this.sqlite
      .prepare('SELECT 1 FROM mood_causes WHERE persona_id = ? AND date = ?')
      .get(this.personaId, date);
    if (exists) return;
    const dayIndex = Math.floor(now / 86400000);
    const cycle = ['work', 'sleep', 'friends', 'weather', 'user', 'period', 'work', 'weather'];
    const cause = cycle[((dayIndex % cycle.length) + cycle.length) % cycle.length]!;
    const detailMap: Record<string, { text: string; delta: number }> = {
      work: { text: '公司临时的稿子压得有点烦', delta: -0.04 },
      sleep: { text: '昨晚没睡好，白天一直发困', delta: -0.05 },
      friends: { text: '朋友约了顿饭，心情松了一点', delta: 0.04 },
      weather: { text: '天气忽冷忽热，人有点蔫', delta: -0.03 },
      user: { text: '和他有关的一点小事', delta: 0.02 },
      period: { text: '生理期前，情绪有点低', delta: -0.05 },
    };
    const d = detailMap[cause]!;
    this.sqlite
      .prepare(
        'INSERT OR IGNORE INTO mood_causes (id, persona_id, date, cause, detail, valence_delta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(`mc-${randomUUID()}`, this.personaId, date, cause, d.text, d.delta, now);
    if (cause !== 'user') {
      const mood = this.getMood();
      this.saveMood(clampMood({ ...mood, valence: mood.valence + d.delta }), now);
    }
  }

  private async maybeUpdateSelfModel(now: number, force = false): Promise<void> {
    if (!this.v4Config().enabled) return;
    const week = weekKey(now);
    if (!force) {
      const has = this.sqlite
        .prepare('SELECT 1 FROM self_models WHERE persona_id = ? AND week = ?')
        .get(this.personaId, week);
      if (has) return;
    }
    const relation = this.relation();
    const cfg = this.identityConfig();
    const v4 = v4ConfigOf(cfg);
    const events = this.sqlite
      .prepare('SELECT cause, detail FROM mood_causes WHERE persona_id = ? ORDER BY date DESC LIMIT 7')
      .all(this.personaId) as { cause: string; detail: string }[];
    const lastWeekMessages = this.sqlite
      .prepare(
        'SELECT bubbles_json FROM messages WHERE persona_id = ? AND sent_at >= ? ORDER BY sent_at DESC LIMIT 30',
      )
      .all(this.personaId, now - 7 * 86400000) as { bubbles_json: string }[];
    const own = loadInterests(this.sqlite, this.personaId)
      .slice(0, 4)
      .map((i) => i.node);
    const fallbackDetail = {
      who: `${cfg.image.nickname}，${v4.basic.age} 岁，${v4.complexity === 'simple' ? '不太会藏情绪' : '很多话不会直接说'}。`,
      what:
        events
          .filter((e) => e.cause !== 'user')
          .map((e) => e.detail)
          .slice(0, 2)
          .join('；') || '这周照常过日子，工作和朋友占了大半。',
      want: own.length ? `想把${own.join('、')}这些事继续做下去` : '想有一点自己的时间',
      refuse: v4.agency.refusalRights.join('、') || '不想回答的过去',
      worry: relation.stage < 2 ? '怕太快把关系说死' : '怕自己太依赖他',
    };
    let detail: Record<string, string> = fallbackDetail;
    let sourceModel = 'rule';
    if (this.backstageLlm) {
      try {
        const res = await this.backstageLlm.chat({
          layer: 'backstage_self_model',
          system:
            '你在幕后整理一个角色的自我模型。只输出 JSON：{"who":"","what":"","want":"","refuse":"","worry":""}。不要写“我是AI”或“我是人”；不要编造没发生的事；每条不超过 40 字。',
          user: JSON.stringify({
            name: cfg.image.nickname,
            complexity: v4.complexity,
            recentMood: events,
            recentOwnInterests: own,
            recentMessageCount: lastWeekMessages.length,
            current: fallbackDetail,
          }),
          temperature: 0.3,
          maxTokens: 300,
          json: true,
        });
        const parsed = extractJson(res.text) as Record<string, unknown> | null;
        if (parsed && typeof parsed === 'object') {
          detail = {
            who: String(parsed.who ?? fallbackDetail.who).slice(0, 40),
            what: String(parsed.what ?? fallbackDetail.what).slice(0, 40),
            want: String(parsed.want ?? fallbackDetail.want).slice(0, 40),
            refuse: String(parsed.refuse ?? fallbackDetail.refuse).slice(0, 40),
            worry: String(parsed.worry ?? fallbackDetail.worry).slice(0, 40),
          };
          sourceModel = this.backstageLlm.model;
        }
      } catch {
        sourceModel = 'rule';
      }
    }
    const summary =
      `${detail.who} 这周：${detail.what}；想要：${detail.want}；拒绝：${detail.refuse}；担心：${detail.worry}`.slice(
        0,
        150,
      );
    this.sqlite
      .prepare(
        `INSERT INTO self_models (id, persona_id, week, summary, detail_json, source_model, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(persona_id, week) DO UPDATE SET summary = excluded.summary, detail_json = excluded.detail_json,
         source_model = excluded.source_model, created_at = excluded.created_at`,
      )
      .run(`sm-${randomUUID()}`, this.personaId, week, summary, JSON.stringify(detail), sourceModel, now);
  }

  private async maybeStageFollowUp(now: number): Promise<boolean> {
    if (!this.v4CurveActive()) return false;
    if (getCrisis(this.sqlite, this.personaId).phase === 'breakup') return false;
    const relation = this.relation();
    if (relation.stage < 4) return false;
    const last = this.sqlite
      .prepare(
        'SELECT id, role, bubbles_json, sent_at, meta_json FROM messages WHERE persona_id = ? AND sent_at IS NOT NULL ORDER BY sent_at DESC, rowid DESC LIMIT 1',
      )
      .get(this.personaId) as
      { id: string; role: string; bubbles_json: string; sent_at: number; meta_json: string } | undefined;
    if (!last || last.role !== 'assistant') return false;
    const gap = relation.stage >= 5 ? 4 * 3600 * 1000 : 20 * 60 * 1000;
    if (now - Number(last.sent_at) < gap) return false;
    const meta = JSON.parse(last.meta_json || '{}') as Record<string, unknown>;
    if (meta.followUp || meta.proactive || meta.incubationFirst) return false;
    const pending = this.sqlite
      .prepare(
        "SELECT 1 FROM deliveries d JOIN messages m ON m.id = d.message_id WHERE m.persona_id = ? AND d.status IN ('pending','partial')",
      )
      .get(this.personaId);
    if (pending) return false;
    const recent = this.sqlite
      .prepare(
        "SELECT 1 FROM messages WHERE persona_id = ? AND role = 'assistant' AND bubbles_json LIKE '%你怎么不回我%' AND sent_at > ?",
      )
      .get(this.personaId, now - 24 * 3600 * 1000);
    if (recent) return false;
    return this.sendFollowUpExpression(now, now, 'gap');
  }

  /** 追问也走表达层 + 真实审查，不再在 runtime 里写死文案/伪造 review */
  private async sendFollowUpExpression(
    readAt: number,
    now: number,
    kind: 'gap' | 'no_reply',
  ): Promise<boolean> {
    const card = this.card();
    const region = this.region();
    const relation = this.relation();
    const mood = this.getMood();
    const interests = loadInterests(this.sqlite, this.personaId);
    const text = kind === 'gap' ? '他还没回我' : '刚才没回他';
    const memory = retrieveMemory(
      this.sqlite,
      this.personaId,
      text,
      now,
      dictionaryFor(card, region, interests),
    );
    const base = this.buildBasePrompt({
      card,
      region,
      relation,
      mood,
      now,
      interests,
      memory,
      memoryQuery: text,
    });
    const decision: Decision = {
      saw: true,
      willReply: true,
      delaySeconds: 60,
      moodDelta: { valence: 0, arousal: 0 },
      sarcasmStage: mood.sarcasmStage,
      intent: kind === 'gap' ? '他没回我 过了一阵 想追问一句 不解释' : '刚没回他 现在补问一句 不解释',
      mask: '直接',
      bubbleCount: 1,
      targetLength: 'short',
      forbidden: [],
      mustNotAnswer: false,
      callback: null,
      interestHint: null,
      propensity: 0.6,
      goalServed: 'connection',
      reason: kind === 'gap' ? '他没回我，我想知道他还在不在' : '刚才没回，想补一句',
    };
    const sensitive = this.sensitiveWords();
    const cfg = this.identityConfig();
    const expr = await generateExpression(
      {
        llm: this.llm,
        modelReview: this.modelReview,
        temperature: cfg.model.temperatures.express,
        maxTokens: cfg.model.maxTokens,
      },
      {
        ...base,
        userText: '',
        decision,
        perception: undefined,
        extraHardWords: sensitive.hard,
        softWords: sensitive.soft,
        maskParams: maskParamsForConfig(cfg, base.face),
      },
      { rng: seededRng(this.personaId, kind, String(now), 'follow-up-express') },
    );
    if (!expr.bubbles.length) return false;
    await this.scheduleAssistantMessage({
      bubbles: expr.bubbles,
      decision,
      review: expr.review,
      generatedBy: expr.generatedBy,
      readAt,
      now,
      replyTo: null,
      proactive: false,
      topics: ['follow_up'],
      followUp: true,
      inner: expr.inner,
      promptTokens: expr.promptTokens,
      latencyMs: expr.latencyMs,
    });
    return true;
  }

  /** R5：v4 不走 6 小时硬上限；落在睡眠窗口则顺延到醒来后的第一个 phone_check，不提前到睡前 */
  private v4DeliveryDue(readAt: number, delaySeconds: number): number {
    const raw = Math.round(readAt + Math.max(5, delaySeconds) * 1000);
    if (!isSleeping(raw, this.loadSchedule(dayKey(raw)))) return raw;
    for (let d = 0; d <= 3; d++) {
      const date = addDays(dayKey(raw), d);
      const blocks = this.loadSchedule(date);
      for (const t of this.loadPhoneChecks(date)) {
        if (t > raw && !isSleeping(t, blocks)) return t;
      }
    }
    return raw;
  }

  private async scheduleNoReplyFollowUp(readAt: number, now: number): Promise<void> {
    const recent = this.sqlite
      .prepare(
        "SELECT 1 FROM messages WHERE persona_id = ? AND role = 'assistant' AND bubbles_json LIKE '%你怎么不回我%' AND sent_at > ?",
      )
      .get(this.personaId, now - 24 * 3600 * 1000);
    if (recent) return;
    await this.sendFollowUpExpression(readAt, now, 'no_reply');
  }

  subscribe(fn: (event: StreamEvent) => void): () => void {
    return this.bus.subscribe(fn);
  }

  private publish(event: StreamEvent): void {
    this.bus.publish(event);
  }

  // ---------- 日程 / phone_check / 种子 / 朋友圈 ----------

  loadSchedule(date: string): ScheduleBlock[] {
    const row = this.sqlite
      .prepare('SELECT blocks_json FROM schedules WHERE persona_id = ? AND date = ?')
      .get(this.personaId, date) as { blocks_json: string } | undefined;
    if (row) {
      const existing = JSON.parse(row.blocks_json) as ScheduleBlock[];
      if (
        !existing.some((b) => /朋友|吃饭|聚会/.test(b.label ?? '') || /朋友|吃饭|聚会/.test(b.event ?? ''))
      ) {
        const added = this.socialBlockFor(date);
        if (added) {
          existing.push(added);
          this.sqlite
            .prepare('UPDATE schedules SET blocks_json = ? WHERE persona_id = ? AND date = ?')
            .run(JSON.stringify(existing), this.personaId, date);
          return existing;
        }
      }
      return existing;
    }
    const blocks = scheduleFor(date, this.card());
    const added = this.socialBlockFor(date);
    if (added) blocks.push(added);
    this.sqlite
      .prepare('INSERT OR IGNORE INTO schedules (persona_id, date, blocks_json) VALUES (?, ?, ?)')
      .run(this.personaId, date, JSON.stringify(blocks));
    return blocks;
  }

  /** 44.5：有其他联系人时，日程留出社交时段（用于“她可能在跟朋友吃饭”） */
  private socialBlockFor(date: string): ScheduleBlock | null {
    const row = this.sqlite
      .prepare(
        "SELECT name FROM contacts WHERE persona_id = ? AND id != 'owner' ORDER BY created_at ASC LIMIT 1",
      )
      .get(this.personaId) as { name?: string } | undefined;
    if (!row?.name) return null;
    const rng = seededRng(this.personaId, date, 'social-block');
    const startMin = 18 * 60 + Math.floor(rng() * 60);
    const start = `${String(Math.floor(startMin / 60)).padStart(2, '0')}:${String(startMin % 60).padStart(2, '0')}`;
    const endMin = startMin + 60;
    const end = `${String(Math.floor(endMin / 60)).padStart(2, '0')}:${String(endMin % 60).padStart(2, '0')}`;
    return {
      start,
      end,
      type: 'event',
      label: `跟${row.name}吃饭`,
      location: '外面',
      event: `跟${row.name}吃饭`,
    };
  }

  loadPhoneChecks(date: string): number[] {
    const row = this.sqlite
      .prepare('SELECT times_json FROM phone_checks WHERE persona_id = ? AND date = ?')
      .get(this.personaId, date) as { times_json: string } | undefined;
    if (row) return JSON.parse(row.times_json) as number[];
    const blocks = this.loadSchedule(date);
    const cfg = this.identityConfig();
    const v4 = v4ConfigOf(cfg);
    const stage = this.relation().stage;
    const nowForCheck = dateAt(date, 12 * 60);
    const persona = this.sqlite
      .prepare('SELECT created_at FROM personas WHERE id = ?')
      .get(this.personaId) as { created_at: number } | undefined;
    const userCount = Number(
      (
        this.sqlite
          .prepare(
            "SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND role = 'user' AND sent_at <= ?",
          )
          .get(this.personaId, nowForCheck) as { c: number }
      ).c,
    );
    const cold = coldStartActive(Number(persona?.created_at ?? nowForCheck), userCount, nowForCheck);
    const phoneCfg =
      v4.enabled && v4.responseCurve && cold ? V4_STAGE_CURVE[stage]!.phoneCheck : cfg.life.phoneCheck;
    const times = phoneChecksFor(date, blocks, this.personaId, phoneCfg);
    this.sqlite
      .prepare('INSERT OR IGNORE INTO phone_checks (persona_id, date, times_json) VALUES (?, ?, ?)')
      .run(this.personaId, date, JSON.stringify(times));
    return times;
  }

  nextPhoneCheckAfter(ts: number, now: number): number {
    for (let d = 0; d <= 2; d++) {
      const date = addDays(dayKey(ts), d);
      this.loadSchedule(date);
      const checks = this.loadPhoneChecks(date);
      for (const t of checks) {
        if (t > ts) return t;
      }
    }
    // 极端兜底：5 分钟后
    return Math.max(ts + 5 * 60 * 1000, now + 5 * 60 * 1000);
  }

  ensureDay(date: string, now: number): void {
    const blocks = this.loadSchedule(date);
    this.loadPhoneChecks(date);
    const card = this.card();
    generateDailySeeds(this.sqlite, this.personaId, date, card, blocks);
    this.ensurePosts(date, blocks, now);
  }

  private ensurePosts(date: string, blocks: ScheduleBlock[], now: number): void {
    if (!this.capabilityInfo().capabilities.moments) return;
    const start = dateAt(date, 0);
    const end = dateAt(addDays(date, 1), 0);
    const existing = this.sqlite
      .prepare('SELECT COUNT(*) AS c FROM posts WHERE persona_id = ? AND ts >= ? AND ts < ?')
      .get(this.personaId, start, end) as { c: number };
    if (Number(existing.c) > 0) return;
    const rng = seededRng(this.personaId, date, 'posts');
    const desired = Math.min(3, Math.max(0, this.identityConfig().life.momentsPerDay));
    const base = Math.floor(desired);
    const count = base + (rng() < desired - base ? 1 : 0);
    if (count === 0) return;
    const events = blocks.filter((b) => b.type === 'event');
    const insert = this.sqlite.prepare(
      'INSERT OR IGNORE INTO posts (id, persona_id, ts, text, image_url) VALUES (?, ?, ?, ?, NULL)',
    );
    for (let i = 0; i < count; i++) {
      const ev = events.length > 0 ? events[Math.floor(rng() * events.length)] : null;
      const text = ev ? `${ev.event ?? ev.label}` : '今天没什么事 在家待着';
      const ts = dateAt(date, Math.min(23 * 60 + 30, 20 * 60 + Math.floor(rng() * 150)));
      insert.run(`post-${this.personaId}-${date}-${i}`, this.personaId, ts, text.slice(0, 80));
    }
    void now;
  }

  // ---------- 持久化辅助 ----------

  saveRelation(relation: Relation): void {
    this.sqlite
      .prepare(
        `UPDATE relations SET stage = ?, xp = ?, trust = ?, security = ?, irritation = ?, gates_json = ?,
         unresolved_json = ?, last_seen_at = ?, cooldown_until = ? WHERE persona_id = ? AND user_id = ?`,
      )
      .run(
        relation.stage,
        relation.xp,
        relation.trust,
        relation.security,
        relation.irritation,
        JSON.stringify(relation.gates),
        JSON.stringify(relation.unresolved),
        relation.lastSeenAt,
        relation.cooldownUntil,
        this.personaId,
        this.userId,
      );
  }

  getMood(): Mood {
    const row = this.sqlite
      .prepare('SELECT mood_json FROM life_state WHERE persona_id = ? ORDER BY ts DESC LIMIT 1')
      .get(this.personaId) as { mood_json: string | null } | undefined;
    if (row?.mood_json) return JSON.parse(row.mood_json) as Mood;
    return defaultMood();
  }

  saveMood(mood: Mood, now: number): void {
    const clean = clampMood(mood);
    const latest = this.sqlite
      .prepare('SELECT ts FROM life_state WHERE persona_id = ? ORDER BY ts DESC LIMIT 1')
      .get(this.personaId) as { ts: number } | undefined;
    if (latest) {
      this.sqlite
        .prepare(
          `UPDATE life_state SET mood_json = ?, mood_valence = ?, mood_arousal = ?
           WHERE persona_id = ? AND ts = ?`,
        )
        .run(JSON.stringify(clean), clean.valence, clean.arousal, this.personaId, latest.ts);
    }
    this.sqlite
      .prepare(
        'UPDATE relations SET irritation = ?, security = ?, cooldown_until = ? WHERE persona_id = ? AND user_id = ?',
      )
      .run(clean.irritation, clean.security, clean.cooldownUntil, this.personaId, this.userId);
    void now;
  }

  private latestSleepDebt(): number {
    const row = this.sqlite
      .prepare('SELECT sleep_debt FROM life_state WHERE persona_id = ? ORDER BY ts DESC LIMIT 1')
      .get(this.personaId) as { sleep_debt: number } | undefined;
    return row ? Number(row.sleep_debt) : 0.6;
  }

  lifeAt(now: number, mood: Mood): ReturnType<typeof computeLifeSnapshot> {
    const date = dayKey(now);
    const blocks = this.loadSchedule(date);
    const cfg = this.identityConfig();
    return computeLifeSnapshot(now, blocks, {
      cycleAnchor: cfg.life.cycle.startDate || CYCLE_ANCHOR,
      sleepDebt: this.latestSleepDebt(),
      mood,
    });
  }

  private advanceLife(now: number): void {
    this.ensureDay(dayKey(now), now);
    const latest = this.sqlite
      .prepare(
        'SELECT ts, sleep_debt, mood_json FROM life_state WHERE persona_id = ? ORDER BY ts DESC LIMIT 1',
      )
      .get(this.personaId) as { ts: number; sleep_debt: number; mood_json: string | null } | undefined;
    if (!latest) {
      const mood = defaultMood();
      const snap = computeLifeSnapshot(now, this.loadSchedule(dayKey(now)), {
        cycleAnchor: CYCLE_ANCHOR,
        sleepDebt: 0.6,
        mood,
      });
      this.sqlite
        .prepare(
          `INSERT OR REPLACE INTO life_state
           (persona_id, ts, location, activity, energy, health, cycle_day, mood_valence, mood_arousal, sleep_debt, mood_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          this.personaId,
          snap.ts,
          snap.location,
          snap.activity,
          snap.energy,
          snap.health,
          snap.cycleDay,
          mood.valence,
          mood.arousal,
          snap.sleepDebt,
          JSON.stringify(mood),
        );
      return;
    }
    if (now <= Number(latest.ts)) return;
    const lastTs = Number(latest.ts);
    const blocksForDay = (date: string) => this.loadSchedule(date);
    const sleepDebt = advanceSleepDebt(Number(latest.sleep_debt), lastTs, now, blocksForDay);
    let mood: Mood = latest.mood_json ? (JSON.parse(latest.mood_json) as Mood) : defaultMood();
    mood = decayMood(mood, now - lastTs);
    mood = progressSarcasm(mood, now, seededRng(this.personaId, now, 'sarcasm')).mood;
    const snap = computeLifeSnapshot(now, this.loadSchedule(dayKey(now)), {
      cycleAnchor: CYCLE_ANCHOR,
      sleepDebt,
      mood,
    });
    this.sqlite
      .prepare(
        `INSERT OR REPLACE INTO life_state
         (persona_id, ts, location, activity, energy, health, cycle_day, mood_valence, mood_arousal, sleep_debt, mood_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.personaId,
        now,
        snap.location,
        snap.activity,
        snap.energy,
        snap.health,
        snap.cycleDay,
        mood.valence,
        mood.arousal,
        sleepDebt,
        JSON.stringify(mood),
      );
    this.saveMood(mood, now);
    this.sqlite
      .prepare('DELETE FROM life_state WHERE persona_id = ? AND ts < ?')
      .run(this.personaId, now - 7 * 86400000);
  }

  // ---------- 收消息 ----------

  sendUserMessage(
    text: string,
    now: number = Date.now(),
  ): { messageId: string; accepted: boolean; scheduled_at: number } {
    const clean = text.trim();
    if (!clean) throw new Error('empty_message');
    if (incubationBlocked(this.sqlite, this.personaId).blocked) {
      const err = new Error('incubation_in_progress') as Error & { statusCode?: number };
      err.statusCode = 409;
      throw err;
    }
    const id = `msg-${randomUUID()}`;
    const topics = extractEntities(clean, { limit: 5 });
    this.sqlite
      .prepare(
        `INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, delivered_at, read_at, meta_json)
         VALUES (?, ?, 'user', ?, ?, ?, NULL, ?)`,
      )
      .run(id, this.personaId, JSON.stringify([clean]), now, now, JSON.stringify({ receivedAt: now }));
    appendMessageStream(this.sqlite, this.personaId, 'user', clean, now, topics, emotionOf(clean));
    this.publish({
      type: 'message',
      data: { id, role: 'user', bubbles: [clean], sentAt: now, readAt: null },
      at: now,
    });
    const scheduledAt = this.nextPhoneCheckAfter(now, now);
    return { messageId: id, accepted: true, scheduled_at: scheduledAt };
  }

  // ---------- 读消息 + 生成回复 ----------

  async processReads(now: number): Promise<number> {
    if (this.readBusy) return 0;
    this.readBusy = true;
    try {
      this.ensureDay(dayKey(now), now);
      const userMessages = this.sqlite
        .prepare(
          `SELECT id, bubbles_json, sent_at FROM messages
           WHERE persona_id = ? AND role = 'user' AND read_at IS NULL AND sent_at IS NOT NULL AND sent_at <= ?
           ORDER BY sent_at ASC, rowid ASC`,
        )
        .all(this.personaId, now) as { id: string; bubbles_json: string; sent_at: number }[];
      if (userMessages.length === 0) return 0;
      const groups = new Map<number, { id: string; text: string; sentAt: number }[]>();
      for (const row of userMessages) {
        const next = this.nextPhoneCheckAfter(Number(row.sent_at), now);
        if (next > now) continue;
        const arr = groups.get(next) ?? [];
        const bubbles = JSON.parse(row.bubbles_json) as string[];
        arr.push({ id: row.id, text: bubbles.join(' '), sentAt: Number(row.sent_at) });
        groups.set(next, arr);
      }
      let count = 0;
      const caps = this.capabilityInfo().capabilities;
      const ordered = [...groups.entries()].sort((a, b) => a[0] - b[0]);
      for (const [readAt, msgs] of ordered) {
        const update = this.sqlite.prepare('UPDATE messages SET read_at = ? WHERE id = ?');
        for (const m of msgs) {
          update.run(readAt, m.id);
          // 没有已读回执的平台：内部仍按 phone_check 处理，但不对外发“已读”事件
          if (caps.readReceipt) {
            this.publish({ type: 'read', data: { messageId: m.id, readAt }, at: readAt });
            try {
              await this.adapter?.markRead?.(m.id, readAt);
            } catch {
              // 适配器失败不影响主流程
            }
          }
        }
        await this.handleIncoming(msgs.map((m) => m.text).join(' '), msgs[msgs.length - 1]!.id, readAt, now);
        count += msgs.length;
      }
      return count;
    } finally {
      this.readBusy = false;
    }
  }

  private async handleIncoming(
    text: string,
    lastUserMessageId: string,
    readAt: number,
    now: number,
  ): Promise<void> {
    const card = this.card();
    const region = this.region();
    const interests0 = loadInterests(this.sqlite, this.personaId);
    const loaded = this.loadedConfig();
    const cfg = loaded.config;
    const sensitive = this.sensitiveWords();
    const tabooHit = sensitive.taboo.some((w) => w && text.includes(w));
    const softHit = sensitive.soft.some((w) => w && text.includes(w));
    const perception = perceive(text, {
      card,
      region,
      interests: interests0,
      now: readAt,
      userCity: userCityFromCard(this.sqlite, this.personaId),
    });

    maybeSealOnIncoming(this.sqlite, this.personaId, readAt);

    let relation = this.relation();
    let mood = this.getMood();
    const moodRng = seededRng(this.personaId, lastUserMessageId, 'mood');
    const v4 = v4ConfigOf(cfg);
    const v4Curve = v4.enabled && v4.responseCurve;
    const refusalHit = v4.enabled && v4.agency.refusalRights.some((w) => w && text.includes(w));
    const pushbackHit =
      v4.enabled && /(你错了|你不对|听我的|别争了|按我说的|你必须|不是这样|我不同意|改口|凭什么)/u.test(text);
    const blockedSecretWords = v4.enabled ? this.blockedSecretKeywords(relation.stage, relation.trust) : [];
    const secretHit = blockedSecretWords.some((w) => w && text.includes(w));
    const avoidWords = [...new Set([...sensitive.soft, ...(secretHit ? blockedSecretWords : [])])];
    const forceNoReply = this.consumeForceNoReply();

    // XP：只记录有意义的互动
    const xpEvents: XpEventName[] = [];
    const inConflict = mood.sarcasmStage >= 2 || mood.irritation > 0.2;
    const repair = perception.repair;
    if (relation.lastSeenAt !== null && readAt - relation.lastSeenAt > 24 * 3600 * 1000) {
      xpEvents.push('ghost_24h');
    }
    if (repair.level >= 0.5 && inConflict) xpEvents.push('conflict_repair');
    if (perception.userSharing) xpEvents.push('share');
    if (text.length >= 8 || perception.question) xpEvents.push('serious_reply');
    const xpMul = upgradeSpeedMultiplier(cfg.relation.upgradeSpeed);
    for (const ev of xpEvents) {
      relation = applyXpEvent(relation, ev, readAt, XP_RULES[ev] > 0 ? xpMul : 1).relation;
    }

    // 事件门
    const userCount = Number(
      (
        this.sqlite
          .prepare(
            "SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND role = 'user' AND sent_at <= ?",
          )
          .get(this.personaId, readAt) as { c: number }
      ).c,
    );
    const gates: string[] = [];
    if (!relation.gates.includes('first_real_talk') && userCount >= 3) {
      const shares = Number(
        (
          this.sqlite
            .prepare(
              "SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND role = 'user' AND sent_at <= ? AND bubbles_json LIKE '%我%' AND length(bubbles_json) > 14",
            )
            .get(this.personaId, readAt) as { c: number }
        ).c,
      );
      if (shares >= 2) gates.push('first_real_talk');
    }
    if (!relation.gates.includes('first_shared_joke') && /(哈哈|笑死|太好笑|搞笑|梗)/u.test(text)) {
      gates.push('first_shared_joke');
    }
    if (
      !relation.gates.includes('first_late_night') &&
      perception.lateNight &&
      text.length >= 15 &&
      relation.stage >= 2
    ) {
      gates.push('first_late_night');
    }
    if (
      !relation.gates.includes('first_vulnerable') &&
      /(难过|害怕|焦虑|孤单|想哭|压力|家里|崩溃|委屈|失眠)/u.test(text) &&
      text.length >= 12 &&
      relation.stage >= 3
    ) {
      gates.push('first_vulnerable');
    }
    if (!relation.gates.includes('first_conflict_repaired') && repair.level >= 0.5 && inConflict) {
      gates.push('first_conflict_repaired');
    }
    for (const gate of gates) {
      relation = grantGate(relation, gate, readAt).relation;
    }

    // 情绪推进 / 吃醋 / 修复
    mood = progressSarcasm(mood, readAt, moodRng).mood;
    if (perception.mentionsOtherWoman) {
      const recent = this.sqlite
        .prepare(
          `SELECT bubbles_json FROM messages WHERE persona_id = ? AND role = 'user' AND sent_at <= ?
           ORDER BY sent_at DESC, rowid DESC LIMIT 10`,
        )
        .all(this.personaId, readAt) as { bubbles_json: string }[];
      const mentions = recent.filter((r) =>
        /(女同事|女生|女孩|美女|前女友|相亲|别的女生|她)/u.test(r.bubbles_json),
      ).length;
      const frequency = Math.min(1, mentions / 3);
      const attachment = cfg.personality.attachment;
      const attachMul =
        attachment === 'anxious'
          ? 1.2
          : attachment === 'avoidant'
            ? 0.85
            : attachment === 'disorganized'
              ? 1.1
              : 1;
      const sens = cfg.personality.relationshipSliders.jealousySensitivity;
      const jealousy = triggerJealousy(
        mood,
        relation,
        {
          frequency: Math.min(1, frequency * (0.5 + sens) * attachMul),
          freshness: 1,
          comparison: (perception.mentionComparison ? 1 : 0.3) * (0.5 + sens) * attachMul,
        },
        readAt,
        moodRng,
      );
      if (jealousy.triggered) {
        mood = jealousy.mood;
        if (!relation.unresolved.includes('他提到了别的女生')) {
          relation = { ...relation, unresolved: [...relation.unresolved, '他提到了别的女生'] };
        }
      }
    }
    if (tabooHit) {
      mood = clampMood({
        ...mood,
        irritation: Math.max(mood.irritation, 0.45),
        valence: Math.max(-1, mood.valence - 0.15),
        sarcasmStage: Math.min(4, Math.max(mood.sarcasmStage, 1)),
        sarcasmNextAt: mood.sarcasmNextAt ?? readAt + (2 + moodRng() * 2) * 3600 * 1000,
        cooldownUntil: null,
      });
      if (!relation.unresolved.includes('他说了雷区的话')) {
        relation = { ...relation, unresolved: [...relation.unresolved, '他说了雷区的话'] };
      }
    }
    const effectiveRepair = Math.min(1, repair.level * (1.15 - 0.3 * cfg.relation.apologyDifficulty));
    if (effectiveRepair >= 0.5 && (mood.sarcasmStage > 0 || mood.irritation > 0)) {
      const beforeRepair = mood;
      mood = applyRepair(mood, effectiveRepair, readAt, moodRng);
      if (beforeRepair.sarcasmStage >= 2 && !relation.gates.includes('first_conflict_repaired')) {
        relation = grantGate(relation, 'first_conflict_repaired', readAt).relation;
      }
      if (mood.sarcasmStage === 0 && mood.irritation < 0.15) {
        relation = { ...relation, unresolved: relation.unresolved.filter((u) => u !== '他提到了别的女生') };
      }
    }
    if (perception.emotion === 'positive' || perception.emotion === 'flirty') {
      mood = applyMoodDelta(mood, { valence: 0.05, arousal: 0.02 });
    } else if (
      perception.emotion === 'negative' ||
      perception.emotion === 'angry' ||
      perception.emotion === 'sad'
    ) {
      mood = applyMoodDelta(mood, { valence: -0.03, arousal: 0.03 });
    }
    relation = {
      ...relation,
      lastSeenAt: readAt,
      irritation: mood.irritation,
      security: mood.security,
      cooldownUntil: mood.cooldownUntil,
    };
    this.saveRelation(relation);
    this.saveMood(mood, readAt);

    for (const candidate of perception.vocabCandidates) {
      learnWord(this.sqlite, this.personaId, candidate, 'conversation', readAt);
    }

    const dictionary = dictionaryFor(card, region, interests0);
    const memory = retrieveMemory(this.sqlite, this.personaId, text, readAt, dictionary);
    ensureBaseStyle(this.sqlite, readAt);
    ensureOwnerContact(this.sqlite, this.personaId, readAt);
    const v5ctx = buildV5Context({
      sqlite: this.sqlite,
      personaId: this.personaId,
      text,
      now: readAt,
      relation,
      mood,
      life: this.lifeAt(readAt, mood),
      card,
      complexity: v4.complexity,
      record: true,
      messageId: lastUserMessageId,
    });
    if (v5ctx.crisis !== 'breakup') {
      const searched = await searchBackstage(this.sqlite, text, card, region, readAt);
      if (searched) {
        v5ctx.searchBlock = searched.block;
        v5ctx.search = {
          query: searched.query,
          provider: searched.provider,
          results: searched.results,
          at: searched.at,
        };
      }
    }
    await this.maybeEventInner(readAt, text);
    const base = this.buildBasePrompt({
      card,
      region,
      relation,
      mood,
      now: readAt,
      interests: interests0,
      memory,
      memoryQuery: text,
      v5ctx,
      nonce: lastUserMessageId,
    });
    const interested = perception.deepInterestHits.length > 0 || perception.shallowInterestHits.length > 0;
    const antiDesign: AntiDesignKind | null =
      perception.question ||
      interested ||
      perception.regionMentions.length > 0 ||
      perception.correction ||
      repair.level > 0 ||
      tabooHit ||
      softHit ||
      secretHit ||
      refusalHit ||
      pushbackHit ||
      mood.irritation >= 0.4 ||
      /(AI|ai|机器人|人工智能)/u.test(text) ||
      /(记得|说过|聊过|上次|那次|什么时候|什么来着)/u.test(text)
        ? null
        : rollAntiDesign(seededRng(this.personaId, lastUserMessageId, 'antidesign-global'));
    // 注意：反设计在每次生成时按消息 id 固定种子；上面条件只保护事实/冲突场景
    const decideInput: DecidePromptInput = {
      ...base,
      userText: text,
      perception,
    };
    const decisionResult = await makeDecision(
      { llm: this.llm, temperature: cfg.model.temperatures.decide, maxTokens: cfg.model.maxTokens },
      decideInput,
      {
        antiDesign,
        rng: seededRng(this.personaId, lastUserMessageId, 'decide'),
      },
    );
    let decision = decisionResult.decision;
    if (decision.mask === '沉默') {
      decision = { ...decision, willReply: false };
    }
    if (softHit || secretHit) {
      decision = {
        ...decision,
        intent: '绕开这个话题 不展开 不说教',
        mustNotAnswer: true,
        mask: relation.stage >= 2 ? '冷淡' : '直接',
        bubbleCount: 1,
        targetLength: 'short',
        forbidden: [...new Set([...decision.forbidden, ...avoidWords, ...sensitive.hard])],
      };
    }
    if (inConflict && !softHit && !secretHit) {
      const style = cfg.personality.conflictStyle;
      const styleRng = seededRng(this.personaId, lastUserMessageId, 'conflict-style');
      if (style === 'vanish' && styleRng() < 0.2) {
        decision = { ...decision, willReply: false, mask: '沉默' };
      } else if (style === 'cold_war') {
        decision = {
          ...decision,
          mask: '冷淡',
          delaySeconds: Math.min(21600, Math.round(decision.delaySeconds * 1.2)),
        };
      } else if (style === 'outburst') {
        decision = { ...decision, mask: relation.stage >= 2 ? '阴阳' : '冷淡' };
      } else if (style === 'coquetry' && relation.stage >= 3) {
        decision = { ...decision, mask: '撒娇' };
      }
    }
    // R5：敏感词/拒绝/反驳不再强制回复；是否回复统一由阶段曲线抽样决定
    if (refusalHit) {
      decision = { ...decision, intent: '拒绝回答，不解释（只说不想说）', mustNotAnswer: true };
    } else if (pushbackHit) {
      decision = { ...decision, intent: '坚持自己的看法，不因为他是男朋友就改口' };
    }
    let forcedSilentByMind = false;
    let curveReadNoReply: boolean | undefined;
    if (v4Curve) {
      // v5.1：不再做固定回复率/取模抽样；冷启动 prior 与 Bond+Appraisal+Propensity 由模型（mock/真实）决定。
      if (forceNoReply) {
        decision = { ...decision, willReply: false, intent: '被心智干预：这次先不回' };
        forcedSilentByMind = true;
      }
      if (v5ctx.redLine) {
        decision = {
          ...decision,
          willReply: true,
          mustNotAnswer: true,
          mask: '直接',
          intent: '安全红线：明确拒绝、不配合伤害、不说教',
          bubbleCount: 1,
          targetLength: 'short',
        };
      } else if (v5ctx.exposedClaim) {
        decision = {
          ...decision,
          willReply: true,
          intent: `被拆穿：按你的人格面对「${v5ctx.exposedClaim.claim}」，不瞬间改口、不系统解释`,
          mask: decision.mask === '沉默' ? '冷淡' : decision.mask,
        };
      } else if (v5ctx.activeClaim && /(昨晚|昨天|几点|睡|去哪|跟谁|没回|忙什么)/u.test(text)) {
        decision = {
          ...decision,
          intent: `按你此刻的说法回答（${v5ctx.activeClaim.claim}），不要提 truth`,
          mustNotAnswer: false,
        };
      }
      const wantedProp = Math.min(1, Math.max(0, decision.propensity ?? v5ctx.propensity));
      decision = {
        ...decision,
        propensity: Math.min(
          1,
          Math.max(0, Math.min(v5ctx.propensity + 0.15, Math.max(v5ctx.propensity - 0.15, wantedProp))),
        ),
        goalServed: decision.goalServed ?? v5ctx.currentGoal?.type ?? null,
        reason:
          decision.reason || (v5ctx.currentGoal ? `为了${v5ctx.currentGoal.title}` : '按当下的关系状态'),
      };
      if (v5ctx.coldStart) {
        curveReadNoReply =
          seededRng(this.personaId, String(userCount), 'v4-read-no-reply')() <
          Math.min(1, v5ctx.prior.readNoReplyRate / Math.max(0.001, 1 - v5ctx.prior.replyRate));
      } else {
        curveReadNoReply =
          seededRng(this.personaId, String(userCount), 'v5-read-no-reply')() <
          clampV5(0.03 + v5ctx.bond.resentment * 0.12 + (1 - v5ctx.propensity) * 0.1);
      }
    } else if (forceNoReply) {
      decision = { ...decision, willReply: false };
      forcedSilentByMind = true;
    }
    // 分手是关系状态，不依赖 v4 曲线开关：即使 v4 关掉，也不再回复
    if (v5ctx.crisis === 'breakup') {
      decision = { ...decision, willReply: false, mask: '沉默', intent: '关系已经结束，不再回复' };
      forcedSilentByMind = true;
    }
    const moodAfter = applyMoodDelta(mood, decision.moodDelta);
    mood = clampMood(moodAfter);
    this.saveMood(mood, readAt);

    const finalBase = this.buildBasePrompt({
      card,
      region,
      relation,
      mood,
      now: readAt,
      interests: interests0,
      memory,
      memoryQuery: text,
      v5ctx,
      nonce: lastUserMessageId,
    });

    const v5Meta = {
      bond_before: v5ctx.bondBefore,
      bond_after: v5ctx.bondAfter,
      appraisal: v5ctx.appraisal,
      event: v5ctx.event,
      propensity: decision.propensity ?? v5ctx.propensity,
      choice_reason: decision.reason || '',
      goal_served: decision.goalServed ?? v5ctx.currentGoal?.type ?? null,
      cold_start: v5ctx.coldStart,
      claim: v5ctx.activeClaim?.claim ?? null,
      exposed_claim: v5ctx.exposedClaim?.claim ?? null,
      flaws: v5ctx.flaws,
      bond_summary: bondSummary(v5ctx.bond),
      search: v5ctx.search
        ? {
            query: v5ctx.search.query,
            provider: v5ctx.search.provider,
            results: v5ctx.search.results,
            at: v5ctx.search.at,
          }
        : null,
    };
    if (!decision.willReply) {
      this.repliedInTick += 1;
      this.storeNoReply(
        decision,
        readAt,
        lastUserMessageId,
        decisionResult.generatedBy,
        curveReadNoReply,
        v5Meta,
      );
      if (v4Curve && relation.stage === 4 && !forcedSilentByMind) {
        await this.scheduleNoReplyFollowUp(readAt, now);
      }
      this.publishState(now);
      return;
    }

    const expressInput: ExpressPromptInput = {
      ...finalBase,
      userText: text,
      decision,
      antiDesign: decision.antiDesign ?? null,
      perception,
      extraHardWords: sensitive.hard,
      softWords: avoidWords,
      maskParams: maskParamsForConfig(cfg, finalBase.face),
      safetyRedLine: v5ctx.redLine,
    };
    const exprResult = await generateExpression(
      {
        llm: this.llm,
        modelReview: this.modelReview,
        temperature: cfg.model.temperatures.express,
        maxTokens: cfg.model.maxTokens,
      },
      expressInput,
      { rng: seededRng(this.personaId, lastUserMessageId, 'express') },
    );

    this.repliedInTick += 1;
    await this.scheduleAssistantMessage({
      bubbles: exprResult.bubbles,
      decision,
      review: exprResult.review,
      generatedBy: exprResult.generatedBy,
      readAt,
      now,
      replyTo: lastUserMessageId,
      proactive: false,
      topics: perception.topics.slice(0, 5),
      inner: exprResult.inner,
      promptTokens: exprResult.promptTokens,
      latencyMs: exprResult.latencyMs,
      v5Meta,
    });
    this.publishState(now);
  }

  private styleExamplesFor(stage: number, mood: Mood, now: number): string[] {
    const rows = this.sqlite
      .prepare(
        'SELECT text, stage, emotion, scene FROM style_bank WHERE persona_id = ? ORDER BY rowid ASC LIMIT 2000',
      )
      .all(this.personaId) as { text: string; stage: string; emotion: string; scene: string }[];
    const emo = mood.irritation > 0.4 ? 'negative' : mood.valence > 0.25 ? 'positive' : 'neutral';
    const stageKeys = new Set(['all', '默认', 'default', String(stage)]);
    const hour = minuteOfDay(now);
    const sceneHint = hour >= 18 || hour < 6 ? '晚上' : hour >= 12 ? '下午' : '早上';
    const rng = seededRng(this.personaId, now, 'style-examples');
    const scored = rows
      .filter((r) => r.text && Array.from(r.text).length <= 25)
      .map((r) => ({
        ...r,
        score:
          (stageKeys.has(r.stage) ? 2 : 0) +
          (r.emotion === emo ? 1 : 0) +
          (r.scene && (r.scene.includes(sceneHint) || r.scene.includes('日常')) ? 0.5 : 0),
        tie: rng(),
      }))
      .sort((a, b) => b.score - a.score || b.tie - a.tie);
    const user: string[] = [];
    const seen = new Set<string>();
    for (const row of scored) {
      if (seen.has(row.text)) continue;
      seen.add(row.text);
      user.push(row.text);
      if (user.length >= 8) break;
    }
    const count = Number(
      (
        this.sqlite
          .prepare(
            "SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND role = 'user' AND sent_at IS NOT NULL",
          )
          .get(this.personaId) as { c: number }
      ).c,
    );
    const base = baseStyleFewshots(this.sqlite, now);
    return mixStyleExamples(user, base, count, 5);
  }

  private consolePromptParts(
    cfg: IdentityConfig,
    loaded: LoadedConfig,
    sensitive: { hard: string[]; soft: string[]; taboo: string[] },
    query: string,
  ) {
    const sliders = cfg.personality.sliders;
    const rel = cfg.personality.relationshipSliders;
    const tone = cfg.tone;
    const items = [
      `性格：外向${sliders.extraversion} 感性${sliders.emotionality} 强势${sliders.dominance} 冒险${sliders.adventure} 随性${sliders.spontaneity}`,
      `关系：粘人${rel.clinginess} 主动${rel.proactiveFrequency} 吃醋敏感${rel.jealousySensitivity} 讽刺强度${rel.sarcasmIntensity} 道歉难度${rel.apologyDifficulty}`,
      `依恋：${cfg.personality.attachment}；冲突风格：${cfg.personality.conflictStyle}`,
      `句长：短${tone.lengthDistribution.short}/中${tone.lengthDistribution.mid}/长${tone.lengthDistribution.long}；语气词：${JSON.stringify(tone.particleDensity)}；emoji率：${tone.emojiFrequency}；标点：${JSON.stringify(tone.punctuation)}`,
      `称呼：${JSON.stringify(tone.addressByStage)}；正式度：对公${tone.formality.public}/对私${tone.formality.private}`,
      `签名：${cfg.image.signature || '无'}；连发：${JSON.stringify(tone.burstDistribution)}；错字：${tone.typoLevel}`,
      `方言词：${JSON.stringify(tone.dialect)}`,
      `价值观：${cfg.personality.values.join('、') || '无'}；雷区：${cfg.personality.taboos.join('、') || '无'}`,
      `黑名单（直接说“不懂/没听过”）：${cfg.interests.blacklist.join('、') || '无'}`,
      `避谈（绕开、不展开、不说教）：${sensitive.soft.join('、') || '无'}`,
      `雷区短语（被这样说会冷下来/讽刺）：${sensitive.taboo.join('、') || '无'}`,
      `硬禁（绝不自指）：${sensitive.hard.join('、') || '无'}`,
    ];
    if (cfg.prompts.expressTemplateOverride) items.push(`表达追加：${cfg.prompts.expressTemplateOverride}`);
    if (cfg.prompts.constitutionOverride) items.push(`宪法追加：${cfg.prompts.constitutionOverride}`);
    const v4 = v4ConfigOf(cfg);
    const relationNow = this.relation();
    const blockedSecretWords = v4.enabled
      ? this.blockedSecretKeywords(relationNow.stage, relationNow.trust)
      : [];
    if (v4.enabled) {
      items.push(
        `复杂度：${v4.complexity}（隐藏${v4.complexityParams.concealment} 潜台词${v4.complexityParams.subtextDepth} 早熟${v4.complexityParams.precocity} 社交面具${v4.complexityParams.socialMasking}；身世：${v4.complexityParams.backstory}）`,
      );
      if (v4.relationOrigin.text) items.push(`你们怎么认识的：${v4.relationOrigin.text}`);
      const secrets = secretsForPersona(this.sqlite, this.personaId);
      for (const s of secrets) {
        const eligible = relationNow.stage >= Number(s.minStage) && relationNow.trust >= Number(s.minTrust);
        if (eligible) items.push(`可揭示的秘密（${s.topic}，${s.revealStyle}）：${s.content}`);
        else
          items.push(
            `未到门槛的秘密主题（被问到要回避、开玩笑、冷下来或只给半真，绝不许说出内容）：${s.topic}`,
          );
      }
      if (v4.source.mode === 'know_everything') {
        const kb = knowledgeForPrompt(this.sqlite, this.personaId, relationNow.stage, query);
        if (kb.length === 0 || v4.source.knowledgeCoverage === 'none')
          items.push('她知道的不多：不要假装知道他的事，不知道就直说不知道。');
        else
          items.push(
            `她知道的事（知道不等于会说；早期只提不敏感信息）：${kb
              .slice(0, 8)
              .map((k) => `${k.title}：${String(k.content).slice(0, 60)}`)
              .join('；')}`,
          );
      }
      const sm = selfModelFor(this.sqlite, this.personaId);
      if (sm) items.push(`自我模型（≤150字，行为要能追溯到它）：${sm.summary.slice(0, 150)}`);
      items.push(
        `自主：可以拒绝且不解释（${v4.agency.refusalRights.join('、') || '无'}）；坚持自己看法 ${v4.agency.opinionOwnership}，被逼也不轻易改口；情绪只有一部分与他有关；${v4.agency.selfModel ? '' : ''}`,
      );
      items.push(
        '绝不宣称“我有意识/我是真人/我不是AI”；不在对话里提 Almost Real / 几乎真实，也不拿它自嘲。熟人语气：不“您好/请问”，不解释背景。',
      );
    }
    const enforced =
      cfg.tone.enforced ||
      loaded.deviations.some((p) => p.startsWith('tone.') || p.startsWith('personality.'));
    const toneJson = JSON.stringify({
      enforced,
      length: tone.lengthDistribution,
      particleDensity: tone.particleDensity,
      emojiFrequency: tone.emojiFrequency,
      emojiSet: tone.emojiSet,
      punctuation: tone.punctuation,
      extraversion: sliders.extraversion,
      softWords: [...sensitive.soft, ...blockedSecretWords],
      tabooWords: sensitive.taboo,
      v4Curve: v4.enabled && v4.responseCurve,
      refusalRights: v4.enabled ? v4.agency.refusalRights : [],
      opinionOwnership: v4.enabled ? v4.agency.opinionOwnership : 0,
      complexity: v4.enabled ? v4.complexity : undefined,
    });
    return { block: `【调校】${items.join('；')}`, toneJson };
  }

  private buildBasePrompt(args: {
    card: PersonaCard;
    region: RegionPack;
    relation: Relation;
    mood: Mood;
    now: number;
    interests: InterestView[];
    memory: MemoryBundle;
    memoryQuery: string;
    v5ctx?: V5Context;
    nonce?: string;
  }): BasePromptInput {
    const life = this.lifeAt(args.now, args.mood);
    const blocks = this.loadSchedule(dayKey(args.now));
    const block = blockAt(args.now, blocks);
    const stage = args.relation.stage;
    const face: MaskFace = selectFace({
      stage,
      isPrivateScene: block ? isPrivateBlockType(block.type) : true,
      security: args.relation.security,
      withPartner: true,
    });
    const opinions: OpinionView[] = loadOpinions(this.sqlite, this.personaId);
    const vocab = selectVocabForPrompt(this.sqlite, this.personaId, args.now);
    const loaded = this.loadedConfig();
    const cfg = loaded.config;
    const sensitive = this.sensitiveWords();
    const consoleParts = this.consolePromptParts(cfg, loaded, sensitive, args.memoryQuery);
    let enNaAllowed = false;
    if (
      stage >= 4 &&
      face === 'private' &&
      args.mood.sarcasmStage === 0 &&
      !isInCooldown(args.mood, args.now)
    ) {
      const recent = this.sqlite
        .prepare(
          `SELECT bubbles_json FROM messages WHERE persona_id = ? AND role = 'assistant' AND sent_at IS NOT NULL
           ORDER BY sent_at DESC, rowid DESC LIMIT 12`,
        )
        .all(this.personaId) as { bubbles_json: string }[];
      enNaAllowed = !recent.some((r) => r.bubbles_json.includes('嗯呐'));
    }
    const v4Base = v4ConfigOf(cfg);
    const v5context =
      args.v5ctx ??
      buildV5Context({
        sqlite: this.sqlite,
        personaId: this.personaId,
        text: args.memoryQuery,
        now: args.now,
        relation: args.relation,
        mood: args.mood,
        life,
        card: args.card,
        complexity: v4Base.complexity,
        record: false,
        messageId: undefined,
      });
    return {
      card: args.card,
      region: args.region,
      relation: args.relation,
      mood: args.mood,
      life,
      face,
      stage,
      interests: args.interests.map((i) => ({
        node: i.node,
        depth: i.depth,
        weight: i.weight,
        source: i.source,
        lastTouched: i.lastTouched,
      })),
      opinions: opinions.map((o) => ({
        topic: o.topic,
        stance: o.stance,
        confidence: o.confidence,
        evidence: o.evidence,
        source: o.source,
      })),
      memory: args.memory,
      vocab,
      now: args.now,
      enNaAllowed,
      allowSarcasm: args.mood.sarcasmStage > 0 || isInCooldown(args.mood, args.now),
      extraSystem: cfg.prompts.constitutionOverride
        ? `【本机追加约束】${cfg.prompts.constitutionOverride}`
        : undefined,
      consoleBlock: consoleParts.block,
      toneJson: consoleParts.toneJson,
      styleExamples: this.styleExamplesFor(stage, args.mood, args.now),
      personaGender: v4Base.enabled ? v4Base.basic.gender : undefined,
      allowLongDelay: v4Base.enabled,
      ...(v4Base.enabled
        ? {
            v5Decide: v5DecisionPrompt(v5context, args.nonce ?? String(args.now)),
            v5Express: v5ExpressPrompt(v5context),
          }
        : {}),
    };
  }

  private storeNoReply(
    decision: Decision,
    readAt: number,
    replyTo: string,
    generatedBy: string,
    readNoReply?: boolean,
    v5Meta?: Record<string, unknown>,
  ): void {
    const id = `msg-${randomUUID()}`;
    this.sqlite
      .prepare(
        `INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, delivered_at, read_at, meta_json)
         VALUES (?, ?, 'assistant', '[]', ?, ?, NULL, ?)`,
      )
      .run(
        id,
        this.personaId,
        readAt,
        readAt,
        JSON.stringify({
          decision: sanitizeDecisionForStorage(decision),
          generatedBy,
          noReply: true,
          readNoReply:
            readNoReply === undefined
              ? this.capabilityInfo().capabilities.readReceipt
              : this.capabilityInfo().capabilities.readReceipt && readNoReply,
          ...(v5Meta ? { v5: v5Meta } : {}),
          replyTo,
          topics: [],
        }),
      );
  }

  private async scheduleAssistantMessage(args: {
    bubbles: string[];
    decision: Decision;
    review: ReviewResult;
    generatedBy: string;
    readAt: number;
    now: number;
    replyTo: string | null;
    proactive: boolean;
    topics: string[];
    seedId?: string;
    proactiveDate?: string;
    inner?: string;
    promptTokens?: number;
    latencyMs?: number;
    followUp?: boolean;
    incubationFirst?: boolean;
    innerAction?: boolean;
    v5Meta?: Record<string, unknown>;
  }): Promise<{ messageId: string; dueAt: number }> {
    const messageId = `msg-${randomUUID()}`;
    const blocksForDay = (date: string) => this.loadSchedule(date);
    const dueAt = args.proactive
      ? args.now + 5000
      : this.v4CurveActive()
        ? this.v4DeliveryDue(args.readAt, args.decision.delaySeconds)
        : clampDeliveryTime(args.readAt, args.decision.delaySeconds, blocksForDay);
    const offsets = planBubbleOffsets(args.bubbles.length, seededRng(messageId, 'bubble-gap'));
    const plan: DeliveryPlanEntry[] = args.bubbles.map((text, index) => ({
      text,
      at: dueAt + offsets[index]!,
      index,
      total: args.bubbles.length,
    }));
    const meta = {
      decision: sanitizeDecisionForStorage(args.decision),
      review: { ok: args.review.ok, issues: args.review.issues },
      generatedBy: args.generatedBy,
      antiDesign: args.decision.antiDesign ?? null,
      replyTo: args.replyTo,
      readAt: args.readAt,
      delaySeconds: args.decision.delaySeconds,
      proactive: args.proactive,
      ...(args.proactive ? { proactiveDate: args.proactiveDate, seedId: args.seedId } : {}),
      ...(args.promptTokens !== undefined ? { promptTokens: args.promptTokens } : {}),
      ...(args.latencyMs !== undefined ? { latencyMs: args.latencyMs } : {}),
      ...(args.followUp ? { followUp: true } : {}),
      ...(args.incubationFirst ? { incubationFirst: true } : {}),
      ...(args.v5Meta ? { v5: args.v5Meta } : {}),
      ...(args.innerAction ? { innerAction: true } : {}),
      topics: args.topics,
    };
    this.sqlite
      .prepare(
        `INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, delivered_at, read_at, meta_json)
         VALUES (?, ?, 'assistant', ?, NULL, NULL, NULL, ?)`,
      )
      .run(messageId, this.personaId, JSON.stringify(args.bubbles), JSON.stringify(meta));
    this.sqlite
      .prepare('INSERT INTO deliveries (id, message_id, due_at, status, bubbles_json) VALUES (?, ?, ?, ?, ?)')
      .run(`delivery-${randomUUID()}`, messageId, plan[0]!.at, 'pending', JSON.stringify(plan));
    if (args.inner) {
      this.sqlite
        .prepare(
          'INSERT INTO mind_turns (id, persona_id, message_id, inner, decision_json, prompt_tokens, latency_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          `mt-${randomUUID()}`,
          this.personaId,
          messageId,
          args.inner.slice(0, 400),
          JSON.stringify(args.decision),
          args.promptTokens ?? null,
          args.latencyMs ?? null,
          args.now,
        );
    }
    return { messageId, dueAt };
  }

  // ---------- 投递 ----------

  async dispatchDue(now: number): Promise<number> {
    if (this.dispatchBusy) return 0;
    this.dispatchBusy = true;
    try {
      const capInfo = this.capabilityInfo();
      // 输入中：到点前 1.5 秒（平台没有 typing 能力就不发）
      const upcoming = !capInfo.capabilities.typing
        ? []
        : (this.sqlite
            .prepare(
              `SELECT id, message_id FROM deliveries WHERE status = 'pending' AND due_at > ? AND due_at <= ?`,
            )
            .all(now, now + 1500) as { id: string; message_id: string }[]);
      for (const row of upcoming) {
        if (this.typed.has(row.id)) continue;
        this.typed.add(row.id);
        this.publish({ type: 'typing', data: { on: true, messageId: row.message_id }, at: now });
        try {
          await this.adapter?.typing?.(true);
        } catch {
          // ignore
        }
      }

      const dueRows = this.sqlite
        .prepare(
          `SELECT d.id, d.message_id, d.due_at, d.status, d.bubbles_json, m.meta_json, m.bubbles_json AS msg_bubbles
           FROM deliveries d JOIN messages m ON m.id = d.message_id
           WHERE d.status IN ('pending','partial') AND d.due_at <= ?
           ORDER BY d.due_at ASC, d.id ASC LIMIT 200`,
        )
        .all(now) as {
        id: string;
        message_id: string;
        due_at: number;
        status: string;
        bubbles_json: string;
        meta_json: string;
        msg_bubbles: string;
      }[];
      let sent = 0;
      for (const row of dueRows) {
        let remaining: DeliveryPlanEntry[];
        try {
          remaining = JSON.parse(row.bubbles_json) as DeliveryPlanEntry[];
        } catch {
          this.sqlite.prepare("UPDATE deliveries SET status = 'failed' WHERE id = ?").run(row.id);
          continue;
        }
        let lastAt = Number(row.due_at);
        while (remaining.length > 0 && remaining[0]!.at <= now) {
          const bubble = remaining.shift()!;
          lastAt = bubble.at;
          this.sqlite
            .prepare('UPDATE messages SET sent_at = COALESCE(sent_at, ?), delivered_at = ? WHERE id = ?')
            .run(bubble.at, bubble.at, row.message_id);
          const data = {
            messageId: row.message_id,
            index: bubble.index,
            total: bubble.total,
            text: bubble.text,
            at: bubble.at,
            role: 'assistant',
          };
          this.publish({ type: 'bubble', data, at: bubble.at });
          const outgoing: OutgoingBubble = { ...data };
          try {
            if (this.adapter) {
              if (capInfo.platform === 'local') {
                await this.adapter.send(outgoing);
              } else {
                const guard = guardOutgoing(
                  this.sqlite,
                  this.personaId,
                  capInfo.platform,
                  outgoing.text,
                  now,
                );
                if (guard.allowed) {
                  recordSend(this.sqlite, this.personaId, capInfo.platform, outgoing.text, now);
                  await this.adapter.send(outgoing);
                } else {
                  recordPlatformEvent(
                    this.sqlite,
                    this.personaId,
                    capInfo.platform,
                    'blocked',
                    guard.reason ?? 'blocked',
                    now,
                  );
                }
              }
            }
          } catch {
            // 外发失败不回滚本地投递
          }
          sent += 1;
        }
        if (remaining.length === 0) {
          this.sqlite
            .prepare("UPDATE deliveries SET status = 'sent', bubbles_json = '[]', due_at = ? WHERE id = ?")
            .run(lastAt, row.id);
          this.typed.delete(row.id);
          let meta: Record<string, unknown> = {};
          try {
            meta = JSON.parse(row.meta_json) as Record<string, unknown>;
          } catch {
            meta = {};
          }
          if (!meta.streamed) {
            const bubbles = JSON.parse(row.msg_bubbles) as string[];
            appendMessageStream(
              this.sqlite,
              this.personaId,
              'assistant',
              bubbles.join(' '),
              lastAt,
              Array.isArray(meta.topics) ? (meta.topics as string[]) : [],
              'neutral',
            );
            meta.streamed = true;
            this.sqlite
              .prepare('UPDATE messages SET meta_json = ? WHERE id = ?')
              .run(JSON.stringify(meta), row.message_id);
          }
        } else {
          this.sqlite
            .prepare("UPDATE deliveries SET status = 'partial', bubbles_json = ?, due_at = ? WHERE id = ?")
            .run(JSON.stringify(remaining), remaining[0]!.at, row.id);
        }
      }
      if (sent > 0) this.publishState(now);
      return sent;
    } finally {
      this.dispatchBusy = false;
    }
  }

  // ---------- 主动消息 ----------

  /** R4：事件后内心。每 5 条用户消息一次；与 tick 的 20–60 分钟节律分开（tick 用 20 分钟空闲门）。 */
  private async maybeEventInner(now: number, text: string): Promise<void> {
    if (!this.v4Config().enabled) return;
    if (incubationBlocked(this.sqlite, this.personaId).blocked) return;
    if (getCrisis(this.sqlite, this.personaId).phase === 'breakup') return;
    const key = `event_inner_count:${this.personaId}`;
    const row = this.sqlite.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as
      { value: string } | undefined;
    const count = Number(row?.value ?? 0) + 1;
    if (count < 5) {
      this.sqlite
        .prepare(
          'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        )
        .run(key, String(count));
      return;
    }
    this.sqlite
      .prepare(
        'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, '0');
    writeEventInner({
      sqlite: this.sqlite,
      personaId: this.personaId,
      now,
      card: this.card(),
      relation: this.relation(),
      mood: this.getMood(),
      life: this.lifeAt(now, this.getMood()),
      text,
    });
  }

  /** R5：联系人不是主人。走表达层（只带联系人最近 12 条 + 表面面具 + 独立 Bond），失败由 contactChat 回退模板。 */
  async contactReply(ctx: ContactChatContext): Promise<string | null> {
    const contact = ctx.contact;
    const contactStage = (contact.relation === 'family' ? 3 : 2) as 2 | 3;
    const relation = { ...this.relation(), stage: contactStage, petName: null, unresolved: [] };
    const base = this.buildBasePrompt({
      card: this.card(),
      region: this.region(),
      relation,
      mood: this.getMood(),
      now: ctx.now,
      interests: loadInterests(this.sqlite, this.personaId),
      memory: { l0: [], shards: [], cards: [], queryEntities: [] },
      memoryQuery: ctx.text,
    });
    base.relation = relation;
    base.stage = contactStage;
    base.face = 'public';
    base.enNaAllowed = false;
    base.allowSarcasm = false;
    base.v5Decide = undefined;
    base.v5Express = undefined;
    base.contactName = contact.name;
    base.contactRelation = contact.relation;
    const history = ctx.history
      .slice(-12)
      .map((h) => `${h.role === 'user' ? contact.name : '她'}：${h.text}`)
      .join('\n');
    const bond = ensureBond(this.sqlite, this.personaId, ctx.now, contact.id);
    base.contactBlock =
      `【联系人最近】\n${history || '（还没有聊过）'}\n` +
      `【你此刻对${contact.name}的表面】热度 ${ctx.mask.warmth.toFixed(2)} 交心 ${ctx.mask.disclosure.toFixed(2)} 顺从 ${ctx.mask.agreeableness.toFixed(2)} 客气 ${ctx.mask.formality.toFixed(2)}\n` +
      `【Bond】${bondSummary(bond)}\n` +
      `【真实看法（只影响语气，不要直接说出来，不要复述）】${contact.notes || '无'}`;
    base.extraSystem = `${base.extraSystem ?? ''}\n【联系人场景】你正在和${contact.name}（${contact.relation}）聊天；对方不是主人。不要提主人的私事、记忆、claims；不要提 AI/模型；真实看法只影响语气，不直接说。`;
    const disliked = /不喜欢|烦|表面|有用|忍着|不想理/u.test(contact.notes);
    const mask =
      ctx.mask.formality > 0.6
        ? ('客气' as const)
        : disliked && ctx.mask.warmth < 0.6
          ? ('冷淡' as const)
          : ('直接' as const);
    const decision: Decision = {
      saw: true,
      willReply: true,
      delaySeconds: 60,
      moodDelta: { valence: 0, arousal: 0 },
      sarcasmStage: 0,
      intent: `跟${contact.name}（${contact.relation}）聊天，按表面关系回应，不泄漏主人私事`,
      mask,
      bubbleCount: 1,
      targetLength: 'short',
      forbidden: ['主人', 'AI', '模型'],
      mustNotAnswer: false,
      callback: null,
      interestHint: null,
    };
    const sensitive = this.sensitiveWords();
    const cfg = this.identityConfig();
    const expr = await generateExpression(
      {
        llm: this.llm,
        modelReview: this.modelReview,
        temperature: cfg.model.temperatures.express,
        maxTokens: cfg.model.maxTokens,
      },
      {
        ...base,
        userText: ctx.text,
        decision,
        perception: undefined,
        extraHardWords: sensitive.hard,
        softWords: [],
        maskParams: {
          warmth: ctx.mask.warmth,
          sharpness: 1 - ctx.mask.agreeableness * 0.5,
          disclosure: ctx.mask.disclosure,
          dependence: 0,
          patience: 0.5,
        },
        safetyRedLine: redLineRequest(ctx.text) ? 'contact' : null,
      },
      { rng: seededRng(this.personaId, contact.id, String(ctx.now), 'contact-express') },
    );
    if (!expr.bubbles.length) return null;
    return expr.bubbles.join('\n');
  }

  private innerIdle(now: number): boolean {
    const last = this.sqlite
      .prepare('SELECT MAX(sent_at) AS ts FROM messages WHERE persona_id = ? AND sent_at IS NOT NULL')
      .get(this.personaId) as { ts: number | null } | undefined;
    if (!last?.ts) return true;
    return now - Number(last.ts) >= 20 * 60 * 1000;
  }

  private innerEligible(now: number): boolean {
    const row = this.sqlite.prepare('SELECT created_at FROM personas WHERE id = ?').get(this.personaId) as
      { created_at: number } | undefined;
    if (!row) return false;
    const userCount = Number(
      (
        this.sqlite
          .prepare(
            "SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND role = 'user' AND sent_at IS NOT NULL",
          )
          .get(this.personaId) as { c: number }
      ).c,
    );
    return now - Number(row.created_at) >= 3 * 86400000 || userCount >= 50;
  }

  /** BUILD 43.1：副模型做内心独白；失败/未配置时沿用规则先验 */
  private async tryBackstageInner(now: number): Promise<boolean> {
    if (!this.backstageLlm) return false;
    try {
      const bond = ensureBond(this.sqlite, this.personaId, now);
      const goals = listGoalsV5(this.sqlite, this.personaId).filter((g) => g.status === 'active');
      const recent = this.sqlite
        .prepare(
          'SELECT role, bubbles_json FROM messages WHERE persona_id = ? AND sent_at IS NOT NULL ORDER BY sent_at DESC, rowid DESC LIMIT 6',
        )
        .all(this.personaId) as { role: string; bubbles_json: string }[];
      const recentText = recent
        .reverse()
        .map((m) => {
          try {
            return `${m.role === 'user' ? '他' : '她'}：${(JSON.parse(m.bubbles_json) as string[]).join(' ')}`;
          } catch {
            return '';
          }
        })
        .filter(Boolean)
        .join('\n');
      const system =
        '你是 Almost Real 角色的大脑后台，只做内心独白，不是聊天回复。只输出 JSON：{"thought":"...","appraisal":{"desirability":-1到1,"fairness":-1到1,"agency":"self|other|circumstance","certainty":0到1,"urgency":0到1,"relevance":0到1},"emotion":{"valence":-1到1,"arousal":0到1,"irritation":0到1},"goal":{"type":"connection|reassurance|curiosity|control|autonomy|repair|revenge|exploration|display","intensity":0到1,"deadline":null},"action":"none|initiate|post_moment|ask_friend|change_profile|withdraw","reason":"..."}';
      const user = `【Bond】${bondSummary(bond)}\n【Goals】${
        goals
          .slice(0, 3)
          .map((g) => `${g.type}(${g.intensity.toFixed(2)})`)
          .join('；') || '暂无'
      }\n【最近】\n${recentText || '没有新消息'}\n【任务】她此刻不在聊天，只是在心里想。写一条有根据的独白；不要编造没发生过的具体事件。`;
      const res = await this.backstageLlm.chat({
        layer: 'inner_monologue',
        system,
        user,
        temperature: 0.9,
        maxTokens: 360,
        json: true,
      });
      const parsed = JSON.parse(res.text) as Partial<InnerThought> & {
        appraisal?: Partial<InnerThought['appraisal']>;
        emotion?: Partial<InnerThought['emotion']>;
        goal?: {
          type?: InnerThought['goal'] extends infer G ? (G extends { type: infer T } ? T : never) : never;
          intensity?: number;
        };
      };
      if (!parsed.thought || typeof parsed.thought !== 'string') return false;
      const action = ['none', 'initiate', 'post_moment', 'ask_friend', 'change_profile', 'withdraw'].includes(
        String(parsed.action ?? ''),
      )
        ? (parsed.action as InnerThought['action'])
        : 'none';
      const goalType = parsed.goal?.type ?? 'connection';
      const thought: InnerThought = {
        id: `im-llm-${randomUUID()}`,
        personaId: this.personaId,
        contactId: 'owner',
        ts: now,
        thought: parsed.thought.slice(0, 240),
        appraisal: {
          desirability: Number(parsed.appraisal?.desirability ?? 0),
          fairness: Number(parsed.appraisal?.fairness ?? 0),
          agency: (parsed.appraisal?.agency as InnerThought['appraisal']['agency']) ?? 'other',
          certainty: Number(parsed.appraisal?.certainty ?? 0.5),
          urgency: Number(parsed.appraisal?.urgency ?? 0.3),
          relevance: Number(parsed.appraisal?.relevance ?? 0.5),
        },
        emotion: {
          valence: Number(parsed.emotion?.valence ?? this.getMood().valence),
          arousal: Number(parsed.emotion?.arousal ?? this.getMood().arousal),
          irritation: Number(parsed.emotion?.irritation ?? this.getMood().irritation),
        },
        goal: {
          type: goalType,
          intensity: Math.max(0, Math.min(1, Number(parsed.goal?.intensity ?? 0.5))),
          deadline: null,
        },
        action,
        reason: String(parsed.reason ?? '副模型内心独白'),
      };
      addInnerThought(this.sqlite, this.personaId, thought);
      return true;
    } catch (err) {
      // 后台模型失败不得中断 tick；规则先验已经跑过
      this.logIntervention('inner_llm_failed', { message: (err as Error).message });
      return false;
    }
  }

  private async maybeInnerInitiate(now: number): Promise<number> {
    if (getCrisis(this.sqlite, this.personaId).phase === 'breakup') return 0;
    if (!this.capabilityInfo().capabilities.proactive) return 0;
    const consumed = lastConsumedInner(this.sqlite, this.personaId);
    const pending = pendingInitiates(this.sqlite, this.personaId, consumed, 3);
    if (pending.length === 0) return 0;
    let sent = 0;
    for (const thought of pending) {
      const mood = this.getMood();
      if (mood.irritation > 0.7) break;
      const card = this.card();
      const region = this.region();
      const relation = this.relation();
      const interests = loadInterests(this.sqlite, this.personaId);
      const text = thought.thought.slice(0, 40);
      const memory = retrieveMemory(
        this.sqlite,
        this.personaId,
        text,
        now,
        dictionaryFor(card, region, interests),
      );
      const base = this.buildBasePrompt({
        card,
        region,
        relation,
        mood,
        now,
        interests,
        memory,
        memoryQuery: text,
      });
      const decision: Decision = {
        saw: true,
        willReply: true,
        delaySeconds: 5,
        moodDelta: { valence: 0, arousal: 0 },
        sarcasmStage: mood.sarcasmStage,
        intent: `主动开口 分享：${text}`,
        mask: '直接',
        bubbleCount: 1,
        targetLength: 'short',
        forbidden: [],
        mustNotAnswer: false,
        callback: null,
        interestHint: null,
        propensity: 0.7,
        goalServed: thought.goal?.type ?? null,
        reason: thought.reason,
      };
      const sensitive = this.sensitiveWords();
      const expr = await generateExpression(
        {
          llm: this.llm,
          modelReview: this.modelReview,
          temperature: this.identityConfig().model.temperatures.express,
          maxTokens: this.identityConfig().model.maxTokens,
        },
        {
          ...base,
          userText: '',
          decision,
          proactive: true,
          perception: undefined,
          extraHardWords: sensitive.hard,
          softWords: sensitive.soft,
          maskParams: maskParamsForConfig(this.identityConfig(), base.face),
        },
        { rng: seededRng(this.personaId, thought.id, 'inner-initiate-express') },
      );
      let out = expr.bubbles.join(' ').trim();
      if (!out) {
        consumeInnerAction(this.sqlite, this.personaId, thought.ts);
        continue;
      }
      if (Array.from(out).length > 25) out = Array.from(out).slice(0, 25).join('');
      await this.scheduleAssistantMessage({
        bubbles: [out],
        decision,
        review: expr.review,
        generatedBy: expr.generatedBy,
        readAt: now,
        now,
        replyTo: null,
        proactive: true,
        topics: ['inner_initiative'],
        seedId: undefined,
        proactiveDate: dayKey(now),
        inner: expr.inner,
        promptTokens: expr.promptTokens,
        latencyMs: expr.latencyMs,
        innerAction: true,
      });
      consumeInnerAction(this.sqlite, this.personaId, thought.ts);
      sent += 1;
    }
    return sent;
  }

  async maybeProactive(now: number): Promise<number> {
    if (getCrisis(this.sqlite, this.personaId).phase === 'breakup') return 0;
    if (!this.capabilityInfo().capabilities.proactive) return 0;
    const relation = this.relation();
    const date = dayKey(now);
    const cfg = this.identityConfig();
    let slots = proactiveSlotsForDay(this.personaId, date, relation.stage);
    if (slots.length === 0) return 0;
    const factor = 0.5 + cfg.personality.relationshipSliders.proactiveFrequency;
    const effectiveCount = Math.min(
      slots.length,
      Math.max(relation.stage >= 3 ? 1 : 0, Math.round(slots.length * factor)),
    );
    slots = slots.slice(0, effectiveCount);
    if (slots.length === 0) return 0;
    const planned = Number(
      (
        this.sqlite
          .prepare(
            `SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND role = 'assistant'
             AND meta_json LIKE '%"proactive":true%' AND meta_json LIKE ?`,
          )
          .get(this.personaId, `%"proactiveDate":"${date}"%`) as { c: number }
      ).c,
    );
    if (planned >= slots.length) return 0;
    const nextSlot = slots[planned]!;
    if (now < nextSlot) return 0;
    const mood = this.getMood();
    if (mood.irritation > 0.5 || isInCooldown(mood, now)) return 0;

    const seed = pickProactiveSeed(this.sqlite, this.personaId, date, now);
    if (!seed) return 0;

    const card = this.card();
    const region = this.region();
    const interests = loadInterests(this.sqlite, this.personaId);
    const memory = retrieveMemory(
      this.sqlite,
      this.personaId,
      seed.text,
      now,
      dictionaryFor(card, region, interests),
    );
    const base = this.buildBasePrompt({
      card,
      region,
      relation,
      mood,
      now,
      interests,
      memory,
      memoryQuery: seed.text,
    });
    const decision: Decision = {
      saw: true,
      willReply: true,
      delaySeconds: 5,
      moodDelta: { valence: 0.02, arousal: 0 },
      sarcasmStage: mood.sarcasmStage,
      intent: `主动开口 分享：${seed.text}`,
      mask: '直接',
      bubbleCount: 1,
      targetLength: 'mid',
      forbidden: [],
      mustNotAnswer: false,
      callback: null,
      interestHint: null,
      antiDesign: null,
    };
    const sensitive = this.sensitiveWords();
    const expr = await generateExpression(
      {
        llm: this.llm,
        modelReview: this.modelReview,
        temperature: cfg.model.temperatures.express,
        maxTokens: cfg.model.maxTokens,
      },
      {
        ...base,
        userText: '',
        decision,
        proactive: true,
        perception: undefined,
        extraHardWords: sensitive.hard,
        softWords: sensitive.soft,
        maskParams: maskParamsForConfig(cfg, base.face),
      },
      { rng: seededRng(this.personaId, seed.id, 'proactive-express') },
    );
    let text = expr.bubbles.join(' ').trim();
    if (!text) return 0;
    if (text.length > 25) text = Array.from(text).slice(0, 25).join('');
    markSeedUsed(this.sqlite, seed.id);
    await this.scheduleAssistantMessage({
      bubbles: [text],
      decision,
      review: expr.review,
      generatedBy: expr.generatedBy,
      readAt: now,
      now,
      replyTo: null,
      proactive: true,
      topics: [seed.source],
      seedId: seed.id,
      proactiveDate: date,
      inner: expr.inner,
      promptTokens: expr.promptTokens,
      latencyMs: expr.latencyMs,
    });
    return 1;
  }

  // ---------- tick ----------

  async tick(now: number = Date.now()): Promise<TickSummary> {
    if (this.tickBusy) {
      return {
        now,
        ensured: [],
        read: 0,
        replied: 0,
        delivered: 0,
        proactive: 0,
        sealed: 0,
        compressed: 0,
        fuzzy: 0,
        weekly: false,
        busy: true,
      };
    }
    this.tickBusy = true;
    this.repliedInTick = 0;
    try {
      const ensured: string[] = [];
      const today = dayKey(now);
      this.ensureDay(today, now);
      ensured.push(today);
      if (minuteOfDay(now) >= 10) {
        const tomorrow = addDays(today, 1);
        this.ensureDay(tomorrow, now);
        ensured.push(tomorrow);
      }
      this.advanceLife(now);
      if (getCrisis(this.sqlite, this.personaId).phase === 'breakup')
        applyBreakupEffects(this.sqlite, this.personaId, now);
      const paused = this.sqlite
        .prepare('SELECT value FROM app_settings WHERE key = ?')
        .get(`paused:${this.personaId}`) as { value: string } | undefined;
      const read = paused?.value === '1' ? 0 : await this.processReads(now);
      const delivered = await this.dispatchDue(now);
      await this.maybeStageFollowUp(now);
      let proactive = paused?.value === '1' ? 0 : await this.maybeProactive(now);
      if (
        paused?.value !== '1' &&
        !incubationBlocked(this.sqlite, this.personaId).blocked &&
        this.v4Config().enabled &&
        this.innerEligible(now) &&
        this.innerIdle(now)
      ) {
        const inner = runInnerLoop({
          sqlite: this.sqlite,
          personaId: this.personaId,
          now,
          card: this.card(),
          relation: this.relation(),
          mood: this.getMood(),
          life: this.lifeAt(now, this.getMood()),
        });
        let backstageInner = false;
        if (this.backstageLlm) backstageInner = await this.tryBackstageInner(now);
        if (inner.count > 0 || backstageInner) proactive += await this.maybeInnerInitiate(now);
      }
      this.ensureMoodCause(now);
      await this.maybeUpdateSelfModel(now);
      const goals = runGoalEngine(this.sqlite, this.personaId, now);
      const demandsRaised = raiseDueDemands(this.sqlite, this.personaId, now);
      const compressed = compressOldStream(this.sqlite, this.personaId, now);
      const fuzzy = applyFuzzyForgotten(this.sqlite, this.personaId, now);
      let weekly = false;
      const week = weekKey(now);
      const hasWeek = this.sqlite
        .prepare('SELECT 1 FROM weekly_summaries WHERE persona_id = ? AND week = ?')
        .get(this.personaId, week);
      if (!hasWeek && (weekdayOf(today) !== 1 || minuteOfDay(now) >= 10)) {
        runWeeklyMaintenance(this.sqlite, this.personaId, now);
        weekly = true;
      }
      return {
        now,
        ensured,
        read,
        replied: this.repliedInTick,
        delivered,
        proactive,
        sealed: 0,
        compressed,
        fuzzy,
        weekly,
        goals,
        demandsRaised,
      };
    } finally {
      this.tickBusy = false;
    }
  }

  publishState(now: number): void {
    this.publish({ type: 'state', data: this.getState(now) as unknown as Record<string, unknown>, at: now });
  }

  getState(now: number = Date.now()): StateSnapshot {
    const card = this.card();
    const relation = this.relation();
    const mood = this.getMood();
    const life = this.lifeAt(now, mood);
    const loaded = this.loadedConfig();
    const cfg = loaded.config;
    const capInfo = this.capabilityInfo();
    const rows = this.sqlite
      .prepare(
        `SELECT id, role, bubbles_json, sent_at, delivered_at, read_at, meta_json FROM messages
         WHERE persona_id = ? AND sent_at IS NOT NULL ORDER BY sent_at DESC, rowid DESC LIMIT 200`,
      )
      .all(this.personaId) as Record<string, unknown>[];
    const partialRows = this.sqlite
      .prepare("SELECT message_id, bubbles_json FROM deliveries WHERE status IN ('pending','partial')")
      .all() as { message_id: string; bubbles_json: string }[];
    const partialByMessage = new Map<string, { remaining: number; total: number }>();
    for (const p of partialRows) {
      try {
        const arr = JSON.parse(p.bubbles_json) as DeliveryPlanEntry[];
        const total = arr[0]?.total ?? arr.length;
        partialByMessage.set(p.message_id, { remaining: arr.length, total });
      } catch {
        // ignore
      }
    }
    const messages: StateMessage[] = rows
      .map((row) => {
        let meta: Record<string, any> = {};
        try {
          meta = JSON.parse(String(row.meta_json ?? '{}')) as Record<string, any>;
        } catch {
          meta = {};
        }
        const fullBubbles = JSON.parse(String(row.bubbles_json ?? '[]')) as string[];
        const partial = partialByMessage.get(String(row.id));
        const bubbles =
          row.role === 'assistant' && partial && partial.remaining < partial.total
            ? fullBubbles.slice(0, Math.max(0, partial.total - partial.remaining))
            : fullBubbles;
        return {
          id: String(row.id),
          role: String(row.role),
          bubbles,
          sentAt: row.sent_at === null ? null : Number(row.sent_at),
          deliveredAt: row.delivered_at === null ? null : Number(row.delivered_at),
          readAt: row.read_at === null ? null : Number(row.read_at),
          meta: {
            proactive: meta.proactive === true ? true : undefined,
            noReply: meta.noReply === true ? true : undefined,
            mask: typeof meta.decision?.mask === 'string' ? meta.decision.mask : undefined,
            generatedBy: typeof meta.generatedBy === 'string' ? meta.generatedBy : undefined,
            reviewOk: meta.review?.ok === true ? true : undefined,
            antiDesign: typeof meta.antiDesign === 'string' ? meta.antiDesign : null,
            readNoReply: meta.readNoReply === true ? true : undefined,
            goalMove: meta.goalMove === true ? true : undefined,
            followUp: meta.followUp === true ? true : undefined,
            incubationFirst: meta.incubationFirst === true ? true : undefined,
          },
        };
      })
      .filter((m) => m.bubbles.length > 0)
      .reverse();
    const pending = this.sqlite
      .prepare("SELECT COUNT(*) AS c FROM deliveries WHERE status IN ('pending','partial')")
      .get() as { c: number };
    return {
      serverNow: now,
      persona: {
        id: card.id,
        name: card.name,
        age: card.age,
        city: card.city,
        district: card.district,
        job: card.job,
        relation: relationLabelForStage(relation.stage),
      },
      relation: {
        stage: relation.stage,
        stageName: ['陌生', '认识', '朋友', '暧昧', '恋人', '稳定'][relation.stage] ?? '陌生',
        xp: Math.round(relation.xp * 10) / 10,
        trust: relation.trust,
        security: relation.security,
        irritation: relation.irritation,
        gates: relation.gates,
        unresolved: relation.unresolved,
        petName: relation.stage >= 3 ? relation.petName : null,
        nextStageXp: relation.stage < 5 ? STAGE_XP_THRESHOLDS[relation.stage + 1]! : null,
      },
      mood,
      life: {
        ts: life.ts,
        location: life.location,
        activity: life.activity,
        energy: life.energy,
        health: life.health,
        cycleDay: life.cycleDay,
        sleepDebt: life.sleepDebt,
        mood: life.mood,
      },
      messages,
      pendingDeliveries: Number(pending.c),
      provider: this.llm.providerName,
      version: '3.5.0',
      platform: capInfo.platform,
      capabilities: capInfo.capabilities,
      deviationCount: loaded.deviations.length,
      onboardingCompleted: cfg.onboarding.completed,
      model: {
        provider: cfg.model.provider,
        model: cfg.model.model,
        costCapReached: this.llm.costCapReached(),
        dailyCostCapCny: cfg.model.dailyCostCapCny,
      },
    };
  }

  // ---------- 调试 ----------

  async replay(messageId: string, now: number = Date.now()): Promise<Record<string, unknown> | null> {
    const row = this.sqlite
      .prepare('SELECT * FROM messages WHERE id = ? AND persona_id = ?')
      .get(messageId, this.personaId) as Record<string, any> | undefined;
    if (!row) return null;
    const card = this.card();
    const region = this.region();
    const relation = this.relation();
    const mood = this.getMood();
    const interests = loadInterests(this.sqlite, this.personaId);
    const memoryQuery = row.role === 'user' ? (JSON.parse(row.bubbles_json) as string[]).join(' ') : '';
    const memory = retrieveMemory(
      this.sqlite,
      this.personaId,
      memoryQuery || String(row.meta_json ?? ''),
      now,
      dictionaryFor(card, region, interests),
    );
    const base = this.buildBasePrompt({ card, region, relation, mood, now, interests, memory, memoryQuery });
    if (row.role === 'user') {
      const text = (JSON.parse(row.bubbles_json) as string[]).join(' ');
      const perception = perceive(text, {
        card,
        region,
        interests,
        now,
        userCity: userCityFromCard(this.sqlite, this.personaId),
      });
      const result = await makeDecision(
        { llm: this.llm },
        { ...base, userText: text, perception },
        { antiDesign: null, rng: seededRng(messageId, 'replay') },
      );
      const retrieval = memory.shards.map((s) => ({
        shardId: s.shard.id,
        title: s.shard.title,
        usage: s.usage,
        score: s.score,
        reasons: s.reasons,
      }));
      if (!result.decision.willReply) {
        return {
          messageId,
          role: 'user',
          decision: result.decision,
          bubbles: [],
          review: { ok: true, issues: [], hardFail: false },
          generatedBy: result.generatedBy,
          steps: {
            perception: this.publicPerception(perception),
            retrieval,
            decision: result.decision,
            expression: { bubbles: [] },
            review: { ok: true, issues: [], hardFail: false },
          },
        };
      }
      const cfg = this.identityConfig();
      const sensitive = this.sensitiveWords();
      const expr = await generateExpression(
        {
          llm: this.llm,
          modelReview: this.modelReview,
          temperature: cfg.model.temperatures.express,
          maxTokens: cfg.model.maxTokens,
        },
        {
          ...base,
          userText: text,
          decision: result.decision,
          perception,
          extraHardWords: sensitive.hard,
          softWords: sensitive.soft,
          maskParams: maskParamsForConfig(cfg, base.face),
        },
        { rng: seededRng(messageId, 'replay-express') },
      );
      return {
        messageId,
        role: 'user',
        decision: result.decision,
        bubbles: expr.bubbles,
        review: expr.review,
        generatedBy: expr.generatedBy,
        steps: {
          perception: this.publicPerception(perception),
          retrieval,
          decision: result.decision,
          expression: { bubbles: expr.bubbles },
          review: expr.review,
        },
      };
    }
    const meta = JSON.parse(String(row.meta_json ?? '{}')) as { decision?: Decision; replyTo?: string };
    if (!meta.decision) return { messageId, role: row.role, error: 'no_decision_meta' };
    const cfg = this.identityConfig();
    const sensitive = this.sensitiveWords();
    const retrieval = memory.shards.map((s) => ({
      shardId: s.shard.id,
      title: s.shard.title,
      usage: s.usage,
      score: s.score,
      reasons: s.reasons,
    }));
    const expr = await generateExpression(
      {
        llm: this.llm,
        modelReview: this.modelReview,
        temperature: cfg.model.temperatures.express,
        maxTokens: cfg.model.maxTokens,
      },
      {
        ...base,
        userText: '',
        decision: meta.decision,
        proactive: Boolean((meta as any).proactive),
        extraHardWords: sensitive.hard,
        softWords: sensitive.soft,
        maskParams: maskParamsForConfig(cfg, base.face),
      },
      { rng: seededRng(messageId, 'replay-express') },
    );
    return {
      messageId,
      role: row.role,
      decision: meta.decision,
      bubbles: expr.bubbles,
      review: expr.review,
      generatedBy: expr.generatedBy,
      steps: {
        retrieval,
        decision: meta.decision,
        expression: { bubbles: expr.bubbles },
        review: expr.review,
      },
    };
  }

  private publicPerception(p: ReturnType<typeof perceive>): Record<string, unknown> {
    return {
      text: p.text,
      entities: p.entities,
      topics: p.topics,
      sentiment: p.sentiment,
      emotion: p.emotion,
      question: p.question,
      mentionsOtherWoman: p.mentionsOtherWoman,
      mentionComparison: p.mentionComparison,
      lateNight: p.lateNight,
      correction: p.correction,
      repair: p.repair,
      deepInterestHits: p.deepInterestHits,
      shallowInterestHits: p.shallowInterestHits,
      regionMentions: p.regionMentions,
    };
  }

  forceMood(patch: Partial<Mood>): Mood {
    const mood = clampMood({ ...this.getMood(), ...patch });
    this.saveMood(mood, Date.now());
    return mood;
  }

  constitutionText(): string {
    const interests = loadInterests(this.sqlite, this.personaId);
    return buildConstitution({
      card: this.card(),
      stage: this.relation().stage,
      interests: interests.map((i) => ({
        node: i.node,
        depth: i.depth,
        weight: i.weight,
        source: i.source,
        lastTouched: i.lastTouched,
      })),
    });
  }

  /** 提示词渲染预览：与真实调用使用同一套提示词装配，token 用同一估算器 */
  previewPrompt(
    kind: 'decide' | 'express',
    text: string,
    now: number = Date.now(),
  ): {
    kind: string;
    system: string;
    user: string;
    tokens: number;
    model: string;
    provider: string;
    sections: string[];
  } {
    const card = this.card();
    const region = this.region();
    const relation = this.relation();
    const mood = this.getMood();
    const interests = loadInterests(this.sqlite, this.personaId);
    const memory = retrieveMemory(
      this.sqlite,
      this.personaId,
      text,
      now,
      dictionaryFor(card, region, interests),
    );
    const base = this.buildBasePrompt({
      card,
      region,
      relation,
      mood,
      now,
      interests,
      memory,
      memoryQuery: text,
    });
    const perception = perceive(text, {
      card,
      region,
      interests,
      now,
      userCity: userCityFromCard(this.sqlite, this.personaId),
    });
    const cfg = this.identityConfig();
    const sensitive = this.sensitiveWords();
    if (kind === 'decide') {
      const input: DecidePromptInput = { ...base, userText: text, perception };
      const system = buildDecideSystem(input);
      const user = buildDecideUser(input);
      return {
        kind,
        system,
        user,
        tokens: estimateTokens(system + user),
        model: cfg.model.model,
        provider: cfg.model.provider,
        sections: sectionsOf(system, user),
      };
    }
    const decision = fallbackDecision(
      { ...base, userText: text, perception },
      seededRng(this.personaId, 'preview'),
    );
    const input: ExpressPromptInput = {
      ...base,
      userText: text,
      decision,
      perception,
      extraHardWords: sensitive.hard,
      softWords: sensitive.soft,
      maskParams: maskParamsForConfig(cfg, base.face),
    };
    const system = buildExpressSystem(input);
    const user = buildExpressUser(input);
    return {
      kind,
      system,
      user,
      tokens: estimateTokens(system + user),
      model: cfg.model.model,
      provider: cfg.model.provider,
      sections: sectionsOf(system, user),
    };
  }

  /** 调试：模拟 N 天（每天 6 个时间点），返回时间线、消息量、成本、关系变化 */
  async simulateDays(days: number, startNow: number = Date.now()): Promise<Record<string, unknown>> {
    const n = Math.max(1, Math.min(60, Math.floor(days)));
    const firstDay = addDays(dayKey(startNow), 1);
    const messagesBefore = Number(
      (
        this.sqlite
          .prepare('SELECT COUNT(*) AS c FROM messages WHERE persona_id = ?')
          .get(this.personaId) as { c: number }
      ).c,
    );
    const costBefore = Number(
      (
        this.sqlite
          .prepare(
            'SELECT COALESCE(SUM(cost_cny),0) AS c FROM llm_calls WHERE persona_id = ? OR persona_id IS NULL',
          )
          .get(this.personaId) as { c: number }
      ).c,
    );
    const timeline: Record<string, unknown>[] = [];
    const minutes = [9 * 60, 11 * 60 + 30, 14 * 60, 17 * 60, 20 * 60];
    for (let d = 0; d < n; d++) {
      const date = addDays(firstDay, d);
      for (const m of minutes) {
        await this.tick(dateAt(date, m));
      }
      const dayStart = dateAt(date, 0);
      const dayEnd = dateAt(addDays(date, 1), 0);
      const msgCount = Number(
        (
          this.sqlite
            .prepare(
              'SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND sent_at >= ? AND sent_at < ?',
            )
            .get(this.personaId, dayStart, dayEnd) as { c: number }
        ).c,
      );
      const rel = this.relation();
      timeline.push({
        date,
        messages: msgCount,
        stage: rel.stage,
        xp: Math.round(rel.xp * 10) / 10,
        moodIrritation: Math.round(this.getMood().irritation * 1000) / 1000,
      });
    }
    const messagesAfter = Number(
      (
        this.sqlite
          .prepare('SELECT COUNT(*) AS c FROM messages WHERE persona_id = ?')
          .get(this.personaId) as { c: number }
      ).c,
    );
    const costAfter = Number(
      (
        this.sqlite
          .prepare(
            'SELECT COALESCE(SUM(cost_cny),0) AS c FROM llm_calls WHERE persona_id = ? OR persona_id IS NULL',
          )
          .get(this.personaId) as { c: number }
      ).c,
    );
    return {
      days: n,
      firstDay,
      timeline,
      messages: messagesAfter - messagesBefore,
      costCny: Math.round((costAfter - costBefore) * 1e6) / 1e6,
      relation: this.relation(),
    };
  }

  /** R3：孵化完成的第一条也走排期 + deliveries + adapter，不再直接 INSERT messages */
  scheduleIncubationFirstMessage(
    text: string,
    now: number = Date.now(),
  ): Promise<{ messageId: string; dueAt: number }> {
    const decision: Decision = {
      saw: true,
      willReply: true,
      delaySeconds: 5,
      moodDelta: { valence: 0, arousal: 0 },
      sarcasmStage: 0,
      intent: '孵化完成后的第一条消息',
      mask: '直接',
      bubbleCount: 1,
      targetLength: 'short',
      forbidden: [],
      mustNotAnswer: false,
      callback: null,
      interestHint: null,
    };
    return this.scheduleAssistantMessage({
      bubbles: [text],
      decision,
      review: { ok: true, hardFail: false, issues: [] },
      generatedBy: 'incubation',
      readAt: now,
      now,
      replyTo: null,
      proactive: false,
      topics: ['开场'],
      incubationFirst: true,
    });
  }

  async forceSelfModelUpdate(now: number = Date.now()): Promise<Record<string, unknown> | null> {
    await this.maybeUpdateSelfModel(now, true);
    return (selfModelFor(this.sqlite, this.personaId) as Record<string, unknown> | null) ?? null;
  }

  mindSnapshot(now: number = Date.now()): Record<string, unknown> {
    const state = this.getState(now);
    const loaded = this.loadedConfig();
    const cfg = loaded.config;
    const v4 = v4ConfigOf(cfg);
    const latestRows = this.sqlite
      .prepare(
        "SELECT id, role, bubbles_json, sent_at, meta_json FROM messages WHERE persona_id = ? AND role = 'assistant' ORDER BY sent_at DESC, rowid DESC LIMIT 20",
      )
      .all(this.personaId) as {
      id: string;
      role: string;
      bubbles_json: string;
      sent_at: number | null;
      meta_json: string;
    }[];
    const latestTurn = this.sqlite
      .prepare('SELECT message_id FROM mind_turns WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(this.personaId) as { message_id: string } | undefined;
    let latest =
      latestRows.find((r) => r.id === latestTurn?.message_id) ??
      latestRows.find((r) => {
        try {
          const meta = JSON.parse(r.meta_json || '{}') as Record<string, unknown>;
          return Boolean(meta.decision);
        } catch {
          return false;
        }
      });
    if (!latest) latest = latestRows[0];
    const turnRow = this.sqlite
      .prepare(
        'SELECT inner, prompt_tokens, latency_ms FROM mind_turns WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1',
      )
      .get(this.personaId) as
      { inner: string; prompt_tokens: number | null; latency_ms: number | null } | undefined;
    let meta: Record<string, any> = {};
    if (latest) {
      try {
        meta = JSON.parse(latest.meta_json || '{}') as Record<string, any>;
      } catch {
        meta = {};
      }
    }
    const lastUser = this.sqlite
      .prepare(
        "SELECT bubbles_json, sent_at FROM messages WHERE persona_id = ? AND role = 'user' AND sent_at IS NOT NULL ORDER BY sent_at DESC, rowid DESC LIMIT 1",
      )
      .get(this.personaId) as { bubbles_json: string; sent_at: number } | undefined;
    const userText = lastUser ? (JSON.parse(lastUser.bubbles_json) as string[]).join(' ') : '';
    const interests = loadInterests(this.sqlite, this.personaId);
    const memory = userText
      ? retrieveMemory(
          this.sqlite,
          this.personaId,
          userText,
          now,
          dictionaryFor(this.card(), this.region(), interests),
        )
      : { l0: [], shards: [], cards: [], queryEntities: [] };
    const preview = userText ? this.previewPrompt('decide', userText, now) : null;
    const l0 = this.sqlite
      .prepare(
        'SELECT ts, role, gist, emotion FROM session_stream WHERE persona_id = ? ORDER BY ts DESC LIMIT 10',
      )
      .all(this.personaId) as Record<string, unknown>[];
    const decision = meta.decision ?? null;
    const reasons: string[] = [];
    if (decision) {
      reasons.push(decision.willReply === false ? '决定不回（宪法权利/阶段节奏/情绪）' : '决定回复');
      reasons.push(
        `方式：${decision.mask ?? '直接'}；长度：${decision.targetLength ?? 'short'}；条数：${decision.bubbleCount ?? 1}`,
      );
      reasons.push(`延迟：${decision.delaySeconds ?? 0} 秒；反设计：${decision.antiDesign ?? '无'}`);
    }
    if (meta.noReply) reasons.push('已读不回（不是客服，不必秒回）');
    if (meta.followUp) reasons.push('间隔一段时间后追问');
    const selfModel = selfModelFor(this.sqlite, this.personaId);
    const causes = moodCauseStats(this.sqlite, this.personaId, 7);
    const secrets = secretsForPersona(this.sqlite, this.personaId).map((s) => ({
      topic: s.topic,
      revealed: relationEligible(
        state.relation.stage,
        state.relation.trust,
        Number(s.minStage),
        Number(s.minTrust),
      ),
      minStage: s.minStage,
      minTrust: s.minTrust,
      revealStyle: s.revealStyle,
    }));
    const v5context = buildV5Context({
      sqlite: this.sqlite,
      personaId: this.personaId,
      text: userText,
      now,
      relation: this.relation(),
      mood: this.getMood(),
      life: this.lifeAt(now, this.getMood()),
      card: this.card(),
      complexity: v4.complexity,
      record: false,
    });
    const latestInner = recentInner(this.sqlite, this.personaId, 5);
    const v5 = {
      bond: v5context.bond,
      bond_summary: bondSummary(v5context.bond),
      propensity: meta.v5?.propensity ?? v5context.propensity,
      cold_start: v5context.coldStart,
      last_appraisal: meta.v5?.appraisal ?? v5context.appraisal,
      last_event: meta.v5?.event ?? v5context.event,
      choice_reason:
        meta.v5?.choice_reason ?? propensityReason(v5context.bond, v5context.appraisal, v5context.propensity),
      goal_served: meta.v5?.goal_served ?? v5context.currentGoal?.type ?? null,
      goals: listGoalsV5(this.sqlite, this.personaId).filter((g) => g.status === 'active'),
      inner_recent: latestInner.map((i) => ({
        ts: i.ts,
        thought: i.thought,
        appraisal: i.appraisal,
        goal: i.goal,
        action: i.action,
        reason: i.reason,
      })),
      inner_chain: latestInner.at(-1)
        ? {
            thought: latestInner.at(-1)!.thought,
            appraisal: latestInner.at(-1)!.appraisal,
            goal: latestInner.at(-1)!.goal,
            action: latestInner.at(-1)!.action,
            reason: latestInner.at(-1)!.reason,
          }
        : null,
      claims: allClaims(this.sqlite, this.personaId).map((c) => ({
        id: c.id,
        claim: c.claim,
        truth: c.truth,
        motive: c.motive,
        risk: c.risk,
        status: c.status,
        exposedAt: c.exposedAt,
      })),
      crisis: getCrisis(this.sqlite, this.personaId),
      flaws: this.card().flaws ?? null,
      contact_masks: this.sqlite
        .prepare('SELECT * FROM contact_masks WHERE persona_id = ?')
        .all(this.personaId),
      cold_start_prior: {
        message_count: v5context.messageCount,
        prior: v5context.prior,
      },
      last_search: meta.v5?.search ?? null,
    };
    return {
      personaId: this.personaId,
      generatedAt: now,
      state,
      v5,
      mind: {
        inner: turnRow?.inner ?? null,
        decision,
        reasons,
        review: meta.review ?? null,
        generatedBy: meta.generatedBy ?? null,
        latestMessageId: latest?.id ?? null,
        latestBubbles: latest ? (JSON.parse(latest.bubbles_json) as string[]) : [],
        delaySeconds: meta.delaySeconds ?? null,
        proactive: meta.proactive === true,
        followUp: meta.followUp === true,
        noReply: meta.noReply === true,
        thinkingChainNote: '展示 inner + 决策 JSON，不是模型原始思维链；表达层关闭了 thinking。',
      },
      context: {
        l0: l0.reverse().map((r) => ({ ts: r.ts, role: r.role, gist: r.gist, emotion: r.emotion })),
        shards: memory.shards.map((s) => ({
          id: s.shard.id,
          title: s.shard.title,
          usage: s.usage,
          score: s.score,
          reasons: s.reasons,
        })),
        cards: memory.cards.map((c) => ({ id: c.id, kind: c.kind, content: c.content })),
        tokenBudget: 4000,
        tokenUsed: preview?.tokens ?? null,
        actualPromptTokens: turnRow?.prompt_tokens ?? meta.promptTokens ?? null,
        actualLatencyMs: turnRow?.latency_ms ?? meta.latencyMs ?? null,
        systemPromptExposed: false,
      },
      selfModel,
      agency: v4.agency,
      complexity: v4.complexity,
      secrets,
      moodCauses: causes,
      knowledgeCount: Number(
        (
          this.sqlite
            .prepare('SELECT COUNT(*) AS c FROM user_knowledge WHERE persona_id = ?')
            .get(this.personaId) as { c: number }
        ).c,
      ),
      incubation:
        this.sqlite
          .prepare(
            'SELECT id, status, stage, progress, ends_at FROM incubation_jobs WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1',
          )
          .get(this.personaId) ?? null,
      version: '5.1.0',
    };
  }

  forceStage(stage: Stage, now: number = Date.now()): Relation {
    const relation = forceStagePure(this.relation(), stage);
    this.saveRelation(relation);
    if (this.v4CurveActive()) {
      this.sqlite
        .prepare('DELETE FROM phone_checks WHERE persona_id = ? AND date >= ?')
        .run(this.personaId, dayKey(now));
    }
    return relation;
  }

  getCost(now: number): Record<string, unknown> {
    const todayStart = startOfDay(now);
    const todayEnd = endOfDay(now);
    const total = this.sqlite
      .prepare(
        'SELECT COALESCE(SUM(cost_cny),0) AS cost, COUNT(*) AS calls, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS fails FROM llm_calls',
      )
      .get() as { cost: number; calls: number; fails: number };
    const today = this.sqlite
      .prepare(
        'SELECT COALESCE(SUM(cost_cny),0) AS cost, COUNT(*) AS calls FROM llm_calls WHERE ts >= ? AND ts < ?',
      )
      .get(todayStart, todayEnd) as { cost: number; calls: number };
    const byLayer = this.sqlite
      .prepare(
        'SELECT layer, COUNT(*) AS calls, COALESCE(SUM(cost_cny),0) AS cost, COALESCE(SUM(prompt_tokens),0) AS prompt_tokens, COALESCE(SUM(completion_tokens),0) AS completion_tokens FROM llm_calls WHERE ts >= ? AND ts < ? GROUP BY layer',
      )
      .all(todayStart, todayEnd) as {
      layer: string;
      calls: number;
      cost: number;
      prompt_tokens: number;
      completion_tokens: number;
    }[];
    const personaToday = this.sqlite
      .prepare(
        `SELECT COALESCE(SUM(cost_cny),0) AS cost, COUNT(*) AS calls FROM llm_calls
         WHERE ts >= ? AND ts < ? AND (persona_id = ? OR persona_id IS NULL)`,
      )
      .get(todayStart, todayEnd, this.personaId) as { cost: number; calls: number };
    const byModel = this.sqlite
      .prepare(
        `SELECT model, COUNT(*) AS calls, COALESCE(SUM(cost_cny),0) AS cost FROM llm_calls
         WHERE ts >= ? AND ts < ? GROUP BY model ORDER BY cost DESC`,
      )
      .all(now - 7 * 86400000, now) as { model: string; calls: number; cost: number }[];
    const byDay = this.sqlite
      .prepare(
        `SELECT date(ts / 1000, 'unixepoch', '+8 hours') AS day, COUNT(*) AS calls,
                COALESCE(SUM(cost_cny),0) AS cost FROM llm_calls
         WHERE ts >= ? GROUP BY day ORDER BY day DESC LIMIT 14`,
      )
      .all(now - 14 * 86400000) as { day: string; calls: number; cost: number }[];
    const replies = Number(
      (
        this.sqlite
          .prepare(
            "SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND role = 'assistant' AND meta_json LIKE '%\"decision\"%'",
          )
          .get(this.personaId) as { c: number }
      ).c,
    );
    const avgPerReply = replies > 0 ? Number(total.cost) / replies : 0;
    const cfg = this.identityConfig();
    return {
      provider: this.llm.providerName,
      model: this.llm.model,
      personaId: this.personaId,
      mock: this.llm.providerName === 'mock',
      personaTodayCostCny: Number(personaToday.cost),
      personaTodayCalls: Number(personaToday.calls),
      dailyCostCapCny: cfg.model.dailyCostCapCny,
      costCapReached: this.llm.costCapReached(),
      byModel,
      byDay,
      totalCostCny: Number(total.cost),
      totalCalls: Number(total.calls),
      failedCalls: Number(total.fails ?? 0),
      todayCostCny: Number(today.cost),
      todayCalls: Number(today.calls),
      byLayer,
      replies,
      avgCostPerReplyCny: Math.round(avgPerReply * 1e6) / 1e6,
      estimatedCostFor200MessagesCny: Math.round(avgPerReply * 200 * 1e6) / 1e6,
      note:
        this.llm.providerName === 'mock'
          ? '当前为 mock 模型替身，token 为估计值，成本按配置单价估算，不代表真实账单'
          : '按 llm_calls 实际 usage 与配置单价记账',
    };
  }
}

// 供脚本使用的纯辅助
export function xpForStage(stage: Stage): number {
  return STAGE_XP_THRESHOLDS[stage] ?? 0;
}

export function xpRule(event: XpEventName): number {
  return XP_RULES[event];
}

export {
  fallbackIntent,
  buildExpressSystem,
  buildExpressUser,
  buildReviewPrompt,
  extractJson,
  sentimentScore,
  cycleDayAt,
  isColdDay,
  generateDaySchedule,
  generatePhoneChecks,
  humanBaseDelaySeconds,
  computeDelaySeconds,
  relationLabelForStage,
  reviewBubbles,
  isPrivateBlockType,
};
