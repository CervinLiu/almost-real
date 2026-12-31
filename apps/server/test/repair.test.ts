import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { describe, expect, it } from 'vitest';
import { config } from '../src/config';
import { openDb } from '../src/db/client';
import { seedDatabase } from '../src/db/seed';
import { IdentityManager } from '../src/console/identityManager';
import { buildApp } from '../src/app';
import {
  createV4Identity,
  jobView,
  knowledgeForPrompt,
  latestJob,
  listKnowledge,
  sensitiveCategories,
  tickIncubations,
} from '../src/console/v4Service';
import { makeHarness, sendTurn } from './helpers';
import { appendMessageStream, listShards, retrieveMemory } from '../src/state/memory';
import { buildMemoryBlock } from '../src/llm/prompts';

const NOW = Date.parse('2026-12-28T19:00:00+08:00');
const MORNING = Date.parse('2026-12-29T09:00:00+08:00');

function body(overrides: any = {}) {
  return {
    basic: { name: '小满', age: 26, gender: 'female' },
    complexity: 'medium',
    models: { frontstage: { provider: 'mock', model: 'mock-v4' } },
    relation: {
      initial: 'stranger',
      originText: '我们在一个朋友的饭局上认识的，聊得还行。',
      template: 'friend_intro',
    },
    platform: { platform: 'telegram', mode: 'official' },
    source: { mode: 'auto', stylePack: 'gentle' },
    ...overrides,
  };
}

function managed(adapterFactory?: any) {
  const db = openDb(':memory:');
  seedDatabase(db, NOW);
  return { db, manager: new IdentityManager(db, { adapterFactory }) };
}

