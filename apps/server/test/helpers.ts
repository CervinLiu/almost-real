import { openDb, type DbHandle } from '../src/db/client';
import { seedDatabase } from '../src/db/seed';
import { Runtime } from '../src/engine/runtime';
import { LlmClient } from '../src/llm/client';
import { createMockBackend } from '../src/llm/mock';
import type { StreamEvent } from '../src/engine/events';

export interface Harness {
  db: DbHandle;
  runtime: Runtime;
  llm: LlmClient;
  events: StreamEvent[];
  start: number;
  setNow: (ts: number) => void;
}

export function makeHarness(startIso = '2026-12-28T19:00:00+08:00'): Harness {
  const db = openDb(':memory:');
  const start = Date.parse(startIso);
  seedDatabase(db, start);
  let clock = start;
  const llm = new LlmClient(db.sqlite, {
    backend: createMockBackend({ model: 'deepseek-flash' }),
    clock: () => clock,
  });
  const runtime = new Runtime({ db, llm });
  const events: StreamEvent[] = [];
  runtime.subscribe((e) => events.push(e));
  return {
    db,
    runtime,
    llm,
    events,
    start,
    setNow: (ts: number) => {
      clock = ts;
      llm.clock = () => clock;
    },
  };
}

export interface DeliveryPlanEntry {
  text: string;
  at: number;
  index: number;
  total: number;
}

export interface TurnResult {
  userMessageId: string;
  readAt: number;
  reply: string[];
  replyMessageId: string | null;
  dueAt: number | null;
  lastBubbleAt: number | null;
  plan: DeliveryPlanEntry[];
  endNow: number;
  noReply: boolean;
  meta: Record<string, any>;
}

export async function sendTurn(h: Harness, text: string, now?: number): Promise<TurnResult> {
  const sentAt = now ?? h.start;
  h.setNow(sentAt);
  const { messageId } = h.runtime.sendUserMessage(text, sentAt);
  const readAt = h.runtime.nextPhoneCheckAfter(sentAt, sentAt);
  await h.runtime.tick(readAt);
  const row = h.runtime.sqlite
    .prepare(
      `SELECT id, bubbles_json, meta_json FROM messages
       WHERE persona_id = ? AND role = 'assistant' AND meta_json LIKE ?
       ORDER BY rowid DESC LIMIT 1`,
    )
    .get(h.runtime.personaId, `%"replyTo":"${messageId}"%`) as
    { id: string; bubbles_json: string; meta_json: string } | undefined;
  if (!row) {
    return {
      userMessageId: messageId,
      readAt,
      reply: [],
      replyMessageId: null,
      dueAt: null,
      lastBubbleAt: null,
      plan: [],
      endNow: readAt,
      noReply: false,
      meta: {},
    };
  }
  const meta = JSON.parse(row.meta_json) as Record<string, any>;
  const reply = JSON.parse(row.bubbles_json) as string[];
  if (meta.noReply) {
    return {
      userMessageId: messageId,
      readAt,
      reply: [],
      replyMessageId: row.id,
      dueAt: null,
      lastBubbleAt: null,
      plan: [],
      endNow: readAt,
      noReply: true,
      meta,
    };
  }
  const delivery = h.runtime.sqlite
    .prepare('SELECT due_at, bubbles_json FROM deliveries WHERE message_id = ?')
    .get(row.id) as { due_at: number; bubbles_json: string };
  const plan = JSON.parse(delivery.bubbles_json) as DeliveryPlanEntry[];
  const lastBubbleAt = plan[plan.length - 1]!.at;
  await h.runtime.tick(lastBubbleAt);
  return {
    userMessageId: messageId,
    readAt,
    reply,
    replyMessageId: row.id,
    dueAt: plan[0]!.at,
    lastBubbleAt,
    plan,
    endNow: lastBubbleAt + 1000,
    noReply: false,
    meta,
  };
}

export function tables(db: DbHandle): string[] {
  return (
    db.sqlite
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[]
  ).map((r) => r.name);
}

export function count(db: DbHandle, table: string): number {
  return Number((db.sqlite.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c);
}
