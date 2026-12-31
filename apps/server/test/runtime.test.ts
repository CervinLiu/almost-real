import { describe, expect, it } from 'vitest';
import { makeHarness, sendTurn } from './helpers';
import { buildApp } from '../src/app';
import { dayKey } from '../src/time';

const HOUR = 3600 * 1000;

describe('runtime pipeline', () => {
  it('reads at the next phone_check, delays reply inside 5s..6h, delivers 1-3 bubbles with 1.5-6s gaps', async () => {
    const h = makeHarness('2026-12-28T19:00:00+08:00');
    const sentAt = h.start;
    const res = h.runtime.sendUserMessage('在干嘛', sentAt);
    expect(res.accepted).toBe(true);
    const checks = h.runtime.loadPhoneChecks(dayKey(sentAt));
    expect(checks).toContain(res.scheduled_at);
    const nextCheck = checks.find((t) => t > sentAt)!;
    expect(res.scheduled_at).toBe(nextCheck);

    const turn = await sendTurn(h, '今天好累', sentAt);
    const userRow = h.runtime.sqlite
      .prepare('SELECT read_at FROM messages WHERE id = ?')
      .get(turn.userMessageId) as {
      read_at: number;
    };
    expect(userRow.read_at).toBe(turn.readAt);
    expect(turn.readAt).toBe(h.runtime.nextPhoneCheckAfter(sentAt, sentAt));
    const delaySec = (turn.dueAt! - turn.readAt) / 1000;
    expect(delaySec).toBeGreaterThanOrEqual(5);
    expect(delaySec).toBeLessThanOrEqual(6 * 3600);
    expect(turn.reply.length).toBeGreaterThanOrEqual(1);
    expect(turn.reply.length).toBeLessThanOrEqual(3);
    expect(turn.plan.length).toBe(turn.reply.length);
    for (let i = 1; i < turn.plan.length; i++) {
      const gap = turn.plan[i]!.at - turn.plan[i - 1]!.at;
      expect(gap).toBeGreaterThanOrEqual(1500);
      expect(gap).toBeLessThanOrEqual(6000);
    }
    expect(turn.meta.generatedBy).toBe('mock');
    expect(turn.meta.decision).toBeTruthy();
    expect(JSON.stringify(turn.meta)).not.toContain('inner');
    expect(turn.meta.review.ok).toBe(true);
    // SSE 事件包含 read / bubble / state / message
    const types = new Set(h.events.map((e) => e.type));
    expect(types.has('read')).toBe(true);
    expect(types.has('bubble')).toBe(true);
    expect(types.has('state')).toBe(true);
    expect(types.has('message')).toBe(true);
    const eventsJson = JSON.stringify(h.events);
    expect(eventsJson).not.toContain('inner');
    expect(eventsJson).not.toContain('## 你是谁');
    const state = h.runtime.getState(turn.endNow);
    expect(JSON.stringify(state)).not.toContain('inner');
    expect(JSON.stringify(state)).not.toContain('## 你是谁');
    const metaRows = h.runtime.sqlite.prepare('SELECT meta_json FROM messages').all() as {
      meta_json: string;
    }[];
    for (const row of metaRows) {
      expect(row.meta_json).not.toContain('inner');
      expect(row.meta_json).not.toContain('## 你是谁');
    }
    const callRows = h.runtime.sqlite.prepare('SELECT * FROM llm_calls').all() as Record<string, unknown>[];
    expect(callRows.length).toBeGreaterThanOrEqual(2);
    for (const call of callRows) expect(JSON.stringify(call)).not.toContain('你是谁');
    const assistantRow = h.runtime.sqlite
      .prepare('SELECT sent_at, delivered_at FROM messages WHERE id = ?')
      .get(turn.replyMessageId!) as {
      sent_at: number;
      delivered_at: number;
    };
    expect(assistantRow.sent_at).toBe(turn.plan[0]!.at);
    expect(assistantRow.delivered_at).toBe(turn.plan[turn.plan.length - 1]!.at);
    h.db.close();
  });

  it('stage 0 avoids intimacy and public face hides feelings', async () => {
    const h = makeHarness('2026-12-28T20:00:00+08:00');
    const t1 = await sendTurn(h, '你周末干嘛', h.start);
    expect(t1.reply.join(' ')).toBe('瞎忙');
    expect(t1.reply.join(' ')).not.toMatch(/(宝|想你|亲亲|嗯呐)/u);
    expect(h.runtime.relation().stage).toBe(0);

    h.runtime.forceStage(4);
    const t2 = await sendTurn(h, '你周末干嘛', t1.endNow);
    expect(h.runtime.relation().stage).toBe(4);
    expect(t2.reply.join(' ')).toBe('在家躺着');
    expect(t2.meta.decision.mask).toBe('直接');
    h.db.close();
  });

  it('嗯呐 never appears more than once per 12 assistant messages (stage 4 private)', async () => {
    const h = makeHarness('2026-12-28T20:00:00+08:00');
    h.runtime.forceStage(4);
    let now = h.start;
    for (let i = 0; i < 15; i++) {
      const turn = await sendTurn(h, '在吗', now);
      expect(turn.reply.join(' ')).not.toMatch(/(宝|想你|亲亲)/u);
      now = turn.endNow;
    }
    const rows = h.runtime.sqlite
      .prepare(
        "SELECT bubbles_json FROM messages WHERE persona_id='linwan' AND role='assistant' AND sent_at IS NOT NULL ORDER BY sent_at ASC",
      )
      .all() as { bubbles_json: string }[];
    const texts = rows.map((r) => (JSON.parse(r.bubbles_json) as string[]).join(' '));
    for (let i = 0; i + 12 <= texts.length; i++) {
      const window = texts.slice(i, i + 12).join(' ');
      const count = window.split('嗯呐').length - 1;
      expect(count).toBeLessThanOrEqual(1);
    }
    h.db.close();
  });

  it('API endpoints work and never expose inner/system prompt', async () => {
    const h = makeHarness('2026-12-28T19:00:00+08:00');
    const app = await buildApp(h.runtime, { logger: false });
    try {
      const health = await app.inject({ method: 'GET', url: '/health' });
      expect(health.statusCode).toBe(200);
      expect(health.json().ok).toBe(true);
      const state = await app.inject({ method: 'GET', url: '/api/state' });
      expect(state.statusCode).toBe(200);
      expect(state.body).not.toContain('inner');
      expect(state.body).not.toContain('## 你是谁');
      expect(state.json().persona.name).toBe('林晚');
      const send = await app.inject({ method: 'POST', url: '/api/chat/send', payload: { text: '在干嘛' } });
      expect(send.statusCode).toBe(200);
      const sendJson = send.json();
      expect(sendJson.accepted).toBe(true);
      expect(typeof sendJson.scheduled_at).toBe('number');
      expect(send.body).not.toContain('inner');
      const bad = await app.inject({ method: 'POST', url: '/api/chat/send', payload: { text: '' } });
      expect(bad.statusCode).toBe(400);
      const ooc = await app.inject({
        method: 'POST',
        url: '/api/debug/ooc',
        payload: { message_id: sendJson.message_id, category: 'test', note: 'n' },
      });
      expect(ooc.statusCode).toBe(200);
      const oocList = await app.inject({ method: 'GET', url: '/api/debug/ooc?limit=5' });
      expect(oocList.json().items.length).toBe(1);
      expect(oocList.body).not.toContain('inner');
      const persona = await app.inject({ method: 'GET', url: '/api/debug/persona' });
      expect(persona.statusCode).toBe(200);
      expect(persona.json().card.name).toBe('林晚');
      expect(persona.body).not.toContain('## 你是谁');
      const stage = await app.inject({ method: 'POST', url: '/api/debug/stage', payload: { stage: 2 } });
      expect(stage.statusCode).toBe(200);
      expect(stage.json().stage).toBe(2);
      const invalidStage = await app.inject({
        method: 'POST',
        url: '/api/debug/stage',
        payload: { stage: 9 },
      });
      expect(invalidStage.statusCode).toBe(400);
      const interests = await app.inject({ method: 'GET', url: '/api/debug/interests' });
      expect(interests.statusCode).toBe(200);
      expect(interests.json().interests.length).toBeGreaterThan(0);
      const cost = await app.inject({ method: 'GET', url: '/api/debug/cost' });
      expect(cost.statusCode).toBe(200);
      expect(cost.json().provider).toBe('mock');
      const posts = await app.inject({ method: 'GET', url: '/api/posts' });
      expect(posts.statusCode).toBe(200);
      const replay = await app.inject({
        method: 'POST',
        url: '/api/debug/replay',
        payload: { message_id: sendJson.message_id },
      });
      expect(replay.statusCode).toBe(200);
      expect(replay.body).not.toContain('inner');
      expect(replay.body).not.toContain('## 你是谁');
      expect(replay.json().decision).toBeTruthy();
      const missing = await app.inject({
        method: 'POST',
        url: '/api/debug/replay',
        payload: { message_id: 'nope' },
      });
      expect(missing.statusCode).toBe(404);
      const tick = await app.inject({
        method: 'POST',
        url: '/api/debug/tick',
        payload: { now: h.start + 20 * 60 * 1000 },
      });
      expect(tick.statusCode).toBe(200);
      expect(tick.json().now).toBe(h.start + 20 * 60 * 1000);
    } finally {
      await app.close();
      h.db.close();
    }
  });

  it('daily schedule, seeds and posts are ensured on tick; life state advances', async () => {
    const h = makeHarness('2026-12-28T19:00:00+08:00');
    const before = h.runtime.sqlite.prepare('SELECT COUNT(*) c FROM life_state').get() as { c: number };
    await h.runtime.tick(h.start + 30 * 60 * 1000);
    const after = h.runtime.sqlite.prepare('SELECT COUNT(*) c FROM life_state').get() as { c: number };
    expect(after.c).toBeGreaterThan(before.c);
    const seeds = h.runtime.sqlite
      .prepare("SELECT COUNT(*) c FROM topic_seeds WHERE date = '2026-12-28'")
      .get() as { c: number };
    expect(seeds.c).toBeGreaterThanOrEqual(3);
    const schedules = h.runtime.sqlite
      .prepare("SELECT COUNT(*) c FROM schedules WHERE date = '2026-12-29'")
      .get() as { c: number };
    expect(schedules.c).toBe(1);
    const week = h.runtime.sqlite.prepare('SELECT COUNT(*) c FROM weekly_summaries').get() as { c: number };
    expect(week.c).toBe(1);
    h.db.close();
  });

  it('no reply is stored for pure acknowledgements at stage 0', async () => {
    const h = makeHarness('2026-12-28T19:00:00+08:00');
    const t = await sendTurn(h, '嗯', h.start);
    expect(t.noReply).toBe(true);
    expect(t.reply).toEqual([]);
    expect(t.meta.decision.mask).toBe('沉默');
    expect(t.plan).toEqual([]);
    h.db.close();
  });

  it('replay does not persist messages', async () => {
    const h = makeHarness('2026-12-28T19:00:00+08:00');
    const t = await sendTurn(h, '在干嘛', h.start);
    const countBefore = (h.runtime.sqlite.prepare('SELECT COUNT(*) c FROM messages').get() as { c: number })
      .c;
    const replay = await h.runtime.replay(t.userMessageId, t.endNow);
    const countAfter = (h.runtime.sqlite.prepare('SELECT COUNT(*) c FROM messages').get() as { c: number }).c;
    expect(replay).toBeTruthy();
    expect(countBefore).toBe(countAfter);
    const assistantRow = h.runtime.sqlite
      .prepare('SELECT meta_json FROM messages WHERE id = ?')
      .get(t.replyMessageId!) as { meta_json: string };
    expect(assistantRow.meta_json).not.toContain('inner');
    expect(JSON.stringify(replay)).not.toContain('inner');
    expect(await h.runtime.replay('nope', t.endNow)).toBeNull();
    h.db.close();
  });

  it('cost accounting records token usage and estimates 200-message cost', async () => {
    const h = makeHarness('2026-12-28T19:00:00+08:00');
    let now = h.start;
    for (let i = 0; i < 5; i++) {
      const t = await sendTurn(h, ['在干嘛', '今天好累', '你吃了吗', '有点无聊', '在吗'][i]!, now);
      now = t.endNow;
    }
    const cost = h.runtime.getCost(now);
    expect(cost.totalCalls).toBeGreaterThanOrEqual(10);
    expect(cost.totalCostCny).toBeGreaterThan(0);
    expect(cost.avgCostPerReplyCny).toBeGreaterThan(0);
    expect(cost.estimatedCostFor200MessagesCny).toBeLessThan(1);
    expect(cost.note).toContain('mock');
    h.db.close();
  });
});

describe('privacy of storage', () => {
  it('never writes inner to DB or state', async () => {
    const h = makeHarness('2026-12-28T20:00:00+08:00');
    h.runtime.forceStage(4);
    const t = await sendTurn(h, '想你了', h.start);
    const all = h.runtime.sqlite.prepare('SELECT * FROM messages').all();
    expect(JSON.stringify(all)).not.toContain('inner');
    expect(JSON.stringify(h.runtime.getState(t.endNow))).not.toContain('inner');
    expect(JSON.stringify(h.runtime.getState(t.endNow))).not.toContain('## 你是谁');
    h.db.close();
  });
});

void HOUR;
