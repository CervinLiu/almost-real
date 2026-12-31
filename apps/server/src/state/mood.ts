import type { Mood, Relation, Stage } from '@almost-real/shared';

export function defaultMood(): Mood {
  return {
    valence: 0,
    arousal: 0.35,
    irritation: 0,
    security: 0.5,
    sarcasmStage: 0,
    cooldownUntil: null,
    sarcasmNextAt: null,
    lastTriggerAt: null,
  };
}

const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
const clamp = (x: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, x));

export function clampMood(mood: Mood): Mood {
  return {
    valence: clamp(mood.valence, -1, 1),
    arousal: clamp01(mood.arousal),
    irritation: clamp01(mood.irritation),
    security: clamp01(mood.security),
    sarcasmStage: Math.min(4, Math.max(0, Math.round(mood.sarcasmStage * 2) / 2)),
    cooldownUntil: mood.cooldownUntil ?? null,
    sarcasmNextAt: mood.sarcasmNextAt ?? null,
    lastTriggerAt: mood.lastTriggerAt ?? null,
  };
}

export function applyMoodDelta(mood: Mood, delta: { valence?: number; arousal?: number }): Mood {
  return clampMood({
    ...mood,
    valence: mood.valence + (delta.valence ?? 0),
    arousal: mood.arousal + (delta.arousal ?? 0),
  });
}

export interface JealousyInput {
  /** 近期提到异性的频率 0..1 */
  frequency: number;
  /** 新鲜度（刚发生 1，久远 0） 0..1 */
  freshness: number;
  /** 比较强度 0..1 */
  comparison: number;
  security: number;
  stage: Stage;
}

/** I = 0.35*频率 + 0.25*新鲜度 + 0.2*比较 + 0.2*(1-安全感) */
export function computeJealousyIntensity(input: Omit<JealousyInput, 'stage'>): number {
  const value =
    0.35 * clamp01(input.frequency) +
    0.25 * clamp01(input.freshness) +
    0.2 * clamp01(input.comparison) +
    0.2 * (1 - clamp01(input.security));
  return clamp01(value);
}

export interface JealousyResult {
  triggered: boolean;
  intensity: number;
  mood: Mood;
}

/** 吃醋触发：阶段 <3 不触发；再次触发 sarcasmStage +1 */
export function triggerJealousy(
  mood: Mood,
  relation: Relation,
  input: Omit<JealousyInput, 'stage' | 'security'>,
  now: number,
  rng: () => number,
): JealousyResult {
  if (relation.stage < 3) return { triggered: false, intensity: 0, mood };
  const intensity = computeJealousyIntensity({ ...input, security: relation.security });
  if (intensity <= 0.1) return { triggered: false, intensity, mood };
  const wasActive = mood.sarcasmStage > 0 || (mood.sarcasmNextAt ?? 0) > 0;
  const nextStage = wasActive ? Math.min(4, mood.sarcasmStage + 1) : 0;
  const next = clampMood({
    ...mood,
    irritation: Math.max(mood.irritation, intensity),
    security: clamp01(mood.security - 0.15 * intensity),
    valence: clamp(mood.valence - 0.3 * intensity, -1, 1),
    arousal: clamp01(mood.arousal + 0.2 * intensity),
    sarcasmStage: nextStage,
    lastTriggerAt: now,
    sarcasmNextAt: now + (2 + rng() * 2) * 3600 * 1000,
    cooldownUntil: null,
  });
  return { triggered: true, intensity, mood: next };
}

/** 每 2–4 小时 +1，封顶 4；再次触发由 triggerJealousy +1 */
export function progressSarcasm(
  mood: Mood,
  now: number,
  rng: () => number,
): { mood: Mood; advanced: boolean } {
  let current = mood;
  let advanced = false;
  for (let guard = 0; guard < 8; guard++) {
    if (current.sarcasmStage >= 4) {
      current = { ...current, sarcasmNextAt: null };
      break;
    }
    const nextAt = current.sarcasmNextAt;
    if (!nextAt || now < nextAt) break;
    if (current.irritation < 0.15 && current.sarcasmStage === 0) break;
    current = {
      ...current,
      sarcasmStage: Math.min(4, current.sarcasmStage + 1),
      sarcasmNextAt: current.sarcasmStage + 1 >= 4 ? null : nextAt + (2 + rng() * 2) * 3600 * 1000,
    };
    advanced = true;
    if (current.sarcasmStage >= 4) {
      current = { ...current, sarcasmNextAt: null };
      break;
    }
  }
  return { mood: clampMood(current), advanced };
}

