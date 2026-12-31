import { randomUUID } from 'node:crypto';
import type { SqliteDb } from '../db/client';
import { indexShardFts, listShards, retrieveMemory, rowToShard, type StoredShard } from '../state/memory';
import { ftsTokens } from '../state/retrieval';

export function memoryOverview(sqlite: SqliteDb, personaId: string): Record<string, unknown> {
  const l0 = sqlite
    .prepare(
      `SELECT ts, role, gist, topics_json, emotion FROM session_stream
       WHERE persona_id = ? ORDER BY ts DESC LIMIT 40`,
    )
    .all(personaId) as Record<string, unknown>[];
  const shards = listShards(sqlite, personaId, 200).map((s) => ({
    id: s.id,
    title: s.title,
    startAt: s.startAt,
    endAt: s.endAt,
    importance: s.importance,
    state: s.state,
    pinned:
      (
        sqlite.prepare('SELECT pinned FROM topic_shards WHERE id = ?').get(s.id) as
          { pinned: number } | undefined
      )?.pinned === 1,
    summary: s.summary,
  }));
  const cards = sqlite
    .prepare(
      `SELECT id, kind, content, importance, half_life_days, last_used_at, pinned FROM memory_cards
       WHERE persona_id = ? ORDER BY pinned DESC, importance DESC LIMIT 100`,
    )
    .all(personaId) as Record<string, unknown>[];
  const weekly = sqlite
    .prepare('SELECT week, summary FROM weekly_summaries WHERE persona_id = ? ORDER BY week DESC LIMIT 12')
    .all(personaId) as Record<string, unknown>[];
  const rawMessages = sqlite
    .prepare(
      `SELECT id, role, bubbles_json, sent_at FROM messages WHERE persona_id = ? AND sent_at IS NOT NULL
       ORDER BY sent_at DESC LIMIT 40`,
    )
    .all(personaId) as Record<string, unknown>[];
  return {
    l0: l0.reverse().map((r) => ({
      ts: Number(r.ts),
      role: String(r.role),
      gist: String(r.gist),
      topics: JSON.parse(String(r.topics_json ?? '[]')),
      emotion: String(r.emotion ?? 'neutral'),
    })),
    rawMessages: rawMessages.reverse().map((r) => ({
      id: String(r.id),
      role: String(r.role),
      text: (JSON.parse(String(r.bubbles_json ?? '[]')) as string[]).join(' '),
      sentAt: Number(r.sent_at),
    })),
    shards,
    cards: cards.map((r) => ({
      id: String(r.id),
      kind: String(r.kind),
      content: String(r.content),
      importance: Number(r.importance),
      halfLifeDays: Number(r.half_life_days),
      lastUsedAt: r.last_used_at === null ? null : Number(r.last_used_at),
      pinned: Number(r.pinned ?? 0) === 1,
    })),
    weeklySummaries: weekly.map((w) => ({ week: String(w.week), summary: String(w.summary) })),
  };
}

