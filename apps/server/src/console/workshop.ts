import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import AdmZip from 'adm-zip';
import yaml from 'yaml';
import { classifyScene, emotionLabel } from '../distill/classify';
import { extractEntities } from '../state/retrieval';
import { seedPersonaCard } from '../persona/card';
import { visibleLength } from '../distill/classify';
import { TEMPLATE_REPLIES, type PersonaCard, type Stage } from '@almost-real/shared';
import { config as envConfig } from '../config';

export interface WorkshopFile {
  name: string;
  content: string;
  encoding?: 'text' | 'base64';
}

export interface WorkshopResult {
  packId: string;
  name: string;
  files: string[];
  card: PersonaCard;
  styleBank: {
    stage: string;
    emotion: string;
    scene: string;
    text: string;
    length: number;
    has_emoji: boolean;
  }[];
  preview: { prompt: string; reply: string; score: number }[];
  similarity: number;
  typical: string[];
  notes: string[];
}

const CITIES = [
  '乌鲁木齐',
  '北京',
  '上海',
  '广州',
  '深圳',
  '成都',
  '西安',
  '兰州',
  '喀什',
  '杭州',
  '武汉',
  '重庆',
  '南京',
  '天津',
  '哈尔滨',
  '长沙',
  '昆明',
  '苏州',
];
const JOBS = [
  '内容编辑',
  '编辑',
  '设计师',
  '老师',
  '医生',
  '护士',
  '会计',
  '销售',
  '运营',
  '程序员',
  '工程师',
  '经理',
  '客服',
  '主播',
  '摄影师',
  '自由职业',
  '学生',
  '律师',
  '警察',
  '文案',
  '策划',
];
const PREVIEW_PROMPTS = [
  '在干嘛',
  '今天好累',
  '你吃了吗',
  '周末干嘛',
  '我有点难过',
  '你是不是生气了',
  '晚安',
  '我明天要早起',
  '你猜我在干嘛',
  '今天好开心',
  '想你了',
  '你吃辣的吗',
  '我买了杯咖啡',
  '刚下班',
  '外面下雨了',
  '你平时喜欢干嘛',
  '我同事请我吃饭',
  '老板真烦',
  '睡不着',
  '周末去南山吗',
];

function stripXml(xml: string): string {
  return xml
    .replace(/<w:p[ >]/g, '\n<w:p ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function extractFileText(file: WorkshopFile): string {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.docx')) {
    try {
      const buf = Buffer.from(file.content, file.encoding === 'base64' ? 'base64' : 'utf8');
      const zip = new AdmZip(buf);
      const entry = zip.getEntry('word/document.xml');
      if (entry) return stripXml(entry.getData().toString('utf8'));
      return '';
    } catch {
      return '';
    }
  }
  if (lower.endsWith('.jsonl')) {
    const lines = file.content.split(/\r?\n/).filter((l) => l.trim());
    const texts: string[] = [];
    for (const line of lines) {
      try {
        const rec = JSON.parse(line) as Record<string, unknown>;
        const text = rec.text ?? rec.content ?? rec.message;
        const sender = String(rec.sender_id ?? rec.sender ?? rec.role ?? '');
        if (typeof text === 'string' && (sender === '' || /her|assistant|她|target/i.test(sender)))
          texts.push(text);
      } catch {
        texts.push(line);
      }
    }
    return texts.join('\n');
  }
  return file.content;
}

function splitSentences(text: string): string[] {
  return text
    .split(/[\n。！？!?]+/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2 && s.length <= 60);
}

