export const TZ_OFFSET_MS = 8 * 60 * 60 * 1000;
export const MINUTE_MS = 60 * 1000;
export const HOUR_MS = 60 * MINUTE_MS;

/** 本地日期 YYYY-MM-DD（Asia/Shanghai） */
export function dayKey(ts: number): string {
  return new Date(ts + TZ_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(dateKey: string, days: number): string {
  const base = Date.parse(`${dateKey}T00:00:00+08:00`);
  return dayKey(base + days * 24 * HOUR_MS);
}

/** 本地某天的第 minutes 分钟（0..1440）对应的 epoch ms */
export function dateAt(dateKey: string, minutes: number): number {
  return Date.parse(`${dateKey}T00:00:00+08:00`) + minutes * MINUTE_MS;
}

export function minuteOfDay(ts: number): number {
  const local = new Date(ts + TZ_OFFSET_MS);
  return local.getUTCHours() * 60 + local.getUTCMinutes() + local.getUTCSeconds() / 60;
}

export function hhmm(minutes: number): string {
  const m = Math.round(minutes);
  const h = Math.floor(m / 60) % 24;
  const mm = ((m % 60) + 60) % 60;
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export function parseHhmm(s: string): number {
  const [h, m] = s.split(':').map((x) => Number.parseInt(x, 10));
  return (h || 0) * 60 + (m || 0);
}

/** 周一=1 ... 周日=0（与 JS Date getDay 对齐） */
export function weekdayOf(dateKey: string): number {
  // 以日期字符串的 UTC 零点取星期，避免 +08:00 换算到前一天
  return new Date(`${dateKey}T00:00:00Z`).getUTCDay();
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 返回 ts 所在周的周一日期 */
export function weekKey(ts: number): string {
  const key = dayKey(ts);
  const wd = weekdayOf(key);
  const diff = wd === 0 ? -6 : 1 - wd;
  return addDays(key, diff);
}

export function startOfDay(ts: number): number {
  return dateAt(dayKey(ts), 0);
}

export function endOfDay(ts: number): number {
  return dateAt(addDays(dayKey(ts), 1), 0);
}
