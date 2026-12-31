import { randomUUID } from 'node:crypto';
import type { SqliteDb } from '../db/client';
import { loadRelation } from '../db/seed';
import {
  appraiseMessage,
  applyBondDelta,
  defaultBond,
  clamp01,
  round3,
  type Appraisal,
  type Bond,
  type ClaimRow,
  type ContactMask,
  type ContactRow,
  type GoalV5,
  type InnerThought,
} from './model';

// 说明：index.ts 里禁止循环引用 model 的 round3? 保留本文件内实现，避免依赖顺序问题
function stmt<T>(sqlite: SqliteDb, sql: string, ...params: unknown[]): T | undefined {
  return sqlite.prepare(sql).get(...params) as T | undefined;
}
function all<T>(sqlite: SqliteDb, sql: string, ...params: unknown[]): T[] {
  return sqlite.prepare(sql).all(...params) as T[];
}

export const OWNER_CONTACT = 'owner';

export function ensureOwnerContact(sqlite: SqliteDb, personaId: string, now: number): void {
  const persona = stmt<{ name: string; created_at: number }>(
    sqlite,
    'SELECT name, created_at FROM personas WHERE id = ?',
    personaId,
  );
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO contacts (id, persona_id, kind, relation, name, trust, last_seen_at, notes, created_at)
       VALUES ('owner', ?, 'owner', 'owner', ?, 1, NULL, '', ?)`,
    )
    .run(personaId, persona?.name ?? '他', now);
}

export function ensureBond(
  sqlite: SqliteDb,
  personaId: string,
  now: number,
  contactId = OWNER_CONTACT,
): Bond {
  const existing = stmt<Record<string, unknown>>(
    sqlite,
    'SELECT * FROM bonds WHERE persona_id = ? AND contact_id = ?',
    personaId,
    contactId,
  );
  if (existing) return bondFromRow(existing);
  const relation = loadRelation(sqlite, personaId, 'me');
  const bond = defaultBond(relation.stage, relation);
  saveBond(sqlite, personaId, bond, now, contactId);
  return bond;
}

export function bondFromRow(row: Record<string, unknown>): Bond {
  return {
    intimacy: Number(row.intimacy ?? 0),
    trust: Number(row.trust ?? 0),
    security: Number(row.security ?? 0),
    admiration: Number(row.admiration ?? 0),
    resentment: Number(row.resentment ?? 0),
    dependence: Number(row.dependence ?? 0),
    curiosity: Number(row.curiosity ?? 0),
    tension: Number(row.tension ?? 0),
    commitment: Number(row.commitment ?? 0),
  };
}

export function saveBond(
  sqlite: SqliteDb,
  personaId: string,
  bond: Bond,
  now: number,
  contactId = OWNER_CONTACT,
): void {
  sqlite
    .prepare(
      `INSERT INTO bonds (persona_id, contact_id, intimacy, trust, security, admiration, resentment, dependence, curiosity, tension, commitment, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(persona_id, contact_id) DO UPDATE SET intimacy=excluded.intimacy, trust=excluded.trust,
       security=excluded.security, admiration=excluded.admiration, resentment=excluded.resentment,
       dependence=excluded.dependence, curiosity=excluded.curiosity, tension=excluded.tension,
       commitment=excluded.commitment, updated_at=excluded.updated_at`,
    )
    .run(
      personaId,
      contactId,
      round3(clamp01(bond.intimacy)),
      round3(clamp01(bond.trust)),
      round3(clamp01(bond.security)),
      round3(clamp01(bond.admiration)),
      round3(clamp01(bond.resentment)),
      round3(clamp01(bond.dependence)),
      round3(clamp01(bond.curiosity)),
      round3(clamp01(bond.tension)),
      round3(clamp01(bond.commitment)),
      now,
    );
}

export function listContacts(sqlite: SqliteDb, personaId: string): ContactRow[] {
  return all<Record<string, unknown>>(
    sqlite,
    'SELECT * FROM contacts WHERE persona_id = ? ORDER BY created_at ASC',
    personaId,
  ).map((r) => ({
    id: String(r.id),
    personaId: String(r.persona_id),
    kind: String(r.kind) as ContactRow['kind'],
    relation: String(r.relation) as ContactRow['relation'],
    name: String(r.name ?? ''),
    trust: Number(r.trust ?? 0.4),
    lastSeenAt: r.last_seen_at === null || r.last_seen_at === undefined ? null : Number(r.last_seen_at),
    notes: String(r.notes ?? ''),
  }));
}

export function addContact(
  sqlite: SqliteDb,
  personaId: string,
  input: {
    id?: string;
    kind?: ContactRow['kind'];
    relation?: ContactRow['relation'];
    name: string;
    notes?: string;
    trust?: number;
  },
  now: number,
): ContactRow {
  const id = input.id || `c-${randomUUID().slice(0, 8)}`;
  sqlite
    .prepare(
      `INSERT OR REPLACE INTO contacts (id, persona_id, kind, relation, name, trust, last_seen_at, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      personaId,
      input.kind ?? 'human',
      input.relation ?? 'friend',
      input.name,
      clamp01(input.trust ?? 0.4),
      now,
      input.notes ?? '',
      now,
    );
  return getContact(sqlite, personaId, id)!;
}

export function getContact(sqlite: SqliteDb, personaId: string, id: string): ContactRow | null {
  const row = stmt<Record<string, unknown>>(
    sqlite,
    'SELECT * FROM contacts WHERE persona_id = ? AND id = ?',
    personaId,
    id,
  );
  if (!row) return null;
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    kind: String(row.kind) as ContactRow['kind'],
    relation: String(row.relation) as ContactRow['relation'],
    name: String(row.name ?? ''),
    trust: Number(row.trust ?? 0.4),
    lastSeenAt: row.last_seen_at === null || row.last_seen_at === undefined ? null : Number(row.last_seen_at),
    notes: String(row.notes ?? ''),
  };
}

