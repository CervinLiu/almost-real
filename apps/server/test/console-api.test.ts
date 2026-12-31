import AdmZip from 'adm-zip';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/client';
import { seedDatabase } from '../src/db/seed';
import { IdentityManager } from '../src/console/identityManager';
import { sendTurn } from './helpers';
import { reviewBubbles } from '../src/engine/review';
import { createMockBackend } from '../src/llm/mock';
import { buildApp } from '../src/app';
import { sealShard, rowToMessages } from '../src/state/memory';
import {
  deleteMemoryShard,
  exportMemory,
  importMemory,
  memoryOverview,
  memoryRetrievalTest,
  mergeMemoryShards,
  patchMemoryShard,
  shardDetail,
} from '../src/console/memoryOps';
import { runWorkshop } from '../src/console/workshop';
import { exportPersonaPack, parsePersonaPack } from '../src/console/pack';
import { dayKey, dateAt } from '../src/time';

const NOW = Date.parse('2026-12-28T19:00:00+08:00');

function managed() {
  const db = openDb(':memory:');
  seedDatabase(db, NOW);
  return { db, manager: new IdentityManager(db) };
}

function turnWith(manager: IdentityManager, pid: string, text: string, now: number) {
  const runtime = manager.runtimeFor(pid);
  const h: any = {
    db: (manager as any).db,
    runtime,
    llm: runtime.llm,
    events: [],
    start: now,
    setNow: () => undefined,
  };
  return sendTurn(h, text, now);
}

describe('tone and personality configuration', () => {
  it('tone particle/emoji/length distributions follow configured targets (mock)', async () => {
    const { manager } = managed();
    const id = manager.createIdentity({ name: '语气测试', now: NOW }).id;
    manager.updateConfig(
      id,
      {
        tone: {
          enforced: true,
          lengthDistribution: { short: 100, mid: 0, long: 0 },
          particleDensity: { 呢: 0.5, 哦: 0, 呀: 0, 嘛: 0, 啦: 0, 嗯呐: 0 },
          emojiFrequency: 0,
        },
      },
      NOW,
    );
    let now = NOW;
    let particleHits = 0;
    const N = 60;
    for (let i = 0; i < N; i++) {
      const t = await turnWith(manager, id, '你吃了吗', now);
      now = t.endNow;
      const reply = t.reply.join(' ');
      expect(reviewBubbles(t.reply, { stage: 0 }).hardFail).toBe(false);
      if (reply.includes('呢')) particleHits += 1;
    }
    const rate = particleHits / N;
    expect(rate).toBeGreaterThan(0.35);
    expect(rate).toBeLessThan(0.65);

    manager.updateConfig(
      id,
      {
        tone: {
          enforced: true,
          lengthDistribution: { short: 100, mid: 0, long: 0 },
          particleDensity: { 呢: 0, 哦: 0, 呀: 0, 嘛: 0, 啦: 0, 嗯呐: 0 },
          emojiFrequency: 0.5,
          emojiSet: ['😊'],
        },
      },
      now,
    );
    now += 1000;
    let emojiHits = 0;
    for (let i = 0; i < N; i++) {
      const t = await turnWith(manager, id, '你吃了吗', now);
      now = t.endNow;
      const reply = t.reply.join(' ');
      expect(reviewBubbles(t.reply, { stage: 0 }).hardFail).toBe(false);
      if (/[\p{Extended_Pictographic}]/u.test(reply)) emojiHits += 1;
    }
    const emojiRate = emojiHits / N;
    expect(emojiRate).toBeGreaterThan(0.35);
    expect(emojiRate).toBeLessThan(0.65);

    manager.updateConfig(
      id,
      {
        tone: {
          enforced: true,
          lengthDistribution: { short: 0, mid: 0, long: 100 },
          particleDensity: { 呢: 0, 哦: 0, 呀: 0, 嘛: 0, 啦: 0, 嗯呐: 0 },
          emojiFrequency: 0,
          punctuation: { period: 0, ellipsis: 0, exclamation: 0, question: 0 },
        },
      },
      now,
    );
    now += 1000;
    for (let i = 0; i < 20; i++) {
      const t = await turnWith(manager, id, '你吃了吗', now);
      now = t.endNow;
      const len = Array.from(t.reply.join(' ')).length;
      expect(len).toBeGreaterThanOrEqual(16);
      expect(len).toBeLessThanOrEqual(25);
      expect(reviewBubbles(t.reply, { stage: 0 }).hardFail).toBe(false);
    }
  });
});

