import type { DayBlockType, LifeSnapshot, Mood, PersonaCard, ScheduleBlock } from '@almost-real/shared';
import { dateAt, dayKey, hhmm, minuteOfDay, parseHhmm, weekdayOf } from '../time';
import { pick, randInt, seededRng } from '../rng';

export interface MinBlock {
  start: number;
  end: number;
  type: DayBlockType;
  label: string;
  location: string;
  event?: string;
}

interface EventSpec {
  text: string;
  location: string;
  duration: number;
  window: 'lunch' | 'evening' | 'day';
}

const LUNCH_EVENTS: EventSpec[] = [
  { text: '同事小周拉我去吃牛肉面', location: '中山路', duration: 38, window: 'lunch' },
  { text: '和同事拼单点了米粉', location: '公司', duration: 35, window: 'lunch' },
  { text: '下楼买了份拌面', location: '公司附近', duration: 30, window: 'lunch' },
  { text: '边吃边刷手机', location: '公司附近', duration: 40, window: 'lunch' },
  { text: '被临时叫去改稿 饭没吃好', location: '公司', duration: 35, window: 'lunch' },
];

const EVENING_EVENTS: EventSpec[] = [
  { text: '和闺蜜小聚', location: '北京路', duration: 55, window: 'evening' },
  { text: '去友好路逛了逛', location: '友好路', duration: 45, window: 'evening' },
  { text: '路过一家新开的滑雪店', location: '友好路', duration: 35, window: 'evening' },
  { text: '去健身房跑了会儿步', location: '健身房', duration: 50, window: 'evening' },
  { text: '去看了场电影', location: '万达', duration: 55, window: 'evening' },
  { text: '在楼下吃了顿火锅', location: '家附近', duration: 50, window: 'evening' },
  { text: '去菜市场买皮芽子', location: '菜市场', duration: 30, window: 'evening' },
  { text: '同事约着打羽毛球', location: '体育馆', duration: 45, window: 'evening' },
];

const DAY_EVENTS: EventSpec[] = [
  { text: '去南山看雪', location: '南山', duration: 150, window: 'day' },
  { text: '和朋友吃了个火锅', location: '万达', duration: 80, window: 'day' },
  { text: '在咖啡馆坐了一下午', location: '友好路', duration: 100, window: 'day' },
  { text: '去市场买菜', location: '菜市场', duration: 50, window: 'day' },
  { text: '收拾屋子 洗了衣服', location: '家', duration: 70, window: 'day' },
  { text: '看了两集剧', location: '家', duration: 80, window: 'day' },
  { text: '去书店转了转', location: '书店', duration: 60, window: 'day' },
  { text: '去公园走了走', location: '公园', duration: 55, window: 'day' },
];

function pushSegment(
  segments: MinBlock[],
  cursor: number,
  end: number,
  type: DayBlockType,
  label: string,
  location: string,
): number {
  if (end <= cursor) return cursor;
  segments.push({ start: cursor, end, type, label, location });
  return end;
}