export function isInCooldown(mood: Mood, now: number): boolean {
  return mood.cooldownUntil !== null && mood.cooldownUntil > now;
}

/**
 * 修复等级（0..1）：
 * - 只道歉（对不起/别生气）= 0
 * - “我错了” = 0.1
 * - 具体说明（谁/怎么回事/下次怎么办）= 0.5–1.0
 */
export function repairLevelFromText(text: string): { level: number; specific: boolean; generic: boolean } {
  const hasApology = /对不起|抱歉|别生气|不要生气|原谅我/u.test(text);
  const hasWrong = /我错了|是我不对|我不好/u.test(text);
  const concrete = /(同事|朋友|她|他|小周|小张|同学|老板|领导|客户|开会|加班|手机|没看到|没回|忘了)/u.test(
    text,
  );
  const reason = /(因为|是|就是|刚才|当时|本来|临时|确实)/u.test(text);
  const plan = /(下次|以后|不会|提前|说清楚|告诉你|我改|改正)/u.test(text);
  const specific = text.length >= 14 && concrete && (reason || plan);
  if (specific) {
    const level = plan ? 1 : 0.6;
    return { level, specific: true, generic: false };
  }
  if (hasWrong) return { level: 0.1, specific: false, generic: false };
  if (hasApology) return { level: 0, specific: false, generic: true };
  return { level: 0, specific: false, generic: false };
}

/** 被哄：具体才有效；降 1 级并进入 2–6 小时冷却，期间仍然短 */
export function applyRepair(mood: Mood, level: number, now: number, rng: () => number): Mood {
  if (level < 0.5) return mood;
  // R5：被哄只降 0.5 级（内部保留半步）
  const nextStage = Math.max(0, mood.sarcasmStage - 0.5);
  const reduction = 0.5 * level;
  return clampMood({
    ...mood,
    sarcasmStage: nextStage,
    irritation: Math.max(0, mood.irritation - reduction),
    security: Math.min(1, mood.security + 0.1 * level),
    valence: Math.min(1, mood.valence + 0.2 * level),
    cooldownUntil: now + (2 + rng() * 4) * 3600 * 1000,
    sarcasmNextAt: nextStage > 0 ? now + (2 + rng() * 2) * 3600 * 1000 : null,
  });
}

/** 情绪半衰期：valence 4h、arousal 2h、security 12h、irritation 24h */
export function decayMood(mood: Mood, elapsedMs: number): Mood {
  if (elapsedMs <= 0) return mood;
  const hours = elapsedMs / 3600000;
  return clampMood({
    ...mood,
    valence: mood.valence * Math.exp(-hours / 4),
    arousal: 0.35 + (mood.arousal - 0.35) * Math.exp(-hours / 2),
    security: 0.5 + (mood.security - 0.5) * Math.exp(-hours / 12),
    irritation: mood.irritation * Math.exp(-hours / 24),
  });
}

export interface Paralinguistic {
  lengthFactor: number;
  delayFactor: number;
  periodRateDelta: number;
  emojiFactor: number;
  nicknameProbabilityFactor: number;
  proactiveFactor: number;
}

/** 8.4 副语言参数 */
export function paralinguistic(mood: Mood): Paralinguistic {
  const I = clamp01(mood.irritation);
  return {
    lengthFactor: Math.max(0.3, 1 - 0.4 * I),
    delayFactor: 1 + 3 * I,
    periodRateDelta: 0.6 * I,
    emojiFactor: Math.max(0, 1 - I),
    nicknameProbabilityFactor: Math.max(0, 1 - 2 * I),
    proactiveFactor: Math.max(0, 1 - I),
  };
}

export function moodLabel(mood: Mood): string {
  if (mood.irritation > 0.5) return '冷淡';
  if (mood.valence >= 0.5) return '开心';
  if (mood.valence >= -0.05) return '平稳';
  if (mood.valence >= -0.35) return '有点低';
  return '低落';
}

/** 说破概率：0.05 + 0.25*关系深度，仅当阶段 4 且冷却结束 */
export function shouldSayItOut(mood: Mood, stage: Stage, now: number, rng: () => number): boolean {
  if (stage !== 4) return false;
  if (isInCooldown(mood, now)) return false;
  if (mood.sarcasmStage < 4) return false;
  return rng() < 0.05 + 0.25 * (stage / 5);
}