describe('life configuration affects schedule and phone checks', () => {
  it('changing wake/sleep regenerates schedule and phone checks', () => {
    const { manager, db } = managed();
    const runtimeBefore = manager.runtimeFor('linwan');
    const oldChecks = runtimeBefore.loadPhoneChecks(dayKey(NOW));
    manager.updateConfig(
      'linwan',
      {
        life: {
          schedule: {
            wake: '09:30',
            workStart: '10:00',
            lunchStart: '12:00',
            lunchEnd: '13:00',
            workEnd: '17:00',
            sleep: '22:30',
          },
          phoneCheck: { awakeMin: 40, awakeMax: 60, workMin: 150, workMax: 180 },
        },
      },
      NOW,
    );
    const runtime = manager.runtimeFor('linwan');
    const blocks = runtime.loadSchedule(dayKey(NOW));
    const firstNonSleep = blocks.find((b) => b.type !== 'sleep')!;
    expect(firstNonSleep.start >= '09:30').toBe(true);
    const sleepBlocks = blocks.filter((b) => b.type === 'sleep');
    const lastStart = sleepBlocks[sleepBlocks.length - 1]!.start;
    expect(lastStart >= '22:30' && lastStart < '23:00').toBe(true);
    const checks = runtime.loadPhoneChecks(dayKey(NOW));
    expect(checks.length).toBeLessThan(oldChecks.length);
    for (const t of checks) {
      expect(t).toBeGreaterThanOrEqual(dateAt(dayKey(NOW), 9 * 60 + 30));
    }
    runtime.ensureDay(dayKey(NOW), NOW);
    // 回复时间随新的 phone_check 改变：下一次已读落在新检查点
    const next = runtime.nextPhoneCheckAfter(NOW, NOW);
    expect(checks).toContain(next);
    db.close();
  });
});

describe('prompt preview, overrides and versions', () => {
  it('preview token count matches the mock call prompt tokens; overrides appear', async () => {
    const { manager, db } = managed();
    const runtime = manager.runtimeFor('linwan');
    const preview = runtime.previewPrompt('decide', '在干嘛', NOW);
    expect(preview.system).toContain('## 你是谁');
    expect(preview.user).toContain('【调校JSON】');
    expect(preview.user).toContain('【调校】');
    const mock = createMockBackend({ model: 'deepseek-flash' });
    const res = await mock.chat({
      layer: 'decide',
      system: preview.system,
      user: preview.user,
      temperature: 0.2,
      maxTokens: 200,
      json: true,
    });
    expect(res.promptTokens).toBe(preview.tokens);
    manager.updateConfig('linwan', { prompts: { constitutionOverride: '今天不许说“哦”以外的单字' } }, NOW);
    const rt2 = manager.runtimeFor('linwan');
    const p2 = rt2.previewPrompt('decide', '在干嘛', NOW);
    expect(p2.system).toContain('今天不许说“哦”以外的单字');
    expect(p2.user).toContain('今天不许说');
    db.close();
  });

  it('prompt versions API records, diffs and rolls back', async () => {
    const { manager, db } = managed();
    manager.updateConfig('linwan', { onboarding: { completed: true } }, NOW);
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const patch = await app.inject({
      method: 'PATCH',
      url: '/api/console/prompts',
      payload: { constitutionOverride: '第一版追加' },
    });
    expect(patch.statusCode).toBe(200);
    const list = await app.inject({ method: 'GET', url: '/api/console/prompts' });
    expect(list.statusCode).toBe(200);
    const version = list.json().versions.find((v: any) => v.kind === 'constitution_override');
    expect(version.content).toBe('第一版追加');
    await app.inject({
      method: 'PATCH',
      url: '/api/console/prompts',
      payload: { constitutionOverride: '第二版追加' },
    });
    const diff = await app.inject({ method: 'GET', url: `/api/console/prompts/versions/${version.id}/diff` });
    expect(diff.statusCode).toBe(200);
    const rollback = await app.inject({
      method: 'POST',
      url: `/api/console/prompts/versions/${version.id}/rollback`,
    });
    expect(rollback.statusCode).toBe(200);
    expect(rollback.json().config.prompts.constitutionOverride).toBe('第一版追加');
    await app.close();
    db.close();
  });
});

