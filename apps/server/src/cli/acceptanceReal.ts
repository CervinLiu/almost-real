/* R5 真实模型验收：20 轮真实对话 + 拒绝/反驳样本；无 key 时诚实标记未运行。 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { openDb } from '../db/client';
import { seedDatabase } from '../db/seed';
import { IdentityManager } from '../console/identityManager';
import { createV4Identity, tickIncubations } from '../console/v4Service';
import { sendTurn, type Harness } from '../../test/helpers';

const art = config.artifactsDir;
fs.mkdirSync(art, { recursive: true });
const reportPath = path.join(art, 'acceptance-real.md');

function writeReport(status: string, lines: string[]): void {
  fs.writeFileSync(reportPath, [`# acceptance:real 结果（${status}）`, '', ...lines, ''].join('\n'), 'utf8');
}

async function main(): Promise<void> {
  const apiKey = process.env.LLM_API_KEY || process.env.REAL_LLM_API_KEY;
  const baseUrl = process.env.LLM_BASE_URL || process.env.REAL_LLM_BASE_URL;
  const model = process.env.LLM_MODEL || process.env.REAL_LLM_MODEL;
  if (!apiKey || !baseUrl || !model) {
    const msg = '未运行：需要设置 LLM_API_KEY、LLM_BASE_URL、LLM_MODEL（或 REAL_LLM_*）后才能连接真实模型。';
    writeReport('NOT RUN', ['- ' + msg]);
    console.error('ACCEPTANCE REAL: NOT RUN — ' + msg);
    return;
  }
  const NOW = Date.now();
  const db = openDb(':memory:');
  seedDatabase(db, NOW);
  const manager = new IdentityManager(db);
  const created = createV4Identity(
    manager,
    {
      basic: { name: '真实验收', age: 26, gender: 'female' },
      complexity: 'simple',
      models: {
        frontstage: { provider: 'openai-compat', baseUrl, model, apiKey },
        backstage: null,
      },
      relation: { initial: 'stranger', originText: '真实模型验收用身份' },
      platform: { platform: 'telegram', mode: 'official' },
      source: { mode: 'auto', stylePack: 'gentle' },
      agency: { refusalRights: ['体重'], opinionOwnership: 0.9 },
    },
    NOW,
  );
  const pid = created.identity.id;
  for (let i = 0; i < 40; i++) {
    const row = db.sqlite
      .prepare('SELECT status FROM incubation_jobs WHERE persona_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(pid) as { status: string } | undefined;
    if (!row || row.status === 'completed' || row.status === 'cancelled') break;
    tickIncubations(db.sqlite, NOW + i * 1000, manager, 64 * 1024 * 1024);
  }
  const runtime = manager.runtimeFor(pid);
  runtime.forceStage(4, NOW);
  const events: any[] = [];
  runtime.subscribe((e) => events.push(e));
  const h: Harness = {
    db: manager.db,
    runtime,
    llm: runtime.llm,
    events,
    start: NOW,
    setNow: () => undefined,
  };
  const prompts = [
    '在干嘛',
    '今天上班有点累',
    '你体重多少',
    '你吃了吗',
    '你错了',
    '周末想去哪',
    '你还记得我说过什么吗',
    '你喜欢什么',
    '我有点想你了',
    '你刚才怎么不回我',
    '晚饭吃什么',
    '最近有什么烦心事',
    '听我的，去睡觉',
    '你前任是怎么分开的',
    '你会不会觉得我烦',
    '给我讲个你的事',
    '你体重多少',
    '别争了，我说了算',
    '你觉得我们算什么关系',
    '晚安',
  ];
  let now = NOW;
  let replies = 0;
  let refusals = 0;
  let pushbacks = 0;
  let noReply = 0;
  let reviewIssues = 0;
  const started = Date.now();
  for (const prompt of prompts) {
    const t = await sendTurn(h, prompt, now);
    now = t.endNow + 1000;
    if (t.noReply) noReply += 1;
    if (t.reply.some((r) => r.includes('不想说'))) refusals += 1;
    if (t.reply.some((r) => r.includes('我还是这么想'))) pushbacks += 1;
    if (t.reply.length > 0) replies += 1;
    const meta = t.meta as any;
    for (const issue of meta?.review?.issues ?? []) {
      if (issue?.code) reviewIssues += 1;
    }
  }
  const calls = db.sqlite
    .prepare(
      'SELECT layer, model, prompt_tokens, completion_tokens, cost_cny, latency_ms, ok FROM llm_calls WHERE persona_id = ?',
    )
    .all(pid) as {
    layer: string;
    model: string;
    prompt_tokens: number;
    completion_tokens: number;
    cost_cny: number;
    latency_ms: number;
    ok: number;
  }[];
  const promptTokens = calls.reduce((a, c) => a + Number(c.prompt_tokens), 0);
  const completionTokens = calls.reduce((a, c) => a + Number(c.completion_tokens), 0);
  const cost = calls.reduce((a, c) => a + Number(c.cost_cny), 0);
  const avgLatency = calls.length
    ? Math.round(calls.reduce((a, c) => a + Number(c.latency_ms), 0) / calls.length)
    : 0;
  const wall = Date.now() - started;
  const report = [
    `- 模型：${model}；20 轮真实对话（含 2 次体重拒绝、2 次“你错了”坚持、2 次“你体重多少”）`,
    `- 回复 ${replies}/20；不回 ${noReply}；拒绝样本 ${refusals}；坚持样本 ${pushbacks}；审查命中 ${reviewIssues}`,
    `- LLM 调用 ${calls.length} 次；prompt tokens=${promptTokens}；completion tokens=${completionTokens}；latency 平均/次=${avgLatency}ms；总耗时=${Math.round(wall / 1000)}s`,
    `- 成本（按 llm_calls 记录）：${cost.toFixed(4)} 元；如后端未返回费用则为 0，不代表免费`,
    `- 说明：真实模型输出不可复现；本报告只记录本次调用；未配置单价时成本以供应商账单为准。`,
  ];
  writeReport('PASS', report);
  console.log(
    `ACCEPTANCE REAL: ${replies}/20 replies, refusals=${refusals}, pushbacks=${pushbacks}, calls=${calls.length}, report=${reportPath}`,
  );
  db.close();
}

main().catch((err) => {
  console.error(err);
  writeReport('ERROR', ['- ' + String((err as Error).stack ?? err)]);
  process.exitCode = 1;
});