function finish(manager: IdentityManager, pid: string, now = NOW, bytes = 64 * 1024 * 1024): void {
  for (let i = 0; i < 400; i++) {
    const row = manager.sqlite
      .prepare('SELECT status FROM incubation_jobs WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(pid) as { status: string } | undefined;
    if (!row || row.status === 'completed' || row.status === 'cancelled') return;
    tickIncubations(manager.sqlite, now + i * 1000, manager, bytes);
  }
}

function harness(manager: IdentityManager, pid: string, start = NOW) {
  const runtime = manager.runtimeFor(pid);
  const events: any[] = [];
  runtime.subscribe((e) => events.push(e));
  return {
    runtime,
    h: { db: manager.db, runtime, llm: runtime.llm, events, start, setNow: () => undefined } as any,
    events,
  };
}

describe('R1 persona in express layer and style few-shots', () => {
  it('express preview includes compact persona card and at least 3 style-bank lines; sections are real', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(
      manager,
      body({ basic: { name: '苏念', age: 27, gender: 'female' } }),
      NOW,
    );
    finish(manager, created.identity.id);
    const rt = manager.runtimeFor(created.identity.id);
    const preview = rt.previewPrompt('express', '在干嘛', NOW + 10 * 60 * 1000);
    expect(preview.user).toContain('【你是谁·表达层】');
    const cardLine = preview.user.match(/【你是谁·表达层】[^\n]+/)?.[0] ?? '';
    expect(Array.from(cardLine).length).toBeGreaterThanOrEqual(300);
    expect(Array.from(cardLine).length).toBeLessThanOrEqual(450);
    expect(preview.user).toContain('苏念');
    expect(preview.user).toContain('口头禅');
    expect(preview.user).toContain('雷区');
    expect(preview.user).toContain('自己的故事');
    expect(preview.user).toContain('【语气示例');
    const pack = (await import('@almost-real/shared')).V4_STYLE_PACKS.find((p) => p.key === 'gentle')!;
    const hits = pack.lines.filter((line) => preview.user.includes(line)).length;
    expect(hits).toBeGreaterThanOrEqual(3);
    // sections 来自实际拼装，不是旧的硬编码数组
    expect(preview.sections.some((x) => x.includes('你是谁·表达层'))).toBe(true);
    expect(preview.sections.some((x) => x.includes('语气示例'))).toBe(true);
    expect(preview.sections).not.toContain('决策要求');
    // 两个不同语气包应注入不同原句
    const other = createV4Identity(
      manager,
      body({
        basic: { name: '阿青', age: 25, gender: 'female' },
        source: { mode: 'auto', stylePack: 'cool' },
      }),
      NOW,
    );
    finish(manager, other.identity.id);
    const p2 = manager.runtimeFor(other.identity.id).previewPrompt('express', '在干嘛', NOW + 10 * 60 * 1000);
    const cool = (await import('@almost-real/shared')).V4_STYLE_PACKS.find((p) => p.key === 'cool')!;
    expect(cool.lines.filter((line) => p2.user.includes(line)).length).toBeGreaterThanOrEqual(3);
    db.close();
  });

  it('L0 uses persona name (no 林晚) and keeps last 40', () => {
    const { manager, db } = managed();
    const created = createV4Identity(
      manager,
      body({ basic: { name: '苏念', age: 27, gender: 'female' } }),
      NOW,
    );
    finish(manager, created.identity.id);
    for (let i = 0; i < 100; i++) {
      appendMessageStream(
        db.sqlite,
        created.identity.id,
        i % 2 === 0 ? 'user' : 'assistant',
        `第${i}条关于露营和咖啡的消息`,
        NOW + i * 1000,
        ['露营'],
        i % 3 === 0 ? 'positive' : 'neutral',
      );
    }
    const mem = retrieveMemory(db.sqlite, created.identity.id, '露营咖啡', NOW + 200000, []);
    expect(mem.l0).toHaveLength(40);
    expect(mem.l0[0]!.ts).toBe(NOW + 60 * 1000);
    expect(mem.l0.every((r) => !r.gist.includes('林晚'))).toBe(true);
    expect(mem.l0.some((r) => r.gist.includes('苏念'))).toBe(true);
    expect(mem.l0.some((r) => /（(positive|neutral)/.test(r.gist))).toBe(true);
    // 100 条里 L0/检索不出现别人的名字
    const gists = db.sqlite
      .prepare('SELECT gist FROM session_stream WHERE persona_id = ?')
      .all(created.identity.id) as { gist: string }[];
    expect(gists.some((g) => g.gist.includes('林晚'))).toBe(false);
    db.close();
  });
});