describe('model, cost cap and health', () => {
  it('provider switch is reflected in /health; daily cap blocks calls and falls back safely', async () => {
    const { manager, db } = managed();
    const id = manager.createIdentity({ name: '模型测试', now: NOW }).id;
    manager.updateConfig(id, { model: { provider: 'mock', model: 'mock-v2' } }, NOW);
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const health = await app.inject({ method: 'GET', url: `/health?personaId=${id}` });
    expect(health.statusCode).toBe(200);
    expect(health.json().model).toBe('mock-v2');
    expect(health.json().costCapReached).toBe(false);
    manager.updateConfig(id, { model: { dailyCostCapCny: 0.000001 } }, NOW);
    let now = NOW;
    const t1 = await turnWith(manager, id, '在干嘛', now);
    expect(t1.reply.length).toBeGreaterThan(0);
    now = t1.endNow;
    const t2 = await turnWith(manager, id, '你吃了吗', now);
    expect(t2.reply.length).toBeGreaterThan(0);
    const rt = manager.runtimeFor(id);
    expect(rt.llm.costCapReached()).toBe(true);
    const health2 = await app.inject({ method: 'GET', url: `/health?personaId=${id}` });
    expect(health2.json().costCapReached).toBe(true);
    const modelTest = await app.inject({
      method: 'POST',
      url: '/api/console/model/test',
      payload: { provider: 'openai-compat', baseUrl: 'http://127.0.0.1:1', model: 'x', apiKey: '' },
    });
    expect(modelTest.json().ok).toBe(false);
    await app.close();
    db.close();
  });
});

describe('memory management operations', () => {
  it('list/detail/pin/summary/retrieval/merge/delete and export/import', () => {
    const { manager, db } = managed();
    const ins = db.sqlite.prepare(
      "INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, meta_json) VALUES (?, 'linwan', ?, ?, ?, '{}')",
    );
    ins.run('mu1', 'user', '["冰水到底好不好喝"]', NOW + 1000);
    ins.run('ma1', 'assistant', '["太凉了"]', NOW + 2000);
    ins.run('mu2', 'user', '["咖啡是不是太苦了"]', NOW + 3000);
    ins.run('ma2', 'assistant', '["是挺苦的"]', NOW + 4000);
    const s1 = sealShard(
      db.sqlite,
      'linwan',
      rowToMessages(
        db.sqlite.prepare("SELECT * FROM messages WHERE id IN ('mu1','ma1')").all() as Record<
          string,
          unknown
        >[],
      ),
      NOW + 5000,
    )!;
    const s2 = sealShard(
      db.sqlite,
      'linwan',
      rowToMessages(
        db.sqlite.prepare("SELECT * FROM messages WHERE id IN ('mu2','ma2')").all() as Record<
          string,
          unknown
        >[],
      ),
      NOW + 6000,
    )!;
    const overview = memoryOverview(db.sqlite, 'linwan');
    expect((overview.shards as any[]).length).toBeGreaterThanOrEqual(2);
    const detail = shardDetail(db.sqlite, 'linwan', s1.id) as any;
    expect(detail.messages.length).toBe(2);
    const patched = patchMemoryShard(
      db.sqlite,
      'linwan',
      s1.id,
      { pinned: true, summary: '改过的摘要' },
      NOW + 7000,
    )!;
    expect(patched.summary).toBe('改过的摘要');
    const ret = memoryRetrievalTest(db.sqlite, 'linwan', '冰水好不好喝', NOW + 8000);
    expect((ret.shards as any[]).length).toBeGreaterThan(0);
    expect((ret.shards as any[])[0].title).toBe('冰水');
    const pack = exportMemory(db.sqlite, 'linwan');
    const merged = mergeMemoryShards(db.sqlite, 'linwan', [s1.id, s2.id])!;
    expect(merged.messageIds.length).toBe(4);
    expect(deleteMemoryShard(db.sqlite, 'linwan', merged.id)).toBe(true);
    const after = memoryRetrievalTest(db.sqlite, 'linwan', '冰水', NOW + 9000);
    expect((after.shards as any[]).every((s) => s.id !== merged.id)).toBe(true);
    const newId = manager.createIdentity({ name: '记忆导入', now: NOW }).id;
    const imported = importMemory(db.sqlite, newId, pack as any, NOW + 10000);
    expect(imported.shards).toBeGreaterThanOrEqual(2);
    db.close();
  });
});

