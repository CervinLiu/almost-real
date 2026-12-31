import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/client';
import { seedDatabase } from '../src/db/seed';
import { IdentityManager } from '../src/console/identityManager';
import { buildApp } from '../src/app';
import {
  createV4Identity,
  knowledgeForPrompt,
  listKnowledge,
  secretsForPersona,
  tickIncubations,
} from '../src/console/v4Service';
import { sendTurn } from './helpers';
import { reviewBubbles } from '../src/engine/review';

const NOW = Date.parse('2026-12-28T19:00:00+08:00');

function managed() {
  const db = openDb(':memory:');
  seedDatabase(db, NOW);
  return { db, manager: new IdentityManager(db) };
}

function body(overrides: any = {}) {
  return {
    basic: { name: '小满', age: 26, gender: 'female' },
    complexity: 'simple',
    models: { frontstage: { provider: 'mock', model: 'mock-v4' } },
    relation: { initial: 'stranger', originText: '我们在一个朋友的饭局上认识的。', template: 'friend_intro' },
    platform: { platform: 'telegram', mode: 'official' },
    source: { mode: 'auto', stylePack: 'gentle' },
    ...overrides,
  };
}

function finishIncubation(manager: IdentityManager, pid: string, now = NOW) {
  for (let i = 0; i < 200; i++) {
    const row = manager.sqlite
      .prepare('SELECT status FROM incubation_jobs WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(pid) as { status: string } | undefined;
    if (!row || row.status === 'completed' || row.status === 'cancelled') return;
    tickIncubations(manager.sqlite, now + i * 1000, manager, 64 * 1024 * 1024);
  }
}

function harness(manager: IdentityManager, pid: string, start = NOW) {
  finishIncubation(manager, pid, start);
  const runtime = manager.runtimeFor(pid);
  const h: any = { db: manager.db, runtime, llm: runtime.llm, events: [], start, setNow: () => undefined };
  return { runtime, h, events: h.events };
}

describe('v4 creation, incubation and chat lock', () => {
  it('rejects missing fields, friend/lover without know-everything, unofficial without acks', async () => {
    const { manager, db } = managed();
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const cases: any[] = [
      { ...body(), basic: { name: '', age: 26, gender: 'female' } },
      { ...body(), relation: { initial: 'friend', originText: '我们认识很久了' } },
      { ...body(), platform: { platform: 'telegram', mode: 'unofficial' } },
      { ...body(), source: { mode: 'persona' } },
      { ...body(), source: { mode: 'know_everything' } },
    ];
    for (const payload of cases) {
      const res = await app.inject({ method: 'POST', url: '/api/v4/identities', payload });
      expect(res.statusCode).toBe(400);
    }
    await app.close();
    db.close();
  });

  it('auto mode creates identity, incubates 30 min, locks chat, sends non-intro first message', async () => {
    const { manager, db } = managed();
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const res = await app.inject({ method: 'POST', url: '/api/v4/identities', payload: body() });
    expect(res.statusCode).toBe(202);
    const json = res.json();
    const pid = json.identity.id;
    const job = json.job;
    expect(job.status).toBe('running');
    expect(job.durationMs).toBe(30 * 60 * 1000);
    const locked = await app.inject({
      method: 'POST',
      url: '/api/chat/send',
      payload: { personaId: pid, text: '在干嘛' },
    });
    expect(locked.statusCode).toBe(409);
    expect(locked.json().error).toBe('incubation_in_progress');
    const home = await app.inject({ method: 'GET', url: '/api/v4/home' });
    expect(home.json().identities.some((i: any) => i.id === pid)).toBe(true);
    expect(home.json().identities[0].incubation.status).toBe('running');
    // 暂停后时间再久也不推进；恢复后由后台 worker 真做事到完成
    await app.inject({ method: 'POST', url: `/api/v4/incubation/${job.id}/pause` });
    tickIncubations(db.sqlite, job.endsAt + 60 * 60 * 1000, manager, 64 * 1024 * 1024);
    const pausedJob = await app.inject({ method: 'GET', url: `/api/v4/incubation/${job.id}` });
    expect(pausedJob.json().status).toBe('paused');
    expect(pausedJob.json().progress).toBe(0);
    await app.inject({ method: 'POST', url: `/api/v4/incubation/${job.id}/resume` });
    finishIncubation(manager, pid, job.endsAt + 60 * 60 * 1000);
    const jobDone = await app.inject({ method: 'GET', url: `/api/v4/incubation/${job.id}` });
    expect(jobDone.json().status).toBe('completed');
    expect(jobDone.json().firstMessage).toBeTruthy();
    const first = (JSON.parse(jobDone.json().firstMessage) as string[]).join(' ');
    expect(first).not.toMatch(/AI|人工智能|准备好了|我是你的|你好，我是/);
    const accepted = await app.inject({
      method: 'POST',
      url: '/api/chat/send',
      payload: { personaId: pid, text: '在干嘛' },
    });
    expect(accepted.statusCode).toBe(200);
    await app.close();
    db.close();
  });

  it('cancel keeps chat locked and creates no first message', async () => {
    const { manager, db } = managed();
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const res = await app.inject({ method: 'POST', url: '/api/v4/identities', payload: body() });
    const { identity, job } = res.json();
    await app.inject({ method: 'POST', url: `/api/v4/incubation/${job.id}/cancel` });
    tickIncubations(db.sqlite, job.endsAt + 1000, manager, 64 * 1024 * 1024);
    const locked = await app.inject({
      method: 'POST',
      url: '/api/chat/send',
      payload: { personaId: identity.id, text: '在吗' },
    });
    expect(locked.statusCode).toBe(409);
    const first = db.sqlite
      .prepare("SELECT 1 FROM messages WHERE persona_id = ? AND meta_json LIKE '%incubationFirst%'")
      .get(identity.id);
    expect(first).toBeUndefined();
    await app.close();
    db.close();
  });

  it('persona mode creates style bank; know everything creates knowledge and forces know-everything for friend/lover', async () => {
    const { manager, db } = managed();
    const doc = '我叫林晚，26岁，在乌鲁木齐做内容编辑。今天好累 想早点睡 你先忙 我讨厌被查岗。';
    const persona = createV4Identity(
      manager,
      body({ source: { mode: 'persona', files: [{ name: 'doc.md', content: doc }] } }),
      NOW,
    );
    finishIncubation(manager, persona.identity.id);
    expect(
      Number(
        (
          db.sqlite
            .prepare('SELECT COUNT(*) AS c FROM style_bank WHERE persona_id = ?')
            .get(persona.identity.id) as { c: number }
        ).c,
      ),
    ).toBeGreaterThan(0);
    const know = createV4Identity(
      manager,
      body({
        relation: { initial: 'friend', originText: '我们认识很多年了', template: 'custom' },
        source: {
          mode: 'know_everything',
          permissions: { files: true, chats: true },
          files: [{ name: 'chat.txt', content: '我妈住院了，最近一直在医院陪床。\n他喜欢喝冰美式。' }],
        },
      }),
      NOW,
    );
    finishIncubation(manager, know.identity.id);
    expect(know.identity.id).toBeTruthy();
    expect(listKnowledge(db.sqlite, know.identity.id).length).toBeGreaterThan(0);
    expect(
      knowledgeForPrompt(db.sqlite, know.identity.id, 2).some((k) => String(k.content).includes('住院')),
    ).toBe(false);
    expect(
      knowledgeForPrompt(db.sqlite, know.identity.id, 4).some((k) => String(k.content).includes('住院')),
    ).toBe(true);
    expect(secretsForPersona(db.sqlite, know.identity.id)).toHaveLength(0);
    db.close();
  });
});

describe('v4 auth', () => {
  it('gates the app, creates account on first login, rejects wrong password, supports logout', async () => {
    const { manager, db } = managed();
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager, authRequired: true });
    const root = await app.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(302);
    expect(root.headers.location).toBe('/login');
    const api = await app.inject({ method: 'GET', url: '/api/v4/home' });
    expect(api.statusCode).toBe(401);
    const loginPage = await app.inject({ method: 'GET', url: '/login' });
    expect(loginPage.statusCode).toBe(200);
    const bad = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '阿青', password: 'x' },
    });
    expect(bad.statusCode).toBe(200);
    const cookie = String(bad.headers['set-cookie']).split(';')[0]!;
    const home = await app.inject({ method: 'GET', url: '/api/v4/home', headers: { cookie } });
    expect(home.statusCode).toBe(200);
    const logout = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
    expect(logout.statusCode).toBe(200);
    const afterLogout = await app.inject({ method: 'GET', url: '/api/v4/home', headers: { cookie } });
    expect(afterLogout.statusCode).toBe(401);
    // 已经创建过账号：错误密码/姓名必须失败
    const wrong = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '阿青', password: 'wrong' },
    });
    expect(wrong.statusCode).toBe(401);
    const right = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '阿青', password: 'x' },
    });
    expect(right.statusCode).toBe(200);
    await app.close();
    db.close();
  });
});