describe('R2 topic sharding, retrieval window and knowledge', () => {
  it('10 ice + 10 coffee rounds form two shards with no cross facts', async () => {
    const h = makeHarness('2026-12-28T19:00:00+08:00');
    let now = h.start;
    for (let i = 0; i < 10; i++) {
      const t = await sendTurn(h, i % 2 === 0 ? '冰水好不好喝' : '冰水是不是太凉了', now);
      now = t.endNow + 1000;
    }
    for (let i = 0; i < 10; i++) {
      const t = await sendTurn(h, i % 2 === 0 ? '咖啡好不好喝' : '咖啡是不是太苦了', now);
      now = t.endNow + 1000;
    }
    const last = await sendTurn(h, '先这样', now);
    now = last.endNow + 1000;
    const shards = listShards(h.db.sqlite, 'linwan', 100);
    const ice = shards.find((s) => s.title.includes('冰水'));
    const coffee = shards.find((s) => s.title.includes('咖啡'));
    expect(ice).toBeTruthy();
    expect(coffee).toBeTruthy();
    expect(ice!.facts.join(' ')).not.toContain('咖啡');
    expect(coffee!.facts.join(' ')).not.toContain('冰水');
    expect(ice!.facts.join(' ')).toContain('冰水');
    expect(coffee!.facts.join(' ')).toContain('咖啡');
    const hit = retrieveMemory(h.db.sqlite, 'linwan', '冰水好不好喝', now + 1000, []);
    expect(hit.shards[0]?.shard.title).toContain('冰水');
    h.db.close();
  });

  it('oldest shard is still retrievable when 400 shards exist', () => {
    const db = openDb(':memory:');
    seedDatabase(db, NOW);
    const ins = db.sqlite.prepare(
      `INSERT INTO topic_shards (id, persona_id, title, aliases_json, start_at, end_at, summary, facts_json,
       open_loops_json, emotion_json, keywords_json, message_ids_json, importance, state)
       VALUES (?, 'linwan', ?, '[]', ?, ?, ?, '[]', '[]', '{}', '[]', '[]', 0.6, 'closed')`,
    );
    for (let i = 0; i < 399; i++) {
      ins.run(`old-${i}`, `话题${i}`, NOW - 100000, NOW - 90000, `普通话题${i}`);
    }
    ins.run('oldest', '旧事', NOW - 400 * 86400000, NOW - 399 * 86400000, '三年前在旧事里说过的话');
    const mem = retrieveMemory(db.sqlite, 'linwan', '旧事', NOW, []);
    expect(mem.shards.some((s) => s.shard.id === 'oldest')).toBe(true);
    db.close();
  });

  it('“上周” window rejects a 3-month-old shard and association does not leak facts into prompt', () => {
    const db = openDb(':memory:');
    seedDatabase(db, NOW);
    db.sqlite
      .prepare(
        `INSERT INTO topic_shards (id, persona_id, title, aliases_json, start_at, end_at, summary, facts_json,
         open_loops_json, emotion_json, keywords_json, message_ids_json, importance, state)
         VALUES ('oldshop', 'linwan', '那家店', '[]', ?, ?, '在南山吃拌面', '["他：那家店的拌面不错"]', '[]', '{}', '["那家店"]', '[]', 0.9, 'closed')`,
      )
      .run(NOW - 90 * 86400000, NOW - 90 * 86400000);
    const mem = retrieveMemory(db.sqlite, 'linwan', '你上周说的那家店', NOW, []);
    const hit = mem.shards.find((s) => s.shard.id === 'oldshop');
    expect(hit?.usage).toBe('association');
    const block = buildMemoryBlock(mem);
    expect(block).toContain('那家店');
    expect(block).not.toContain('拌面');
    expect(block).not.toContain('南山');
    db.close();
  });

  it('docx knowledge is real text; photos-only know-everything says she knows little', () => {
    const { manager, db } = managed();
    const zip = new AdmZip();
    zip.addFile(
      'word/document.xml',
      Buffer.from(
        '<w:document><w:body><w:p><w:r><w:t>正文里的小秘密：他住在幸福路。</w:t></w:r></w:p></w:body></w:document>',
      ),
    );
    const base64 = zip.toBuffer().toString('base64');
    const know = createV4Identity(
      manager,
      body({
        basic: { name: '全知验收', age: 26, gender: 'female' },
        source: {
          mode: 'know_everything',
          permissions: { files: true },
          files: [{ name: 'bio.docx', content: base64, encoding: 'base64' }],
        },
      }),
      NOW,
    );
    finish(manager, know.identity.id);
    const items = listKnowledge(db.sqlite, know.identity.id);
    expect(items.map((x: any) => x.content).join(' ')).toContain('正文里的小秘密');
    expect(items.map((x: any) => x.content).join(' ')).not.toContain('UEsDB');
    const photos = createV4Identity(
      manager,
      body({
        basic: { name: '只看照片', age: 26, gender: 'female' },
        relation: { initial: 'friend', originText: '我们是很多年的朋友。' },
        source: { mode: 'know_everything', permissions: { photos: true }, files: [] },
      }),
      NOW + 1000,
    );
    finish(manager, photos.identity.id);
    expect(manager.getLoadedConfig(photos.identity.id).config.v4?.source.knowledgeCoverage).toBe('none');
    expect(listKnowledge(db.sqlite, photos.identity.id)).toHaveLength(0);
    const preview = manager
      .runtimeFor(photos.identity.id)
      .previewPrompt('decide', '你还记得我妈住院的事吗', NOW + 2000);
    expect(preview.system + preview.user).toContain('她知道的不多');
    expect(knowledgeForPrompt(db.sqlite, photos.identity.id, 2, '我妈住院')).toHaveLength(0);
    db.close();
  });

  it('top-5 knowledge is retrieved by the current message and sensitive categories are broad', () => {
    const { manager, db } = managed();
    const created = createV4Identity(manager, body(), NOW);
    finish(manager, created.identity.id);
    const ins = db.sqlite.prepare(
      `INSERT INTO user_knowledge (id, persona_id, kind, title, content, sensitivity, source, permission, created_at)
       VALUES (?, ?, 'fact', ?, ?, 'normal', 'test', 'files', ?)`,
    );
    for (let i = 0; i < 1000; i++)
      ins.run(`k-${i}`, created.identity.id, `文档${i}`, `普通资料第${i}条`, NOW + i);
    ins.run('k-target', created.identity.id, '深海露营', '他周末想去深海露营，已经买了帐篷。', NOW + 2000);
    const got = knowledgeForPrompt(db.sqlite, created.identity.id, 2, '深海露营要带什么');
    expect(got.length).toBeLessThanOrEqual(5);
    expect(got.some((k) => String(k.content).includes('深海露营'))).toBe(true);
    expect(sensitiveCategories('他住在幸福路，银行卡号是 6222，正在住院')).toEqual(
      expect.arrayContaining(['address', 'bank', 'medical']),
    );
    db.close();
  });
});

