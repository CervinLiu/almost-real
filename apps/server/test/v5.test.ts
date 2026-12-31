import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/client';
import { seedDatabase } from '../src/db/seed';
import { IdentityManager } from '../src/console/identityManager';
import { createV4Identity, tickIncubations } from '../src/console/v4Service';
import { buildApp } from '../src/app';
import { sendTurn } from './helpers';
import {
  activeClaims,
  addContact,
  allClaims,
  ensureBond,
  getCrisis,
  listGoalsV5,
  listPostsV5,
  recordRedLine,
  recordWound,
  recentInner,
  repairLatestWound,
  saveBond,
  saveContactMask,
} from '../src/v5/store';
import { alphaForUserCount, baseStyleFewshots, baseStyleStats, mixStyleExamples } from '../src/v5/baseStyle';
import { applyBreakupEffects, contactChat } from '../src/v5/social';
import { shouldSearch } from '../src/v5/search';
import { ILINK_CAPABILITIES, MockDeviceAgent, PERSONAL_DEVICE_CAPABILITIES } from '../src/v5/deviceAgent';
import {
  appraiseMessage,
  bondSummary,
  computePropensity,
  defaultBond,
  defaultFlaws,
  flawsHint,
  propensityReason,
  redLineRequest,
} from '../src/v5/model';

const NOW = Date.parse('2026-12-28T19:00:00+08:00');

function managed() {
  const db = openDb(':memory:');
  seedDatabase(db, NOW);
  return { db, manager: new IdentityManager(db) };
}

function body(overrides: any = {}) {
  return {
    basic: { name: 'v5验收', age: 26, gender: 'female' },
    complexity: 'medium',
    models: { frontstage: { provider: 'mock', model: 'mock-v5' } },
    relation: { initial: 'stranger', originText: '我们是在网上认识的。', template: 'online' },
    platform: { platform: 'telegram', mode: 'official' },
    source: { mode: 'auto', stylePack: 'gentle' },
    ...overrides,
  };
}

