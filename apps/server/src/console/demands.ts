import { randomUUID } from 'node:crypto';
import type { DemandView } from '@almost-real/shared';
import type { SqliteDb } from '../db/client';

const MAX_ACTIVE_DEMANDS = 3;

export function rowToDemand(row: Record<string, unknown>): DemandView {
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    text: String(row.text),
    frequency: String(row.frequency) as DemandView['frequency'],
    lastRaisedAt:
      row.last_raised_at === null || row.last_raised_at === undefined ? null : Number(row.last_raised_at),
    compliance: JSON.parse(String(row.compliance_json ?? '[]')) as DemandView['compliance'],
    resentment: Number(row.resentment ?? 0),
    active: Number(row.active ?? 1) === 1,
    occasion: String(row.occasion ?? ''),
    reactionStrength: Number(row.reaction_strength ?? 0.5),
    createdAt: Number(row.created_at ?? 0),
  };
}

export function listDemands(sqlite: SqliteDb, personaId: string): DemandView[] {
  const rows = sqlite
    .prepare('SELECT * FROM demands WHERE persona_id = ? ORDER BY created_at ASC')
    .all(personaId) as Record<string, unknown>[];
  return rows.map(rowToDemand);
}

export function getDemand(sqlite: SqliteDb, personaId: string, id: string): DemandView | null {
  const row = sqlite.prepare('SELECT * FROM demands WHERE id = ? AND persona_id = ?').get(id, personaId) as
    Record<string, unknown> | undefined;
  return row ? rowToDemand(row) : null;
}

export function createDemand(
  sqlite: SqliteDb,
  personaId: string,
  input: { text: string; frequency?: DemandView['frequency']; occasion?: string; reactionStrength?: number },
  now: number,
): DemandView {
  const activeCount = Number(
    (
      sqlite
        .prepare('SELECT COUNT(*) AS c FROM demands WHERE persona_id = ? AND active = 1')
        .get(personaId) as { c: number }
    ).c,
  );
  if (activeCount >= MAX_ACTIVE_DEMANDS) throw new Error('max_active_demands');
  const id = `demand-${randomUUID()}`;
  sqlite
    .prepare(
      `INSERT INTO demands (id, persona_id, text, frequency, last_raised_at, compliance_json, resentment, active, occasion, reaction_strength, created_at, updated_at)
       VALUES (?, ?, ?, ?, NULL, '[]', 0, 1, ?, ?, ?, ?)`,
    )
    .run(
      id,
      personaId,
      input.text.trim().slice(0, 200),
      input.frequency ?? 'once',
      input.occasion ?? '',
      Math.min(1, Math.max(0, input.reactionStrength ?? 0.5)),
      now,
      now,
    );
  return getDemand(sqlite, personaId, id)!;
}

export function deactivateDemand(
  sqlite: SqliteDb,
  personaId: string,
  id: string,
  now: number,
): DemandView | null {
  const d = getDemand(sqlite, personaId, id);
  if (!d) return null;
  sqlite.prepare('UPDATE demands SET active = 0, updated_at = ? WHERE id = ?').run(now, id);
  return getDemand(sqlite, personaId, id);
}

export type DemandEvent = 'raised' | 'complied' | 'rejected' | 'compensated';

/** 被拒：前两次轻微上升，第 3 次起明显上升；补偿/遵从下降 */
export function recordDemandEvent(
  sqlite: SqliteDb,
  personaId: string,
  demandId: string,
  event: DemandEvent,
  note: string,
  now: number,
): DemandView | null {
  const demand = getDemand(sqlite, personaId, demandId);
  if (!demand) return null;
  const history = [...demand.compliance, { ts: now, event, note }].slice(-50);
  let resentment = demand.resentment;
  if (event === 'rejected') {
    const rejectsSoFar = history.filter((h) => h.event === 'rejected').length;
    resentment += rejectsSoFar >= 3 ? 0.25 * (0.5 + demand.reactionStrength) : 0.03;
  } else if (event === 'compensated') {
    resentment -= 0.25;
  } else if (event === 'complied') {
    resentment -= 0.05;
  }
  resentment = Math.min(1, Math.max(0, Math.round(resentment * 1000) / 1000));
  sqlite
    .prepare(
      'UPDATE demands SET compliance_json = ?, resentment = ?, last_raised_at = ?, updated_at = ? WHERE id = ?',
    )
    .run(JSON.stringify(history), resentment, event === 'raised' ? now : demand.lastRaisedAt, now, demandId);
  sqlite
    .prepare(
      'INSERT INTO demand_events (id, demand_id, persona_id, ts, event, note) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(`de-${randomUUID()}`, demandId, personaId, now, event, note.slice(0, 200));
  return getDemand(sqlite, personaId, demandId);
}

/** 按频率在 tick 中记录 raise 事件（不自动发消息，避免打断对话；只让控制台看到“她今天提过”） */
export function raiseDueDemands(sqlite: SqliteDb, personaId: string, now: number): number {
  const demands = listDemands(sqlite, personaId).filter((d) => d.active);
  let raised = 0;
  for (const d of demands) {
    const interval =
      d.frequency === 'daily' ? 86400000 : d.frequency === 'weekly' ? 7 * 86400000 : Number.POSITIVE_INFINITY;
    if (d.lastRaisedAt !== null && now - d.lastRaisedAt < interval) continue;
    const history = [...d.compliance, { ts: now, event: 'raised', note: '' }].slice(-50);
    sqlite
      .prepare('UPDATE demands SET last_raised_at = ?, compliance_json = ?, updated_at = ? WHERE id = ?')
      .run(now, JSON.stringify(history), now, d.id);
    sqlite
      .prepare(
        'INSERT INTO demand_events (id, demand_id, persona_id, ts, event, note) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(`de-${randomUUID()}`, d.id, personaId, now, 'raised', '');
    raised += 1;
  }
  return raised;
}
