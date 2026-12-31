import { HOUR_MS, MINUTE_MS, dateAt, dayKey, minuteOfDay, parseHhmm } from '../time';

export const MIN_DELAY_SECONDS = 5;
export const MAX_DELAY_SECONDS = 6 * 3600;

/** Box-Muller，使用注入的 rng（0..1），保证可测试 */
export function gaussian(rng: () => number): number {
  const u = Math.max(1e-9, rng());
  const v = Math.max(1e-9, rng());
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

/** 人的基础回复延迟：中位数 25 秒，下限 5 秒 */
export function humanBaseDelaySeconds(rng: () => number): number {
  const raw = 25 * Math.exp(0.75 * gaussian(rng));
  return Math.min(3600, Math.max(MIN_DELAY_SECONDS, raw));
}

export interface DelayFactors {
  stageFactor: number;
  irritation: number;
  cooldown?: boolean;
}

/** 8.4 副语言参数：延迟 ×(1+3I)，阶段延迟系数，冷却期再慢一点 */
export function computeDelaySeconds(baseSeconds: number, factors: DelayFactors): number {
  const irritation = clamp01(factors.irritation);
  let value = baseSeconds * factors.stageFactor * (1 + 3 * irritation);
  if (factors.cooldown) value *= 1.25;
  return Math.round(Math.min(MAX_DELAY_SECONDS, Math.max(MIN_DELAY_SECONDS, value)));
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

export interface ScheduleBlockLite {
  start: string;
  end: string;
  type: string;
}

/** 找到 ts 之后（含）最近的睡眠开始时刻，用于避免睡着时发消息。 */
export function nextSleepStart(
  ts: number,
  blocksByDay: (dateKey: string) => ScheduleBlockLite[],
): number | null {
  for (let d = 0; d < 3; d++) {
    const key = dayKey(ts + d * 24 * HOUR_MS);
    const blocks = blocksByDay(key);
    const sleepBlocks = blocks.filter((b) => b.type === 'sleep');
    for (const b of sleepBlocks) {
      const start = dateAt(key, parseHhmm(b.start));
      let end = dateAt(key, parseHhmm(b.end));
      if (parseHhmm(b.end) <= parseHhmm(b.start)) end += 24 * HOUR_MS;
      if (end <= ts) continue;
      if (start <= ts && ts < end) {
        // 正在睡：返回醒来后下一段睡眠
        continue;
      }
      if (start > ts) {
        // 若这个“睡眠开始”紧接上一段睡眠（跨午夜的连续睡眠），跳过
        const prevMinute = start - MINUTE_MS;
        const prevBlocks = blocksByDay(dayKey(prevMinute));
        if (isSleeping(prevMinute, prevBlocks)) continue;
        return start;
      }
    }
  }
  return null;
}

/**
 * 投递时间：readAt + delay，夹到 [5s, 6h]；若落在睡眠窗口，则提前到睡前 1 秒
 * （读消息只发生在 phone_check，故不会在睡眠中读；这保证不睡着发消息且延迟仍 ≤6h）。
 */
export function clampDeliveryTime(
  readAt: number,
  delaySeconds: number,
  blocksByDay: (dateKey: string) => ScheduleBlockLite[],
): number {
  const bounded = Math.min(MAX_DELAY_SECONDS, Math.max(MIN_DELAY_SECONDS, delaySeconds));
  let due = readAt + bounded * 1000;
  const sleepStart = nextSleepStart(readAt, blocksByDay);
  if (sleepStart !== null && due > sleepStart) {
    const latest = sleepStart - 1000;
    if (latest >= readAt + MIN_DELAY_SECONDS * 1000) {
      due = latest;
    } else {
      // 离睡眠太近：仍保证下限 5 秒（此时会在睡前 5 秒左右发出）
      due = readAt + MIN_DELAY_SECONDS * 1000;
    }
  }
  return Math.round(due);
}

export function plannedDelaySeconds(readAt: number, dueAt: number): number {
  return Math.max(0, Math.round((dueAt - readAt) / 1000));
}

export function isSleeping(ts: number, blocks: ScheduleBlockLite[]): boolean {
  const m = minuteOfDay(ts);
  for (const b of blocks) {
    const s = parseHhmm(b.start);
    const e = parseHhmm(b.end);
    if (s === e) continue;
    if (s < e) {
      if (m >= s && m < e) return b.type === 'sleep';
    } else if (m >= s || m < e) {
      return b.type === 'sleep';
    }
  }
  return false;
}

export { MINUTE_MS };