/** 生成某一天的 24 小时日程（含 2–4 个事件），纯函数 + 确定性 rng */
export function generateDaySchedule(date: string, card: PersonaCard, rng: () => number): ScheduleBlock[] {
  const workday = card.schedule.workdays.includes(weekdayOf(date));
  const wakeBase = parseHhmm(card.schedule.wake);
  const sleepBase = parseHhmm(card.schedule.sleep);
  const workStartBase = parseHhmm(card.schedule.workStart);
  const workEndBase = parseHhmm(card.schedule.workEnd);
  const wake = Math.max(0, wakeBase + (workday ? 0 : 40) + randInt(rng, 0, workday ? 25 : 40));
  const sleepMin = Math.min(
    23 * 60 + 58,
    Math.max(wake + 300, sleepBase + randInt(rng, 0, workday ? 25 : 8)),
  );
  const workStart = Math.max(wake + 40, workStartBase + randInt(rng, -10, 15));
  const workEnd = Math.max(workStart + 120, workEndBase + randInt(rng, -15, 25));

  const segments: MinBlock[] = [{ start: 0, end: wake, type: 'sleep', label: '睡觉', location: '家' }];
  let cursor = pushSegment(segments, wake, wake + 40, 'wake', '起床 洗漱', '家');
  if (workday) {
    cursor = pushSegment(segments, cursor, workStart, 'commute', '上班路上', '路上');
    cursor = pushSegment(segments, cursor, 12 * 60, 'work', '上午上班', '公司');
    cursor = pushSegment(segments, cursor, 13 * 60, 'meal', '午饭', '公司附近');
    cursor = pushSegment(segments, cursor, workEnd, 'work', '下午上班', '公司');
    cursor = pushSegment(segments, cursor, workEnd + 45, 'commute', '下班路上', '路上');
    cursor = pushSegment(
      segments,
      cursor,
      Math.max(cursor, Math.min(19 * 60 + 50, sleepMin - 30)),
      'meal',
      '晚饭',
      '家',
    );
  } else {
    cursor = pushSegment(segments, cursor, 12 * 60, 'home', '在家待着', '家');
    cursor = pushSegment(segments, cursor, 12 * 60 + 40, 'meal', '午饭', '家');
    cursor = pushSegment(segments, cursor, 18 * 60 + 30, 'home', '在家待着', '家');
    cursor = pushSegment(segments, cursor, 19 * 60 + 10, 'meal', '晚饭', '家');
  }
  const eveningLabels: { label: string; location: string; type: DayBlockType }[] = [
    { label: '刷手机', location: '家', type: 'phone' },
    { label: '剪视频', location: '家', type: 'home' },
    { label: '看剧', location: '家', type: 'home' },
    { label: '躺着发呆', location: '家', type: 'home' },
  ];
  let i = 0;
  while (cursor < sleepMin) {
    const len = Math.min(sleepMin - cursor, randInt(rng, 45, 90));
    const spec = eveningLabels[i % eveningLabels.length]!;
    cursor = pushSegment(segments, cursor, cursor + len, spec.type, spec.label, spec.location);
    i += 1;
  }
  cursor = pushSegment(segments, cursor, 24 * 60, 'sleep', '睡觉', '家');
  if (cursor < 24 * 60) {
    segments.push({ start: cursor, end: 24 * 60, type: 'sleep', label: '睡觉', location: '家' });
  }

  // 事件：工作日 1 个午饭 + 1–3 个晚间；周末 3–4 个全天
  const events: { start: number; end: number; text: string; location: string }[] = [];
  if (workday) {
    const lunch = pick(rng, LUNCH_EVENTS);
    const lunchStart = 12 * 60 + 10 + randInt(rng, 0, 15);
    events.push({
      start: lunchStart,
      end: Math.min(12 * 60 + 58, lunchStart + lunch.duration),
      text: lunch.text,
      location: lunch.location,
    });
    const desiredEvening = randInt(rng, 1, 3);
    let t = Math.max(cursor - 120, 19 * 60 + 50); // 晚饭后
    for (let e = 0; e < desiredEvening; e++) {
      const spec = pick(rng, EVENING_EVENTS);
      if (t + spec.duration > sleepMin - 15) break;
      events.push({ start: t, end: t + spec.duration, text: spec.text, location: spec.location });
      t += spec.duration + randInt(rng, 10, 25);
    }
  } else {
    const desired = randInt(rng, 3, 4);
    let t = 10 * 60 + randInt(rng, 0, 40);
    for (let e = 0; e < desired; e++) {
      const spec = pick(rng, DAY_EVENTS);
      if (t + spec.duration > 22 * 60 + 30) break;
      events.push({ start: t, end: t + spec.duration, text: spec.text, location: spec.location });
      t += spec.duration + randInt(rng, 40, 110);
    }
  }

  // 事件覆盖：按时间切分，事件优先；支持事件跨多个基础块
  const points = new Set<number>([0, 24 * 60]);
  for (const block of segments) {
    points.add(block.start);
    points.add(block.end);
  }
  for (const ev of events) {
    points.add(ev.start);
    points.add(ev.end);
  }
  const sortedPoints = [...points].sort((a, b) => a - b);
  let result: MinBlock[] = [];
  for (let pi = 0; pi < sortedPoints.length - 1; pi++) {
    const start = sortedPoints[pi]!;
    const end = sortedPoints[pi + 1]!;
    if (end <= start) continue;
    const mid = (start + end) / 2;
    const ev = events.find((e) => e.start <= mid && e.end >= mid);
    if (ev) {
      result.push({
        start,
        end,
        type: 'event',
        label: ev.text,
        location: ev.location,
        event: ev.text,
      });
      continue;
    }
    const base = segments.find((b) => b.start <= mid && b.end >= mid);
    if (base) {
      result.push({ ...base, start, end });
    }
  }
  result = result.sort((a, b) => a.start - b.start);

  // 合并相邻同标签块，修正边界（保证 0–1440 覆盖、无重叠）
  const merged: MinBlock[] = [];
  for (const b of result) {
    if (b.end <= b.start) continue;
    const prev = merged[merged.length - 1];
    if (
      prev &&
      prev.end === b.start &&
      prev.type === b.type &&
      prev.label === b.label &&
      prev.location === b.location
    ) {
      prev.end = b.end;
    } else {
      merged.push({ ...b });
    }
  }
  if (merged.length === 0) throw new Error('empty schedule');
  if (merged[0]!.start !== 0)
    merged.unshift({ start: 0, end: merged[0]!.start, type: 'home', label: '在家', location: '家' });
  if (merged[merged.length - 1]!.end !== 24 * 60) {
    const last = merged[merged.length - 1]!;
    last.end = 24 * 60;
  }
  return merged.map((b) => ({
    start: hhmm(b.start),
    end: hhmm(b.end),
    type: b.type,
    label: b.label,
    location: b.location,
    ...(b.event ? { event: b.event } : {}),
  }));
}

/** 醒着 8–25 分钟一次；工作块 40–90 分钟；睡着为零 */
export interface PhoneCheckOptions {
  awakeMin?: number;
  awakeMax?: number;
  workMin?: number;
  workMax?: number;
}

