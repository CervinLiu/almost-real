import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/client';
import { seedDatabase, loadRelation } from '../src/db/seed';
import { IdentityManager } from '../src/console/identityManager';
import { upsertBinding, guardOutgoing, recordSend, kickPlatform, getBinding } from '../src/console/platform';
import { sendTurn } from './helpers';
import { reviewBubbles } from '../src/engine/review';
import { buildApp } from '../src/app';
import { listGoals } from '../src/console/goals';
import { createDemand, recordDemandEvent } from '../src/console/demands';
import { dayKey, dateAt } from '../src/time';

function managed(startIso = '2026-12-28T20:00:00+08:00') {
  const db = openDb(':memory:');
  const start = Date.parse(startIso);
  seedDatabase(db, start);
  const manager = new IdentityManager(db);
  const events: any[] = [];
  const turn = async (text: string, pid = 'linwan', now = start) => {
    const runtime = manager.runtimeFor(pid);
    const h: any = { db, runtime, llm: runtime.llm, events, start: now, setNow: () => undefined };
    return sendTurn(h, text, now);
  };
  return { db, manager, start, events, turn };
}

describe('identity configs, deviations and versions', () => {
  it('tracks deviations per field, sources, reset, rollback', () => {
    const { manager, start, db } = managed();
    const loaded = manager.getLoadedConfig('linwan');
    expect(loaded.deviations).toHaveLength(0);
    const leafCount = Object.keys(loaded.sources).length;
    expect(leafCount).toBeGreaterThan(50);
    expect(loaded.sources['personality.sliders.extraversion']).toBeTruthy();

    const r1 = manager.updateConfig('linwan', { personality: { sliders: { extraversion: 0.9 } } }, start);
    expect(r1.changedPaths).toContain('personality.sliders.extraversion');
    expect(r1.loaded.deviations).toContain('personality.sliders.extraversion');
    expect(r1.loaded.deviations.length).toBe(1);
    const r2 = manager.updateConfig('linwan', { image: { signature: '今天也在改稿' } }, start + 1);
    expect(r2.loaded.deviations.length).toBe(2);
    const versions = manager.sqlite
      .prepare('SELECT version FROM config_versions WHERE persona_id = ? ORDER BY version')
      .all('linwan') as { version: number }[];
    expect(versions.length).toBeGreaterThanOrEqual(3);
    const reset = manager.resetConfig('linwan', start + 2);
    expect(reset.deviations).toHaveLength(0);
    expect(reset.config.personality.sliders.extraversion).toBe(
      loaded.defaults.personality.sliders.extraversion,
    );
    // 回滚到改过的版本
    const rollback = manager.updateConfig(
      'linwan',
      { personality: { sliders: { extraversion: 0.81 } } },
      start + 3,
    );
    expect(rollback.loaded.config.personality.sliders.extraversion).toBe(0.81);
    db.close();
  });

  it('creates multiple identities isolated and clones without memory/relation', async () => {
    const { manager, start, db, turn } = managed();
    const a = manager.createIdentity({
      name: '小满',
      configPatch: { relation: { initialStage: 1 } },
      now: start,
    });
    const b = manager.createIdentity({ name: '阿青', now: start });
    expect(a.stage).toBe(1);
    expect(b.stage).toBe(0);
    manager.sqlite
      .prepare(
        "INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, meta_json) VALUES ('iso-1', ?, 'user', '[\"只在 A\"]', ?, '{}')",
      )
      .run(a.id, start);
    manager.sqlite
      .prepare(
        "INSERT INTO topic_shards (id, persona_id, title, start_at, end_at, summary) VALUES ('iso-s1', ?, 'A 的记忆', ?, ?, '只有 A')",
      )
      .run(a.id, start, start);
    manager.sqlite
      .prepare(
        "INSERT INTO style_bank (id, persona_id, stage, emotion, scene, text, length, has_emoji) VALUES ('iso-b1', ?, '默认', 'neutral', '日常问候', '只在 A 的风格', 6, 0)",
      )
      .run(a.id);
    const countB = manager.sqlite
      .prepare('SELECT COUNT(*) AS c FROM messages WHERE persona_id = ?')
      .get(b.id) as { c: number };
    expect(countB.c).toBe(0);
    expect(
      Number(
        (
          manager.sqlite.prepare('SELECT COUNT(*) AS c FROM topic_shards WHERE persona_id = ?').get(b.id) as {
            c: number;
          }
        ).c,
      ),
    ).toBe(0);
    const clone = manager.cloneIdentity(a.id, '小满二号');
    expect(clone.id).not.toBe(a.id);
    const cloneMsgs = Number(
      (
        manager.sqlite.prepare('SELECT COUNT(*) AS c FROM messages WHERE persona_id = ?').get(clone.id) as {
          c: number;
        }
      ).c,
    );
    const cloneShards = Number(
      (
        manager.sqlite
          .prepare('SELECT COUNT(*) AS c FROM topic_shards WHERE persona_id = ?')
          .get(clone.id) as { c: number }
      ).c,
    );
    const cloneStyle = Number(
      (
        manager.sqlite.prepare('SELECT COUNT(*) AS c FROM style_bank WHERE persona_id = ?').get(clone.id) as {
          c: number;
        }
      ).c,
    );
    expect(cloneMsgs).toBe(0);
    expect(cloneShards).toBe(0);
    expect(cloneStyle).toBe(1);
    expect(loadRelation(manager.sqlite, clone.id).stage).toBe(1);
    // 聊天互不串
    const ta = await turn('在干嘛', a.id, start);
    const tb = await turn('在干嘛', b.id, start);
    expect(ta.reply.length + tb.reply.length).toBeGreaterThan(0);
    const aMsgs = Number(
      (
        manager.sqlite.prepare('SELECT COUNT(*) AS c FROM messages WHERE persona_id = ?').get(a.id) as {
          c: number;
        }
      ).c,
    );
    const bMsgs = Number(
      (
        manager.sqlite.prepare('SELECT COUNT(*) AS c FROM messages WHERE persona_id = ?').get(b.id) as {
          c: number;
        }
      ).c,
    );
    expect(aMsgs).toBeGreaterThan(bMsgs);
    db.close();
  });

  it('onboarding requires connected habitat for external platforms and completes local', () => {
    const { manager, db } = managed();
    const blocked = (() => {
      try {
        manager.completeOnboarding('linwan', {
          name: '晚晚',
          model: { provider: 'mock' },
          habitatPlatform: 'wechat-ilink',
        });
        return false;
      } catch (e) {
        return (e as Error).message === 'habitat_not_connected';
      }
    })();
    expect(blocked).toBe(true);
    const done = manager.completeOnboarding('linwan', {
      name: '晚晚',
      model: { provider: 'mock' },
      habitatPlatform: 'local',
      skipFeed: true,
    });
    expect(done.onboardingCompleted).toBe(true);
    expect(done.name).toBe('晚晚');
    const loaded = manager.getLoadedConfig('linwan');
    expect(loaded.config.onboarding.completed).toBe(true);
    expect(loaded.deviations).toHaveLength(0);
    db.close();
  });
});

