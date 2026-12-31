import type { SqliteDb } from '../db/client';
import { ensureBaseStyle } from './store';

export function alphaForUserCount(userCount: number): number {
  if (userCount < 500) return 0.8;
  if (userCount < 5000) return 0.6;
  if (userCount < 50000) return 0.4;
  return 0.25;
}

export function baseStyleFewshots(sqlite: SqliteDb, now = Date.now()): string[] {
  ensureBaseStyle(sqlite, now);
  const row = sqlite
    .prepare('SELECT fewshots_json, version FROM base_style ORDER BY created_at DESC LIMIT 1')
    .get() as { fewshots_json: string; version: string } | undefined;
  if (!row) return [];
  try {
    return (JSON.parse(row.fewshots_json) as string[]).filter((s) => typeof s === 'string');
  } catch {
    return [];
  }
}

export function baseStyleVersion(sqlite: SqliteDb): string {
  ensureBaseStyle(sqlite, Date.now());
  const row = sqlite.prepare('SELECT version FROM base_style ORDER BY created_at DESC LIMIT 1').get() as
    { version: string } | undefined;
  return row?.version ?? 'none';
}

/** style = α * base + (1-α) * user；返回总计 5 条，保留用户原句优先 */
export function mixStyleExamples(user: string[], base: string[], userCount: number, limit = 5): string[] {
  const alpha = alphaForUserCount(userCount);
  const baseWant = Math.max(0, Math.min(limit, Math.round(limit * alpha)));
  const basePicked = base.filter(Boolean).slice(0, baseWant);
  const need = limit - basePicked.length;
  const userPicked = user.filter(Boolean).slice(0, need);
  const result = [...userPicked, ...basePicked];
  if (result.length < limit) {
    for (const x of [...user, ...base]) {
      if (result.length >= limit) break;
      if (!result.includes(x)) result.push(x);
    }
  }
  return result.slice(0, limit);
}

export function baseStyleStats(sqlite: SqliteDb): Record<string, unknown> {
  ensureBaseStyle(sqlite, Date.now());
  const row = sqlite.prepare('SELECT * FROM base_style ORDER BY created_at DESC LIMIT 1').get() as Record<
    string,
    unknown
  >;
  const fewshots = JSON.parse(String(row.fewshots_json ?? '[]')) as string[];
  const joined = fewshots.join('\n');
  return {
    version: row.version,
    fewshots: fewshots.length,
    sizeBytes: Buffer.byteLength(JSON.stringify(row), 'utf8'),
    piiHits: (joined.match(/\b1[3-9]\d{9}\b|[\w.]+@[\w.]+|身份证|银行卡号/u) ?? []).length,
    thirdPartyNameHits: (joined.match(/张三|李四|王五|前女友|前男友/u) ?? []).length,
    license: row.license,
    alphaNote: '0–500:0.8 / 500–5k:0.6 / 5k–50k:0.4 / >50k:0.25',
  };
}