export function generatePhoneChecks(
  date: string,
  blocks: ScheduleBlock[],
  rng: () => number,
  options: PhoneCheckOptions = {},
): number[] {
  const wake = parseHhmm(blocks.find((b) => b.type !== 'sleep')?.start ?? '08:00');
  const sleep = parseHhmm(blocks.filter((b) => b.type === 'sleep').at(-1)?.start ?? '23:30');
  const awakeMin = Math.max(1, options.awakeMin ?? 8);
  const awakeMax = Math.max(awakeMin, options.awakeMax ?? 25);
  const workMin = Math.max(5, options.workMin ?? 40);
  const workMax = Math.max(workMin, options.workMax ?? 90);
  const times: number[] = [];
  let t = wake + randInt(rng, 1, 5);
  while (t < sleep - 1) {
    const block = blockAtMinute(blocks, t);
    times.push(dateAt(date, t));
    const interval =
      block?.type === 'work' ? randInt(rng, workMin, workMax) : randInt(rng, awakeMin, awakeMax);
    t += interval;
  }
  return times;
}

export function blockAtMinute(blocks: ScheduleBlock[], minute: number): ScheduleBlock | undefined {
  for (const b of blocks) {
    const s = parseHhmm(b.start);
    let e = parseHhmm(b.end);
    if (e <= s) e = 24 * 60;
    if (minute >= s && minute < e) return b;
  }
  return undefined;
}

export function blockAt(ts: number, blocks: ScheduleBlock[]): ScheduleBlock | undefined {
  return blockAtMinute(blocks, minuteOfDay(ts));
}

/** 睡眠债：醒着每小时 +0.04，睡着每小时 -0.08，限制 0..4 */
export function advanceSleepDebt(
  debt: number,
  fromTs: number,
  toTs: number,
  blocksForDay: (dateKey: string) => ScheduleBlock[],
): number {
  if (toTs <= fromTs) return debt;
  let current = debt;
  const stepMs = 5 * 60 * 1000;
  for (let t = fromTs; t < toTs; t += stepMs) {
    const blocks = blocksForDay(dayKey(t));
    const b = blockAt(t + stepMs / 2, blocks);
    const hours = Math.min(stepMs, toTs - t) / 3600000;
    current += b?.type === 'sleep' ? -0.08 * hours : 0.04 * hours;
    current = Math.min(4, Math.max(0, current));
  }
  return current;
}

export function cycleDayAt(ts: number, anchorDate: string): number {
  const anchor = Date.parse(`${anchorDate}T00:00:00+08:00`);
  const day = Date.parse(`${dayKey(ts)}T00:00:00+08:00`);
  const days = Math.floor((day - anchor) / 86400000);
  return (((days % 28) + 28) % 28) + 1;
}

export function isColdDay(date: string): boolean {
  return seededRng('cold', date)() < 0.02;
}

export interface LifeContext {
  cycleAnchor: string;
  sleepDebt: number;
  mood: Mood;
}

/** 由日程推导某一时刻的存在层快照 */
export function computeLifeSnapshot(ts: number, schedule: ScheduleBlock[], ctx: LifeContext): LifeSnapshot {
  const block = blockAt(ts, schedule) ?? schedule[0]!;
  const cycleDay = cycleDayAt(ts, ctx.cycleAnchor);
  const cold = isColdDay(dayKey(ts));
  const sleepBlock = schedule.filter((b) => b.type === 'sleep').at(-1);
  const wakeMin = parseHhmm(schedule.find((b) => b.type !== 'sleep')?.start ?? '08:00');
  const sleepMin = parseHhmm(sleepBlock?.start ?? '23:30');
  const m = minuteOfDay(ts);
  const sleeping = block.type === 'sleep';
  let energy: number;
  if (sleeping) {
    energy = 0.25;
  } else {
    const progress = Math.min(1, Math.max(0, (m - wakeMin) / Math.max(1, sleepMin - wakeMin)));
    energy = 0.95 - 0.6 * progress - (block.type === 'work' ? 0.05 : 0);
    energy += Math.sin(ts / 7200000) * 0.015;
  }
  energy = Math.min(1, Math.max(0.1, energy));
  if (cold) energy = Math.max(0.1, energy - 0.15);
  const health: LifeSnapshot['health'] = cold
    ? 'cold'
    : cycleDay <= 5
      ? 'period'
      : ctx.sleepDebt > 1.5
        ? 'tired'
        : 'good';
  return {
    ts,
    location: block.location,
    activity: block.event ?? block.label,
    energy: Math.round(energy * 1000) / 1000,
    health,
    cycleDay,
    sleepDebt: Math.round(ctx.sleepDebt * 1000) / 1000,
    mood: ctx.mood,
  };
}

export function scheduleFor(date: string, card: PersonaCard): ScheduleBlock[] {
  return generateDaySchedule(date, card, seededRng(card.id, date, 'schedule'));
}

export function phoneChecksFor(
  date: string,
  blocks: ScheduleBlock[],
  personaId: string,
  options: PhoneCheckOptions = {},
): number[] {
  return generatePhoneChecks(date, blocks, seededRng(personaId, date, 'checks'), options);
}
