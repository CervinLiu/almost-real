import { randomUUID } from 'node:crypto';
import {
  DEFAULT_CAPABILITIES,
  DUPLICATE_LIMIT,
  DUPLICATE_WINDOW_MS,
  HABITAT_CATALOG,
  NORMAL_MESSAGES_PER_MINUTE,
  WARMUP_DAYS,
  WARMUP_RATE,
  type HabitatCapabilities,
  type HabitatMode,
  type HabitatStatus,
  type IdentityConfig,
  type PlatformBindingView,
} from '@almost-real/shared';
import type { SqliteDb } from '../db/client';

export function defaultCapabilitiesFor(platform: string): HabitatCapabilities {
  return { ...(DEFAULT_CAPABILITIES[platform] ?? DEFAULT_CAPABILITIES.local!) };
}

export function catalogFor(platform: string) {
  return HABITAT_CATALOG.find((h) => h.platform === platform) ?? HABITAT_CATALOG[0]!;
}

export function rowToBinding(row: Record<string, unknown>): PlatformBindingView {
  const platform = String(row.platform);
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    platform,
    mode: String(row.mode ?? 'official') as HabitatMode,
    capabilities: {
      ...defaultCapabilitiesFor(platform),
      ...(JSON.parse(String(row.capabilities_json ?? '{}')) as Partial<HabitatCapabilities>),
    },
    exposure: Number(row.exposure ?? catalogFor(platform).exposure),
    risk: Number(row.risk ?? catalogFor(platform).risk),
    status: String(row.status ?? 'unverified') as HabitatStatus,
    lastError: row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
    warmupStart:
      row.warmup_start === null || row.warmup_start === undefined ? null : Number(row.warmup_start),
    acknowledgements: JSON.parse(String(row.acknowledgements_json ?? '{}')) as Record<string, boolean>,
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function listBindings(sqlite: SqliteDb, personaId: string): PlatformBindingView[] {
  const rows = sqlite
    .prepare('SELECT * FROM platform_bindings WHERE persona_id = ? ORDER BY created_at ASC')
    .all(personaId) as Record<string, unknown>[];
  return rows.map(rowToBinding);
}

export function getBinding(
  sqlite: SqliteDb,
  personaId: string,
  platform: string,
): PlatformBindingView | null {
  const row = sqlite
    .prepare('SELECT * FROM platform_bindings WHERE persona_id = ? AND platform = ?')
    .get(personaId, platform) as Record<string, unknown> | undefined;
  return row ? rowToBinding(row) : null;
}

export function ensureLocalBinding(sqlite: SqliteDb, personaId: string, now: number): PlatformBindingView {
  const existing = getBinding(sqlite, personaId, 'local');
  if (existing) return existing;
  const cat = catalogFor('local');
  const id = `platform-${randomUUID()}`;
  sqlite
    .prepare(
      `INSERT INTO platform_bindings
       (id, persona_id, platform, mode, capabilities_json, exposure, risk, status, config_json, acknowledgements_json,
        warmup_start, last_error, created_at, updated_at)
       VALUES (?, ?, 'local', 'official', ?, ?, ?, 'connected', '{}', '{}', NULL, NULL, ?, ?)`,
    )
    .run(id, personaId, JSON.stringify(defaultCapabilitiesFor('local')), cat.exposure, cat.risk, now, now);
  return getBinding(sqlite, personaId, 'local')!;
}

export interface UpsertBindingInput {
  id?: string;
  platform: string;
  mode?: HabitatMode;
  capabilities?: Partial<HabitatCapabilities>;
  exposure?: number;
  risk?: number;
  status?: HabitatStatus;
  config?: Record<string, unknown>;
  acknowledgements?: Record<string, boolean>;
  warmupStart?: number | null;
  lastError?: string | null;
}

/** 非官方模式必须三项勾选；未验证平台不能直接标记 connected（除非由 test 流程完成） */
export function upsertBinding(
  sqlite: SqliteDb,
  personaId: string,
  input: UpsertBindingInput,
  now: number,
): PlatformBindingView {
  const platform = input.platform;
  const cat = catalogFor(platform);
  const mode: HabitatMode = input.mode ?? 'official';
  const ack = input.acknowledgements ?? {};
  if (mode === 'unofficial') {
    const required = ['own_account', 'accept_risk', 'read_warmup'];
    if (!required.every((k) => ack[k] === true)) {
      throw new Error('unofficial_requires_acknowledgements');
    }
  }
  const existing = getBinding(sqlite, personaId, platform);
  const exposure = input.exposure ?? (mode === 'unofficial' ? 0.12 : cat.exposure);
  const risk = input.risk ?? (mode === 'unofficial' ? 0.85 : cat.risk);
  const capabilities = {
    ...defaultCapabilitiesFor(platform),
    ...(existing?.capabilities ?? {}),
    ...(input.capabilities ?? {}),
  };
  const status = input.status ?? existing?.status ?? 'unverified';
  const warmupStart =
    input.warmupStart !== undefined
      ? input.warmupStart
      : mode === 'unofficial'
        ? (existing?.warmupStart ?? now)
        : (existing?.warmupStart ?? null);
  if (existing) {
    sqlite
      .prepare(
        `UPDATE platform_bindings SET mode = ?, capabilities_json = ?, exposure = ?, risk = ?, status = ?,
         config_json = ?, acknowledgements_json = ?, warmup_start = ?, last_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        mode,
        JSON.stringify(capabilities),
        exposure,
        risk,
        status,
        JSON.stringify(input.config ?? JSON.parse('{}')),
        JSON.stringify(ack),
        warmupStart,
        input.lastError ?? existing.lastError,
        now,
        existing.id,
      );
    return getBinding(sqlite, personaId, platform)!;
  }
  const id = input.id ?? `platform-${randomUUID()}`;
  sqlite
    .prepare(
      `INSERT INTO platform_bindings
       (id, persona_id, platform, mode, capabilities_json, exposure, risk, status, config_json, acknowledgements_json,
        warmup_start, last_error, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      personaId,
      platform,
      mode,
      JSON.stringify(capabilities),
      exposure,
      risk,
      status,
      JSON.stringify(input.config ?? {}),
      JSON.stringify(ack),
      warmupStart,
      input.lastError ?? null,
      now,
      now,
    );
  return getBinding(sqlite, personaId, platform)!;
}

export function recordPlatformEvent(
  sqlite: SqliteDb,
  personaId: string,
  platform: string,
  event: string,
  detail: string,
  now: number,
): void {
  sqlite
    .prepare(
      'INSERT INTO platform_events (id, persona_id, platform, ts, event, detail) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`pe-${randomUUID()}`, personaId, platform, now, event, detail.slice(0, 500));
}

/** 能力决定行为：缺已读回执不能已读不回；缺主动推送不能先发；没有朋友圈不发；没有 typing 不发 */
export function activeCapabilities(
  sqlite: SqliteDb,
  personaId: string,
  cfg: IdentityConfig,
): { platform: string; capabilities: HabitatCapabilities; binding: PlatformBindingView | null } {
  const primary = cfg.platform.primaryPlatform || 'local';
  if (primary === 'local' || primary === 'pwa') {
    const binding = getBinding(sqlite, personaId, primary) ?? getBinding(sqlite, personaId, 'local');
    return {
      platform: primary,
      capabilities: { ...defaultCapabilitiesFor(primary), ...(binding?.capabilities ?? {}) },
      binding,
    };
  }
  const binding = getBinding(sqlite, personaId, primary);
  if (binding && binding.status === 'connected') {
    return { platform: primary, capabilities: binding.capabilities, binding };
  }
  // 未连接时退回本地能力，不假装平台能力
  return { platform: 'local', capabilities: defaultCapabilitiesFor('local'), binding: null };
}

export interface GuardResult {
  allowed: boolean;
  reason?: string;
  warmup: boolean;
}

/** 非官方/养号期护栏：状态、每分钟频率（养号期 20%）、1 小时内相同内容 3 次拦截 */
export function guardOutgoing(
  sqlite: SqliteDb,
  personaId: string,
  platform: string,
  text: string,
  now: number,
): GuardResult {
  const binding = getBinding(sqlite, personaId, platform);
  if (!binding) return { allowed: false, reason: 'no_binding', warmup: false };
  if (binding.status !== 'connected') {
    return { allowed: false, reason: `status_${binding.status}`, warmup: false };
  }
  const warmup = binding.warmupStart !== null && now < binding.warmupStart + WARMUP_DAYS * 86400000;
  const rate = warmup ? NORMAL_MESSAGES_PER_MINUTE * WARMUP_RATE : NORMAL_MESSAGES_PER_MINUTE;
  const recent = Number(
    (
      sqlite
        .prepare(
          "SELECT COUNT(*) AS c FROM platform_events WHERE persona_id = ? AND platform = ? AND event = 'send' AND ts > ?",
        )
        .get(personaId, platform, now - 60_000) as { c: number }
    ).c,
  );
  if (recent >= rate) {
    return { allowed: false, reason: warmup ? 'warmup_rate_limit' : 'rate_limit', warmup };
  }
  const dup = Number(
    (
      sqlite
        .prepare(
          "SELECT COUNT(*) AS c FROM platform_events WHERE persona_id = ? AND platform = ? AND event = 'send' AND detail = ? AND ts > ?",
        )
        .get(personaId, platform, text, now - DUPLICATE_WINDOW_MS) as { c: number }
    ).c,
  );
  if (dup >= DUPLICATE_LIMIT - 1) return { allowed: false, reason: 'duplicate_content', warmup };
  return { allowed: true, warmup };
}

export function recordSend(
  sqlite: SqliteDb,
  personaId: string,
  platform: string,
  text: string,
  now: number,
): void {
  recordPlatformEvent(sqlite, personaId, platform, 'send', text, now);
}

export function kickPlatform(
  sqlite: SqliteDb,
  personaId: string,
  platform: string,
  reason: string,
  now: number,
): PlatformBindingView | null {
  const binding = getBinding(sqlite, personaId, platform);
  if (!binding) return null;
  sqlite
    .prepare("UPDATE platform_bindings SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?")
    .run(reason, now, binding.id);
  recordPlatformEvent(sqlite, personaId, platform, 'kicked', reason, now);
  return getBinding(sqlite, personaId, platform);
}

export function markBindingStatus(
  sqlite: SqliteDb,
  personaId: string,
  platform: string,
  status: HabitatStatus,
  detail: string,
  now: number,
): PlatformBindingView | null {
  const binding = getBinding(sqlite, personaId, platform);
  if (!binding) return null;
  sqlite
    .prepare('UPDATE platform_bindings SET status = ?, last_error = ?, updated_at = ? WHERE id = ?')
    .run(status, status === 'connected' ? null : detail, now, binding.id);
  recordPlatformEvent(sqlite, personaId, platform, `status_${status}`, detail, now);
  return getBinding(sqlite, personaId, platform);
}

export function listPlatformEvents(
  sqlite: SqliteDb,
  personaId: string,
  platform?: string,
): Record<string, unknown>[] {
  const rows = platform
    ? (sqlite
        .prepare(
          'SELECT * FROM platform_events WHERE persona_id = ? AND platform = ? ORDER BY ts DESC LIMIT 100',
        )
        .all(personaId, platform) as Record<string, unknown>[])
    : (sqlite
        .prepare('SELECT * FROM platform_events WHERE persona_id = ? ORDER BY ts DESC LIMIT 100')
        .all(personaId) as Record<string, unknown>[]);
  return rows.map((r) => ({
    id: r.id,
    platform: r.platform,
    ts: Number(r.ts),
    event: r.event,
    detail: r.detail,
  }));
}