export function updateContactTrust(
  sqlite: SqliteDb,
  personaId: string,
  contactId: string,
  delta: number,
  now: number,
): void {
  const c = getContact(sqlite, personaId, contactId);
  if (!c) return;
  sqlite
    .prepare('UPDATE contacts SET trust = ?, last_seen_at = ? WHERE persona_id = ? AND id = ?')
    .run(clamp01(c.trust + delta), now, personaId, contactId);
}

export function getContactMask(sqlite: SqliteDb, personaId: string, contactId: string): ContactMask {
  const row = stmt<Record<string, unknown>>(
    sqlite,
    'SELECT * FROM contact_masks WHERE persona_id = ? AND contact_id = ?',
    personaId,
    contactId,
  );
  if (!row) {
    return { personaId, contactId, warmth: 0.5, disclosure: 0.3, agreeableness: 0.5, formality: 0.4 };
  }
  return {
    personaId,
    contactId,
    warmth: Number(row.warmth ?? 0.5),
    disclosure: Number(row.disclosure ?? 0.3),
    agreeableness: Number(row.agreeableness ?? 0.5),
    formality: Number(row.formality ?? 0.4),
  };
}

export function saveContactMask(
  sqlite: SqliteDb,
  personaId: string,
  contactId: string,
  mask: Partial<Omit<ContactMask, 'personaId' | 'contactId'>>,
  now: number,
): ContactMask {
  const cur = getContactMask(sqlite, personaId, contactId);
  const next = { ...cur, ...mask };
  sqlite
    .prepare(
      `INSERT INTO contact_masks (id, persona_id, contact_id, warmth, disclosure, agreeableness, formality, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(persona_id, contact_id) DO UPDATE SET warmth=excluded.warmth, disclosure=excluded.disclosure,
       agreeableness=excluded.agreeableness, formality=excluded.formality, updated_at=excluded.updated_at`,
    )
    .run(
      `cm-${personaId}-${contactId}`,
      personaId,
      contactId,
      clamp01(next.warmth),
      clamp01(next.disclosure),
      clamp01(next.agreeableness),
      clamp01(next.formality),
      now,
    );
  return next;
}

export interface AppraisalRecord {
  id: string;
  appraisal: Appraisal;
  event: string;
  bondBefore: Bond;
  bondAfter: Bond;
  wound?: number;
  redLine?: string;
}