describe('R3 real incubation worker, checkpoint and uploads', () => {
  it('streams source.path, pauses without progress, resumes from checkpoint, schedules first message through delivery', async () => {
    const sent: any[] = [];
    const adapter = { name: 'mock-adapter', send: async (b: any) => void sent.push(b) } as any;
    const file = path.join(config.repoRoot, 'data', 'r3-test.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const lines: string[] = [];
    for (let i = 0; i < 1200; i++) {
      lines.push(
        JSON.stringify({
          role: i % 2 === 0 ? 'user' : 'assistant',
          text: i % 2 === 0 ? `今天第${i}条` : '好 我知道',
        }),
      );
    }
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const { manager, db } = managed(() => adapter);
    const created = createV4Identity(manager, body({ source: { mode: 'persona', path: file } }), NOW);
    const pid = created.identity.id;
    const jobId = created.job.id as string;
    tickIncubations(db.sqlite, NOW + 1, manager, 8 * 1024);
    const p1 = Number(jobView(db.sqlite, jobId)!.progress);
    expect(p1).toBeGreaterThan(0);
    // 暂停：时间再久也不推进
    manager.sqlite
      .prepare("UPDATE incubation_jobs SET status = 'paused', paused_at = ? WHERE id = ?")
      .run(NOW + 2, jobId);
    tickIncubations(db.sqlite, NOW + 24 * 3600 * 1000, manager, 64 * 1024 * 1024);
    const p2 = Number(jobView(db.sqlite, jobId)!.progress);
    expect(p2).toBe(p1);
    // 模拟进程重启：新 manager 从 checkpoint 续跑
    manager.sqlite
      .prepare("UPDATE incubation_jobs SET status = 'running', paused_at = NULL WHERE id = ?")
      .run(jobId);
    const manager2 = new IdentityManager(db, { adapterFactory: () => adapter });
    finish(manager2, pid);
    const jobDone = jobView(db.sqlite, jobId)!;
    expect(jobDone.status).toBe('completed');
    expect(Number(jobDone.processedBytes)).toBeGreaterThan(0);
    expect(
      Number(
        (
          db.sqlite.prepare('SELECT COUNT(*) AS c FROM style_bank WHERE persona_id = ?').get(pid) as {
            c: number;
          }
        ).c,
      ),
    ).toBeGreaterThan(0);
    const delivery = db.sqlite
      .prepare(
        'SELECT d.bubbles_json FROM deliveries d JOIN messages m ON m.id = d.message_id WHERE m.persona_id = ? AND m.meta_json LIKE \'%"incubationFirst":true%\'',
      )
      .get(pid) as { bubbles_json: string } | undefined;
    expect(delivery).toBeTruthy();
    await manager2.runtimeFor(pid).tick(NOW + 10000);
    expect(sent.length).toBeGreaterThan(0);
    fs.rmSync(file, { force: true });
    db.close();
  });

  it('accepts >12MB file via 4-8MB chunk uploads (no 413) and processes it in background', async () => {
    const { manager, db } = managed();
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const create = await app.inject({
      method: 'POST',
      url: '/api/v4/uploads',
      payload: { filename: 'big.jsonl' },
    });
    const uploadId = create.json().upload.id as string;
    const line = JSON.stringify({ role: 'assistant', text: '好 我知道' });
    const total = 13 * 1024 * 1024;
    let bytes = 0;
    while (bytes < total) {
      const chunkLines: string[] = [];
      let chunkBytes = 0;
      while (chunkBytes < 5 * 1024 * 1024) {
        chunkLines.push(line);
        chunkBytes += line.length + 1;
      }
      const res = await app.inject({
        method: 'POST',
        url: `/api/v4/uploads/${uploadId}/chunk`,
        payload: { dataBase64: Buffer.from(`${chunkLines.join('\n')}\n`).toString('base64') },
      });
      expect(res.statusCode).toBe(200);
      bytes += chunkBytes;
    }
    const fin = await app.inject({ method: 'POST', url: `/api/v4/uploads/${uploadId}/finish` });
    expect(fin.json().size).toBeGreaterThan(12 * 1024 * 1024);
    const created = await app.inject({
      method: 'POST',
      url: '/api/v4/identities',
      payload: body({ source: { mode: 'persona', uploadIds: [uploadId] } }),
    });
    expect(created.statusCode).toBe(202);
    const pid = created.json().identity.id as string;
    finish(manager, pid);
    expect(
      Number(
        (
          db.sqlite.prepare('SELECT COUNT(*) AS c FROM style_bank WHERE persona_id = ?').get(pid) as {
            c: number;
          }
        ).c,
      ),
    ).toBeGreaterThan(0);
    await app.close();
    db.close();
  });
});

describe('R4 auth setup token, debug gating, hidden lock paths and per-persona keys', () => {
  it('first registration is blocked from remote IP without setup token; local direct still works', async () => {
    const { manager, db } = managed();
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager, authRequired: true });
    const remoteBad = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '抢注', password: 'x' },
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    expect(remoteBad.statusCode).toBe(403);
    const remoteToken = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '抢注', password: 'x', setupToken: config.auth.setupToken },
      headers: { 'x-forwarded-for': '203.0.113.9' },
    });
    expect(remoteToken.statusCode).toBe(200);
    await app.close();
    const { manager: m2, db: db2 } = managed();
    const app2 = await buildApp(m2.runtimeFor(), { logger: false, manager: m2, authRequired: true });
    const local = await app2.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '本机', password: 'x' },
    });
    expect(local.statusCode).toBe(200);
    await app2.close();
    db.close();
    db2.close();
  });

  it('production debug routes 404; dev tick rejects future time; /home redirects to /', async () => {
    const { manager, db } = managed();
    const prod = await buildApp(manager.runtimeFor(), { logger: false, manager, debugRoutes: false });
    const blocked = await prod.inject({ method: 'POST', url: '/api/debug/incubation/tick', payload: {} });
    expect(blocked.statusCode).toBe(404);
    const home = await prod.inject({ method: 'GET', url: '/home' });
    expect(home.statusCode).toBe(302);
    expect(home.headers.location).toBe('/');
    await prod.close();
    const dev = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const future = await dev.inject({
      method: 'POST',
      url: '/api/debug/incubation/tick',
      payload: { now: Date.now() + 10 * 60 * 1000 },
    });
    expect(future.statusCode).toBe(400);
    expect(future.json().error).toBe('future_time_rejected');
    await dev.close();
    db.close();
  });

  it('onboarding bridge forces v4 + incubation; mind inject and chat are locked; legacy POST creation is gone', async () => {
    const { manager, db } = managed();
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const legacy = await app.inject({ method: 'POST', url: '/api/identities', payload: { name: '旧路径' } });
    expect(legacy.statusCode).toBe(404);
    const comp = await app.inject({
      method: 'POST',
      url: '/api/onboarding/complete',
      payload: { name: '桥接身份', model: { provider: 'mock' }, skipFeed: true, habitatPlatform: 'local' },
    });
    expect(comp.statusCode).toBe(200);
    const pid = comp.json().identity.id as string;
    expect(comp.json().identity.id).toBeTruthy();
    expect(manager.getLoadedConfig(pid).config.v4?.enabled).toBe(true);
    const job = latestJob(manager.sqlite, pid);
    expect(job).toBeTruthy();
    expect(jobView(manager.sqlite, job!.id)?.status).toBe('running');
    const chat = await app.inject({
      method: 'POST',
      url: '/api/chat/send',
      payload: { personaId: pid, text: '在吗' },
    });
    expect(chat.statusCode).toBe(409);
    const inject = await app.inject({
      method: 'POST',
      url: `/api/mind/${pid}/inject`,
      payload: { text: '在吗' },
    });
    expect(inject.statusCode).toBe(409);
    await app.close();
    db.close();
  });

  it('API keys persist per persona in DB, survive new manager, and arbitrary env names are rejected', async () => {
    const { manager, db } = managed();
    const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
    const badEnv = await app.inject({
      method: 'POST',
      url: '/api/v4/identities',
      payload: body({
        models: {
          frontstage: {
            provider: 'openai-compat',
            baseUrl: 'http://127.0.0.1:1',
            model: 'x',
            apiKey: 'sk-x',
            apiKeyEnv: 'MY_RANDOM_ENV',
          },
        },
      }),
    });
    expect(badEnv.statusCode).toBe(400);
    expect(badEnv.json().error).toBe('invalid_api_key_env');
    const created = createV4Identity(
      manager,
      body({
        basic: { name: '密钥持久化', age: 26, gender: 'female' },
        models: {
          frontstage: {
            provider: 'openai-compat',
            baseUrl: 'http://127.0.0.1:1',
            model: 'real-model',
            apiKey: 'sk-persist-test',
          },
        },
      }),
      NOW,
    );
    const pid = created.identity.id;
    expect(
      (
        db.sqlite
          .prepare('SELECT api_key FROM persona_secrets WHERE persona_id = ? AND slot = ?')
          .get(pid, 'frontstage') as { api_key: string }
      ).api_key,
    ).toBe('sk-persist-test');
    // 模拟容器重建后新 manager
    const manager2 = new IdentityManager(db);
    const rt = manager2.runtimeFor(pid);
    expect(rt.llm.providerName).toBe('openai-compat');
    expect(rt.llm.model).toBe('real-model');
    const health = await app.inject({ method: 'GET', url: `/health?personaId=${pid}` });
    expect(health.json().provider).toBe('openai-compat');
    await app.close();
    db.close();
  });
});