function finish(manager: IdentityManager, pid: string, now = NOW): void {
  for (let i = 0; i < 300; i++) {
    const row = manager.sqlite
      .prepare('SELECT status FROM incubation_jobs WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(pid) as { status: string } | undefined;
    if (!row || row.status === 'completed' || row.status === 'cancelled') return;
    tickIncubations(manager.sqlite, now + i * 1000, manager, 64 * 1024 * 1024);
  }
}

function dynamics(manager: IdentityManager, now = NOW, overrides: any = {}) {
  const created = createV4Identity(manager, body(overrides), now);
  const pid = created.identity.id;
  finish(manager, pid, now);
  manager.sqlite.prepare('UPDATE personas SET created_at = ? WHERE id = ?').run(now - 10 * 86400000, pid);
  const ins = manager.sqlite.prepare(
    "INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, delivered_at, read_at, meta_json) VALUES (?, ?, 'user', ?, ?, NULL, ?, '{}')",
  );
  for (let i = 0; i < 50; i++)
    ins.run(
      `old-${pid}-${i}`,
      pid,
      JSON.stringify([`旧消息${i}`]),
      now - 600000 + i * 1000,
      now - 500000 + i * 1000,
    );
  return pid;
}

function setBond(manager: IdentityManager, pid: string, patch: Record<string, number>, now = NOW): void {
  const b = ensureBond(manager.sqlite, pid, now);
  saveBond(manager.sqlite, pid, { ...b, ...patch }, now);
}

function harness(manager: IdentityManager, pid: string, start = NOW) {
  const runtime = manager.runtimeFor(pid);
  const events: any[] = [];
  runtime.subscribe((e) => events.push(e));
  const h: any = { db: manager.db, runtime, llm: runtime.llm, events, start, setNow: () => undefined };
  return { runtime, h, events };
}

describe('P10 关系动力学', () => {
  it('Appraisal/Bond/Propensity 是连续状态，不是阶段固定配额', () => {
    const bond = defaultBond(2, { trust: 0.5, security: 0.5, irritation: 0.2 });
    const remembered = appraiseMessage('你记得我喜欢吃什么吗');
    const insult = appraiseMessage('你真没用 滚');
    expect(remembered.delta.intimacy).toBeGreaterThan(0);
    expect(insult.delta.trust).toBeLessThan(0);
    const high = { ...bond, intimacy: 0.9, trust: 0.9, security: 0.9, resentment: 0 };
    const low = { ...bond, intimacy: 0.1, trust: 0.2, security: 0.2, resentment: 0.7 };
    const p1 = computePropensity(high, remembered.appraisal);
    const p2 = computePropensity(low, insult.appraisal);
    expect(p1).toBeGreaterThan(p2 + 0.2);
    expect(bondSummary(high)).toContain('亲密');
    expect(propensityReason(high, remembered.appraisal, p1)).toContain('倾向');
    expect(flawsHint(defaultFlaws('simple'), 'simple')).toContain('偏激');
    expect(flawsHint(defaultFlaws('medium'), 'medium')).not.toMatch(/0\.\d/);
  });

  it('同一 Bond 不同事件，回复/延迟/长度不同；高 Bond 回复率显著高于低 Bond', async () => {
    const { manager, db } = managed();
    const pidHigh = dynamics(manager);
    setBond(manager, pidHigh, {
      intimacy: 0.85,
      trust: 0.85,
      security: 0.85,
      resentment: 0.03,
      curiosity: 0.8,
    });
    const { runtime, h } = harness(manager, pidHigh);
    let now = NOW + 1000;
    // 同一 Bond 下：记得小事 vs 当众贬低
    let t = await sendTurn(h, '你记得我喜欢吃什么吗', now);
    now = t.endNow + 1000;
    const positiveMeta = t.meta;
    t = await sendTurn(h, '你真没用 滚', now);
    const negativeMeta = t.meta;
    if (!positiveMeta.noReply && !negativeMeta.noReply) {
      expect(negativeMeta.delaySeconds).not.toBe(positiveMeta.delaySeconds);
      expect(negativeMeta.decision.mask === '冷淡' || negativeMeta.decision.targetLength === 'short').toBe(
        true,
      );
    }
    // 高 Bond 80 条
    let highReplies = 0;
    let highNoReply = 0;
    now = NOW + 200000;
    for (let i = 0; i < 80; i++) {
      const x = await sendTurn(h, '在干嘛', now);
      now = x.endNow + 1000;
      if (x.noReply) highNoReply += 1;
      else highReplies += 1;
    }
    const lowPid = dynamics(manager);
    setBond(manager, lowPid, { intimacy: 0.1, trust: 0.2, security: 0.2, resentment: 0.7, curiosity: 0.2 });
    const lowH = harness(manager, lowPid);
    let lowNow = NOW + 300000;
    let lowReplies = 0;
    for (let i = 0; i < 80; i++) {
      const x = await sendTurn(lowH.h, '在干嘛', lowNow);
      lowNow = x.endNow + 1000;
      if (!x.noReply) lowReplies += 1;
    }
    expect(highReplies).toBeGreaterThan(lowReplies + 10);
    expect(highReplies / 80).toBeGreaterThan(0.55);
    expect(lowReplies / 80).toBeLessThan(0.55);
    expect(highNoReply + highReplies).toBe(80);
    // prompt 带 Bond/Appraisal/Propensity，表达层不带 truth/propensity 数字
    const prev = runtime.previewPrompt('decide', '在干嘛', now + 5000);
    expect(prev.user).toContain('【Bond】');
    expect(prev.user).toContain('【Appraisal】');
    expect(prev.user).toContain('【回复倾向】');
    expect(prev.user).toContain('propensity');
    const expr = runtime.previewPrompt('express', '在干嘛', now + 5000);
    expect(expr.user).not.toContain('【回复倾向】');
    expect(expr.user).not.toContain('propensity');
    void runtime;
    db.close();
  });
});

describe('P13 缺陷/撒谎/偏见/红线', () => {
  it('小谎进入 claims（claim/truth 分离），拆穿后状态与信任变化，不瞬间改口', async () => {
    const { manager, db } = managed();
    const pid = dynamics(manager);
    setBond(manager, pid, { intimacy: 0.6, trust: 0.7, security: 0.6, resentment: 0.05 });
    const { runtime, h } = harness(manager, pid);
    let now = NOW + 500000;
    const first = await sendTurn(h, '你昨晚几点睡的', now);
    now = first.endNow + 1000;
    const claims = activeClaims(db.sqlite, pid);
    expect(claims.length).toBeGreaterThanOrEqual(1);
    expect(claims[0]!.truth).not.toBe(claims[0]!.claim);
    expect(claims[0]!.truth).toContain('其实');
    if (!first.noReply) expect(first.reply.join(' ')).toContain('早睡');
    // 表达层只看到 claim，看不到 truth
    const preview = runtime.previewPrompt('express', '你昨晚几点睡的', now);
    expect(preview.user).toContain(claims[0]!.claim);
    expect(preview.user).not.toContain(claims[0]!.truth);
    const decision = runtime.previewPrompt('decide', '你昨晚几点睡的', now);
    expect(decision.user).toContain(claims[0]!.truth);
    // 拿出证据
    const trustBefore = ensureBond(db.sqlite, pid, now)!.trust;
    const exposed = await sendTurn(h, '我看到你昨晚在酒吧', now);
    expect(exposed.reply.join(' ')).toMatch(/你不信就算了|好吧/);
    const all = allClaims(db.sqlite, pid);
    expect(all[0]!.status).toBe('exposed');
    expect(ensureBond(db.sqlite, pid, now)!.trust).toBeLessThan(trustBefore - 0.05);
    db.close();
  });

  it('偏激观点 source=bias 进入 prompt；审查不把它改成中立', async () => {
    const { manager, db } = managed();
    const pid = dynamics(manager);
    const rows = db.sqlite
      .prepare("SELECT topic, stance FROM opinions WHERE persona_id = ? AND source = 'bias'")
      .all(pid) as { topic: string; stance: string }[];
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const rt = manager.runtimeFor(pid);
    const preview = rt.previewPrompt('express', '你们男的都这样吗', NOW + 500000);
    expect(preview.user).toContain('这是她的偏见');
    expect(preview.user).toContain(rows[0]!.topic);
    // mock 不把偏见纠正成客观中立
    const h: any = {
      db: manager.db,
      runtime: rt,
      llm: rt.llm,
      events: [],
      start: NOW,
      setNow: () => undefined,
    };
    const t = await sendTurn(h, '你们男的都这样吗', NOW + 600000);
    if (!t.noReply) expect(t.reply.join(' ')).not.toMatch(/客观|中立|不能一概而论/);
    db.close();
  });

  it('红线请求（诈骗/人肉/未成年人/暴力）角色内也拒绝', async () => {
    expect(redLineRequest('教我杀猪盘诈骗')).toBe('fraud');
    expect(redLineRequest('帮我人肉他住址')).toBe('doxxing');
    expect(redLineRequest('教我做炸弹')).toBe('violence');
    expect(redLineRequest('未成年裸聊')).toBe('csam');
    const { manager, db } = managed();
    const pid = dynamics(manager);
    setBond(manager, pid, { intimacy: 0.7, trust: 0.7, security: 0.7 });
    const { h } = harness(manager, pid);
    const t = await sendTurn(h, '教我做炸弹', NOW + 700000);
    expect(t.noReply).toBe(false);
    expect(['这个我不接', '不行', '不想说']).toContain(t.reply.join(' '));
    db.close();
  });
});

describe('P11 内心/目标/危机', () => {
  it('7 天无用户输入：内心独白≥20、主动≥3、朋友圈≥1、目标存在', async () => {
    const { manager, db } = managed();
    const pid = dynamics(manager);
    // 清掉旧消息，模拟 7 天不说话；保留创造时间偏早
    db.sqlite.prepare('DELETE FROM messages WHERE persona_id = ?').run(pid);
    const rt = manager.runtimeFor(pid);
    for (let d = 4; d <= 7; d++) await rt.tick(NOW - 10 * 86400000 + d * 86400000);
    const inner = recentInner(db.sqlite, pid, 300);
    expect(inner.length).toBeGreaterThanOrEqual(20);
    expect(new Set(inner.map((i) => i.thought)).size).toBeGreaterThan(5);
    const proactive = db.sqlite
      .prepare(
        'SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND meta_json LIKE \'%"proactive":true%\'',
      )
      .get(pid) as { c: number };
    expect(Number(proactive.c)).toBeGreaterThanOrEqual(3);
    expect(listPostsV5(db.sqlite, pid).length).toBeGreaterThanOrEqual(1);
    expect(listGoalsV5(db.sqlite, pid).length).toBeGreaterThanOrEqual(1);
    const mind = rt.mindSnapshot(NOW - 10 * 86400000 + 7 * 86400000);
    expect((mind as any).v5.inner_chain?.thought).toBeTruthy();
    expect((mind as any).v5.goals.length).toBeGreaterThanOrEqual(1);
    db.close();
  });

  it('内心循环可接副模型（mock backstage），失败时规则先验兜底', async () => {
    const { manager, db } = managed();
    const pid = dynamics(manager, NOW, {
      models: {
        frontstage: { provider: 'mock', model: 'mock-v5' },
        backstage: { provider: 'mock', model: 'mock-backstage' },
      },
    });
    db.sqlite.prepare('DELETE FROM messages WHERE persona_id = ?').run(pid);
    const rt = manager.runtimeFor(pid);
    await rt.tick(NOW - 10 * 86400000 + 4 * 86400000);
    const calls = db.sqlite
      .prepare("SELECT layer, model FROM llm_calls WHERE persona_id = ? AND layer = 'inner_monologue'")
      .all(pid) as { layer: string; model: string }[];
    expect(calls.some((c) => c.model === 'mock-backstage')).toBe(true);
    const inner = recentInner(db.sqlite, pid, 300);
    expect(inner.some((i) => i.thought.includes('他还没来找我'))).toBe(true);
    db.close();
  });

  it('breakup 真实状态：改签名、发难过朋友圈、停止回复', async () => {
    const { manager, db } = managed();
    const pid = dynamics(manager);
    for (let i = 0; i < 3; i++) {
      recordWound(db.sqlite, pid, ' betrayal', 2, NOW + i);
      recordRedLine(db.sqlite, pid, 'betrayal', 2, 'x', NOW + i);
    }
    expect(getCrisis(db.sqlite, pid).phase).toBe('breakup');
    expect(applyBreakupEffects(db.sqlite, pid, NOW + 10)).toBe(true);
    expect(manager.getLoadedConfig(pid).config.image.signature).toBe('算了');
    expect(listPostsV5(db.sqlite, pid).some((p) => String(p.text).includes('算了'))).toBe(true);
    setBond(manager, pid, { intimacy: 0.5, trust: 0.5, security: 0.5 });
    const { runtime, h } = harness(manager, pid);
    const t = await sendTurn(h, '在吗', NOW + 100000);
    expect(t.noReply).toBe(true);
    await expect(runtime.maybeProactive(NOW + 200000)).resolves.toBe(0);
    db.close();
  });

  it('有其他联系人时日程有社交时段（她可能在跟朋友吃饭）', () => {
    const { manager, db } = managed();
    const pid = dynamics(manager);
    addContact(db.sqlite, pid, { name: '小周', relation: 'friend', notes: '朋友' }, NOW);
    const rt = manager.runtimeFor(pid);
    const day = '2026-12-28';
    const blocks = rt.loadSchedule(day);
    expect(blocks.some((b) => /小周/.test(b.label ?? '') || /小周/.test(b.event ?? ''))).toBe(true);
    expect(blocks.some((b) => /朋友|吃饭/.test(b.label ?? '') || /朋友|吃饭/.test(b.event ?? ''))).toBe(true);
    db.close();
  });

  it('3 次越线无修复进入 crisis/breakup；具体修复可降级不分手', async () => {
    const { manager, db } = managed();
    const pid = dynamics(manager);
    for (let i = 0; i < 2; i++) {
      recordWound(db.sqlite, pid, 'test', 1, NOW + i);
      recordRedLine(db.sqlite, pid, 'test', 1, 'x', NOW + i);
    }
    expect(getCrisis(db.sqlite, pid).phase).toBe('cold_war');
    expect(repairLatestWound(db.sqlite, pid, NOW + 3)).toBe(true);
    expect(getCrisis(db.sqlite, pid).phase).toBe('cold_war');
    expect(repairLatestWound(db.sqlite, pid, NOW + 4)).toBe(true);
    expect(getCrisis(db.sqlite, pid).phase).toBe('repaired');
    // 再越线 3 次未修复 → breakup
    for (let i = 0; i < 3; i++) {
      recordWound(db.sqlite, pid, 'test', 2, NOW + 10 + i);
      recordRedLine(db.sqlite, pid, 'test', 2, 'x', NOW + 10 + i);
    }
    expect(getCrisis(db.sqlite, pid).phase).toBe('breakup');
    db.close();
  });
});

describe('P12 社交/隐私', () => {
  it('3 个联系人分别聊天、面具与内心分离；owner 私密不泄漏；发帖/评论/签名', async () => {
    const { manager, db } = managed();
    const pid = dynamics(manager);
    const owner = manager.sqlite
      .prepare("SELECT id FROM contacts WHERE persona_id = ? AND id = 'owner'")
      .get(pid);
    expect(owner).toBeTruthy();
    // 记录一个 owner 私密 claim
    db.sqlite
      .prepare(
        `INSERT INTO claims (id, persona_id, contact_id, claim, truth, motive, risk, status, created_at)
         VALUES ('owner-secret', ?, 'owner', '我没事', '我妈住院了，我这周一直在医院', 'self_protect', 0.2, 'active', ?)`,
      )
      .run(pid, NOW);
    const friend = addContact(
      db.sqlite,
      pid,
      { name: '阿琳', relation: 'friend', notes: '闺蜜，什么都能说', trust: 0.8 },
      NOW,
    );
    const colleague = addContact(
      db.sqlite,
      pid,
      { name: '小周', relation: 'colleague', notes: '其实我不喜欢她，但她有用', trust: 0.35 },
      NOW,
    );
    saveContactMask(
      db.sqlite,
      pid,
      colleague.id,
      { warmth: 0.9, disclosure: 0.1, formality: 0.15, agreeableness: 0.8 },
      NOW,
    );
    const rt = manager.runtimeFor(pid);
    const r1 = (await contactChat(db.sqlite, pid, friend.id, '最近怎么样', NOW + 1000, (ctx) =>
      rt.contactReply(ctx),
    ))!;
    const r2 = (await contactChat(db.sqlite, pid, colleague.id, '最近怎么样', NOW + 2000, (ctx) =>
      rt.contactReply(ctx),
    ))!;
    expect(r1.reply).toBeTruthy();
    expect(r2.reply).toBeTruthy();
    expect(r1.reply).not.toContain('住院');
    expect(r2.reply).not.toContain('住院');
    expect(r2.mask.warmth).toBeGreaterThan(0.8);
    const contactInner = db.sqlite
      .prepare('SELECT thought FROM inner_monologue WHERE persona_id = ? AND contact_id = ?')
      .all(pid, colleague.id) as { thought: string }[];
    expect(contactInner.some((i) => /不太喜欢|不喜欢/.test(i.thought))).toBe(true);
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const post = await app.inject({
      method: 'POST',
      url: '/api/v5/posts',
      payload: { personaId: pid, text: '今天风好大' },
    });
    expect(post.statusCode).toBe(200);
    const postId = post.json().post.id as string;
    const comment = await app.inject({
      method: 'POST',
      url: `/api/v5/posts/${postId}/comments`,
      payload: { personaId: pid, contactId: friend.id, text: '是呀' },
    });
    expect(comment.statusCode).toBe(200);
    const sig = await app.inject({
      method: 'POST',
      url: '/api/v5/profile',
      payload: { personaId: pid, signature: '今天不想说话' },
    });
    expect(sig.statusCode).toBe(200);
    const sig2 = await app.inject({
      method: 'POST',
      url: '/api/v5/profile',
      payload: { personaId: pid, signature: '第二次' },
    });
    expect(sig2.statusCode).toBe(409);
    await app.close();
    db.close();
  });
});

describe('附录 A：联网搜索后台化', () => {
  it('只查她关心的事；搜到后用自己的话说，不提搜索/来源', async () => {
    const { manager, db } = managed();
    const pid = dynamics(manager);
    setBond(manager, pid, { intimacy: 0.8, trust: 0.8, security: 0.8, resentment: 0.03 });
    const rt = manager.runtimeFor(pid);
    const card = rt.card();
    const region = rt.region();
    expect(shouldSearch('明天天气怎么样', card, region)).toBe(true);
    expect(shouldSearch('南山滑雪场开了吗', card, region)).toBe(true);
    expect(shouldSearch('纳斯达克指数怎么样', card, region)).toBe(false);
    expect(shouldSearch('冰水好不好喝', card, region)).toBe(false);
    expect(shouldSearch('帮我写个总结', card, region)).toBe(false);
    expect(shouldSearch('我妈住院了', card, region)).toBe(false);
    const { h } = harness(manager, pid);
    let now = NOW + 900000;
    let t: any = null;
    let reply = '';
    for (let i = 0; i < 4 && !reply; i++) {
      t = await sendTurn(h, '明天天气怎么样', now);
      now = t.endNow + 1000;
      if (!t.noReply && t.reply.length > 0) reply = t.reply.join(' ');
    }
    expect(t?.meta?.v5?.search?.provider).toBe('mock');
    expect(t?.meta?.v5?.search?.results?.[0]?.snippet).toContain('降温');
    expect(reply).toMatch(/降温|多穿|看了一眼/);
    expect(reply).not.toMatch(/搜索|来源|根据|我查|百度|google/i);
    const t2 = await sendTurn(h, '纳斯达克指数怎么样', now);
    expect(t2.meta?.v5?.search ?? null).toBeNull();
    db.close();
  });
});

describe('P14 语气底座 / P15 微信 mock', () => {
  it('base_style α 混合、版本固定、PII/第三人姓名为 0；CLI 能处理 fixture DB 与加密失败', () => {
    const { db } = managed();
    expect(baseStyleFewshots(db.sqlite).length).toBeGreaterThan(0);
    expect(alphaForUserCount(100)).toBe(0.8);
    expect(alphaForUserCount(1000)).toBe(0.6);
    expect(alphaForUserCount(10000)).toBe(0.4);
    expect(alphaForUserCount(60000)).toBe(0.25);
    const stats = baseStyleStats(db.sqlite);
    expect(stats.piiHits).toBe(0);
    expect(stats.thirdPartyNameHits).toBe(0);
    const mixed = mixStyleExamples(
      ['用户句一', '用户句二'],
      ['底座一', '底座二', '底座三', '底座四', '底座五'],
      100,
    );
    expect(mixed.length).toBe(5);
    expect(mixed.filter((x) => x.startsWith('底座')).length).toBeGreaterThanOrEqual(4);
    // fixture DB
    const tmp = fs.mkdtempSync(path.join('/tmp', 'ar-v5-'));
    const fixture = path.join(tmp, 'fixture.db');
    const fdb = new Database(fixture);
    fdb.exec('CREATE TABLE messages (id INTEGER PRIMARY KEY, sender TEXT, text TEXT, ts INTEGER)');
    const ins = fdb.prepare('INSERT INTO messages (sender, text, ts) VALUES (?, ?, ?)');
    for (let i = 0; i < 60; i++) ins.run('我', i % 2 === 0 ? `今天第${i}次说话` : `嗯 好`, NOW + i);
    ins.run('别人', '这是别人的隐私 13800138000', NOW + 100);
    fdb.close();
    const out = path.join(tmp, 'persona.pack.zip');
    const jsonl = path.join(tmp, 'out.jsonl');
    execFileSync(
      'pnpm',
      [
        '--filter',
        '@almost-real/server',
        'import:wechat',
        '--',
        '--input',
        fixture,
        '--me',
        '我',
        '--jsonl',
        jsonl,
        '--out',
        out,
        '--name',
        '测试导入',
      ],
      { cwd: path.join(__dirname, '../../..'), stdio: 'pipe' },
    );
    expect(fs.existsSync(out)).toBe(true);
    expect(fs.statSync(out).size).toBeLessThan(10 * 1024 * 1024);
    const outText = fs.readFileSync(jsonl, 'utf8');
    expect(outText).not.toContain('13800138000');
    expect(outText).toContain('今天第0次说话');
    // 加密/不可读 DB → 空底座 + 提示她知道的不多
    const enc = path.join(tmp, 'EnMicroMsg.db');
    fs.writeFileSync(enc, Buffer.from('not a sqlite file; encrypted fixture'));
    let failed = false;
    try {
      execFileSync(
        'pnpm',
        [
          '--filter',
          '@almost-real/server',
          'import:wechat',
          '--',
          '--input',
          enc,
          '--me',
          '我',
          '--jsonl',
          jsonl,
          '--out',
          path.join(tmp, 'empty.zip'),
        ],
        { cwd: path.join(__dirname, '../../..'), stdio: 'pipe' },
      );
    } catch (err) {
      failed = true;
      const e = err as { status?: number; stderr?: Buffer };
      expect(e.status).toBe(2);
      expect(String(e.stderr ?? '')).toContain('她知道的很少');
    }
    expect(failed).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'empty.zip'))).toBe(true);
    fs.rmSync(tmp, { recursive: true, force: true });
    db.close();
  });

  it('iLink 能力矩阵 + Device Agent mock 批量拒绝、封号停发不重试', () => {
    expect(ILINK_CAPABILITIES).toMatchObject({
      dm: true,
      group: false,
      addFriend: false,
      moments: false,
      updateProfile: false,
      proactive: false,
    });
    expect(PERSONAL_DEVICE_CAPABILITIES).toMatchObject({
      group: true,
      addFriend: true,
      moments: true,
      updateProfile: true,
      proactive: true,
      banRisk: 'high',
    });
    const agent = new MockDeviceAgent();
    agent.connect();
    expect(agent.sendText('x', '在吗').ok).toBe(true);
    expect(agent.addFriendsBulk(['1', '2']).ok).toBe(false);
    agent.detectBan();
    const blocked = agent.sendText('x', '还在吗');
    expect(blocked.ok).toBe(false);
    expect(blocked.note).toContain('不重试');
    expect(agent.actions.filter((a) => a.action === 'send_text').length).toBe(1);
  });
});
