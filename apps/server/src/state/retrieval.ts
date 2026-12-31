import type { ShardState } from '@almost-real/shared';

const EDGE_STOP =
  /^[的了呢吗啊吧呀哦嗯是在我你他她它们这那就都也还要会能可什么怎么]+|[的了呢吗啊吧呀哦嗯是在我你他她它们这那就都也还要会能可什么怎么]+$/gu;
const STOP_GRAMS = new Set([
  '什么',
  '怎么',
  '是不是',
  '到底',
  '我们',
  '你们',
  '他们',
  '咱们',
  '哪个',
  '那次',
  '我说',
  '你说',
  '说过',
  '聊过',
  '来着',
  '好不',
  '不好',
  '可以',
  '没有',
  '这个',
  '那个',
  '就是',
  '还是',
  '然后',
  '但是',
  '因为',
  '所以',
  '如果',
  '现在',
  '今天',
  '昨天',
  '明天',
  '时候',
  '一个',
  '一下',
  '一点',
  '真的',
  '好像',
  '知道',
  '觉得',
  '感觉',
  '是不是',
  '好喝',
  '喝吗',
  '哪个',
  '好不好',
  '好不好喝',
  '行不行',
  '有没有',
  '能不能',
  '要不要',
  '会不会',
  '可不可以',
  '怎么样',
  '怎么办',
  '对不对',
  '那些',
  '这种',
  '那种',
]);

export interface EntityExtractionOptions {
  dictionary?: string[];
  limit?: number;
}

/** 轻量实体抽取：词典命中 + 中文 2–3 字 n-gram（去边缘停用字与常见停用词） */
export function extractEntities(text: string, options: EntityExtractionOptions = {}): string[] {
  const out = new Set<string>();
  const lower = text.toLowerCase();
  for (const word of options.dictionary ?? []) {
    if (!word) continue;
    if (lower.includes(word.toLowerCase())) out.add(word);
  }
  const runs = text.match(/[\u4e00-\u9fa5A-Za-z0-9]+/gu) ?? [];
  for (const run of runs) {
    const cleaned = run.replace(EDGE_STOP, '');
    if (cleaned.length < 2) continue;
    for (let n = 2; n <= Math.min(3, cleaned.length); n++) {
      for (let i = 0; i + n <= cleaned.length; i++) {
        const gram = cleaned.slice(i, i + n);
        if (STOP_GRAMS.has(gram)) continue;
        out.add(gram);
      }
    }
  }
  // 英文单词
  for (const m of text.match(/[A-Za-z]{2,}/g) ?? []) out.add(m.toLowerCase());
  return [...out].slice(0, options.limit ?? 24);
}

export interface ShardForScoring {
  id: string;
  title: string;
  summary: string;
  keywords: string[];
  importance: number;
  endAt: number;
}

export interface ShardScoreInput {
  queryEntities: string[];
  shard: ShardForScoring;
  ftsMatch: boolean;
  now: number;
  halfLifeDays?: number;
}

export function timeDecayFactor(endAt: number, now: number, halfLifeDays = 30): number {
  const ageDays = Math.max(0, (now - endAt) / 86400000);
  return Math.exp((-Math.LN2 * ageDays) / halfLifeDays);
}

export function entityOverlap(entities: string[], target: string): number {
  if (entities.length === 0) return 0;
  let hits = 0;
  for (const entity of entities) {
    if (target.includes(entity)) hits += 1;
  }
  return hits / entities.length;
}

/**
 * 检索打分：FTS5 命中 0.25 + 实体重合 0.4 + 标题 0.15 + 重要度 0.1 + 时间衰减 0.1
 */
export function scoreShard(input: ShardScoreInput): number {
  const { queryEntities, shard, ftsMatch, now } = input;
  const target = `${shard.title} ${shard.keywords.join(' ')} ${shard.summary}`;
  const overlap = entityOverlap(queryEntities, target);
  const titleHit = queryEntities.some((e) => shard.title.includes(e)) ? 1 : 0;
  const decay = timeDecayFactor(shard.endAt, now, input.halfLifeDays ?? 30);
  const score =
    (ftsMatch ? 0.25 : 0) +
    0.4 * overlap +
    0.15 * titleHit +
    0.1 * Math.min(1, Math.max(0, shard.importance)) +
    0.1 * decay;
  return Math.round(score * 1e6) / 1e6;
}

export interface RankedShard {
  shard: ShardForScoring;
  ftsMatch: boolean;
  score: number;
}

export function rankShards(
  queryEntities: string[],
  shards: (ShardForScoring & { ftsMatch?: boolean })[],
  now: number,
): RankedShard[] {
  return shards
    .map((shard) => ({
      shard,
      ftsMatch: shard.ftsMatch ?? false,
      score: scoreShard({ queryEntities, shard, ftsMatch: shard.ftsMatch ?? false, now }),
    }))
    .sort((a, b) => b.score - a.score || b.shard.endAt - a.shard.endAt);
}