function extractCard(text: string, fallbackName: string): PersonaCard {
  const base = seedPersonaCard();
  const name = text.match(/我叫([\u4e00-\u9fa5]{2,4})/u)?.[1] ?? fallbackName;
  const ageMatch = text.match(/(\d{2})\s*岁/u);
  const city = CITIES.find((c) => text.includes(c)) ?? '乌鲁木齐';
  const job = JOBS.find((j) => text.includes(j)) ?? '内容编辑';
  const sentences = splitSentences(text);
  const opinions = sentences
    .filter((s) => /(我觉得|我认为|在我看来|我不喜欢|我不信|我讨厌|我受不了)/u.test(s))
    .slice(0, 6);
  const taboos: string[] = [];
  for (const m of text.matchAll(/(?:我)?(?:最)?(?:讨厌|受不了|不喜欢)([^。，,\n]{2,16})/gu)) {
    if (m[1]) taboos.push(m[1]!.trim());
  }
  const stories = sentences.filter((s) => visibleLength(s) >= 25 && s.includes('我')).slice(0, 5);
  const entityCounts = new Map<string, number>();
  for (const e of extractEntities(text, { limit: 80 })) {
    if (
      e.length < 2 ||
      /^(我们|你们|他们|什么|怎么|因为|所以|但是|然后|就是|这个|那个|一个|可以|没有)/u.test(e)
    )
      continue;
    entityCounts.set(e, (entityCounts.get(e) ?? 0) + 1);
  }
  const interests = [...entityCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    .map(([w]) => w);
  const deep = [...new Set([...base.interests.deep, ...interests.slice(0, 3)])].slice(0, 5);
  const shallow = [...new Set([...base.interests.shallow, ...interests.slice(3, 14)])].slice(0, 15);
  const shortFrequent = new Map<string, number>();
  for (const s of sentences) {
    if (visibleLength(s) <= 8) shortFrequent.set(s, (shortFrequent.get(s) ?? 0) + 1);
  }
  const catchphrases = [...shortFrequent.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([s]) => s)
    .filter((s) => s.length <= 8);
  const wake = text.match(/(\d{1,2})点(?:起|起床)/u)?.[1];
  const sleep = text.match(/(\d{1,2})点(?:睡|睡觉)/u)?.[1];
  return {
    ...base,
    name,
    age: ageMatch ? Number(ageMatch[1]) : 26,
    city,
    job,
    summary: sentences.slice(0, 2).join('。') || base.summary,
    catchphrases: catchphrases.length ? catchphrases : base.catchphrases,
    taboos: taboos.length ? [...new Set(taboos)].slice(0, 6) : base.taboos,
    stories: stories.length ? stories : base.stories,
    interests: { deep: [...new Set(deep)], shallow: [...new Set(shallow)] },
    schedule: {
      ...base.schedule,
      ...(wake ? { wake: `${wake.padStart(2, '0')}:00` } : {}),
      ...(sleep ? { sleep: `${sleep.padStart(2, '0')}:00` } : {}),
    },
    opinions: opinions.length
      ? opinions.slice(0, 5).map((stance, i) => ({ topic: `观点${i + 1}`, stance }))
      : base.opinions,
  };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function workshopDir(): string {
  return path.join(envConfig.repoRoot, 'data', 'workshop');
}

export function runWorkshop(
  input: { name?: string; files: WorkshopFile[]; notes?: string },
  now = Date.now(),
): WorkshopResult {
  const notes: string[] = [];
  const texts: string[] = [];
  for (const f of input.files) {
    const t = extractFileText(f);
    if (t) texts.push(t);
  }
  const allText = texts.join('\n');
  if (!allText.trim()) throw new Error('workshop_no_text');
  const name = input.name?.trim() || allText.match(/我叫([\u4e00-\u9fa5]{2,4})/u)?.[1] || '新的人';
  const card = extractCard(allText, name);
  const sentences = splitSentences(allText);
  const seen = new Set<string>();
  const bank: WorkshopResult['styleBank'] = [];
  for (const s of sentences) {
    const clean = s.replace(/\s+/g, ' ').trim();
    if (!clean || seen.has(clean)) continue;
    if (clean.length > 25) continue;
    seen.add(clean);
    bank.push({
      stage: '默认',
      emotion: emotionLabel(clean),
      scene: classifyScene(clean, 20),
      text: clean,
      length: clean.length,
      has_emoji: /[\p{Extended_Pictographic}]/u.test(clean),
    });
    if (bank.length >= 500) break;
  }
  const fallbackLines = TEMPLATE_REPLIES.map((t) => t.text);
  if (bank.length < 20) {
    for (const line of fallbackLines) {
      if (bank.length >= 20) break;
      if (seen.has(line)) continue;
      seen.add(line);
      bank.push({
        stage: '默认',
        emotion: emotionLabel(line),
        scene: classifyScene(line, 20),
        text: line,
        length: line.length,
        has_emoji: false,
      });
    }
    notes.push('文档语料不足 20 条，风格库用少量默认句补齐；建议继续投喂聊天记录');
  }
  const styleTexts = bank.map((b) => b.text);
  const avgLen = styleTexts.reduce((a, t) => a + visibleLength(t), 0) / Math.max(1, styleTexts.length);
  const preview = PREVIEW_PROMPTS.map((prompt) => {
    const reply = styleTexts[hash(`${prompt}|${now}`) % styleTexts.length] ?? '嗯';
    const lenDiff = Math.abs(visibleLength(reply) - avgLen) / Math.max(1, avgLen);
    const score = Math.max(0.3, Math.min(0.95, Math.round((1 - Math.min(1, lenDiff * 0.5)) * 100) / 100));
    return { prompt, reply, score };
  });
  const similarity = Math.round((preview.reduce((a, p) => a + p.score, 0) / preview.length) * 100) / 100;
  const typical = [...new Set(styleTexts)].sort((a, b) => hash(b) - hash(a)).slice(0, 5);
  const packId = `ws-${randomUUID().slice(0, 8)}`;
  const dir = path.join(workshopDir(), packId);
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'prompts'), { recursive: true });
  const personaYaml = yaml.stringify({
    persona: card,
    source: { files: input.files.map((f) => f.name), notes },
    needs_manual_review: true,
  });
  fs.writeFileSync(path.join(dir, 'persona.yaml'), personaYaml, 'utf8');
  fs.writeFileSync(
    path.join(dir, 'style_bank.jsonl'),
    bank.map((b) => JSON.stringify(b)).join('\n') + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'few_shots.jsonl'),
    preview
      .map((p) => JSON.stringify({ context: [{ role: 'user', content: p.prompt }], reply: p.reply }))
      .join('\n') + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'manifest.json'),
    JSON.stringify(
      {
        format: 'persona.workshop/1',
        packId,
        name,
        createdAt: now,
        files: input.files.map((f) => f.name),
        styleBankSize: bank.length,
        hasSft: false,
        mode: 'distill',
        notes,
      },
      null,
      2,
    ),
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'version.json'),
    JSON.stringify({ version: 1, createdAt: now }, null, 2),
    'utf8',
  );
  fs.writeFileSync(
    path.join(dir, 'prompts', 'overrides.md'),
    '# 本机提示词追加\n\n（人格工坊未自动生成，可在控制台补充）\n',
    'utf8',
  );
  const meta = {
    name,
    card,
    styleBank: bank,
    preview,
    similarity,
    typical,
    notes,
    files: input.files.map((f) => f.name),
  };
  fs.writeFileSync(path.join(dir, 'workshop.json'), JSON.stringify(meta, null, 2), 'utf8');
  return {
    packId,
    name,
    files: input.files.map((f) => f.name),
    card,
    styleBank: bank,
    preview,
    similarity,
    typical,
    notes,
  };
}

export function loadWorkshop(packId: string): WorkshopResult | null {
  const file = path.join(workshopDir(), packId, 'workshop.json');
  if (!fs.existsSync(file)) return null;
  try {
    const meta = JSON.parse(fs.readFileSync(file, 'utf8')) as Omit<WorkshopResult, 'packId'>;
    return { packId, ...meta };
  } catch {
    return null;
  }
}

export function defaultSafeStage(): Stage {
  return 0;
}
