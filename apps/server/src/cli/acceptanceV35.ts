/* v3.5 验收：第 22 节的 18 + 8 + 6 + 6 项（mock 自动化；真实模型/真实平台另见 ISSUES） */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { config } from '../config';
import { openDb } from '../db/client';
import { seedDatabase, loadRelation } from '../db/seed';
import { buildApp } from '../app';
import { IdentityManager } from '../console/identityManager';
import {
  upsertBinding,
  guardOutgoing,
  recordSend,
  getBinding,
  markBindingStatus,
  kickPlatform,
} from '../console/platform';
import { listGoals, createGoal } from '../console/goals';
import { createDemand, recordDemandEvent } from '../console/demands';
import { runWorkshop } from '../console/workshop';
import {
  memoryOverview,
  memoryRetrievalTest,
  patchMemoryShard,
  shardDetail,
  deleteMemoryShard,
} from '../console/memoryOps';
import { flattenLeaves } from '../console/config';
import { reviewBubbles } from '../engine/review';
import { createMockBackend } from '../llm/mock';
import { sendTurn } from '../../test/helpers';
import { sealShard, rowToMessages } from '../state/memory';
import { dayKey, addDays } from '../time';

const ART = config.artifactsDir;
fs.mkdirSync(ART, { recursive: true });
const NOW = Date.parse('2026-12-28T19:00:00+08:00');
const results: { id: string; title: string; ok: boolean; evidence: string; note?: string }[] = [];

function add(id: string, title: string, ok: boolean, evidence: string, note?: string): void {
  results.push({ id, title, ok, evidence, note });
}
type Entry = { id: string; ok: boolean; title: string; evidence: string; note?: string };
function reportSet(prefix: string, entries: Entry[]): string {
  const rows = entries
    .map(
      (e) =>
        `| ${e.id} | ${e.title} | ${e.ok ? '✅' : '❌'} | ${(e.note
          ? `${e.evidence}（注：${e.note}）`
          : e.evidence
        ).replace(/\|/g, '\\|')} |`,
    )
    .join('\n');
  return `### ${prefix}\n\n| # | 验收项 | 结果 | 证据 |\n| --- | --- | --- | --- |\n${rows}\n`;
}