describe('workshop and persona pack', () => {
  it('builds a pack from a document, previews 20, applies as identity, exports/imports zip', async () => {
    const { manager, db } = managed();
    const text = [
      '我叫林晚，26岁，在乌鲁木齐做内容编辑。',
      '我一般12点睡，8点起。我觉得工作别太拼，钱够花就行。',
      '我讨厌别人查岗，也不喜欢被拿来跟别人比。',
      '去年冬天第一次跟朋友去南山滑雪，摔了一路，回来还嘴硬说雪道不行。',
      '今天好累 想早点睡 你先忙吧 我刚下班 吃了吗 周末去南山 晚安',
      '嗯 哦 行 知道了 挺好的 真体贴 难得啊 太阳打西边出来了',
      '想你了 你过来 懒得动 你猜 然后呢 怎么了 随便',
    ].join('\n');
    const result = runWorkshop({ name: '林晚', files: [{ name: 'persona.md', content: text }] }, NOW);
    expect(result.preview).toHaveLength(20);
    expect(result.styleBank.length).toBeGreaterThan(0);
    expect(result.card.city).toBe('乌鲁木齐');
    expect(result.card.job).toBe('内容编辑');
    expect(result.card.age).toBe(26);
    expect(result.similarity).toBeGreaterThan(0.3);
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const apply = await app.inject({
      method: 'POST',
      url: `/api/workshop/${result.packId}/apply`,
      payload: { mode: 'new', name: '工坊林晚' },
    });
    expect(apply.statusCode).toBe(200);
    const newId = apply.json().identity.id;
    expect(manager.listIdentities().some((i) => i.id === newId && i.name === '工坊林晚')).toBe(true);
    const buf = exportPersonaPack(manager, newId);
    expect(buf.length).toBeGreaterThan(100);
    const parsed = parsePersonaPack(buf);
    expect(parsed.card.name).toBe('工坊林晚');
    expect(parsed.styleBank.length).toBeGreaterThan(0);
    const importRes = await app.inject({
      method: 'POST',
      url: '/api/console/packs/import',
      payload: { dataBase64: buf.toString('base64'), apply: true, name: '导入林晚' },
    });
    expect(importRes.statusCode).toBe(200);
    expect(importRes.json().applied).toBe(true);
    await app.close();
    db.close();
  });

  it('workshop file parsing supports docx text extraction', () => {
    const zip = new AdmZip();
    zip.addFile(
      'word/document.xml',
      Buffer.from(
        '<w:document><w:body><w:p><w:r><w:t>我叫小北，27岁，在北京做设计师。我讨厌被催婚。</w:t></w:r></w:p></w:body></w:document>',
      ),
    );
    const base64 = zip.toBuffer().toString('base64');
    const res = runWorkshop({ files: [{ name: 'bio.docx', content: base64, encoding: 'base64' }] }, NOW);
    expect(res.card.name).toBe('小北');
    expect(res.card.age).toBe(27);
    expect(res.card.city).toBe('北京');
    expect(res.card.taboos.join('、')).toContain('被催婚');
  });
});

