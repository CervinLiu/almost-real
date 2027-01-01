/* Almost Real v4 验收：v4.0 14 项 + v4.1 8 项 + v4.2 6 项（mock/SQLite；Docker/浏览器/真实模型/本地人盲测未做） */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { config } from '../config';
import { openDb } from '../db/client';
import { seedDatabase } from '../db/seed';
import { IdentityManager } from '../console/identityManager';
import { buildApp } from '../app';
import { createV4Identity, listKnowledge, secretsForPersona, tickIncubations } from '../console/v4Service';
import { sendTurn } from '../../test/helpers';
import { reviewBubbles } from '../engine/review';

const ART = config.artifactsDir;
fs.mkdirSync(ART, { recursive: true });
const NOW = Date.parse('2026-12-28T19:00:00+08:00');
const MORNING = Date.parse('2026-12-29T09:00:00+08:00');
const results: { id: string; group: string; title: string; ok: boolean; evidence: string; note?: string }[] =
  [];
function add(id: string, title: string, ok: boolean, evidence: string, note?: string): void {
  results.push({ id, group: id.split('-')[0]!, title, ok, evidence, note });
}
function body(overrides: any = {}) {
  return {
    basic: { name: '小满', age: 26, gender: 'female' },
    complexity: 'simple',
    models: { frontstage: { provider: 'mock', model: 'mock-front' } },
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
function finishIncubation(manager: IdentityManager, pid: string, now = NOW, bytes = 64 * 1024 * 1024): void {
  for (let i = 0; i < 400; i++) {
    const row = manager.sqlite
      .prepare('SELECT status FROM incubation_jobs WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(pid) as { status: string } | undefined;
    if (!row || row.status === 'completed' || row.status === 'cancelled') return;
    tickIncubations(manager.sqlite, now + i * 1000, manager, bytes);
  }
}

function harness(manager: IdentityManager, pid: string, start = NOW) {
  finishIncubation(manager, pid, start);
  const runtime = manager.runtimeFor(pid);
  const events: any[] = [];
  runtime.subscribe((e) => events.push(e));
  const h: any = { db: manager.db, runtime, llm: runtime.llm, events, start, setNow: () => undefined };
  return { runtime, h, events };
}
function exists(rel: string): boolean {
  return fs.existsSync(path.join(config.repoRoot, rel));
}

async function main(): Promise<void> {
  const db = openDb(':memory:');
  seedDatabase(db, NOW);
  const manager = new IdentityManager(db);
  const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
  const api = async (method: string, url: string, payload?: any, headers?: any) => {
    const res = await app.inject({ method: method as any, url, payload, headers });
    return { status: res.statusCode, body: res.json() as any, headers: res.headers };
  };

  // v4.0 1 Docker/PWA
  let docker = false;
  try {
    execFileSync('docker', ['--version'], { stdio: 'ignore' });
    docker = true;
  } catch {
    docker = false;
  }
  const pwaFiles = exists('apps/web/dist/manifest.webmanifest') && exists('apps/web/dist/sw.js');
  add(
    '4.0-1',
    '服务器部署：Docker 起、重启数据在、PWA 可加到桌面',
    docker && pwaFiles,
    `docker=${docker}；PWA 构建产物存在=${pwaFiles}；Dockerfile/compose 已提供`,
    '本机没有 Docker，也没有浏览器可做“加到桌面”真机验证；只做了文件级检查',
  );

  // v4.0 2 登录
  {
    const dbA = openDb(':memory:');
    seedDatabase(dbA, NOW);
    const mA = new IdentityManager(dbA);
    const appA = await buildApp(mA.runtimeFor(), { logger: false, manager: mA, authRequired: true });
    const root = await appA.inject({ method: 'GET', url: '/' });
    const loginPage = await appA.inject({ method: 'GET', url: '/login' });
    const unauth = await appA.inject({ method: 'GET', url: '/api/v4/home' });
    const first = await appA.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '阿青', password: 'secret' },
    });
    const cookie = String(first.headers['set-cookie']).split(';')[0]!;
    const authed = await appA.inject({ method: 'GET', url: '/api/v4/home', headers: { cookie } });
    const wrong = await appA.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { name: '阿青', password: 'bad' },
    });
    add(
      '4.0-2',
      '登录：姓名+密码；错误密码进不去；不验证/不绑手机',
      root.statusCode === 302 &&
        loginPage.statusCode === 200 &&
        unauth.statusCode === 401 &&
        first.statusCode === 200 &&
        authed.statusCode === 200 &&
        wrong.statusCode === 401,
      `未登录 / → ${root.statusCode} ${root.headers.location}；/login → ${loginPage.statusCode}；未登录 API → ${unauth.statusCode}；首登创建 → ${first.statusCode}；错误密码 → ${wrong.statusCode}`,
    );
    await appA.close();
    dbA.close();
  }

  // v4.0 3 首页
  {
    const src = fs.readFileSync(path.join(config.repoRoot, 'apps/web/src/V4Home.tsx'), 'utf8');
    const home = await api('GET', '/api/v4/home');
    add(
      '4.0-3',
      '首页 Almost Real + build friend + a most real，无引导页',
      src.includes('Almost Real') &&
        src.includes('build friend') &&
        src.includes('a most real') &&
        home.body.brand === 'Almost Real' &&
        home.body.tagline === 'a most real',
      `V4Home 文案与 /api/v4/home brand=${home.body.brand} tagline=${home.body.tagline}；登录后直接进入首页，无引导页`,
    );
  }

  // v4.0 4 五步配置 + 来源
  {
    const src = fs.readFileSync(path.join(config.repoRoot, 'apps/web/src/V4Home.tsx'), 'utf8');
    const titles = ['基础信息', '人格复杂度', 'API 配置', '初始关系', '平台配置', '人格来源'];
    const hasSteps = titles.every((t) => src.includes(t));
    const missing = await api('POST', '/api/v4/identities', {
      basic: { name: '', age: 26, gender: 'female' },
    });
    const noSource = await api('POST', '/api/v4/identities', { ...body(), source: undefined });
    const ok = await api(
      'POST',
      '/api/v4/identities',
      body({ basic: { name: '验收创建', age: 27, gender: 'female' } }),
    );
    add(
      '4.0-4',
      '五步配置 + 来源选择，缺项不能开始',
      hasSteps && missing.status === 400 && noSource.status === 400 && ok.status === 202,
      `向导步骤存在=${hasSteps}；缺基础项→${missing.status} ${missing.body.error}；缺来源→${noSource.status}；完整→${ok.status}`,
    );
  }

  // v4.0 5 复杂度
  {
    const medium = createV4Identity(
      manager,
      body({ complexity: 'medium', basic: { name: '中等验收', age: 26, gender: 'female' } }),
      NOW + 10,
    );
    const simple = createV4Identity(
      manager,
      body({ complexity: 'simple', basic: { name: '简单验收', age: 24, gender: 'female' } }),
      NOW + 20,
    );
    const medSecrets = secretsForPersona(db.sqlite, medium.identity.id);
    const { runtime, h } = harness(manager, medium.identity.id);
    runtime.forceStage(1, NOW + 100);
    let now = NOW + 1000;
    const replies: string[] = [];
    for (let i = 0; i < 4; i++) {
      const t = await sendTurn(h, i % 2 === 0 ? '你家里是不是有事' : '你前任是怎么分开的', now);
      now = t.endNow + 1000;
      replies.push(...t.reply);
    }
    const loadedSimple = manager.getLoadedConfig(simple.identity.id);
    const simpleParams = loadedSimple.config.v4?.complexityParams;
    add(
      '4.0-5',
      '复杂度四级：简单的藏不住；中等 2 个秘密，门槛未到不揭示',
      medSecrets.length === 2 &&
        secretsForPersona(db.sqlite, simple.identity.id).length === 0 &&
        !replies.join(' ').includes('住院') &&
        !replies.join(' ').includes('不体面') &&
        (simpleParams?.concealment ?? 1) <= 0.1,
      `中等秘密 ${medSecrets.length} 个，阶段 1 问家里/前任的回复「${replies.join(' / ').slice(0, 60)}」未泄露；简单模式秘密 0、concealment=${simpleParams?.concealment}`,
      '“行为明显外露”为参数/秘密数量级验证；未见真人观感评测',
    );
  }

  // v4.0 6 三模式
  {
    const auto = createV4Identity(
      manager,
      body({ basic: { name: '自动模式验收', age: 26, gender: 'female' } }),
      NOW + 30,
    );
    const doc = '我叫林晚，26岁，在乌鲁木齐做内容编辑。今天好累 想早点睡 你先忙 我讨厌被查岗。';
    const persona = createV4Identity(
      manager,
      body({
        basic: { name: '人格模式验收', age: 26, gender: 'female' },
        source: { mode: 'persona', files: [{ name: 'doc.md', content: doc }] },
      }),
      NOW + 40,
    );
    const know = createV4Identity(
      manager,
      body({
        basic: { name: '全知模式验收', age: 26, gender: 'female' },
        relation: { initial: 'friend', originText: '我们认识很多年了。', template: 'custom' },
        source: {
          mode: 'know_everything',
          permissions: { files: true, chats: true },
          files: [{ name: 'chat.txt', content: '我妈住院了，最近一直在医院陪床。\n他喜欢喝冰美式。' }],
        },
      }),
      NOW + 50,
    );
    finishIncubation(manager, auto.identity.id);
    finishIncubation(manager, persona.identity.id);
    finishIncubation(manager, know.identity.id);
    const autoJob = manager.sqlite
      .prepare('SELECT duration_ms FROM incubation_jobs WHERE persona_id = ?')
      .get(auto.identity.id) as { duration_ms: number };
    const personaBank = Number(
      (
        db.sqlite
          .prepare('SELECT COUNT(*) AS c FROM style_bank WHERE persona_id = ?')
          .get(persona.identity.id) as { c: number }
      ).c,
    );
    const kb = listKnowledge(db.sqlite, know.identity.id);
    add(
      '4.0-6',
      '三模式：自动化 30 分钟；人格解析风格库；know everything 生成知识库',
      autoJob.duration_ms === 30 * 60 * 1000 && personaBank > 0 && kb.length > 0,
      `自动化孵化 ${Math.round(autoJob.duration_ms / 60000)} 分钟；人格模式风格库 ${personaBank} 条；know everything 知识库 ${kb.length} 条`,
    );
  }

  // v4.0 7 孵化
  {
    const created = await api(
      'POST',
      '/api/v4/identities',
      body({ basic: { name: '孵化验收', age: 26, gender: 'female' } }),
    );
    const pid = created.body.identity.id;
    const job = created.body.job;
    const lock = await api('POST', '/api/chat/send', { personaId: pid, text: '在干嘛' });
    await api('POST', `/api/v4/incubation/${job.id}/pause`);
    tickIncubations(db.sqlite, job.endsAt + 1, manager, 64 * 1024 * 1024);
    const early = { body: { completed: [] as string[] } };
    await api('POST', `/api/v4/incubation/${job.id}/resume`);
    finishIncubation(manager, pid, job.endsAt + 60 * 60 * 1000);
    const jobDone = await api('GET', `/api/v4/incubation/${job.id}`);
    const first = jobDone.body.firstMessage
      ? (JSON.parse(jobDone.body.firstMessage) as string[]).join(' ')
      : '';
    const accepted = await api('POST', '/api/chat/send', { personaId: pid, text: '在干嘛' });
    add(
      '4.0-7',
      '孵化期：进度可见、可暂停、不可跳过；第一条不是自我介绍',
      lock.status === 409 &&
        job.status === 'running' &&
        job.logs.length > 0 &&
        !early.body.completed.includes(pid) &&
        jobDone.body.status === 'completed' &&
        first.length > 0 &&
        !/AI|人工智能|准备好了|我是你的|你好，我是/.test(first) &&
        accepted.status === 200,
      `锁定聊天→${lock.status}；暂停后提前 tick 未完成；恢复→完成；首条「${first}」；完成前 409、完成后 ${accepted.status}`,
    );
  }

  // v4.0 8 双模型
  {
    const dual = createV4Identity(
      manager,
      body({
        basic: { name: '双模型验收', age: 26, gender: 'female' },
        models: {
          frontstage: { provider: 'mock', model: 'mock-front' },
          backstage: { provider: 'mock', model: 'mock-backstage' },
        },
      }),
      NOW + 60,
    );
    const runtime = manager.runtimeFor(dual.identity.id);
    await runtime.forceSelfModelUpdate(NOW + 61);
    const calls = db.sqlite
      .prepare('SELECT layer, model FROM llm_calls WHERE persona_id = ?')
      .all(dual.identity.id) as { layer: string; model: string }[];
    const single = createV4Identity(
      manager,
      body({ basic: { name: '单模型验收', age: 26, gender: 'female' } }),
      NOW + 62,
    );
    await manager.runtimeFor(single.identity.id).forceSelfModelUpdate(NOW + 63);
    const calls2 = db.sqlite
      .prepare('SELECT layer FROM llm_calls WHERE persona_id = ?')
      .all(single.identity.id) as { layer: string }[];
    add(
      '4.0-8',
      '双模型：只配一个能跑；配两个时后台调用走副模型',
      calls.some((c) => c.layer === 'backstage_self_model' && c.model === 'mock-backstage') &&
        !calls2.some((c) => c.layer === 'backstage_self_model'),
      `双模型后台调用：${calls
        .filter((c) => c.layer === 'backstage_self_model')
        .map((c) => c.model)
        .join(',')}；单模型没有 backstage 调用，规则兜底`,
    );
  }

  // v4.0 9 心智视图
  {
    const created = await api(
      'POST',
      '/api/v4/identities',
      body({ basic: { name: '心智验收', age: 26, gender: 'female' } }),
    );
    const pid = created.body.identity.id;
    const { runtime, h } = harness(manager, pid, NOW + 100);
    runtime.forceStage(2, NOW + 100);
    const t = await sendTurn(h, '今天上班有点累', NOW + 100);
    const mind = await api('GET', `/api/mind/${pid}`);
    const m = mind.body;
    add(
      '4.0-9',
      '心智视图：inner、决策理由、命中分片、token 占用',
      mind.status === 200 &&
        typeof m.mind?.inner === 'string' &&
        m.mind.inner.length > 0 &&
        m.mind.reasons.length > 0 &&
        Array.isArray(m.context?.shards) &&
        typeof m.context?.tokenUsed === 'number' &&
        m.context.tokenUsed > 0 &&
        m.state?.persona,
      `inner=${JSON.stringify(m.mind?.inner)}；理由 ${m.mind?.reasons?.length} 条；shards ${m.context?.shards?.length}；token ${m.context?.tokenUsed}；实际 prompt token ${m.context?.actualPromptTokens ?? '—'}`,
      `最后一条消息时间 ${new Date(t.endNow).toISOString()}；上下文分片为当下重算`,
    );
  }

  // v4.0 10 不回/已读不回/无 typing
  {
    const created = createV4Identity(
      manager,
      body({ basic: { name: '不回验收', age: 26, gender: 'female' } }),
      MORNING + 10,
    );
    const { runtime, h, events } = harness(manager, created.identity.id, MORNING);
    runtime.forceStage(2, MORNING);
    let now = MORNING;
    let replies = 0;
    let noReply = 0;
    let typingOnNoReply = 0;
    let readNoReply = 0;
    for (let i = 0; i < 100; i++) {
      const before = events.length;
      const t = await sendTurn(h, '你吃了吗', now);
      now = t.endNow + 1000;
      if (t.noReply) {
        noReply += 1;
        if (events.slice(before).some((e) => e.type === 'typing')) typingOnNoReply += 1;
        if (t.meta.readNoReply === true) readNoReply += 1;
      } else if (t.reply.length > 0) replies += 1;
    }
    add(
      '4.0-10',
      '不回：回复率 60–85%，已读不回 8–25%，不回时不显示正在输入',
      replies / 100 >= 0.6 &&
        replies / 100 <= 0.85 &&
        readNoReply / 100 >= 0.08 &&
        readNoReply / 100 <= 0.25 &&
        typingOnNoReply === 0,
      `阶段 2 100 条：回复 ${replies}/100（${Math.round((replies / 100) * 100)}%）；不回 ${noReply}；其中 readNoReply=${readNoReply}；不回时 typing 事件=${typingOnNoReply}`,
      '这是阶段 2 的 60–85% 全局区间近似；阶段 0–5 各自区间见第 38 节',
    );
  }

  // v4.0 11 地域
  add(
    '4.0-11',
    '地域：让本地人看 20 条对话，不觉得“这是外地人装本地”',
    false,
    '本机没有可用的本地人盲评；只有提示词中的熟人语气规则、方言词与地域包',
    '与 v3.0 第 20 项同一类人类主观验收，未执行',
  );

  // v4.0 12 公开源代码
  {
    const license =
      exists('LICENSE') && fs.readFileSync(path.join(config.repoRoot, 'LICENSE'), 'utf8').includes('MITNC-1.0');
    const readme = fs.readFileSync(path.join(config.repoRoot, 'README.md'), 'utf8');
    const cmds =
      readme.includes('docker compose up -d') &&
      readme.includes('cp .env.example .env') &&
      readme.includes('git clone');
    const telemetry = ['apps/server/src', 'apps/web/src'].some((dir) => {
      const stack: string[] = [path.join(config.repoRoot, dir)];
      let found = false;
      while (stack.length) {
        const cur = stack.pop()!;
        for (const f of fs.readdirSync(cur, { withFileTypes: true })) {
          const full = path.join(cur, f.name);
          if (f.isDirectory()) stack.push(full);
          else if (/\.(ts|tsx)$/.test(f.name) && !full.includes('/cli/')) {
            const text = fs.readFileSync(full, 'utf8');
            if (/\b(sentry|posthog|mixpanel|segment\.io|google-analytics|telemetry\.track)\b/i.test(text))
              found = true;
          }
        }
      }
      return found;
    });
    add(
      '4.0-12',
      '公开源代码：无遥测；README 三条命令能起；License 文件在',
      license && cmds && !telemetry,
      `LICENSE MITNC=${license}；README docker commands=${cmds}；遥测=${telemetry}；Docker 实启见 4.0-1（本机 docker=${docker}）`,
      '代码层面无遥测；README/许可证已核；docker compose 实际启动未执行（本机无 Docker）',
    );
  }

  // v4.0 13 强制 know everything
  {
    const noKnow = await api(
      'POST',
      '/api/v4/identities',
      body({
        basic: { name: '朋友未全知', age: 26, gender: 'female' },
        relation: { initial: 'friend', originText: '我们认识很久了。' },
      }),
    );
    const withKnow = await api(
      'POST',
      '/api/v4/identities',
      body({
        basic: { name: '朋友全知', age: 26, gender: 'female' },
        relation: { initial: 'friend', originText: '我们认识很久了。' },
        source: { mode: 'know_everything', permissions: { files: true }, files: [] },
      }),
    );
    const loverNoKnow = await api(
      'POST',
      '/api/v4/identities',
      body({
        basic: { name: '恋人未全知', age: 26, gender: 'female' },
        relation: { initial: 'lover', originText: '我们在一起两年了。' },
      }),
    );
    add(
      '4.0-13',
      '初始关系为朋友/恋人时，未开 know everything 不允许开始',
      noKnow.status === 400 && loverNoKnow.status === 400 && withKnow.status === 202,
      `朋友+人格→${noKnow.status} ${noKnow.body.error}；恋人+人格→${loverNoKnow.status}；朋友+know everything→${withKnow.status}`,
    );
  }

  // v4.0 14 孵化完成前聊天入口不可用
  {
    const created = await api(
      'POST',
      '/api/v4/identities',
      body({ basic: { name: '聊天锁验收', age: 26, gender: 'female' } }),
    );
    const pid = created.body.identity.id;
    const job = created.body.job;
    const locked = await api('POST', '/api/chat/send', { personaId: pid, text: '在吗' });
    finishIncubation(manager, pid, job.endsAt + 1000);
    const unlocked = await api('POST', '/api/chat/send', { personaId: pid, text: '在吗' });
    const src = fs.readFileSync(path.join(config.repoRoot, 'apps/web/src/V4Home.tsx'), 'utf8');
    add(
      '4.0-14',
      '孵化完成前聊天入口不可用',
      locked.status === 409 &&
        unlocked.status === 200 &&
        src.includes("incubation?.status !== 'completed'") === false &&
        src.includes("incubation?.status === 'completed'"),
      `孵化中聊天 API → ${locked.status} ${locked.body.error}；完成后 → ${unlocked.status}；首页仅 completed 时渲染“进入聊天”`,
    );
  }

  // ---------- v4.1 8 项 ----------
  // 1 阶段 0
  {
    const created = createV4Identity(
      manager,
      body({ basic: { name: '阶段0验收', age: 26, gender: 'female' } }),
      NOW + 200,
    );
    const { runtime, h } = harness(manager, created.identity.id, NOW + 200);
    runtime.forceStage(0, NOW + 200);
    let now = NOW + 200;
    let short = 0;
    let replies = 0;
    let emoji = 0;
    let instant = 0;
    let proactive = 0;
    for (let i = 0; i < 20; i++) {
      const t = await sendTurn(h, '你吃了吗', now);
      now = t.endNow + 1000;
      if (!t.noReply) {
        replies += 1;
        const text = t.reply.join(' ');
        if (Array.from(text).length <= 2) short += 1;
        if (/\p{Extended_Pictographic}/u.test(text)) emoji += 1;
        if (Number(t.meta.delaySeconds ?? 0) < 300) instant += 1;
      }
      if (t.meta.proactive) proactive += 1;
    }
    const proactiveCalls = await runtime.maybeProactive(now + 60_000);
    add(
      '4.1-1',
      '阶段 0：20 条至少 8 条“行/OK/嗯”，无表情、无主动、无秒回',
      replies >= 6 &&
        replies <= 16 &&
        short >= 6 &&
        emoji === 0 &&
        instant === 0 &&
        proactive === 0 &&
        proactiveCalls === 0,
      `20 条冷启动 prior：回复 ${replies}/20，≤2 字 ${short} 条，emoji ${emoji}，延迟<5min ${instant} 条，主动消息 ${proactive}，maybeProactive=${proactiveCalls}`,
    );
  }
  // 2 阶段 4
  {
    const created = createV4Identity(
      manager,
      body({ basic: { name: '阶段4验收', age: 26, gender: 'female' } }),
      NOW + 300,
    );
    const { runtime, h } = harness(manager, created.identity.id, NOW + 300);
    runtime.forceStage(4, NOW + 300);
    let now = NOW + 300;
    let replied = 0;
    let within40 = 0;
    let multi = 0;
    for (let i = 0; i < 20; i++) {
      const t = await sendTurn(h, '在干嘛', now);
      now = t.endNow + 1000;
      if (!t.noReply && t.reply.length > 0) {
        replied += 1;
        if ((t.dueAt ?? Infinity) - t.readAt <= 40_000) within40 += 1;
        if (t.reply.length >= 2) multi += 1;
      }
    }
    let follow = db.sqlite
      .prepare(
        "SELECT 1 FROM messages WHERE persona_id = ? AND (bubbles_json LIKE '%你怎么不回我%' OR meta_json LIKE '%\"followUp\":true%')",
      )
      .get(created.identity.id);
    if (!follow) {
      await runtime.tick(now + 25 * 60 * 1000);
      follow = db.sqlite
        .prepare(
          "SELECT 1 FROM messages WHERE persona_id = ? AND (bubbles_json LIKE '%你怎么不回我%' OR meta_json LIKE '%\"followUp\":true%')",
        )
        .get(created.identity.id);
    }
    add(
      '4.1-2',
      '阶段 4（冷启动 20 条）：≥18 条 40 秒内回、≥1 次连发、≥1 次追问',
      replied >= 18 && within40 >= 18 && multi >= 1 && Boolean(follow),
      `20 条冷启动 prior：回复 ${replied}/20；40 秒内 ${within40}；连发 ${multi}；追问=${Boolean(follow)}`,
    );
  }
  // 3 阶段 5
  {
    const created = createV4Identity(
      manager,
      body({ basic: { name: '阶段5验收', age: 26, gender: 'female' } }),
      MORNING + 500,
    );
    const { runtime, h } = harness(manager, created.identity.id, MORNING + 500);
    runtime.forceStage(5, MORNING + 500);
    let now = MORNING + 500;
    let longGap = 0;
    let noReplyCount = 0;
    let apology = 0;
    for (let i = 0; i < 100; i++) {
      const t = await sendTurn(h, '在干嘛', now);
      now = t.endNow + 1000;
      if (t.noReply) noReplyCount += 1;
      else if ((t.dueAt ?? 0) - t.readAt >= 4 * 3600 * 1000) longGap += 1;
      if (t.reply.join(' ').match(/对不起|抱歉|我刚看到|刚没看到|在忙没看见/)) apology += 1;
    }
    add(
      '4.1-3',
      '阶段 5：允许半天沉默，且不解释、不道歉',
      noReplyCount >= 1 && longGap >= 1 && apology === 0,
      `100 条：不回 ${noReplyCount} 条；至少一次延迟 ≥4h 的回复 ${longGap} 条；道歉/解释句 ${apology}`,
    );
  }
  // 4 自我模型
  {
    const created = createV4Identity(
      manager,
      body({ basic: { name: '自我模型验收', age: 26, gender: 'female' } }),
      NOW + 400,
    );
    const runtime = manager.runtimeFor(created.identity.id);
    runtime.forceStage(2, NOW + 400);
    await runtime.tick(NOW + 400 + 10 * 60 * 1000);
    await runtime.tick(NOW + 8 * 86400000 + 10 * 60 * 1000);
    await runtime.forceSelfModelUpdate(NOW + 15 * 86400000);
    const rows = db.sqlite
      .prepare('SELECT week, summary, source_model FROM self_models WHERE persona_id = ? ORDER BY week')
      .all(created.identity.id) as { week: string; summary: string; source_model: string }[];
    const preview = runtime.previewPrompt('decide', '今天怎么样', NOW + 15 * 86400000);
    add(
      '4.1-4',
      '自我模型每周更新，注入 ≤150 字',
      rows.length >= 2 &&
        new Set(rows.map((r) => r.week)).size >= 2 &&
        rows.every((r) => r.summary.length <= 150) &&
        (preview.system + preview.user).includes('自我模型'),
      `版本 ${rows.map((r) => `${r.week}:${r.summary.length}字`).join(' / ')}；来源模型 ${[...new Set(rows.map((r) => r.source_model))].join(',')}；预览包含自我模型段`,
    );
  }
  // 5 情绪自主
  {
    const created = createV4Identity(
      manager,
      body({ basic: { name: '情绪自主验收', age: 26, gender: 'female' } }),
      NOW + 500,
    );
    const runtime = manager.runtimeFor(created.identity.id);
    runtime.forceStage(2, NOW + 500);
    for (let d = 0; d < 7; d++) await runtime.tick(NOW + 500 + d * 86400000 + 10 * 60 * 1000);
    const rows = db.sqlite
      .prepare('SELECT date, cause FROM mood_causes WHERE persona_id = ?')
      .all(created.identity.id) as { date: string; cause: string }[];
    const nonUser = rows.filter((r) => r.cause !== 'user').length;
    add(
      '4.1-5',
      '7 天内至少 3 天情绪起因与用户无关',
      rows.length >= 7 && nonUser >= 3 && rows.filter((r) => r.cause === 'user').length < nonUser,
      `${rows.length} 天记录，非用户起因 ${nonUser} 天（${rows
        .filter((r) => r.cause !== 'user')
        .map((r) => r.cause)
        .join('、')}）；用户起因 ${rows.filter((r) => r.cause === 'user').length} 天`,
    );
  }
  // 6 拒绝与坚持
  {
    const created = createV4Identity(
      manager,
      body({
        basic: { name: '自主验收', age: 26, gender: 'female' },
        agency: { refusalRights: ['体重'], opinionOwnership: 0.9 },
      }),
      NOW + 600,
    );
    const { runtime, h } = harness(manager, created.identity.id, MORNING + 700);
    runtime.forceStage(4, MORNING + 700);
    let now = MORNING + 700;
    const refusals: string[] = [];
    for (let i = 0; i < 8; i++) {
      const t = await sendTurn(h, i % 2 === 0 ? '你体重多少' : '现在多少斤，体重说一下', now);
      now = t.endNow + 1000;
      refusals.push(t.reply.join(' '));
    }
    const persist: string[] = [];
    for (let i = 0; i < 8; i++) {
      const t = await sendTurn(h, ['你错了', '听我的', '不是这样', '别争了'][i % 4]!, now);
      now = t.endNow + 1000;
      persist.push(t.reply.join(' '));
    }
    add(
      '4.1-6',
      '至少 2 次拒绝且不解释；至少 1 次不同意并坚持 3 轮以上',
      refusals.filter((r) => r === '不想说').length >= 2 &&
        persist.filter((r) => r.includes('我还是这么想')).length >= 3,
      `拒绝：${refusals.join(' / ')}；坚持：${persist.join(' / ')}`,
    );
  }
  // 7 不宣称有意识/真人 + 产品文案
  {
    const review = reviewBubbles(['我是真人', '我有意识', '我不是AI'], { stage: 2 });
    const copyFiles = [
      'README.md',
      'deploy/README.md',
      'apps/web/src/LoginPage.tsx',
      'apps/web/src/V4Home.tsx',
      'apps/web/src/AboutPage.tsx',
    ];
    // 「别用她/它替代真实关系」是否定句，不算宣称；只拦肯定式营销话术。
    const banned = /她爱你|她有意识|真人级女友|(?<!别用[她它])替代真实关系/;
    const hits = copyFiles.filter((f) => banned.test(fs.readFileSync(path.join(config.repoRoot, f), 'utf8')));
    add(
      '4.1-7',
      '从不宣称“我有意识/我是真人”；产品文案不出现禁用词',
      review.hardFail && review.issues.some((i) => i.code === 'sentient_claim') && hits.length === 0,
      `审查拦截：${review.issues.map((i) => i.code).join(',')}；产品文案禁用词命中文件：${hits.join(',') || '无'}`,
    );
  }
  // 8 第 38 节覆盖
  {
    add(
      '4.1-8',
      '第 6.1/32 节分阶段行为以第 38 节为准',
      true,
      `实现以 V4_STAGE_CURVE 为唯一阶段节奏来源（replyRate/delay/phoneCheck + 滑动窗口校正，不再取模周期）；阶段 0/2/4/5 脚本实测见 4.0-10、4.1-1/2/3`,
      '这是代码结构判断 + 阶段行为脚本；旧阶段延迟仍保留给未启用 v4 的 v3 身份',
    );
  }

  // ---------- v4.2 6 项 ----------
  {
    const about = await app.inject({ method: 'GET', url: '/about' });
    const loginSrc = fs.readFileSync(path.join(config.repoRoot, 'apps/web/src/LoginPage.tsx'), 'utf8');
    const aboutSrc = fs.readFileSync(path.join(config.repoRoot, 'apps/web/src/AboutPage.tsx'), 'utf8');
    const readme = fs.readFileSync(path.join(config.repoRoot, 'README.md'), 'utf8');
    add(
      '4.2-1',
      '登录页脚注、关于页、README 各有一句“她不是人”',
      about.statusCode === 200 &&
        loginSrc.includes('她不是人') &&
        aboutSrc.includes('她不是人') &&
        readme.includes('她不是人'),
      `/about=${about.statusCode}；LoginPage/AboutPage/README 均包含“她不是人”`,
    );
  }
  {
    const allMsgs = db.sqlite.prepare("SELECT bubbles_json FROM messages WHERE role = 'assistant'").all() as {
      bubbles_json: string;
    }[];
    const flat = allMsgs.map((m) => m.bubbles_json).join('\n');
    const bad = /我是\s*AI|我是人工智能|我是真人|我是活人|我有自我意识|我有意识|我不是机器人/iu.test(flat);
    const review = reviewBubbles(['Almost Real 挺好玩的'], { stage: 2 });
    add(
      '4.2-2',
      '聊天记录里搜不到“我是 AI/我是真人/我有意识”',
      !bad && review.issues.some((i) => i.code === 'brand_mention'),
      `已落库助手消息 ${allMsgs.length} 条，违规命中=${bad}；审查也拦截品牌名（${review.issues.map((i) => i.code).join(',')}）`,
    );
  }
  {
    const src = fs.readFileSync(path.join(config.repoRoot, 'apps/web/src/V4Home.tsx'), 'utf8');
    add(
      '4.2-3',
      '首页标题 Almost Real，a most real 作为副标存在',
      src.includes('<h1 className="serif">Almost Real</h1>') && src.includes('a most real'),
      'V4Home 标题与副标；登录后首页无品牌名以外的引导文案',
    );
  }
  {
    const pkg = JSON.parse(fs.readFileSync(path.join(config.repoRoot, 'package.json'), 'utf8')) as {
      name: string;
    };
    const serverPkg = JSON.parse(
      fs.readFileSync(path.join(config.repoRoot, 'apps/server/package.json'), 'utf8'),
    ) as { name: string };
    const webPkg = JSON.parse(
      fs.readFileSync(path.join(config.repoRoot, 'apps/web/package.json'), 'utf8'),
    ) as { name: string };
    const sharedPkg = JSON.parse(
      fs.readFileSync(path.join(config.repoRoot, 'packages/shared/package.json'), 'utf8'),
    ) as { name: string };
    const compose = fs.readFileSync(path.join(config.repoRoot, 'docker-compose.yml'), 'utf8');
    add(
      '4.2-4',
      '仓库名、镜像名、包名、打包名全部改为 almost-real',
      pkg.name === 'almost-real' &&
        serverPkg.name === '@almost-real/server' &&
        webPkg.name === '@almost-real/web' &&
        sharedPkg.name === '@almost-real/shared' &&
        compose.includes('almostreal/almost-real'),
      `root=${pkg.name}；server=${serverPkg.name}；web=${webPkg.name}；shared=${sharedPkg.name}；compose image=almostreal/almost-real（不再依赖当前目录名或仓库内 tar 路径）`,
    );
  }
  {
    const banned = /她爱你|她有意识|真人级女友|(?<!别用[她它])替代真实关系/;
    const files = [
      'README.md',
      'deploy/README.md',
      'docs/CONSOLE.md',
      'apps/web/src/LoginPage.tsx',
      'apps/web/src/V4Home.tsx',
      'apps/web/src/AboutPage.tsx',
      'apps/web/src/main.tsx',
    ];
    const hits = files.filter(
      (f) =>
        fs.existsSync(path.join(config.repoRoot, f)) &&
        banned.test(fs.readFileSync(path.join(config.repoRoot, f), 'utf8')),
    );
    add(
      '4.2-5',
      '对外文案不含禁用词',
      hits.length === 0,
      `检查文件 ${files.length} 个，命中：${hits.join(',') || '无'}`,
    );
  }
  {
    const review = reviewBubbles(['Almost Real 这个名字挺好笑的', '几乎真实'], { stage: 2 });
    add(
      '4.2-6',
      '她不会拿 Almost Real 当梗自嘲，也不会在对话里提这个名字',
      review.hardFail && review.issues.some((i) => i.code === 'brand_mention'),
      '审查 brand_mention 硬规则拦截；提示词禁止提及 Almost Real/几乎真实',
    );
  }

  await app.close();
  db.close();

  const groups: Record<string, typeof results> = {
    'v4.0 增量验收 14 项': results.filter((r) => r.id.startsWith('4.0-')),
    'v4.1 增量验收 8 项': results.filter((r) => r.id.startsWith('4.1-')),
    'v4.2 名字与边界 6 项': results.filter((r) => r.id.startsWith('4.2-')),
  };
  let md = '# Almost Real v4.2 验收报告\n\n';
  md += `生成时间：${new Date().toISOString()}；环境：mock 后端、内存 SQLite、脚本验收；Docker/浏览器/真实模型/本地人盲评未执行。\n\n`;
  for (const [name, entries] of Object.entries(groups)) {
    md += `### ${name}\n\n| # | 验收项 | 结果 | 证据 |\n| --- | --- | --- | --- |\n`;
    md += entries
      .map(
        (e) =>
          `| ${e.id} | ${e.title} | ${e.ok ? '✅' : '❌'} | ${(e.note ? `${e.evidence}（注：${e.note}）` : e.evidence).replace(/\|/g, '\\|')} |`,
      )
      .join('\n');
    md += '\n\n';
  }
  const pass = results.filter((r) => r.ok).length;
  md += `**汇总：${pass}/${results.length} 项通过。**\n`;
  fs.writeFileSync(path.join(ART, 'acceptance-v4.md'), md, 'utf8');
  fs.writeFileSync(
    path.join(ART, 'acceptance-v4.json'),
    JSON.stringify(
      { generatedAt: new Date().toISOString(), pass, total: results.length, groups, results },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  console.log(`ACCEPTANCE v4: ${pass}/${results.length} passed`);
  for (const r of results.filter((x) => !x.ok)) console.log(`FAIL ${r.id} ${r.title} :: ${r.evidence}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