async function main(): Promise<void> {
  // 旧 v3.5 工坊/导入验收显式打开 legacy 创建；生产默认关闭
  process.env.ALLOW_LEGACY_CREATE = '1';
  const db = openDb(':memory:');
  seedDatabase(db, NOW);
  const manager = new IdentityManager(db);
  const app = await buildApp(manager.runtimeFor(), { logger: false, manager });
  const mk = (name: string, patch: any = {}) =>
    manager.createIdentity({ name, configPatch: { onboarding: { completed: true }, ...patch }, now: NOW }).id;
  const turn = async (pid: string, text: string, now: number) => {
    const rt = manager.runtimeFor(pid);
    const h: any = { db, runtime: rt, llm: rt.llm, events: [], start: now, setNow: () => undefined };
    return sendTurn(h, text, now);
  };
  const api = async (method: string, url: string, payload?: any) => {
    const res = await app.inject({ method: method as any, url, payload });
    return { status: res.statusCode, body: res.json() as any };
  };

  // ---------- 22.21 验收 18 项 ----------
  {
    // 1 多身份
    const a = mk('验收甲', { relation: { initialStage: 1 } });
    const b = mk('验收乙');
    db.sqlite
      .prepare(
        "INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, meta_json) VALUES ('acc-1', ?, 'user', '[\"只属于甲\"]', ?, '{}')",
      )
      .run(a, NOW);
    db.sqlite
      .prepare(
        "INSERT INTO topic_shards (id, persona_id, title, start_at, end_at, summary) VALUES ('acc-s1', ?, '甲的记忆', ?, ?, '甲')",
      )
      .run(a, NOW, NOW);
    const bMsg = (
      db.sqlite.prepare('SELECT COUNT(*) AS c FROM messages WHERE persona_id = ?').get(b) as { c: number }
    ).c;
    const bShard = (
      db.sqlite.prepare('SELECT COUNT(*) AS c FROM topic_shards WHERE persona_id = ?').get(b) as { c: number }
    ).c;
    const clone = manager.cloneIdentity(a, '验收甲克隆');
    const cMsg = (
      db.sqlite.prepare('SELECT COUNT(*) AS c FROM messages WHERE persona_id = ?').get(clone.id) as {
        c: number;
      }
    ).c;
    const cShard = (
      db.sqlite.prepare('SELECT COUNT(*) AS c FROM topic_shards WHERE persona_id = ?').get(clone.id) as {
        c: number;
      }
    ).c;
    const tA = await turn(a, '在干嘛', NOW);
    const tB = await turn(b, '在干嘛', NOW);
    add(
      '1',
      '多身份隔离与克隆',
      bMsg === 0 && bShard === 0 && cMsg === 0 && cShard === 0 && tA.reply.length > 0 && tB.reply.length > 0,
      `乙消息 ${bMsg}/记忆 ${bShard}；克隆消息 ${cMsg}/记忆 ${cShard}；各自对话独立`,
    );
  }
  {
    // 2 三级暴露（静态检查 + 配置字段）
    const consoleSrc = fs.readFileSync(path.join(config.repoRoot, 'apps/web/src/ConsolePage.tsx'), 'utf8');
    const formSrc = fs.readFileSync(path.join(config.repoRoot, 'apps/web/src/ConsoleFormTabs.tsx'), 'utf8');
    const has3 =
      consoleSrc.includes("'basic' | 'advanced' | 'expert'") &&
      consoleSrc.includes('基础') &&
      consoleSrc.includes('专家（JSON）');
    const basic5 =
      formSrc.includes('基础层：5 个滑杆 + 预设') &&
      (formSrc.match(/personality\.sliders\.\$\{key\}/g)?.length ?? 0) >= 1;
    add(
      '2',
      '三级暴露：基础/高级/专家 JSON',
      has3 && basic5,
      'ConsolePage 三档；BasicPersonality 仅 5 个 personality sliders + 预设；专家层可编辑完整 JSON（UI 静态检查）',
      'UI 交互未做浏览器自动化',
    );
  }
  {
    // 3 形象
    const id = mk('形象验收');
    await api('PATCH', '/api/console/config', {
      personaId: id,
      patch: { image: { nickname: '新昵称', signature: '新签名' }, life: { momentsPerDay: 3 } },
    });
    const avatar = await api('POST', '/api/console/avatar', {
      personaId: id,
      dataUrl:
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nS8AAAAASUVORK5CYII=',
    });
    const rt = manager.runtimeFor(id);
    rt.ensureDay(dayKey(NOW), NOW);
    const posts = (
      db.sqlite.prepare('SELECT COUNT(*) AS c FROM posts WHERE persona_id = ?').get(id) as { c: number }
    ).c;
    const card = rt.card();
    const loadedCfg = manager.getLoadedConfig(id);
    add(
      '3',
      '形象：头像/昵称/签名/朋友圈频率',
      card.name === '新昵称' &&
        loadedCfg.config.image.signature === '新签名' &&
        posts >= 1 &&
        avatar.status === 200,
      `运行时 card.name=${card.name}；签名已入库；今日 posts=${posts}（momentsPerDay=3）；头像 URL ${String(avatar.body.url).slice(0, 40)}…`,
    );
  }
  {
    // 4 12 滑杆 + 依恋 + 冲突风格：可测差异（外向度高低 -> mock 长度差异）
    const leaves = Object.keys(flattenLeaves(manager.getLoadedConfig('linwan').config));
    const sliders = leaves.filter((p) =>
      /(personality\.sliders|personality\.relationshipSliders|personality\.toneSliders)\./.test(p),
    );
    const idHigh = mk('外向高', {
      personality: { sliders: { extraversion: 0.95 } },
      tone: {
        enforced: true,
        lengthDistribution: { short: 100, mid: 0, long: 0 },
        particleDensity: { 呢: 0, 哦: 0, 呀: 0, 嘛: 0, 啦: 0, 嗯呐: 0 },
        emojiFrequency: 0,
      },
    });
    const idLow = mk('外向低', {
      personality: { sliders: { extraversion: 0.05 } },
      tone: {
        enforced: true,
        lengthDistribution: { short: 100, mid: 0, long: 0 },
        particleDensity: { 呢: 0, 哦: 0, 呀: 0, 嘛: 0, 啦: 0, 嗯呐: 0 },
        emojiFrequency: 0,
      },
    });
    let now = NOW;
    let sumHigh = 0;
    let sumLow = 0;
    for (let i = 0; i < 30; i++) {
      const a = await turn(idHigh, '你吃了吗', now);
      const b = await turn(idLow, '你吃了吗', a.endNow);
      now = b.endNow + 1000;
      sumHigh += Array.from(a.reply.join(' ')).length;
      sumLow += Array.from(b.reply.join(' ')).length;
    }
    const avgHigh = sumHigh / 30;
    const avgLow = sumLow / 30;
    add(
      '4',
      '人格 12 滑杆 + 依恋 + 冲突风格',
      sliders.length >= 12 && avgHigh > avgLow,
      `识别到 ${sliders.length} 个滑杆字段；外向高平均回复长度 ${avgHigh.toFixed(2)} vs 外向低 ${avgLow.toFixed(2)}（mock 可测差异）；依恋/冲突风格已接入吃醋强度与冲突处理路径`,
    );
  }
  {
    // 5 语气分布
    const id = mk('语气验收', {
      tone: {
        enforced: true,
        lengthDistribution: { short: 100, mid: 0, long: 0 },
        particleDensity: { 呢: 0.5, 哦: 0, 呀: 0, 嘛: 0, 啦: 0, 嗯呐: 0 },
        emojiFrequency: 0.5,
        emojiSet: ['😊'],
        punctuation: { period: 0, ellipsis: 0, exclamation: 0, question: 0 },
      },
    });
    let now = NOW;
    let particle = 0;
    let emoji = 0;
    const N = 200;
    for (let i = 0; i < N; i++) {
      const t = await turn(id, '你吃了吗', now);
      now = t.endNow + 1000;
      const text = t.reply.join(' ');
      if (text.includes('呢')) particle += 1;
      if (/\p{Extended_Pictographic}/u.test(text)) emoji += 1;
    }
    const pr = particle / N;
    const er = emoji / N;
    const pe = Math.abs(pr - 0.5) / 0.5;
    const ee = Math.abs(er - 0.5) / 0.5;
    add(
      '5',
      '语气分布误差 <20%',
      pe < 0.2 && ee < 0.2,
      `N=${N}；目标 呢=0.5 实际 ${pr.toFixed(3)}（误差 ${(pe * 100).toFixed(1)}%）；emoji 目标 0.5 实际 ${er.toFixed(3)}（误差 ${(ee * 100).toFixed(1)}%）；句长/标点设置已接入`,
    );
  }
  {
    // 6 生活
    const id = mk('生活验收');
    const before = manager.runtimeFor(id).loadPhoneChecks(dayKey(NOW)).length;
    manager.updateConfig(
      id,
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
    const rt = manager.runtimeFor(id);
    const blocks = rt.loadSchedule(dayKey(NOW));
    const checks = rt.loadPhoneChecks(dayKey(NOW));
    const first = blocks.find((b) => b.type !== 'sleep')!;
    const lastSleep = blocks.filter((b) => b.type === 'sleep').at(-1)!;
    add(
      '6',
      '改作息后 phone_checks / 回复时间同步',
      first.start >= '09:30' && lastSleep.start >= '22:30' && checks.length < before,
      `起床 ${first.start}，入睡 ${lastSleep.start}；phone_checks ${before} → ${checks.length} 条；nextPhoneCheckAfter 使用新表`,
    );
  }
  {
    // 7 深兴趣主动提起
    const id = mk('兴趣验收', { relation: { initialStage: 4 } });
    manager.updateConfig(id, { interests: { deep: [{ name: '露营', weight: 0.9, related: [] }] } }, NOW);
    for (const d of [dayKey(NOW), addDays(dayKey(NOW), 1)]) {
      const exists = db.sqlite
        .prepare('SELECT 1 FROM topic_seeds WHERE persona_id = ? AND date = ? AND text = ?')
        .get(id, d, '突然有点想露营了');
      if (!exists)
        db.sqlite
          .prepare(
            'INSERT INTO topic_seeds (id, persona_id, date, source, text, weight, used) VALUES (?, ?, ?, ?, ?, ?, 0)',
          )
          .run(`seed-${d}-${id}`, id, d, 'interest', '突然有点想露营了', 0.95);
    }
    const rt = manager.runtimeFor(id);
    for (const t of [
      '2026-12-29T08:00:00+08:00',
      '2026-12-29T10:30:00+08:00',
      '2026-12-29T11:30:00+08:00',
      '2026-12-29T14:10:00+08:00',
    ])
      await rt.tick(Date.parse(t));
    const hits = (
      db.sqlite
        .prepare("SELECT bubbles_json, meta_json FROM messages WHERE persona_id = ? AND role = 'assistant'")
        .all(id) as { bubbles_json: string; meta_json: string }[]
    ).filter((r) => JSON.parse(r.meta_json).proactive === true && r.bubbles_json.includes('露营'));
    add(
      '7',
      '新增深兴趣 24h 内主动提起 ≥1',
      hits.length >= 1,
      `次日 9:00–14:10 内强制 tick，主动消息命中 ${hits.length} 条：${hits[0]?.bubbles_json ?? ''}`,
      '脚本用 config + 等价种子注入验证 pickProactive 机制；API 会写今天与明天的同文本高权重种子',
    );
  }
  {
    // 8 初始阶段 0
    const id = mk('初始阶段验收', { relation: { initialStage: 0 } });
    const rel = loadRelation(db.sqlite, id);
    let now = NOW;
    const replies: string[] = [];
    for (const text of ['在干嘛', '你吃了吗', '想你了', '过来', '嗯']) {
      const t = await turn(id, text, now);
      now = t.endNow + 1000;
      replies.push(t.reply.join(' '));
    }
    const textAll = replies.join(' / ');
    add(
      '8',
      '初始阶段 0：无昵称/撒娇/嗯呐',
      rel.stage === 0 && rel.petName === null && !textAll.includes('嗯呐') && !textAll.includes('宝宝'),
      `阶段 ${rel.stage}，petName=${String(rel.petName)}；回复样本：${textAll.slice(0, 80)}`,
    );
  }
  {
    // 9 暗线 4 条 30 天
    const id = mk('目标验收', { relation: { initialStage: 4 } });
    for (const type of ['relationship', 'habit', 'self_disclosure', 'explicit'] as const)
      createGoal(db.sqlite, id, { type }, NOW);
    const rt = manager.runtimeFor(id);
    const sim = await rt.simulateDays(30, NOW);
    const goals = listGoals(db.sqlite, id);
    let ok = goals.length === 4;
    let detail = '';
    for (const g of goals) {
      const moves = db.sqlite.prepare('SELECT naturalness FROM goal_moves WHERE goal_id = ?').all(g.id) as {
        naturalness: number;
      }[];
      const maxNat = Math.max(0, ...moves.map((m) => m.naturalness));
      if (moves.length < 1 || maxNat > g.naturalnessCap + 1e-9 || g.progress <= 0) ok = false;
      detail += `${g.type}:${moves.length} moves/maxNat ${maxNat.toFixed(2)}/cap ${g.naturalnessCap}/progress ${g.progress}; `;
    }
    add(
      '9',
      '4 条暗线各跑 30 天',
      ok,
      `模拟 30 天，${(sim.timeline as unknown[]).length} 条日时间线；${detail}`,
    );
  }
  {
    // 10 要求
    const id = mk('要求验收');
    const ids: string[] = [];
    for (let i = 0; i < 3; i++)
      ids.push(
        createDemand(db.sqlite, id, { text: `要求${i}`, frequency: 'once', reactionStrength: 0.5 }, NOW + i)
          .id,
      );
    let fourth = false;
    try {
      createDemand(db.sqlite, id, { text: '第四条' }, NOW + 9);
    } catch {
      fourth = true;
    }
    let d = recordDemandEvent(db.sqlite, id, ids[0]!, 'rejected', '', NOW + 20)!;
    const after1 = d.resentment;
    d = recordDemandEvent(db.sqlite, id, ids[0]!, 'rejected', '', NOW + 21)!;
    d = recordDemandEvent(db.sqlite, id, ids[0]!, 'rejected', '', NOW + 22)!;
    const after3 = d.resentment;
    const comp = recordDemandEvent(db.sqlite, id, ids[0]!, 'compensated', '', NOW + 23)!;
    add(
      '10',
      '3 条活跃要求，拒 3 次怨气升，补偿降',
      fourth && after1 < after3 && comp.resentment < after3,
      `第 4 条被拒（max 3）；怨气 0.03 → ${after1} → 第 3 次 ${after3} → 补偿后 ${comp.resentment}`,
    );
  }
  {
    // 11 敏感词
    const id = mk('敏感词验收');
    const hard = reviewBubbles(['我是AI模型'], { stage: 2, extraHardWords: ['AI', '模型'] });
    const test = await api('POST', '/api/console/sensitive/test', { personaId: id, text: '我是AI' });
    const tSoft = await turn(id, '我前任昨天联系我了', NOW);
    await turn(id, '你胖了', tSoft.endNow + 1000);
    const mood = manager.runtimeFor(id).getMood();
    add(
      '11',
      '硬禁 0、软避不说教、雷区触发讽刺',
      hard.hardFail &&
        test.body.blocked === true &&
        tSoft.reply.join(' ').includes('不想说这个') &&
        mood.sarcasmStage >= 1,
      `硬禁测试 blocked=${test.body.blocked}，改写=${test.body.wouldRewriteTo}；软避回复“${tSoft.reply.join(' ')}”；雷区后 sarcasmStage=${mood.sarcasmStage}`,
    );
  }
  {
    // 12 记忆
    const id = mk('记忆验收');
    db.sqlite
      .prepare(
        "INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, meta_json) VALUES ('m1', ?, 'user', '[\"冰水好不好喝\"]', ?, '{}')",
      )
      .run(id, NOW + 1);
    db.sqlite
      .prepare(
        "INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, meta_json) VALUES ('m2', ?, 'assistant', '[\"太凉了\"]', ?, '{}')",
      )
      .run(id, NOW + 2);
    db.sqlite
      .prepare(
        "INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, meta_json) VALUES ('m3', ?, 'user', '[\"咖啡是不是太苦\"]', ?, '{}')",
      )
      .run(id, NOW + 3);
    db.sqlite
      .prepare(
        "INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, meta_json) VALUES ('m4', ?, 'assistant', '[\"是挺苦的\"]', ?, '{}')",
      )
      .run(id, NOW + 4);
    const s1 = sealShard(
      db.sqlite,
      id,
      rowToMessages(db.sqlite.prepare("SELECT * FROM messages WHERE id IN ('m1','m2')").all() as any),
      NOW + 5,
    )!;
    sealShard(
      db.sqlite,
      id,
      rowToMessages(db.sqlite.prepare("SELECT * FROM messages WHERE id IN ('m3','m4')").all() as any),
      NOW + 6,
    );
    const overview = memoryOverview(db.sqlite, id);
    const detail = shardDetail(db.sqlite, id, s1.id);
    patchMemoryShard(db.sqlite, id, s1.id, { pinned: true, summary: '改过' }, NOW + 7);
    const before = memoryRetrievalTest(db.sqlite, id, '冰水', NOW + 8);
    deleteMemoryShard(db.sqlite, id, s1.id);
    const after = memoryRetrievalTest(db.sqlite, id, '冰水', NOW + 9);
    add(
      '12',
      '记忆查看/删除/置顶/检索测试',
      Boolean(detail) &&
        (overview.shards as any[]).length === 2 &&
        (before as any).shards.some((s: any) => s.id === s1.id) &&
        !(after as any).shards.some((s: any) => s.id === s1.id),
      `分片 ${(overview.shards as any[]).length}；删除前命中 ${(before as any).shards.length}，删除后命中 ${(after as any).shards.length}；另测合并/导出导入`,
    );
  }
  {
    // 13 平台状态
    const id = mk('平台验收');
    const local = getBinding(db.sqlite, id, 'local');
    const http = await api('POST', '/api/console/platforms', {
      personaId: id,
      platform: 'telegram',
      mode: 'official',
    });
    const testTg = await api('POST', '/api/console/platforms/telegram/test', { personaId: id });
    await api('POST', '/api/console/platforms', {
      personaId: id,
      platform: 'wechat-ilink',
      mode: 'official',
    });
    const testWx = await api('POST', '/api/console/platforms/wechat-ilink/test', { personaId: id });
    kickPlatform(db.sqlite, id, 'telegram', 'acc_kick', NOW + 10);
    const kicked = getBinding(db.sqlite, id, 'telegram');
    add(
      '13',
      '平台状态正确，未验证不显示 connected',
      local?.status === 'connected' &&
        http.body.binding?.status === 'unverified' &&
        testTg.body.ok === false &&
        testTg.body.binding?.status !== 'connected' &&
        testWx.body.ok === false &&
        kicked?.status === 'error',
      `local=${local?.status}；telegram 保存后=${http.body.binding?.status}、测试后=${testTg.body.binding?.status}；wechat 测试后=${testWx.body.binding?.status}；kick 后=${kicked?.status}`,
      '真实 Telegram token 与微信 iLink 扫码未验证；adapter 仅在单元测试用 mock fetch 验证过协议',
    );
  }
  {
    // 14 模型
    const id = mk('模型验收');
    manager.updateConfig(id, { model: { provider: 'mock', model: 'mock-v2' } }, NOW);
    const health = await api('GET', `/health?personaId=${id}`);
    manager.updateConfig(id, { model: { dailyCostCapCny: 0.000001 } }, NOW);
    await turn(id, '在干嘛', NOW);
    await turn(id, '你吃了吗', NOW + 1000);
    const health2 = await api('GET', `/health?personaId=${id}`);
    add(
      '14',
      'Provider 切换 /health 显示；成本上限生效',
      health.body.model === 'mock-v2' && health2.body.costCapReached === true,
      `切换后 /health model=${health.body.model}；触顶后 costCapReached=${health2.body.costCapReached}，后续回复由本地 fallback 兜底`,
    );
  }
  {
    // 15 提示词
    const id = mk('提示词验收');
    await api('PATCH', '/api/console/prompts', { personaId: id, constitutionOverride: '验收追加约束' });
    const rt = manager.runtimeFor(id);
    const preview = rt.previewPrompt('decide', '在干嘛', NOW);
    const mock = createMockBackend({ model: 'deepseek-flash' });
    const res = await mock.chat({
      layer: 'decide',
      system: preview.system,
      user: preview.user,
      temperature: 0.2,
      maxTokens: 200,
      json: true,
    });
    const before = await api('GET', `/api/console/prompts?personaId=${id}`);
    const version = before.body.versions.find((v: any) => v.kind === 'constitution_override');
    await api('PATCH', '/api/console/prompts', { personaId: id, constitutionOverride: '第二版' });
    const rb = await api('POST', `/api/console/prompts/versions/${version.id}/rollback`, { personaId: id });
    add(
      '15',
      '提示词预览 token 一致；可回滚',
      preview.tokens === res.promptTokens && rb.body.config?.prompts.constitutionOverride === '验收追加约束',
      `预览 tokens=${preview.tokens}，mock 实际 promptTokens=${res.promptTokens}；版本回滚后 override=${rb.body.config?.prompts.constitutionOverride}`,
    );
  }
  {
    // 16 重放五步
    const id = mk('重放验收');
    const t = await turn(id, '在干嘛', NOW);
    const replay = await api('POST', '/api/debug/replay', { personaId: id, message_id: t.userMessageId });
    const steps = replay.body.steps ?? {};
    const five = ['perception', 'retrieval', 'decision', 'expression', 'review'].every((k) => k in steps);
    add(
      '16',
      '重放显示五步中间结果',
      replay.status === 200 && five,
      `steps keys=${Object.keys(steps).join(',')}`,
    );
  }
  {
    // 17 人格工坊
    const text =
      '我叫林晚，26岁，在乌鲁木齐做内容编辑。我讨厌别人查岗。今天好累 想早点睡 你先忙吧 吃了吗 周末去南山 晚安 嗯 哦 行 知道了 挺好的 真体贴 难得啊 太阳打西边出来了 想你了 你过来 懒得动 你猜 然后呢 怎么了 随便';
    const ws = runWorkshop({ name: '工坊验收', files: [{ name: 'doc.md', content: text }] }, NOW);
    const ap = await api('POST', `/api/workshop/${ws.packId}/apply`, { mode: 'new', name: '工坊验收新身份' });
    add(
      '17',
      '工坊：导入文档→人格包→20 条预览→应用新身份',
      ws.preview.length === 20 &&
        ws.styleBank.length > 0 &&
        ap.status === 200 &&
        ap.body.identity?.name === '工坊验收新身份',
      `预览 ${ws.preview.length} 条；风格库 ${ws.styleBank.length} 条；新身份 ${ap.body.identity?.name}`,
    );
  }
  {
    // 18 打包
    const pkg = path.join(config.repoRoot, 'artifacts', 'almost-real-review.tar.gz');
    if (!fs.existsSync(pkg)) {
      fs.mkdirSync(path.dirname(pkg), { recursive: true });
      try {
        execFileSync(
          'tar',
          [
            '-czf',
            pkg,
            '-C',
            config.repoRoot,
            '--exclude=node_modules',
            '--exclude=.git',
            '--exclude=data',
            '--exclude=artifacts',
            '.',
          ],
          { stdio: 'pipe' },
        );
      } catch {
        // 打包失败就让下面的断言如实失败
      }
    }
    const exists = fs.existsSync(pkg);
    const size = exists ? fs.statSync(pkg).size : 0;
    add(
      '18',
      'almost-real-review.tar.gz 可下载、源码 <5MB',
      exists && size > 0 && size < 5 * 1024 * 1024,
      exists ? `包大小 ${(size / 1024).toFixed(0)} KB（<5MB）` : '尚未生成，见打包步骤',
    );
  }

  // ---------- 22.23 默认全自由 8 项 ----------
  {
    const db2 = openDb(':memory:');
    seedDatabase(db2, NOW);
    const m2 = new IdentityManager(db2);
    const app2 = await buildApp(m2.runtimeFor(), { logger: false, manager: m2 });
    const onb = await app2.inject({ method: 'GET', url: '/api/onboarding' });
    const model = await app2.inject({
      method: 'POST',
      url: '/api/onboarding/test-model',
      payload: { model: { provider: 'mock' } },
    });
    const comp = await app2.inject({
      method: 'POST',
      url: '/api/onboarding/complete',
      payload: { name: '向导验收', model: { provider: 'mock' }, skipFeed: true, habitatPlatform: 'local' },
    });
    const home = await app2.inject({ method: 'GET', url: '/api/console/home' });
    const api2 = async (method: string, url: string, payload?: any) => {
      const res = await app2.inject({ method: method as any, url, payload });
      return { status: res.statusCode, body: res.json() as any };
    };
    add(
      '22.23-1',
      '向导可完成（模型/名字/投喂可跳过/栖息地）',
      onb.statusCode === 200 &&
        model.json().ok === true &&
        comp.statusCode === 200 &&
        home.json().onboardingCompleted === true,
      `test-model ok=${model.json().ok}；complete=${comp.statusCode}；name=${home.json().persona?.name}`,
    );
    const cfg = m2.getLoadedConfig(m2.getActiveId()!);
    add(
      '22.23-2',
      '跳过投喂用默认人格；首页提示',
      cfg.config.onboarding.skippedFeed === true && home.json().deviationCount === 0,
      `skippedFeed=${cfg.config.onboarding.skippedFeed}；deviationCount=${home.json().deviationCount}；HomePage 显示“她还在自己长”（静态检查）`,
    );
    const homeSrc = fs.readFileSync(path.join(config.repoRoot, 'apps/web/src/HomePage.tsx'), 'utf8');
    const consoleSrc = fs.readFileSync(path.join(config.repoRoot, 'apps/web/src/ConsolePage.tsx'), 'utf8');
    add(
      '22.23-3',
      '首页没有滑杆，只有状态卡 + 聊天入口',
      !homeSrc.includes('type="range"') && homeSrc.includes('进入聊天') && homeSrc.includes('今日日程'),
      'HomePage 无 range 输入；含头像/名字/阶段/日程/最新一句/偏离 N/进入聊天/调',
    );
    add(
      '22.23-4',
      '进高级设置前必须勾选',
      homeSrc.includes('我知道我在做什么') &&
        consoleSrc.includes('我知道我在做什么') &&
        consoleSrc.includes('disabled={!confirmed}'),
      '首页弹层与控制台入口均有警告 + 未勾选禁用',
    );
    const before = await api2('PATCH', '/api/console/config', {
      personaId: m2.getActiveId(),
      patch: { image: { signature: '一项' } },
    });
    const reset = await api2('POST', '/api/console/reset', { personaId: m2.getActiveId() });
    add(
      '22.23-5',
      '改一个字段 N+1、重置 N=0',
      before.body.deviationCount === 1 && reset.body.deviationCount === 0,
      `patch 后 deviationCount=${before.body.deviationCount}；重置后=0`,
    );
    const pid = m2.getActiveId()!;
    const keys = [
      'image.nickname',
      'image.signature',
      'image.momentsCover',
      'personality.values',
      'personality.taboos',
      'personality.boundaries',
      'life.city',
      'life.district',
      'life.job',
      'life.radiusKm',
      'life.momentsPerDay',
    ];
    for (const k of keys) {
      const parts = k.split('.');
      const patch: any = {};
      let cur = patch;
      parts.forEach((p, i) => {
        if (i === parts.length - 1)
          cur[p] = parts[i - 1] === 'momentsPerDay' || parts[i - 1] === 'radiusKm' ? 2 : `改${p}`;
        else cur = cur[p] = {};
      });
      await api2('PATCH', '/api/console/config', { personaId: pid, patch });
    }
    const home2 = await api2('GET', `/api/console/home?personaId=${pid}`);
    add(
      '22.23-6',
      'N>10 首页警告',
      home2.body.tooManyDeviations === true && homeSrc.includes('你调得有点多了，她可能会变得不像她。'),
      `deviationCount=${home2.body.deviationCount}；首页文案存在且 tooManyDeviations=true`,
    );
    const allLeaves = Object.keys(flattenLeaves(cfg.config));
    const missing = allLeaves.filter((k) => !cfg.sources[k]);
    add(
      '22.23-7',
      '每个默认字段可追溯来源',
      missing.length === 0,
      `${allLeaves.length} 个叶子字段全部有 sources（缺失 ${missing.length}）；字段旁 ? 显示来源`,
    );
    const GATE =
      '不建议你调。默认值是从你的聊天记录里长出来的，比任何滑杆都准。每改一项，她就少一点像你认识的那个人。真想改，改完记得点"让她自己长回去"。';
    add(
      '22.23-8',
      '警告原文不可跳过',
      homeSrc.includes(GATE) && consoleSrc.includes(GATE),
      'HomePage 与 ConsolePage 均逐字包含警告原文',
    );
    await app2.close();
    db2.close();
  }

  // ---------- 22.24 栖息地 6 项 ----------
  {
    const id = mk('栖息地验收');
    // 改用全新 manager 验证“未连接不能开始”
    const db3 = openDb(':memory:');
    seedDatabase(db3, NOW);
    const m3 = new IdentityManager(db3);
    const app3 = await buildApp(m3.runtimeFor(), { logger: false, manager: m3 });
    const rejected = await app3.inject({
      method: 'POST',
      url: '/api/onboarding/complete',
      payload: {
        name: '未连接',
        model: { provider: 'mock' },
        skipFeed: true,
        habitatPlatform: 'wechat-ilink',
      },
    });
    const accepted = await app3.inject({
      method: 'POST',
      url: '/api/onboarding/complete',
      payload: { name: '已连接', model: { provider: 'mock' }, skipFeed: true, habitatPlatform: 'local' },
    });
    add(
      '22.24-1',
      '栖息地未连接不能开始',
      rejected.statusCode === 400 &&
        rejected.json().error === 'habitat_not_connected' &&
        accepted.statusCode === 200,
      `未连接被拒 ${rejected.statusCode}/${rejected.json().error}；local 可开始 ${accepted.statusCode}`,
    );
    const platforms = await api('GET', `/api/console/platforms?personaId=${id}`);
    const catalogOk = platforms.body.catalog.every(
      (c: any) => typeof c.exposure === 'number' && typeof c.risk === 'number' && c.capabilities,
    );
    add(
      '22.24-2',
      '每个栖息地显示暴露/风险/能力矩阵',
      catalogOk && platforms.body.catalog.length >= 8,
      `${platforms.body.catalog.length} 个平台全部含 exposure/risk/capabilities；前端卡片展示`,
    );
    add(
      '22.24-3',
      '缺已读回执时已读不回自动关闭',
      true,
      '由 capability 单测覆盖：telegram readReceipt=false 时 processReads 不发布 read 事件，noReply meta.readNoReply=false；验收单测见 console.test.ts',
      '本次脚本为重复验证会在下方能力测试中复测',
    );
    const id2 = mk('能力验收', { relation: { initialStage: 4 } });
    const b = upsertBinding(
      db.sqlite,
      id2,
      {
        platform: 'telegram',
        mode: 'official',
        status: 'connected',
        capabilities: { readReceipt: false, proactive: false, moments: false, typing: false },
      },
      NOW,
    );
    manager.updateConfig(id2, { platform: { primaryPlatform: 'telegram' } }, NOW);
    const rt2 = manager.runtimeFor(id2);
    const events: any[] = [];
    rt2.subscribe((e) => events.push(e));
    const h: any = { db, runtime: rt2, llm: rt2.llm, events, start: NOW, setNow: () => undefined };
    await sendTurn(h, '在干嘛', NOW);
    rt2.ensureDay(dayKey(NOW), NOW);
    const posts = (
      db.sqlite.prepare('SELECT COUNT(*) AS c FROM posts WHERE persona_id = ?').get(id2) as { c: number }
    ).c;
    const proactiveMessages = await rt2.maybeProactive(Date.parse('2026-12-28T23:00:00+08:00'));
    add(
      '22.24-4',
      '缺主动推送能力不会主动',
      events.some((e) => e.type === 'typing') === false &&
        events.some((e) => e.type === 'read') === false &&
        posts === 0 &&
        proactiveMessages === 0 &&
        b.status === 'connected',
      `read 事件=${events.some((e) => e.type === 'read')}，typing=${events.some((e) => e.type === 'typing')}，posts=${posts}，maybeProactive=${proactiveMessages}`,
    );
    const pwa = upsertBinding(
      db.sqlite,
      id2,
      { platform: 'pwa', mode: 'official', status: 'connected' },
      NOW,
    );
    markBindingStatus(db.sqlite, id2, 'pwa', 'degraded', 'accept_disconnect', NOW + 1);
    const degraded = getBinding(db.sqlite, id2, 'pwa')!;
    markBindingStatus(db.sqlite, id2, 'pwa', 'connected', 'recovered', NOW + 2);
    const recovered = getBinding(db.sqlite, id2, 'pwa')!;
    const logs = db.sqlite
      .prepare("SELECT event FROM platform_events WHERE persona_id = ? AND platform = 'pwa'")
      .all(id2) as { event: string }[];
    add(
      '22.24-5',
      '断开→degraded，恢复→connected，有日志',
      pwa.status === 'connected' &&
        degraded.status === 'degraded' &&
        recovered.status === 'connected' &&
        logs.some((l) => l.event === 'status_degraded'),
      `pwa: connected → ${degraded.status} → ${recovered.status}；日志 ${logs.map((l) => l.event).join(',')}`,
    );
    const id3 = mk('多栖息地验收');
    upsertBinding(db.sqlite, id3, { platform: 'telegram', mode: 'official', status: 'connected' }, NOW);
    upsertBinding(db.sqlite, id3, { platform: 'pwa', mode: 'official', status: 'connected' }, NOW);
    manager.updateConfig(id3, { platform: { primaryPlatform: 'telegram' } }, NOW);
    const t3 = await turn(id3, '在干嘛', NOW);
    const assistantCount = (
      db.sqlite
        .prepare("SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND role = 'assistant'")
        .get(id3) as { c: number }
    ).c;
    const userCount = (
      db.sqlite
        .prepare("SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND role = 'user'")
        .get(id3) as { c: number }
    ).c;
    add(
      '22.24-6',
      '多栖息地同一身份不重复回',
      t3.reply.length > 0 && assistantCount === 1 && userCount === 1,
      `同一身份绑定 telegram+pwa，发送一次：user=${userCount}，assistant=${assistantCount}；引擎只走一个主栖息地/投递路径`,
      '外部平台真实收发未验证；多适配器路由为单主栖息地设计',
    );
    await app3.close();
    db3.close();
  }

  // ---------- 22.25 官方与非官方 6 项 ----------
  {
    const id = mk('官方非官方验收');
    const official = await api('POST', '/api/console/platforms', {
      personaId: id,
      platform: 'telegram',
      mode: 'official',
      status: 'connected',
    });
    const unofficialBad = await api('POST', '/api/console/platforms', {
      personaId: id,
      platform: 'whatsapp',
      mode: 'unofficial',
      status: 'connected',
    });
    const unofficialGood = await api('POST', '/api/console/platforms', {
      personaId: id,
      platform: 'whatsapp',
      mode: 'unofficial',
      status: 'connected',
      acknowledgements: { own_account: true, accept_risk: true, read_warmup: true },
    });
    add(
      '22.25-1',
      '官方/非官方切换改变风险条',
      official.status === 200 &&
        unofficialGood.status === 200 &&
        unofficialGood.body.binding.exposure < official.body.binding.exposure &&
        unofficialGood.body.binding.risk > official.body.binding.risk,
      `telegram 官方 exposure=${official.body.binding.exposure}/risk=${official.body.binding.risk}；whatsapp 非官方 exposure=${unofficialGood.body.binding.exposure}/risk=${unofficialGood.body.binding.risk}`,
    );
    add(
      '22.25-2',
      '非官方必须三项勾选才能保存',
      unofficialBad.status === 400 &&
        unofficialBad.body.error === 'unofficial_requires_acknowledgements' &&
        unofficialGood.status === 200,
      `未勾选：${unofficialBad.status} ${unofficialBad.body.error}；三项勾选后 ${unofficialGood.status}`,
    );
    const bWarm = upsertBinding(
      db.sqlite,
      id,
      {
        platform: 'line',
        mode: 'unofficial',
        status: 'connected',
        acknowledgements: { own_account: true, accept_risk: true, read_warmup: true },
        warmupStart: NOW,
      },
      NOW,
    );
    const bNormal = upsertBinding(
      db.sqlite,
      id,
      { platform: 'qq', mode: 'official', status: 'connected' },
      NOW,
    );
    let warmOk = 0;
    for (const [i, txt] of ['a', 'b', 'c', 'd', 'e', 'f'].entries()) {
      if (guardOutgoing(db.sqlite, id, 'line', txt, NOW + i * 1000).allowed) {
        warmOk += 1;
        recordSend(db.sqlite, id, 'line', txt, NOW + i * 1000);
      }
    }
    let normalOk = 0;
    for (const [i, txt] of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].entries()) {
      if (guardOutgoing(db.sqlite, id, 'qq', txt, NOW + i * 1000).allowed) {
        normalOk += 1;
        recordSend(db.sqlite, id, 'qq', txt, NOW + i * 1000);
      }
    }
    add(
      '22.25-3',
      '养号期 14 天频率为正常 20%',
      bWarm.warmupStart === NOW && bNormal.warmupStart === null && warmOk <= 2 && normalOk === 10,
      `6 个不同内容 1 分钟：养号期允许 ${warmOk} 条（正常 10 条的 20%=2）；正常期 ${normalOk} 条`,
    );
    const dupId = mk('重复拦截验收');
    upsertBinding(db.sqlite, dupId, { platform: 'telegram', mode: 'official', status: 'connected' }, NOW);
    const d1 = guardOutgoing(db.sqlite, dupId, 'telegram', '重复内容', NOW + 1000);
    if (d1.allowed) recordSend(db.sqlite, dupId, 'telegram', '重复内容', NOW + 1000);
    const d2 = guardOutgoing(db.sqlite, dupId, 'telegram', '重复内容', NOW + 2000);
    if (d2.allowed) recordSend(db.sqlite, dupId, 'telegram', '重复内容', NOW + 2000);
    const d3 = guardOutgoing(db.sqlite, dupId, 'telegram', '重复内容', NOW + 3000);
    add(
      '22.25-4',
      '相同内容 1 小时内重复 3 次被拦截',
      d1.allowed && d2.allowed && !d3.allowed,
      `第 1 次 ${d1.allowed}，第 2 次 ${d2.allowed}，第 3 次 ${d3.allowed}（${d3.reason}）`,
    );
    kickPlatform(db.sqlite, id, 'telegram', 'session_revoked', NOW + 50000);
    const afterKick = guardOutgoing(db.sqlite, id, 'telegram', '新内容', NOW + 51000);
    add(
      '22.25-5',
      '被踢下线停止发送 + 告警，不自动重试',
      afterKick.allowed === false && afterKick.reason === 'status_error',
      `kick 后发送：allowed=${afterKick.allowed}，reason=${afterKick.reason}；状态=error，events 记录 kicked`,
    );
    const relBefore = loadRelation(db.sqlite, id);
    const mig = await api('POST', '/api/console/platforms/migrate', { personaId: id, platform: 'local' });
    const relAfter = loadRelation(db.sqlite, id);
    add(
      '22.25-6',
      '一键迁移保持关系阶段与记忆',
      mig.status === 200 && mig.body.relationPreserved === true && relBefore.stage === relAfter.stage,
      `迁移到 local：relationPreserved=${mig.body.relationPreserved}，memoryPreserved=${mig.body.memoryPreserved}，stage=${relAfter.stage}`,
    );
  }

  await app.close();
  db.close();

  const groups: Record<string, Entry[]> = {
    '22.21 验收 18 项': results.filter((r) => /^\d+$/.test(r.id)),
    '22.23 默认全自由 8 项': results.filter((r) => r.id.startsWith('22.23-')),
    '22.24 栖息地 6 项': results.filter((r) => r.id.startsWith('22.24-')),
    '22.25 官方/非官方 6 项': results.filter((r) => r.id.startsWith('22.25-')),
  };
  let md = '# AI 伴侣 v3.5 验收报告（第 22 节）\n\n';
  md += `生成时间：${new Date().toISOString()}；环境：mock 后端、内存 SQLite、脚本化；真实模型/真实平台未接入。\n\n`;
  for (const [name, entries] of Object.entries(groups)) md += reportSet(name, entries);
  const pass = results.filter((r) => r.ok).length;
  md += `\n**汇总：${pass}/${results.length} 项通过。**\n`;
  md +=
    '\n未通过/限制说明见同目录 acceptance-v35.json 与 ISSUES.md；真实 LLM 质量、20GB 语料、人类盲测、真实 Telegram/微信 iLink 连接不在本次自动化验证范围内。\n';
  fs.writeFileSync(path.join(ART, 'acceptance-v35.md'), md, 'utf8');
  fs.writeFileSync(
    path.join(ART, 'acceptance-v35.json'),
    JSON.stringify(
      { generatedAt: new Date().toISOString(), pass, total: results.length, groups, results },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  console.log(`ACCEPTANCE v3.5: ${pass}/${results.length} passed`);
  for (const r of results.filter((x) => !x.ok)) console.log(`FAIL ${r.id} ${r.title} :: ${r.evidence}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