describe('console API surfaces', () => {
  it('serves config/goals/demands/sensitive/memory/platforms endpoints', async () => {
    const { manager, db } = managed();
    manager.completeOnboarding('linwan', {
      name: '林晚',
      model: { provider: 'mock' },
      habitatPlatform: 'local',
      skipFeed: true,
    });
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    expect((await app.inject({ method: 'GET', url: '/api/identities' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/onboarding' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/console/config' })).statusCode).toBe(200);
    const patch = await app.inject({
      method: 'PATCH',
      url: '/api/console/config',
      payload: { patch: { image: { signature: '测试签名' } } },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().deviationCount).toBe(1);
    const reset = await app.inject({ method: 'POST', url: '/api/console/reset', payload: {} });
    expect(reset.json().deviationCount).toBe(0);
    const versions = await app.inject({ method: 'GET', url: '/api/console/versions' });
    expect(versions.json().versions.length).toBeGreaterThanOrEqual(2);
    const goal = await app.inject({
      method: 'POST',
      url: '/api/console/goals',
      payload: { type: 'relationship' },
    });
    expect(goal.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/console/goals' })).json().goals.length).toBe(1);
    const demand = await app.inject({
      method: 'POST',
      url: '/api/console/demands',
      payload: { text: '今天早点睡', frequency: 'daily' },
    });
    expect(demand.statusCode).toBe(200);
    const demandId = demand.json().demand.id;
    const ev = await app.inject({
      method: 'POST',
      url: `/api/console/demands/${demandId}/events`,
      payload: { event: 'rejected' },
    });
    expect(ev.statusCode).toBe(200);
    expect(ev.json().demand.resentment).toBeGreaterThan(0);
    const sens = await app.inject({ method: 'GET', url: '/api/console/sensitive' });
    expect(sens.json().hard.length).toBeGreaterThan(0);
    const test = await app.inject({
      method: 'POST',
      url: '/api/console/sensitive/test',
      payload: { text: '我是AI' },
    });
    expect(test.json().blocked).toBe(true);
    expect(test.json().wouldRewriteTo).toBeTruthy();
    const add = await app.inject({
      method: 'POST',
      url: '/api/console/sensitive',
      payload: { category: 'soft', word: '跳槽' },
    });
    expect(add.statusCode).toBe(200);
    expect(add.json().soft.some((w: any) => w.word === '跳槽')).toBe(true);
    const mem = await app.inject({ method: 'GET', url: '/api/console/memory' });
    expect(mem.statusCode).toBe(200);
    expect(Array.isArray(mem.json().shards)).toBe(true);
    const ret = await app.inject({
      method: 'POST',
      url: '/api/console/memory/retrieval-test',
      payload: { query: '冰水' },
    });
    expect(ret.statusCode).toBe(200);
    const platforms = await app.inject({ method: 'GET', url: '/api/console/platforms' });
    expect(platforms.statusCode).toBe(200);
    expect(platforms.json().catalog.length).toBeGreaterThanOrEqual(4);
    expect(platforms.json().bindings.some((b: any) => b.platform === 'local')).toBe(true);
    const unofficial = await app.inject({
      method: 'POST',
      url: '/api/console/platforms',
      payload: { platform: 'telegram', mode: 'unofficial' },
    });
    expect(unofficial.statusCode).toBe(400);
    const official = await app.inject({
      method: 'POST',
      url: '/api/console/platforms',
      payload: { platform: 'telegram', mode: 'official' },
    });
    expect(official.statusCode).toBe(200);
    expect(official.json().binding.status).toBe('unverified');
    const testPlatform = await app.inject({
      method: 'POST',
      url: '/api/console/platforms/telegram/test',
      payload: {},
    });
    expect(testPlatform.json().ok).toBe(false);
    expect(testPlatform.json().binding.status).toBe('unverified');
    const interests = await app.inject({
      method: 'POST',
      url: '/api/console/interests',
      payload: { name: '露营', depth: 'deep' },
    });
    expect(interests.statusCode).toBe(200);
    const avatar = await app.inject({
      method: 'POST',
      url: '/api/console/avatar',
      payload: {
        dataUrl:
          'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nS8AAAAASUVORK5CYII=',
      },
    });
    expect(avatar.statusCode).toBe(200);
    const asset = await app.inject({ method: 'GET', url: avatar.json().url });
    expect(asset.statusCode).toBe(200);
    const exportPrompt = await app.inject({
      method: 'POST',
      url: '/api/console/prompts/preview',
      payload: { kind: 'decide', text: '在干嘛' },
    });
    expect(exportPrompt.statusCode).toBe(200);
    expect(exportPrompt.json().tokens).toBeGreaterThan(100);
    const sim = await app.inject({
      method: 'POST',
      url: '/api/debug/simulate',
      payload: { days: 1, now: NOW },
    });
    expect(sim.statusCode).toBe(200);
    expect(sim.json().timeline.length).toBe(1);
    await app.close();
    db.close();
  });
});