export interface AttributionInput {
  queryText: string;
  queryEntities: string[];
  shard: ShardForScoring & { personaId?: string };
  now: number;
  personaId?: string;
  halfLifeDays?: number;
  /** 其它分片的话题标题；若提问同时命中，则本次只能作“联想” */
  otherTopics?: string[];
}

export interface AttributionResult {
  ok: boolean;
  canUseAsFact: boolean;
  canUseAsAssociation: boolean;
  reasons: string[];
  score: number;
}

/**
 * 归属校验：时间合理、人物一致、主题一致，三道任一不过只能作为“联想”。
 * 向量/字面相似度只算 score，不算归属。
 */
function relativeWindow(query: string, now: number): { min: number; max: number; label: string } | null {
  const day = 86400000;
  if (/上周|上个星期|上星期/u.test(query)) return { min: now - 14 * day, max: now - 6 * day, label: '上周' };
  if (/前几天|前阵子|前两天/u.test(query)) return { min: now - 10 * day, max: now, label: '前几天' };
  if (/上个月|上月/u.test(query)) return { min: now - 45 * day, max: now - 20 * day, label: '上个月' };
  if (/上次|之前|以前|那天|那次/u.test(query)) return { min: now - 30 * day, max: now, label: '上次/之前' };
  return null;
}

export function validateAttribution(input: AttributionInput): AttributionResult {
  const reasons: string[] = [];
  const threshold = input.now + 60_000;
  const window = relativeWindow(input.queryText, input.now);
  let timeOk = input.shard.endAt <= threshold;
  if (window && (input.shard.endAt < window.min || input.shard.endAt > window.max)) {
    timeOk = false;
    reasons.push(`时间不在“${window.label}”窗口内`);
  } else if (!timeOk) {
    reasons.push('时间不合理');
  }
  const personOk =
    input.personaId === undefined ||
    input.shard.personaId === undefined ||
    input.shard.personaId === input.personaId;
  if (!personOk) reasons.push('人物不一致');
  const target = `${input.shard.title} ${input.shard.keywords.join(' ')} ${input.shard.summary}`;
  const overlap = entityOverlap(input.queryEntities, target);
  const primaryTarget = `${input.shard.title} ${input.shard.keywords.join(' ')}`;
  const primaryMatch = input.queryEntities.some((e) => e.length >= 2 && primaryTarget.includes(e));
  const competing = (input.otherTopics ?? []).some(
    (topic) => topic.length >= 2 && topic !== input.shard.title && input.queryText.includes(topic),
  );
  const topicOk = primaryMatch && !competing;
  if (!topicOk) reasons.push(competing ? '多话题交叉，只能作联想' : '主题不一致');
  const score = scoreShard({
    queryEntities: input.queryEntities,
    shard: input.shard,
    ftsMatch: overlap > 0,
    now: input.now,
    halfLifeDays: input.halfLifeDays,
  });
  const ok = timeOk && personOk && topicOk;
  return { ok, canUseAsFact: ok, canUseAsAssociation: !ok && overlap > 0, reasons, score };
}

/** importance < 0.3 且 7 天未碰 → fuzzy */
export function decayedImportance(
  importance: number,
  lastTouchedAt: number,
  now: number,
  halfLifeDays = 30,
): number {
  const ageDays = Math.max(0, (now - lastTouchedAt) / 86400000);
  return importance * Math.exp((-Math.LN2 * ageDays) / halfLifeDays);
}

export function nextShardState(
  state: ShardState,
  importance: number,
  lastTouchedAt: number,
  now: number,
): ShardState {
  if (state === 'fuzzy') return 'fuzzy';
  const ageDays = (now - lastTouchedAt) / 86400000;
  const decayed = decayedImportance(importance, lastTouchedAt, now);
  if (ageDays > 7 && decayed < 0.3) return 'fuzzy';
  return state;
}

/** 为 FTS5 建索引词：中文 2–3 字 n-gram + 英文单词（空格分隔） */
export function ftsTokens(text: string, limit = 500): string[] {
  const tokens = new Set<string>();
  for (const run of text.match(/[\u4e00-\u9fa5]+/gu) ?? []) {
    for (let n = 2; n <= 3; n++) {
      for (let i = 0; i + n <= run.length; i++) {
        const gram = run.slice(i, i + n);
        if (!STOP_GRAMS.has(gram)) tokens.add(gram);
      }
    }
  }
  for (const word of text.match(/[A-Za-z0-9]{2,}/gu) ?? []) {
    tokens.add(word.toLowerCase());
  }
  return [...tokens].slice(0, limit);
}

export function ftsQueryFromEntities(entities: string[], limit = 16): string | null {
  const tokens = entities
    .map((e) => e.trim())
    .filter((e) => e.length >= 2 && /^[\u4e00-\u9fa5A-Za-z0-9]+$/u.test(e))
    .slice(0, limit);
  if (tokens.length === 0) return null;
  return tokens.map((t) => `"${t.replace(/"/g, '')}"`).join(' OR ');
}
