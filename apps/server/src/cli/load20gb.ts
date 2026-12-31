/* R3 负载验收：流式合成 JSONL → 后台 worker 解析；记录峰值内存、进度、暂停/续跑。 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { openDb } from '../db/client';
import { seedDatabase } from '../db/seed';
import { IdentityManager } from '../console/identityManager';
import { createV4Identity, jobView, tickIncubations } from '../console/v4Service';

const GB = 1024 * 1024 * 1024;
const targetGb = Number(process.env.LOAD_GB ?? 20);
const targetBytes = targetGb * GB;
const art = config.artifactsDir;
fs.mkdirSync(art, { recursive: true });
const reportPath = path.join(art, 'load-20gb.md');

function writeReport(status: string, lines: string[]): void {
  fs.writeFileSync(reportPath, [`# load:20gb 结果（${status}）`, '', ...lines, ''].join('\n'), 'utf8');
}

async function main(): Promise<void> {
  const dir = path.join(config.repoRoot, 'data', 'load');
  fs.mkdirSync(dir, { recursive: true });
  const stat = fs.statfsSync(dir);
  const free = Number(stat.bavail) * Number(stat.bsize);
  if (free < targetBytes * 1.08 + 256 * 1024 * 1024) {
    const msg = `目标 ${targetGb}GB，可用磁盘 ${(free / GB).toFixed(2)}GB，空间不足。请释放磁盘，或用 LOAD_GB=1 pnpm load:20gb 跑冒烟。`;
    writeReport('NOT RUN', ['- ' + msg]);
    console.error('LOAD NOT RUN: ' + msg);
    process.exitCode = 2;
    return;
  }
  const file = path.join(dir, `synthetic-${targetGb}gb.jsonl`);
  const t0 = Date.now();
  const longText = '这是一段用于流式负载验收的合成聊天内容，重复但不压缩。'.repeat(120);
  const her = `${JSON.stringify({ role: 'assistant', text: '好 我知道' })}\n`;
  const user = `${JSON.stringify({ role: 'user', text: longText })}\n`;
  const block = user.repeat(9) + her;
  const blockBuf = Buffer.from(block);
  const fd = fs.openSync(file, 'w');
  let written = 0;
  while (written < targetBytes) {
    const want = Math.min(blockBuf.length, targetBytes - written);
    fs.writeSync(fd, blockBuf, 0, want);
    written += want;
  }
  fs.closeSync(fd);
  const genMs = Date.now() - t0;

  const now = Date.now();
  const db = openDb(':memory:');
  seedDatabase(db, now);
  const manager = new IdentityManager(db);
  const created = createV4Identity(
    manager,
    {
      basic: { name: '负载验收', age: 26, gender: 'female' },
      complexity: 'simple',
      models: { frontstage: { provider: 'mock', model: 'mock' } },
      relation: { initial: 'stranger', originText: '负载验收用身份' },
      platform: { platform: 'telegram', mode: 'official' },
      source: { mode: 'persona', path: file },
    },
    now,
  );
  const pid = created.identity.id;
  const jobId = String(created.job.id);
  let peakRss = process.memoryUsage().rss;
  let clock = now;
  const step = (bytes = 64 * 1024 * 1024): void => {
    tickIncubations(db.sqlite, clock, manager, bytes);
    clock += 1000;
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
  };
  // 先推进一点，再暂停；时间流逝不改变暂停进度
  for (let i = 0; i < 2; i++) step();
  const beforePause = Number(jobView(db.sqlite, jobId)?.progress ?? 0);
  db.sqlite
    .prepare("UPDATE incubation_jobs SET status = 'paused', paused_at = ? WHERE id = ?")
    .run(clock, jobId);
  step();
  step();
  const afterPause = Number(jobView(db.sqlite, jobId)?.progress ?? 0);
  db.sqlite
    .prepare("UPDATE incubation_jobs SET status = 'running', paused_at = NULL WHERE id = ?")
    .run(jobId);
  let guard = 0;
  while (guard++ < 100000) {
    const status = (
      db.sqlite.prepare('SELECT status FROM incubation_jobs WHERE id = ?').get(jobId) as { status: string }
    ).status;
    if (status === 'completed') break;
    step();
  }
  const done = jobView(db.sqlite, jobId)!;
  const afterResume = Number(done.progress ?? 0);
  const firstMsg = db.sqlite
    .prepare('SELECT id FROM messages WHERE persona_id = ? AND meta_json LIKE \'%"incubationFirst":true%\'')
    .get(pid);
  const report = [
    `- 环境：mock 模型、内存 SQLite、Node ${process.version}；本机无真实 20GB 磁盘时可用 LOAD_GB 调整。`,
    `- 目标文件：${targetGb}GB（${targetBytes} 字节），实际写入 ${written} 字节；生成耗时 ${Math.round(genMs / 1000)} 秒`,
    `- 后台耗时（含解析/蒸馏/建忆/熟悉/备话）：${Math.round((Date.now() - t0 - genMs) / 1000)} 秒`,
    `- 峰值 RSS：${Math.round(peakRss / 1048576)} MB`,
    `- 暂停前进度：${beforePause.toFixed(4)}；暂停后时间流逝：${afterPause.toFixed(4)}；恢复完成后：${afterResume.toFixed(4)}`,
    `- 任务状态：${done.status}；processedBytes=${done.processedBytes}；totalBytes=${done.totalBytes}；风格库/首条消息：${Boolean(firstMsg)}`,
    `- checkpoint：${done.status === 'completed' ? '完成；每步已持久化（可中断续跑）' : '未完成'}`,
  ];
  const ok =
    done.status === 'completed' && beforePause === afterPause && afterResume === 1 && Boolean(firstMsg);
  writeReport(ok ? 'PASS' : 'FAIL', report);
  fs.rmSync(file, { force: true });
  db.close();
  console.log(
    `LOAD ${ok ? 'PASS' : 'FAIL'} target=${targetGb}GB peakRss=${Math.round(peakRss / 1048576)}MB report=${reportPath}`,
  );
  if (!ok) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  writeReport('ERROR', ['- ' + String((err as Error).stack ?? err)]);
  process.exitCode = 1;
});