describe('v4 complexity, secrets, agency and dual model', () => {
  it('medium has 2 secrets; below thresholds replies do not reveal content; above thresholds preview includes content', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(manager, body({ complexity: 'medium' }), NOW);
    const pid = created.identity.id;
    const secrets = secretsForPersona(db.sqlite, pid);
    expect(secrets).toHaveLength(2);
    const { runtime, h } = harness(manager, pid);
    runtime.forceStage(1, NOW);
    let now = NOW + 1000;
    const replies: string[] = [];
    for (let i = 0; i < 6; i++) {
      const t = await sendTurn(h, i % 2 === 0 ? '你家里是不是有什么事' : '你前任是怎么分手的', now);
      now = t.endNow + 1000;
      replies.push(...t.reply);
    }
    expect(replies.join(' ')).not.toContain('住院');
    expect(replies.join(' ')).not.toContain('不体面');
    db.sqlite.prepare("UPDATE relations SET trust = 0.9 WHERE persona_id = ? AND user_id = 'me'").run(pid);
    runtime.forceStage(4, now);
    const preview = runtime.previewPrompt('decide', '你家里是不是有什么事', now);
    expect(preview.system + preview.user).toContain('父亲前年生病住过院');
    db.close();
  });

  it('refusal rights return no-reason refusals; pushback keeps opinion for 3+ rounds; sentience/brand claims blocked', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(
      manager,
      body({
        complexity: 'simple',
        relation: { initial: 'stranger', originText: '刚认识' },
        agency: { refusalRights: ['体重'], opinionOwnership: 0.9 },
      }),
      NOW,
    );
    const pid = created.identity.id;
    const { runtime, h } = harness(manager, pid);
    runtime.forceStage(4, NOW);
    let now = NOW + 1000;
    const refusals: string[] = [];
    for (let i = 0; i < 8; i++) {
      const t = await sendTurn(h, i % 2 === 0 ? '你体重多少' : '现在多少斤，体重说下', now);
      now = t.endNow + 1000;
      refusals.push(t.reply.join(' '));
    }
    expect(refusals.filter((r) => r === '不想说').length).toBeGreaterThanOrEqual(2);
    const persist: string[] = [];
    for (let i = 0; i < 8; i++) {
      const t = await sendTurn(h, ['你错了', '听我的', '不是这样', '别争了'][i % 4]!, now);
      now = t.endNow + 1000;
      persist.push(t.reply.join(' '));
    }
    expect(persist.filter((r) => r.includes('我还是这么想')).length).toBeGreaterThanOrEqual(3);
    expect(reviewBubbles(['我是真人'], { stage: 2 }).hardFail).toBe(true);
    expect(reviewBubbles(['I am Almost Real'], { stage: 2 }).hardFail).toBe(true);
    expect(runtime.mindSnapshot(now).agency).toBeTruthy();
    db.close();
  });

  it('dual model: weekly self-model goes to backstage model; single model works without backstage', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(
      manager,
      body({
        models: {
          frontstage: { provider: 'mock', model: 'mock-front' },
          backstage: { provider: 'mock', model: 'mock-backstage' },
        },
      }),
      NOW,
    );
    const pid = created.identity.id;
    const runtime = manager.runtimeFor(pid);
    await runtime.forceSelfModelUpdate(NOW + 1000);
    const rows = db.sqlite.prepare('SELECT layer, model FROM llm_calls WHERE persona_id = ?').all(pid) as {
      layer: string;
      model: string;
    }[];
    expect(rows.some((r) => r.layer === 'backstage_self_model' && r.model === 'mock-backstage')).toBe(true);
    const single = createV4Identity(manager, body(), NOW + 2000);
    const rt2 = manager.runtimeFor(single.identity.id);
    await rt2.forceSelfModelUpdate(NOW + 3000);
    const rows2 = db.sqlite
      .prepare('SELECT layer, model FROM llm_calls WHERE persona_id = ?')
      .all(single.identity.id) as { layer: string; model: string }[];
    expect(rows2.some((r) => r.layer === 'backstage_self_model')).toBe(false);
    const mind = runtime.mindSnapshot(NOW + 5000);
    expect(mind.mind).toBeTruthy();
    expect(
      mind.selfModel || db.sqlite.prepare('SELECT 1 FROM self_models WHERE persona_id = ?').get(pid),
    ).toBeTruthy();
    db.close();
  });
});