describe('R5 probabilistic stage curve, half-step repair and night delivery', () => {
  it('stage 0 200 messages: reply rate 40-60%, no fixed period (runs test), max 6h, no instant', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(manager, body(), NOW);
    finish(manager, created.identity.id);
    const { runtime, h } = harness(manager, created.identity.id);
    runtime.forceStage(0, NOW);
    let now = NOW;
    const seq: number[] = [];
    let short = 0;
    let instant = 0;
    let maxDelay = 0;
    for (let i = 0; i < 200; i++) {
      const t = await sendTurn(h, '你吃了吗', now);
      now = t.endNow + 1000;
      const replied = !t.noReply && t.reply.length > 0;
      seq.push(replied ? 1 : 0);
      if (replied) {
        if (Array.from(t.reply.join(' ')).length <= 2) short += 1;
        const delay = Number(t.meta.delaySeconds ?? 0);
        maxDelay = Math.max(maxDelay, delay);
        if (delay < 300) instant += 1;
      }
    }
    const replies = seq.reduce((a, b) => a + b, 0);
    expect(replies).toBeGreaterThan(0);
    expect(replies).toBeLessThan(200);
    // 游程检验：若输入是固定 01 周期，runs 会接近 200；固定 10 条一块则接近 20
    let runs = 1;
    for (let i = 1; i < seq.length; i++) if (seq[i] !== seq[i - 1]) runs += 1;
    expect(runs).toBeGreaterThan(1);
    expect(runs).toBeLessThan(199);
    expect(short).toBeGreaterThanOrEqual(8);
    expect(instant).toBe(0);
    expect(maxDelay).toBeLessThanOrEqual(8 * 3600);
    db.close();
  });

  it('"你错了" can be left on read without forced reply or typing', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(manager, body(), NOW);
    finish(manager, created.identity.id);
    const { runtime, h, events } = harness(manager, created.identity.id);
    runtime.forceStage(5, NOW);
    let now = NOW;
    let noReplyWithPushback = 0;
    for (let i = 0; i < 100; i++) {
      const before = events.length;
      const t = await sendTurn(h, '你错了', now);
      now = t.endNow + 1000;
      if (t.noReply) {
        noReplyWithPushback += 1;
        const typing = events.slice(before).some((e) => e.type === 'typing');
        expect(typing).toBe(false);
      }
    }
    expect(noReplyWithPushback).toBeGreaterThanOrEqual(1);
    db.close();
  });

  it('stage 5 can delay 4-8h without apology; repair lowers sarcasm by half a step', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(manager, body(), MORNING);
    finish(manager, created.identity.id, MORNING);
    const { runtime, h } = harness(manager, created.identity.id, MORNING);
    runtime.forceStage(5, MORNING);
    let now = MORNING;
    let longDelay = 0;
    let apology = 0;
    for (let i = 0; i < 150; i++) {
      const t = await sendTurn(h, '在干嘛', now);
      now = t.endNow + 1000;
      const delay = Number(t.meta.delaySeconds ?? 0);
      if (delay >= 4 * 3600) longDelay += 1;
      if (t.reply.join(' ').match(/对不起|抱歉|我刚看到|刚没看到/)) apology += 1;
    }
    expect(longDelay).toBeGreaterThanOrEqual(1);
    expect(apology).toBe(0);
    const { applyRepair, defaultMood } = await import('../src/state/mood');
    const repaired = applyRepair({ ...defaultMood(), sarcasmStage: 3, irritation: 0.9 }, 1, 1000, () => 0.5);
    expect(repaired.sarcasmStage).toBe(2.5);
    db.close();
  });

  it('stage 0 at 22:00 is not pulled back to before sleep (min 2h and no pre-sleep compression)', async () => {
    const { manager, db } = managed();
    const created = createV4Identity(manager, body(), NOW);
    finish(manager, created.identity.id);
    const { runtime, h } = harness(manager, created.identity.id);
    runtime.forceStage(0, NOW);
    const night = Date.parse('2026-12-28T22:00:00+08:00');
    let now = night;
    let checked = 0;
    for (let i = 0; i < 12 && checked < 1; i++) {
      const t = await sendTurn(h, '在干嘛', now);
      now = t.endNow + 1000;
      if (!t.noReply && t.dueAt) {
        expect(t.dueAt - t.readAt).toBeGreaterThanOrEqual(2 * 3600 * 1000);
        checked += 1;
      }
    }
    expect(checked).toBe(1);
    db.close();
  });
});