export function recordIncomingAppraisal(
  sqlite: SqliteDb,
  personaId: string,
  messageId: string,
  text: string,
  now: number,
  contactId = OWNER_CONTACT,
  redLine?: string | null,
): AppraisalRecord {
  ensureOwnerContact(sqlite, personaId, now);
  const relation = loadRelation(sqlite, personaId, 'me');
  const before = ensureBond(sqlite, personaId, now, contactId);
  const result = appraiseMessage(text, { now, lastSeenAt: relation.lastSeenAt, redLine: redLine ?? null });
  const after = applyBondDelta(before, result.delta);
  saveBond(sqlite, personaId, after, now, contactId);
  const id = `ap-${randomUUID()}`;
  sqlite
    .prepare(
      `INSERT INTO appraisals (id, persona_id, message_id, contact_id, desirability, fairness, agency, certainty, urgency, relevance, event, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      personaId,
      messageId,
      contactId,
      result.appraisal.desirability,
      result.appraisal.fairness,
      result.appraisal.agency,
      result.appraisal.certainty,
      result.appraisal.urgency,
      result.appraisal.relevance,
      result.event,
      now,
    );
  if ((result.wound ?? 0) > 0) recordWound(sqlite, personaId, result.event, result.wound!, now);
  if (result.redLine) recordRedLine(sqlite, personaId, result.redLine, 2, text.slice(0, 80), now);
  if ((result.wound ?? 0) < 0) repairLatestWound(sqlite, personaId, now);
  return {
    id,
    appraisal: result.appraisal,
    event: result.event,
    bondBefore: before,
    bondAfter: after,
    wound: result.wound,
    redLine: result.redLine,
  };
}

export function recordWound(
  sqlite: SqliteDb,
  personaId: string,
  source: string,
  severity: number,
  now: number,
): string {
  const id = `w-${randomUUID()}`;
  sqlite
    .prepare(
      'INSERT INTO wounds (id, persona_id, source, severity, repaired_at, created_at) VALUES (?, ?, ?, ?, NULL, ?)',
    )
    .run(id, personaId, source, Math.max(1, Math.round(severity)), now);
  escalateCrisis(sqlite, personaId, now, source);
  return id;
}

/** R1：伤口/越线阈值统一升级；1–2 条未修复 = cold_war，≥3 = breakup。
 * 历史兼容：已有 breakup 且有人修复到 1–2 条时降回 cold_war；0 条 = repaired。 */
export function escalateCrisis(
  sqlite: SqliteDb,
  personaId: string,
  now: number,
  reason = '',
): { phase: string; unrepaired: number } {
  const unrepaired = Number(
    stmt<{ c: number }>(
      sqlite,
      'SELECT COUNT(*) AS c FROM wounds WHERE persona_id = ? AND repaired_at IS NULL',
      personaId,
    )?.c ?? 0,
  );
  const existing = stmt<Record<string, unknown>>(
    sqlite,
    'SELECT * FROM relationship_crisis WHERE persona_id = ?',
    personaId,
  );
  if (unrepaired >= 3) {
    sqlite
      .prepare(
        `INSERT INTO relationship_crisis (persona_id, phase, started_at, resolved_at, reason, updated_at)
         VALUES (?, 'breakup', ?, NULL, ?, ?)
         ON CONFLICT(persona_id) DO UPDATE SET phase='breakup', started_at=COALESCE(relationship_crisis.started_at, excluded.started_at),
         resolved_at=NULL, reason=excluded.reason, updated_at=excluded.updated_at`,
      )
      .run(personaId, now, reason || '多次伤害未修复', now);
    return { phase: 'breakup', unrepaired };
  }
  if (unrepaired > 0) {
    sqlite
      .prepare(
        `INSERT INTO relationship_crisis (persona_id, phase, started_at, resolved_at, reason, updated_at)
         VALUES (?, 'cold_war', ?, NULL, ?, ?)
         ON CONFLICT(persona_id) DO UPDATE SET phase='cold_war', resolved_at=NULL,
         reason=CASE WHEN relationship_crisis.phase='breakup' THEN '修复中，仍有未修复伤口' ELSE excluded.reason END,
         updated_at=excluded.updated_at`,
      )
      .run(personaId, now, reason || '有未修复伤口', now);
    return { phase: 'cold_war', unrepaired };
  }
  if (existing) {
    sqlite
      .prepare(
        'UPDATE relationship_crisis SET phase = ?, resolved_at = ?, updated_at = ? WHERE persona_id = ?',
      )
      .run('repaired', now, now, personaId);
    return { phase: 'repaired', unrepaired: 0 };
  }
  return { phase: 'none', unrepaired: 0 };
}

export function recordRedLine(
  sqlite: SqliteDb,
  personaId: string,
  type: string,
  severity: number,
  note: string,
  now: number,
): void {
  sqlite
    .prepare(
      'INSERT INTO red_lines (id, persona_id, type, severity, note, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`rl-${randomUUID()}`, personaId, type, Math.max(1, Math.round(severity)), note, now);
  // R1：与 recordWound 共用同一套伤口阈值升级
  escalateCrisis(sqlite, personaId, now, note || type);
}

export function repairLatestWound(sqlite: SqliteDb, personaId: string, now: number): boolean {
  const wound = stmt<{ id: string }>(
    sqlite,
    'SELECT id FROM wounds WHERE persona_id = ? AND repaired_at IS NULL ORDER BY created_at DESC LIMIT 1',
    personaId,
  );
  if (!wound) return false;
  sqlite.prepare('UPDATE wounds SET repaired_at = ? WHERE id = ?').run(now, wound.id);
  escalateCrisis(sqlite, personaId, now, '具体修复');
  return true;
}

export function getCrisis(
  sqlite: SqliteDb,
  personaId: string,
): { phase: string; reason: string; startedAt: number | null; resolvedAt: number | null } {
  const row = stmt<Record<string, unknown>>(
    sqlite,
    'SELECT * FROM relationship_crisis WHERE persona_id = ?',
    personaId,
  );
  return {
    phase: String(row?.phase ?? 'none'),
    reason: String(row?.reason ?? ''),
    startedAt: row?.started_at === null || row?.started_at === undefined ? null : Number(row.started_at),
    resolvedAt: row?.resolved_at === null || row?.resolved_at === undefined ? null : Number(row.resolved_at),
  };
}

export function getWounds(
  sqlite: SqliteDb,
  personaId: string,
): { id: string; source: string; severity: number; repairedAt: number | null; createdAt: number }[] {
  return all<Record<string, unknown>>(
    sqlite,
    'SELECT * FROM wounds WHERE persona_id = ? ORDER BY created_at DESC LIMIT 50',
    personaId,
  ).map((r) => ({
    id: String(r.id),
    source: String(r.source),
    severity: Number(r.severity ?? 1),
    repairedAt: r.repaired_at === null || r.repaired_at === undefined ? null : Number(r.repaired_at),
    createdAt: Number(r.created_at ?? 0),
  }));
}

// ---------- claims ----------
export function createClaim(
  sqlite: SqliteDb,
  personaId: string,
  contactId: string,
  input: { claim: string; truth: string; motive: ClaimRow['motive']; risk?: number; createdAt: number },
): ClaimRow {
  const id = `cl-${randomUUID()}`;
  sqlite
    .prepare(
      `INSERT INTO claims (id, persona_id, contact_id, claim, truth, motive, risk, status, created_at, exposed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, NULL)`,
    )
    .run(
      id,
      personaId,
      contactId,
      input.claim,
      input.truth,
      input.motive,
      input.risk ?? 0.45,
      input.createdAt,
    );
  return getClaim(sqlite, id)!;
}

export function getClaim(sqlite: SqliteDb, id: string): ClaimRow | null {
  const r = stmt<Record<string, unknown>>(sqlite, 'SELECT * FROM claims WHERE id = ?', id);
  return r ? claimFromRow(r) : null;
}

function claimFromRow(r: Record<string, unknown>): ClaimRow {
  return {
    id: String(r.id),
    personaId: String(r.persona_id),
    contactId: String(r.contact_id),
    claim: String(r.claim),
    truth: String(r.truth),
    motive: String(r.motive) as ClaimRow['motive'],
    risk: Number(r.risk ?? 0.4),
    status: String(r.status) as ClaimRow['status'],
    createdAt: Number(r.created_at ?? 0),
    exposedAt: r.exposed_at === null || r.exposed_at === undefined ? null : Number(r.exposed_at),
  };
}

export function activeClaims(sqlite: SqliteDb, personaId: string, contactId = OWNER_CONTACT): ClaimRow[] {
  return all<Record<string, unknown>>(
    sqlite,
    "SELECT * FROM claims WHERE persona_id = ? AND contact_id = ? AND status = 'active' ORDER BY created_at DESC LIMIT 20",
    personaId,
    contactId,
  ).map(claimFromRow);
}

export function allClaims(sqlite: SqliteDb, personaId: string, contactId = OWNER_CONTACT): ClaimRow[] {
  return all<Record<string, unknown>>(
    sqlite,
    'SELECT * FROM claims WHERE persona_id = ? AND contact_id = ? ORDER BY created_at DESC LIMIT 20',
    personaId,
    contactId,
  ).map(claimFromRow);
}

export function exposeClaim(sqlite: SqliteDb, claimId: string, now: number): ClaimRow | null {
  const claim = getClaim(sqlite, claimId);
  if (!claim) return null;
  sqlite.prepare("UPDATE claims SET status = 'exposed', exposed_at = ? WHERE id = ?").run(now, claimId);
  return getClaim(sqlite, claimId);
}

export function updateClaimStatus(
  sqlite: SqliteDb,
  claimId: string,
  status: ClaimRow['status'],
  now: number,
): void {
  sqlite
    .prepare('UPDATE claims SET status = ?, exposed_at = COALESCE(exposed_at, ?) WHERE id = ?')
    .run(status, now, claimId);
}

// ---------- base style ----------
const BUILTIN_FEWSHOTS = [
  '嗯 我知道',
  '行 你看着办',
  '怎么了',
  '我刚看到',
  '有点累了 晚点说',
  '你别多想',
  '先这样吧',
  '你吃了吗',
  '真的假的',
  '我没生气',
  '然后呢',
  '在忙 回头聊',
  '你想多了',
  '随便你',
  '今天风好大',
  '我也不是很懂',
  '你说得对',
  '这事儿再说',
  '有点烦',
  '好 听你的',
];

export const BASE_STYLE_VERSION = 'builtin-2026-12-30.v1';

export function ensureBaseStyle(sqlite: SqliteDb, now: number): void {
  const exists = stmt<{ c: number }>(sqlite, 'SELECT COUNT(*) AS c FROM base_style')?.c ?? 0;
  if (Number(exists) > 0) return;
  sqlite
    .prepare(
      `INSERT INTO base_style (id, version, metrics_json, fewshots_path, lexicon_json, rhythm_json, license, fewshots_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `bs-${BASE_STYLE_VERSION}`,
      BASE_STYLE_VERSION,
      JSON.stringify({
        avgBubbles: 1.2,
        shortRatio: 0.72,
        punctuation: { period: 0, ellipsis: 0.04 },
        pii: 0,
        thirdPartyNames: 0,
      }),
      'builtin',
      JSON.stringify(['嗯', '行', '好', '没事', '然后呢']),
      JSON.stringify({ bubbles: [1, 2], gapMs: [1200, 5000] }),
      'BASE_STYLE_LICENSE: 可商用，不可还原原文，不可识别个人',
      JSON.stringify(BUILTIN_FEWSHOTS),
      now,
    );
}

export function saveBaseStyle(
  sqlite: SqliteDb,
  input: {
    version: string;
    metrics: Record<string, unknown>;
    fewshots: string[];
    lexicon: unknown;
    rhythm: unknown;
    license?: string;
  },
  now: number,
): void {
  sqlite
    .prepare(
      `INSERT INTO base_style (id, version, metrics_json, fewshots_path, lexicon_json, rhythm_json, license, fewshots_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(version) DO UPDATE SET metrics_json=excluded.metrics_json, lexicon_json=excluded.lexicon_json,
       rhythm_json=excluded.rhythm_json, fewshots_json=excluded.fewshots_json, created_at=excluded.created_at`,
    )
    .run(
      `bs-${input.version}`,
      input.version,
      JSON.stringify(input.metrics ?? {}),
      'imported-pack',
      JSON.stringify(input.lexicon ?? []),
      JSON.stringify(input.rhythm ?? {}),
      input.license ?? 'BASE_STYLE_LICENSE: 可商用，不可还原原文，不可识别个人',
      JSON.stringify(input.fewshots ?? []),
      now,
    );
}

export function listBaseStyles(sqlite: SqliteDb): Record<string, unknown>[] {
  return all<Record<string, unknown>>(sqlite, 'SELECT * FROM base_style ORDER BY created_at DESC');
}

// ---------- goals ----------
export type GoalTypeV5 = GoalV5['type'];

export function listGoalsV5(sqlite: SqliteDb, personaId: string): GoalV5[] {
  return all<Record<string, unknown>>(
    sqlite,
    "SELECT * FROM goals WHERE persona_id = ? AND source = 'autonomous' ORDER BY intensity DESC, created_at DESC",
    personaId,
  ).map(goalFromRow);
}

function goalFromRow(r: Record<string, unknown>): GoalV5 {
  return {
    id: String(r.id),
    personaId: String(r.persona_id),
    contactId: String(r.contact_id ?? 'owner'),
    type: String(r.type) as GoalV5['type'],
    title: String(r.title ?? ''),
    intensity: Number(r.intensity ?? 0.5),
    deadline: r.deadline === null || r.deadline === undefined ? null : Number(r.deadline),
    progress: Number(r.progress ?? 0),
    status: String(r.status ?? 'active') as GoalV5['status'],
    reason: String(r.reason ?? ''),
    source: 'autonomous',
  };
}

export function createGoalV5(
  sqlite: SqliteDb,
  personaId: string,
  input: {
    type: GoalV5['type'];
    intensity: number;
    title?: string;
    reason?: string;
    deadline?: number | null;
  },
  now: number,
): GoalV5 {
  const id = `g5-${randomUUID()}`;
  sqlite
    .prepare(
      `INSERT INTO goals (id, persona_id, title, type, deadline, progress, strategy, naturalness_cap, status, priority,
       contact_id, intensity, source, reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, 0.8, 'active', 0, 'owner', ?, 'autonomous', ?, ?, ?)`,
    )
    .run(
      id,
      personaId,
      input.title ?? input.type,
      input.type,
      input.deadline ?? null,
      input.reason ?? '内心驱动',
      clamp01(input.intensity),
      input.reason ?? '',
      now,
      now,
    );
  return listGoalsV5(sqlite, personaId).find((g) => g.id === id)!;
}

export function updateGoalV5(
  sqlite: SqliteDb,
  id: string,
  patch: Partial<Pick<GoalV5, 'status' | 'progress' | 'intensity' | 'deadline' | 'reason'>>,
  now: number,
): void {
  const row = stmt<Record<string, unknown>>(sqlite, 'SELECT * FROM goals WHERE id = ?', id);
  if (!row) return;
  const g = goalFromRow(row);
  sqlite
    .prepare(
      'UPDATE goals SET status = ?, progress = ?, intensity = ?, deadline = ?, reason = ?, updated_at = ? WHERE id = ?',
    )
    .run(
      patch.status ?? g.status,
      clamp01(patch.progress ?? g.progress),
      clamp01(patch.intensity ?? g.intensity),
      patch.deadline !== undefined ? patch.deadline : g.deadline,
      patch.reason ?? g.reason,
      now,
      id,
    );
}

export function decayGoalsV5(sqlite: SqliteDb, personaId: string, now: number): void {
  const day = 86400000;
  for (const g of listGoalsV5(sqlite, personaId)) {
    if (g.status !== 'active') continue;
    const age =
      now -
      Number(
        stmt<{ updated_at: number }>(sqlite, 'SELECT updated_at FROM goals WHERE id = ?', g.id)?.updated_at ??
          now,
      );
    if (age > 2 * day) updateGoalV5(sqlite, g.id, { intensity: Math.max(0.1, g.intensity - 0.05) }, now);
    if (g.deadline && now > g.deadline) updateGoalV5(sqlite, g.id, { status: 'abandoned' }, now);
    if (g.progress >= 1) updateGoalV5(sqlite, g.id, { status: 'done' }, now);
  }
}

// ---------- inner monologue ----------
export function addInnerThought(sqlite: SqliteDb, personaId: string, thought: InnerThought): void {
  sqlite
    .prepare(
      `INSERT INTO inner_monologue (id, persona_id, contact_id, ts, thought, appraisal_json, emotion_json, goal_json, action, reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      thought.id,
      personaId,
      thought.contactId,
      thought.ts,
      thought.thought,
      JSON.stringify(thought.appraisal),
      JSON.stringify(thought.emotion),
      JSON.stringify(thought.goal ?? {}),
      thought.action,
      thought.reason,
      thought.ts,
    );
}

export function recentInner(sqlite: SqliteDb, personaId: string, limit = 5): InnerThought[] {
  return all<Record<string, unknown>>(
    sqlite,
    'SELECT * FROM inner_monologue WHERE persona_id = ? ORDER BY ts DESC LIMIT ?',
    personaId,
    limit,
  )
    .map(innerFromRow)
    .reverse();
}

export function innerFromRow(r: Record<string, unknown>): InnerThought {
  return {
    id: String(r.id),
    personaId: String(r.persona_id),
    contactId: String(r.contact_id ?? 'owner'),
    ts: Number(r.ts ?? 0),
    thought: String(r.thought ?? ''),
    appraisal: JSON.parse(String(r.appraisal_json ?? '{}')) as Appraisal,
    emotion: JSON.parse(String(r.emotion_json ?? '{}')) as InnerThought['emotion'],
    goal: JSON.parse(String(r.goal_json ?? '{}')) as InnerThought['goal'],
    action: String(r.action ?? 'none') as InnerThought['action'],
    reason: String(r.reason ?? ''),
  };
}

export function innerCount(sqlite: SqliteDb, personaId: string, since: number): number {
  return Number(
    stmt<{ c: number }>(
      sqlite,
      'SELECT COUNT(*) AS c FROM inner_monologue WHERE persona_id = ? AND ts >= ?',
      personaId,
      since,
    )?.c ?? 0,
  );
}

// ---------- social ----------
export function addContactMessage(
  sqlite: SqliteDb,
  personaId: string,
  contactId: string,
  role: 'user' | 'assistant',
  text: string,
  ts: number,
): void {
  sqlite
    .prepare(
      'INSERT INTO contact_messages (id, persona_id, contact_id, role, text, ts) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`cmsg-${randomUUID()}`, personaId, contactId, role, text, ts);
}

export function listContactMessages(
  sqlite: SqliteDb,
  personaId: string,
  contactId: string,
  limit = 50,
): { role: string; text: string; ts: number }[] {
  return all<Record<string, unknown>>(
    sqlite,
    'SELECT role, text, ts FROM contact_messages WHERE persona_id = ? AND contact_id = ? ORDER BY ts DESC LIMIT ?',
    personaId,
    contactId,
    limit,
  )
    .map((r) => ({ role: String(r.role), text: String(r.text), ts: Number(r.ts) }))
    .reverse();
}

export function addComment(
  sqlite: SqliteDb,
  personaId: string,
  postId: string,
  contactId: string,
  text: string,
  now: number,
): void {
  sqlite
    .prepare(
      'INSERT INTO post_comments (id, persona_id, post_id, contact_id, text, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`pc-${randomUUID()}`, personaId, postId, contactId, text, now);
}

export function likePost(
  sqlite: SqliteDb,
  personaId: string,
  postId: string,
  contactId: string,
  now: number,
): void {
  sqlite
    .prepare(
      'INSERT OR IGNORE INTO post_likes (post_id, persona_id, contact_id, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(postId, personaId, contactId, now);
}

export function listPostsV5(sqlite: SqliteDb, personaId: string): Record<string, unknown>[] {
  return all<Record<string, unknown>>(
    sqlite,
    'SELECT * FROM posts WHERE persona_id = ? ORDER BY ts DESC LIMIT 50',
    personaId,
  );
}

export function profileNote(sqlite: SqliteDb, personaId: string): string {
  const row = stmt<{ notes: string }>(
    sqlite,
    "SELECT notes FROM contacts WHERE persona_id = ? AND id = 'owner'",
    personaId,
  );
  return row?.notes ?? '';
}