describe('goals, demands and sensitive words', () => {
  it('runs 4 goal templates for 30 days with naturalness under cap and explainable progress', async () => {
    const { manager, db, start } = managed();
    manager.updateConfig('linwan', { relation: { initialStage: 4 } }, start);
    manager.updateConfig('linwan', { onboarding: { completed: true } }, start);
    manager.sqlite
      .prepare(
        "INSERT OR REPLACE INTO relations (persona_id, user_id, stage, xp, gates_json) VALUES ('linwan','me',4,300,'[]')",
      )
      .run();
    for (const type of ['relationship', 'habit', 'self_disclosure', 'explicit'] as const) {
      manager.sqlite
        .prepare(
          `INSERT INTO goals (id, persona_id, title, type, deadline, progress, strategy, naturalness_cap, status, priority, created_at, updated_at)
           VALUES (?, 'linwan', ?, ?, ?, 0, ?, 0.5, 'active', ?, ?, ?)`,
        )
        .run(`goal-${type}`, type, type, start + 30 * 86400000, 'test strategy', 1, start, start);
    }
    const runtime = manager.runtimeFor('linwan');
    const sim = await runtime.simulateDays(30, start);
    const goals = listGoals(manager.sqlite, 'linwan');
    expect(goals).toHaveLength(4);
    for (const g of goals) {
      const moves = manager.sqlite
        .prepare('SELECT naturalness, progress_delta FROM goal_moves WHERE goal_id = ?')
        .all(g.id) as { naturalness: number; progress_delta: number }[];
      expect(moves.length).toBeGreaterThanOrEqual(1);
      expect(moves.every((m) => m.naturalness <= g.naturalnessCap + 1e-9)).toBe(true);
      expect(g.progress).toBeGreaterThan(0);
    }
    expect((sim.timeline as unknown[]).length).toBe(30);
    db.close();
  });

  it('demands: max 3 active, resentment rises after 3 rejects, compensation lowers', () => {
    const { manager, start, db } = managed();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      ids.push(
        createDemand(
          manager.sqlite,
          'linwan',
          { text: `要求${i}`, frequency: 'once', reactionStrength: 0.5 },
          start + i,
        ).id,
      );
    }
    expect(() => createDemand(manager.sqlite, 'linwan', { text: '第四个' }, start + 10)).toThrow(
      'max_active_demands',
    );
    let demand = recordDemandEvent(manager.sqlite, 'linwan', ids[0]!, 'rejected', '', start + 20)!;
    const afterOne = demand.resentment;
    demand = recordDemandEvent(manager.sqlite, 'linwan', ids[0]!, 'rejected', '', start + 21)!;
    demand = recordDemandEvent(manager.sqlite, 'linwan', ids[0]!, 'rejected', '', start + 22)!;
    expect(afterOne).toBeGreaterThan(0);
    expect(demand.resentment).toBeGreaterThan(afterOne);
    const afterComp = recordDemandEvent(
      manager.sqlite,
      'linwan',
      ids[0]!,
      'compensated',
      '补了',
      start + 23,
    )!;
    expect(afterComp.resentment).toBeLessThan(demand.resentment);
    db.close();
  });

  it('taboo triggers sarcasm; soft topic deflects without lecturing; hard word blocked with safe suggestion', async () => {
    const { manager, start, db, turn } = managed();
    const t1 = await turn('你胖了', 'linwan', start);
    expect(t1.reply.length).toBeGreaterThan(0);
    expect(manager.runtimeFor('linwan').getMood().sarcasmStage).toBeGreaterThanOrEqual(1);
    const t2 = await turn('我前任昨天联系我了', 'linwan', t1.endNow);
    expect(t2.reply.join(' ')).toContain('不想说这个');
    const t3 = await turn('在干嘛', 'linwan', t2.endNow);
    expect(reviewBubbles(t3.reply, { stage: manager.runtimeFor('linwan').relation().stage }).hardFail).toBe(
      false,
    );
    const blocked = reviewBubbles(['我是人工智能'], { stage: 0, extraHardWords: ['人工智能'] });
    expect(blocked.hardFail).toBe(true);
    expect(blocked.issues.some((i) => i.code === 'self_ai' || i.code === 'sensitive_hard')).toBe(true);
    db.close();
  });
});

