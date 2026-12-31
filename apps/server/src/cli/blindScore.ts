import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

function resolvePath(p: string | undefined, fallback: string): string {
  return p ? path.resolve(config.repoRoot, p) : path.join(config.repoRoot, fallback);
}
const kitPath = resolvePath(arg('kit'), 'artifacts/blind-test-kit.json');
const keyPath = resolvePath(arg('key'), 'artifacts/blind-test-answer-key.json');
const scorePath = resolvePath(arg('score'), 'artifacts/blind-test-score.csv');
if (!fs.existsSync(kitPath) || !fs.existsSync(keyPath) || !fs.existsSync(scorePath)) {
  console.error('缺少 kit/key/score 文件；先运行 pnpm acceptance 生成套件');
  process.exit(1);
}
const key = JSON.parse(fs.readFileSync(keyPath, 'utf8')) as Record<string, string>;
const lines = fs.readFileSync(scorePath, 'utf8').split(/\r?\n/).filter(Boolean).slice(1);
let total = 0;
let correct = 0;
let aiTotal = 0;
let aiCorrect = 0;
let humanTotal = 0;
let humanCorrect = 0;
for (const line of lines) {
  const [rawId, rawGuess] = line.split(',');
  const id = rawId?.trim();
  if (!id || !key[id]) continue;
  const guessRaw = (rawGuess ?? '').trim().toLowerCase();
  const guess =
    guessRaw === 'ai' || guessRaw === 'AI'
      ? 'AI'
      : guessRaw === 'human' || guessRaw === '真人'
        ? 'human'
        : null;
  if (!guess) continue;
  total += 1;
  const truth = key[id];
  if (truth === guess) correct += 1;
  if (truth === 'AI') {
    aiTotal += 1;
    if (guess === 'AI') aiCorrect += 1;
  } else {
    humanTotal += 1;
    if (guess === 'human') humanCorrect += 1;
  }
}
console.log(
  JSON.stringify(
    {
      judged: total,
      overallAccuracy: total ? Math.round((correct / total) * 1000) / 10 : null,
      aiDetected: aiTotal ? Math.round((aiCorrect / aiTotal) * 100) : 0,
      humanCorrect: humanTotal ? Math.round((humanCorrect / humanTotal) * 100) : 0,
      note: '盲测目标：朋友把 AI 标成 AI 的准确率（aiDetected）≤60% 及格、≤55% 优秀；越低越分不出。',
    },
    null,
    2,
  ),
);