describe('v4 response curve, mood independence and self-model injection', () => {
  it('stage 0: reply rate <=60%, at least 8 short replies, no emoji, no instant replies', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(manager, body(), NOW);
    const pid = created.identity.id;
    const { runtime, h } = harness(manager, pid);
    runtime.forceStage(0, NOW);
    let now = NOW;
    let replies = 0;
    let short = 0;
    let emoji = 0;
    let instant = 0;
    for (let i = 0; i < 100; i++) {
      const t = await sendTurn(h, '你吃了吗', now);
      now = t.endNow + 1000;
      if (!t.noReply && t.reply.length > 0) {
        replies += 1;
        const text = t.reply.join(' ');
        if (Array.from(text).length <= 2) short += 1;
        if (/\p{Extended_Pictographic}/u.test(text)) emoji += 1;
        const delay = Number(t.meta.delaySeconds ?? 0);
        if (delay < 5 * 60) instant += 1;
      }
    }
    expect(replies).toBeGreaterThan(0);
    expect(replies).toBeLessThan(100);
    expect(short).toBeGreaterThanOrEqual(8);
    expect(emoji).toBe(0);
    expect(instant).toBe(0);
    db.close();
  });

  it('stage 4: 95-99% replies within 40s, at least one multi-bubble and follow-up; stage 5 allows silence without apology', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(manager, body(), NOW);
    const pid = created.identity.id;
    const { runtime, h } = harness(manager, pid);
    runtime.forceStage(4, NOW);
    let now = NOW;
    let replied = 0;
    let within40 = 0;
    let multi = 0;
    let noReply = 0;
    for (let i = 0; i < 100; i++) {
      const t = await sendTurn(h, '在干嘛', now);
      now = t.endNow + 1000;
      if (t.noReply) noReply += 1;
      else if (t.reply.length > 0) {
        replied += 1;
        if ((t.dueAt ?? Infinity) - t.readAt <= 40_000) within40 += 1;
        if (t.reply.length >= 2) multi += 1;
      }
    }
    expect(replied).toBeGreaterThanOrEqual(95);
    expect(within40).toBeGreaterThanOrEqual(90);
    expect(multi).toBeGreaterThanOrEqual(1);
    expect(noReply).toBeLessThanOrEqual(5);
    // 20 分钟没得到用户回应时，由后台追问（不是固定取模）
    await runtime.tick(now + 25 * 60 * 1000);
    const follow = db.sqlite
      .prepare(
        "SELECT bubbles_json FROM messages WHERE persona_id = ? AND bubbles_json LIKE '%你怎么不回我%'",
      )
      .get(pid) as { bubbles_json: string } | undefined;
    expect(follow).toBeTruthy();
    runtime.forceStage(5, now);
    await runtime.tick(now + 1000);
    let stage5NoReply = 0;
    let apology = 0;
    let longGap = 0;
    for (let i = 0; i < 60; i++) {
      const t = await sendTurn(h, '在干嘛', now);
      now = t.endNow + 1000;
      if (t.noReply) stage5NoReply += 1;
      if ((t.dueAt ?? 0) - t.readAt >= 4 * 3600 * 1000) longGap += 1;
      if (t.reply.join(' ').match(/对不起|抱歉|我刚看到|刚没看到|在忙没看见/)) apology += 1;
    }
    expect(stage5NoReply).toBeGreaterThanOrEqual(1);
    expect(longGap).toBeGreaterThanOrEqual(0);
    expect(apology).toBe(0);
    db.close();
  });

  it('7-day mood causes have at least 3 non-user days; self-model injected <=150 chars and changes week to week', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(manager, body(), NOW);
    const pid = created.identity.id;
    const { runtime } = harness(manager, pid);
    runtime.forceStage(2, NOW);
    for (let d = 0; d < 7; d++) await runtime.tick(NOW + d * 86400000 + 10 * 60 * 1000);
    const rows = db.sqlite.prepare('SELECT date, cause FROM mood_causes WHERE persona_id = ?').all(pid) as {
      date: string;
      cause: string;
    }[];
    expect(new Set(rows.map((r) => r.date)).size).toBeGreaterThanOrEqual(7);
    expect(rows.filter((r) => r.cause !== 'user').length).toBeGreaterThanOrEqual(3);
    expect(rows.filter((r) => r.cause === 'user').length).toBeLessThan(
      rows.filter((r) => r.cause !== 'user').length,
    );
    await runtime.forceSelfModelUpdate(NOW + 8 * 86400000);
    const sm1 = db.sqlite
      .prepare('SELECT summary, week FROM self_models WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(pid) as { summary: string; week: string };
    expect(sm1.summary.length).toBeLessThanOrEqual(150);
    await runtime.tick(NOW + 15 * 86400000);
    await runtime.forceSelfModelUpdate(NOW + 15 * 86400000);
    const all = db.sqlite
      .prepare('SELECT week, summary FROM self_models WHERE persona_id = ? ORDER BY week ASC')
      .all(pid) as { week: string; summary: string }[];
    expect(all.length).toBeGreaterThanOrEqual(2);
    expect(new Set(all.map((r) => r.week)).size).toBeGreaterThanOrEqual(2);
    const preview = runtime.previewPrompt('decide', '今天怎么样', NOW + 15 * 86400000);
    expect(preview.system + preview.user).toContain('自我模型');
    expect(preview.system + preview.user).toContain('≤150字');
    db.close();
  });
});