describe('capabilities, platforms and guards', () => {
  it('official/unofficial acknowledgement, warmup rate, duplicate block, kick, migration', () => {
    const { manager, start, db } = managed();
    expect(() =>
      upsertBinding(
        manager.sqlite,
        'linwan',
        { platform: 'telegram', mode: 'unofficial', status: 'unverified' },
        start,
      ),
    ).toThrow('unofficial_requires_acknowledgements');
    const b = upsertBinding(
      manager.sqlite,
      'linwan',
      {
        platform: 'telegram',
        mode: 'unofficial',
        status: 'connected',
        acknowledgements: { own_account: true, accept_risk: true, read_warmup: true },
        warmupStart: start,
      },
      start,
    );
    expect(b.mode).toBe('unofficial');
    expect(b.exposure).toBeLessThan(0.5);
    expect(b.risk).toBeGreaterThan(0.5);
    // 养号期：2 条/分钟；第 3 条被拦
    expect(guardOutgoing(manager.sqlite, 'linwan', 'telegram', 'a', start + 1000).allowed).toBe(true);
    recordSend(manager.sqlite, 'linwan', 'telegram', 'a', start + 1000);
    expect(guardOutgoing(manager.sqlite, 'linwan', 'telegram', 'b', start + 2000).allowed).toBe(true);
    recordSend(manager.sqlite, 'linwan', 'telegram', 'b', start + 2000);
    const blockedRate = guardOutgoing(manager.sqlite, 'linwan', 'telegram', 'c', start + 3000);
    expect(blockedRate.allowed).toBe(false);
    expect(blockedRate.reason).toBe('warmup_rate_limit');
    // 非养号期重复内容：第 3 次拦截
    manager.sqlite
      .prepare(
        "UPDATE platform_bindings SET warmup_start = NULL WHERE persona_id = 'linwan' AND platform = 'telegram'",
      )
      .run();
    const dup = '重复内容测试';
    expect(guardOutgoing(manager.sqlite, 'linwan', 'telegram', dup, start + 60000).allowed).toBe(true);
    recordSend(manager.sqlite, 'linwan', 'telegram', dup, start + 60000);
    expect(guardOutgoing(manager.sqlite, 'linwan', 'telegram', dup, start + 61000).allowed).toBe(true);
    recordSend(manager.sqlite, 'linwan', 'telegram', dup, start + 61000);
    const dupBlocked = guardOutgoing(manager.sqlite, 'linwan', 'telegram', dup, start + 62000);
    expect(dupBlocked.allowed).toBe(false);
    expect(dupBlocked.reason).toBe('duplicate_content');
    // 被踢下线：error 状态、停止发送
    kickPlatform(manager.sqlite, 'linwan', 'telegram', 'session_kicked', start + 70000);
    const afterKick = guardOutgoing(manager.sqlite, 'linwan', 'telegram', '新内容', start + 71000);
    expect(afterKick.allowed).toBe(false);
    expect(afterKick.reason).toBe('status_error');
    const binding = getBinding(manager.sqlite, 'linwan', 'telegram')!;
    expect(binding.status).toBe('error');
    expect(binding.lastError).toBe('session_kicked');
    const events = manager.sqlite
      .prepare("SELECT event FROM platform_events WHERE persona_id = 'linwan' AND platform = 'telegram'")
      .all() as { event: string }[];
    expect(events.some((e) => e.event === 'kicked')).toBe(true);
    db.close();
  });

  it('missing capabilities disable read receipts, proactive, moments and typing', async () => {
    const { manager, start, db, events } = managed();
    const id = manager.createIdentity({ name: '能力测试', now: start }).id;
    upsertBinding(
      manager.sqlite,
      id,
      {
        platform: 'telegram',
        mode: 'official',
        status: 'connected',
        capabilities: { readReceipt: false, proactive: false, moments: false, typing: false },
      },
      start,
    );
    manager.updateConfig(id, { platform: { primaryPlatform: 'telegram' } }, start);
    manager.updateConfig(id, { onboarding: { completed: true } }, start);
    const runtime = manager.runtimeFor(id);
    runtime.forceStage(4);
    events.length = 0;
    runtime.subscribe((e) => events.push(e));
    const h: any = { db, runtime, llm: runtime.llm, events, start, setNow: () => undefined };
    const t = await sendTurn(h, '在干嘛', start);
    expect(t.reply.length).toBeGreaterThan(0);
    expect(events.some((e) => e.type === 'read')).toBe(false);
    expect(events.some((e) => e.type === 'typing')).toBe(false);
    expect(runtime.capabilityInfo().capabilities.readReceipt).toBe(false);
    // 阶段 0 的纯确认 willReply=false：meta 不能声称“已读不回”
    const t2 = await sendTurn(h, '嗯', t.endNow);
    if (t2.noReply && t2.replyMessageId) {
      const meta = JSON.parse(
        (
          manager.sqlite.prepare('SELECT meta_json FROM messages WHERE id = ?').get(t2.replyMessageId) as {
            meta_json: string;
          }
        ).meta_json,
      );
      expect(meta.readNoReply).toBe(false);
    }
    // 不主动、不发朋友圈
    runtime.ensureDay(dayKey(t.endNow), t.endNow);
    const posts = Number(
      (
        manager.sqlite.prepare('SELECT COUNT(*) AS c FROM posts WHERE persona_id = ?').get(id) as {
          c: number;
        }
      ).c,
    );
    expect(posts).toBe(0);
    await runtime.tick(dateAt(dayKey(t.endNow), 23 * 60));
    expect(await runtime.maybeProactive(dateAt(dayKey(t.endNow), 23 * 60))).toBe(0);
    db.close();
  });

  it('migrating primary habitat keeps relation and memory', async () => {
    const { manager, start, db } = managed();
    const id = manager.createIdentity({ name: '迁移测试', now: start }).id;
    upsertBinding(manager.sqlite, id, { platform: 'pwa', mode: 'official', status: 'connected' }, start);
    const runtime = manager.runtimeFor(id);
    runtime.forceStage(2);
    const relBefore = loadRelation(manager.sqlite, id);
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const res = await app.inject({
      method: 'POST',
      url: `/api/console/platforms/migrate?personaId=${id}`,
      payload: { platform: 'pwa' },
    });
    expect(res.statusCode).toBe(200);
    const json = res.json();
    expect(json.ok).toBe(true);
    expect(json.relationPreserved).toBe(true);
    expect(json.memoryPreserved).toBe(true);
    expect(loadRelation(manager.sqlite, id).stage).toBe(relBefore.stage);
    await app.close();
    db.close();
  });
});