export function shardDetail(
  sqlite: SqliteDb,
  personaId: string,
  shardId: string,
): Record<string, unknown> | null {
  const row = sqlite
    .prepare('SELECT * FROM topic_shards WHERE id = ? AND persona_id = ?')
    .get(shardId, personaId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const shard = rowToShard(row);
  const ids = shard.messageIds;
  const messages = ids.length
    ? (sqlite
        .prepare(
          `SELECT id, role, bubbles_json, sent_at FROM messages WHERE persona_id = ? AND id IN (${ids.map(() => '?').join(',')})
           ORDER BY sent_at ASC`,
        )
        .all(personaId, ...ids) as Record<string, unknown>[])
    : [];
  return {
    shard: { ...shard, pinned: Number(row.pinned ?? 0) === 1 },
    messages: messages.map((m) => ({
      id: String(m.id),
      role: String(m.role),
      text: (JSON.parse(String(m.bubbles_json ?? '[]')) as string[]).join(' '),
      sentAt: Number(m.sent_at),
    })),
  };
}

function reindex(sqlite: SqliteDb, shard: StoredShard): void {
  const tokens = ftsTokens(
    `${shard.title} ${shard.aliases.join(' ')} ${shard.keywords.join(' ')} ${shard.state === 'fuzzy' ? '' : shard.summary}`,
  );
  indexShardFts(sqlite, shard.id, tokens);
}

export function patchMemoryShard(
  sqlite: SqliteDb,
  personaId: string,
  shardId: string,
  patch: { pinned?: boolean; summary?: string; state?: StoredShard['state'] },
  now: number,
): StoredShard | null {
  const row = sqlite
    .prepare('SELECT * FROM topic_shards WHERE id = ? AND persona_id = ?')
    .get(shardId, personaId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const shard = rowToShard(row);
  if (patch.pinned !== undefined) {
    sqlite.prepare('UPDATE topic_shards SET pinned = ? WHERE id = ?').run(patch.pinned ? 1 : 0, shardId);
  }
  if (patch.summary !== undefined) {
    shard.summary = patch.summary.slice(0, 500);
    sqlite.prepare('UPDATE topic_shards SET summary = ? WHERE id = ?').run(shard.summary, shardId);
    if (shard.state === 'fuzzy' && patch.summary) {
      shard.state = 'closed';
      sqlite.prepare("UPDATE topic_shards SET state = 'closed' WHERE id = ?").run(shardId);
    }
  }
  if (patch.state !== undefined) {
    shard.state = patch.state;
    if (patch.state === 'fuzzy') {
      shard.summary = '';
      sqlite
        .prepare(
          "UPDATE topic_shards SET state = 'fuzzy', summary = '', facts_json = '[]', open_loops_json = '[]', emotion_json = '{}' WHERE id = ?",
        )
        .run(shardId);
    } else {
      sqlite.prepare('UPDATE topic_shards SET state = ? WHERE id = ?').run(patch.state, shardId);
    }
  }
  reindex(sqlite, { ...shard, state: shard.state });
  void now;
  return shard;
}

export function deleteMemoryShard(sqlite: SqliteDb, personaId: string, shardId: string): boolean {
  const row = sqlite
    .prepare('SELECT id FROM topic_shards WHERE id = ? AND persona_id = ?')
    .get(shardId, personaId);
  if (!row) return false;
  sqlite.prepare('DELETE FROM topic_shards_fts WHERE shard_id = ?').run(shardId);
  sqlite.prepare('DELETE FROM topic_shards WHERE id = ? AND persona_id = ?').run(shardId, personaId);
  return true;
}

export function mergeMemoryShards(sqlite: SqliteDb, personaId: string, ids: string[]): StoredShard | null {
  const unique = [...new Set(ids)].filter(Boolean);
  if (unique.length < 2) return null;
  const rows = unique
    .map(
      (id) =>
        sqlite.prepare('SELECT * FROM topic_shards WHERE id = ? AND persona_id = ?').get(id, personaId) as
          Record<string, unknown> | undefined,
    )
    .filter(Boolean) as Record<string, unknown>[];
  if (rows.length < 2) return null;
  const shards = rows.map(rowToShard).sort((a, b) => a.startAt - b.startAt);
  const first = shards[0]!;
  const merged: StoredShard = {
    ...first,
    title: first.title,
    aliases: [...new Set(shards.flatMap((s) => s.aliases))].slice(0, 12),
    startAt: Math.min(...shards.map((s) => s.startAt)),
    endAt: Math.max(...shards.map((s) => s.endAt)),
    summary: [...new Set(shards.map((s) => s.summary).filter(Boolean))].join('；').slice(0, 500),
    facts: [...new Set(shards.flatMap((s) => s.facts))].slice(0, 30),
    openLoops: [...new Set(shards.flatMap((s) => s.openLoops))].slice(0, 20),
    emotion: { valence: shards.reduce((a, s) => a + (s.emotion.valence ?? 0), 0) / shards.length },
    keywords: [...new Set(shards.flatMap((s) => s.keywords))].slice(0, 20),
    messageIds: [...new Set(shards.flatMap((s) => s.messageIds))],
    importance: Math.max(...shards.map((s) => s.importance)),
    state: 'closed',
  };
  sqlite
    .prepare(
      `UPDATE topic_shards SET title = ?, aliases_json = ?, start_at = ?, end_at = ?, summary = ?, facts_json = ?,
       open_loops_json = ?, emotion_json = ?, keywords_json = ?, message_ids_json = ?, importance = ?, state = 'closed'
       WHERE id = ? AND persona_id = ?`,
    )
    .run(
      merged.title,
      JSON.stringify(merged.aliases),
      merged.startAt,
      merged.endAt,
      merged.summary,
      JSON.stringify(merged.facts),
      JSON.stringify(merged.openLoops),
      JSON.stringify(merged.emotion),
      JSON.stringify(merged.keywords),
      JSON.stringify(merged.messageIds),
      merged.importance,
      first.id,
      personaId,
    );
  for (const s of shards.slice(1)) deleteMemoryShard(sqlite, personaId, s.id);
  reindex(sqlite, merged);
  return merged;
}

export function memoryRetrievalTest(
  sqlite: SqliteDb,
  personaId: string,
  query: string,
  now: number,
  dictionary: string[] = [],
): Record<string, unknown> {
  const bundle = retrieveMemory(sqlite, personaId, query, now, dictionary);
  return {
    query,
    queryEntities: bundle.queryEntities,
    shards: bundle.shards.map((s) => ({
      id: s.shard.id,
      title: s.shard.title,
      usage: s.usage,
      score: s.score,
      reasons: s.reasons,
      summary: s.shard.summary,
      state: s.shard.state,
    })),
    l0: bundle.l0,
    cards: bundle.cards.map((c) => ({ id: c.id, kind: c.kind, content: c.content })),
  };
}

export function exportMemory(sqlite: SqliteDb, personaId: string): Record<string, unknown> {
  const overview = memoryOverview(sqlite, personaId);
  const shardIds = (overview.shards as { id: string }[]).map((s) => s.id);
  const details = shardIds.map((id) => shardDetail(sqlite, personaId, id)).filter(Boolean);
  return {
    format: 'almost-real-memory/1',
    personaId,
    exportedAt: Date.now(),
    shards: details,
    l0: overview.l0,
    cards: overview.cards,
    weeklySummaries: overview.weeklySummaries,
  };
}

export function importMemory(
  sqlite: SqliteDb,
  personaId: string,
  pack: {
    shards?: { shard: StoredShard }[];
    l0?: { ts: number; role: string; gist: string; topics?: string[]; emotion?: string }[];
    cards?: { kind: string; content: string; importance?: number; halfLifeDays?: number }[];
  },
  now: number,
): { shards: number; l0: number; cards: number } {
  let shardCount = 0;
  for (const item of pack.shards ?? []) {
    const s = item.shard;
    if (!s || !s.title) continue;
    const exists = sqlite
      .prepare('SELECT 1 FROM topic_shards WHERE persona_id = ? AND title = ? AND end_at = ?')
      .get(personaId, s.title, s.endAt);
    if (exists) continue;
    const id = `shard-${randomUUID()}`;
    sqlite
      .prepare(
        `INSERT INTO topic_shards
         (id, persona_id, title, aliases_json, start_at, end_at, summary, facts_json, open_loops_json, emotion_json,
          keywords_json, message_ids_json, importance, state, pinned)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      )
      .run(
        id,
        personaId,
        s.title,
        JSON.stringify(s.aliases ?? []),
        s.startAt,
        s.endAt,
        s.summary ?? '',
        JSON.stringify(s.facts ?? []),
        JSON.stringify(s.openLoops ?? []),
        JSON.stringify(s.emotion ?? {}),
        JSON.stringify(s.keywords ?? []),
        JSON.stringify(s.messageIds ?? []),
        s.importance ?? 0.5,
        s.state ?? 'closed',
      );
    reindex(sqlite, { ...s, id, personaId });
    shardCount += 1;
  }
  let l0Count = 0;
  for (const row of pack.l0 ?? []) {
    sqlite
      .prepare(
        'INSERT INTO session_stream (id, persona_id, ts, role, gist, topics_json, emotion) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        `stream-${randomUUID()}`,
        personaId,
        row.ts,
        row.role,
        row.gist.slice(0, 200),
        JSON.stringify(row.topics ?? []),
        row.emotion ?? 'neutral',
      );
    l0Count += 1;
  }
  let cardCount = 0;
  for (const c of pack.cards ?? []) {
    const exists = sqlite
      .prepare('SELECT 1 FROM memory_cards WHERE persona_id = ? AND kind = ? AND content = ?')
      .get(personaId, c.kind, c.content);
    if (exists) continue;
    sqlite
      .prepare(
        `INSERT INTO memory_cards (id, persona_id, kind, content, importance, half_life_days, last_used_at, pinned)
         VALUES (?, ?, ?, ?, ?, ?, NULL, 0)`,
      )
      .run(`card-${randomUUID()}`, personaId, c.kind, c.content, c.importance ?? 0.5, c.halfLifeDays ?? 30);
    cardCount += 1;
  }
  void now;
  return { shards: shardCount, l0: l0Count, cards: cardCount };
}

export function patchMemoryCard(
  sqlite: SqliteDb,
  personaId: string,
  cardId: string,
  patch: { pinned?: boolean; content?: string; importance?: number },
): boolean {
  const row = sqlite
    .prepare('SELECT * FROM memory_cards WHERE id = ? AND persona_id = ?')
    .get(cardId, personaId) as Record<string, unknown> | undefined;
  if (!row) return false;
  if (patch.pinned !== undefined) {
    sqlite.prepare('UPDATE memory_cards SET pinned = ? WHERE id = ?').run(patch.pinned ? 1 : 0, cardId);
  }
  if (patch.content !== undefined) {
    sqlite
      .prepare('UPDATE memory_cards SET content = ? WHERE id = ?')
      .run(patch.content.slice(0, 2000), cardId);
  }
  if (patch.importance !== undefined) {
    sqlite
      .prepare('UPDATE memory_cards SET importance = ? WHERE id = ?')
      .run(Math.min(1, Math.max(0, patch.importance)), cardId);
  }
  return true;
}

export function deleteMemoryCard(sqlite: SqliteDb, personaId: string, cardId: string): boolean {
  const res = sqlite
    .prepare('DELETE FROM memory_cards WHERE id = ? AND persona_id = ?')
    .run(cardId, personaId);
  return res.changes > 0;
}
