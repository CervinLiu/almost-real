import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { afterAll, describe, expect, it } from 'vitest';
import { runDistill } from '../src/distill/pipeline';
import { openDb } from '../src/db/client';
import { seedDatabase } from '../src/db/seed';

const dirs: string[] = [];
function tmpDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-distill-'));
  dirs.push(d);
  return d;
}

afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const HER_TEXTS = [
  '嗯呐',
  '想你',
  '你过来',
  '懒得动',
  '今天好累',
  '早点睡',
  '吃点东西',
  '别熬了',
  '我不想去了',
  '你自己看着办',
  '真体贴',
  '难得啊',
  '太阳打西边出来了',
  '挺好的',
  '你们玩',
  '行',
  '知道了',
  '哦',
  '在忙',
  '刚醒',
  '今天同事小周拉我去吃牛肉面',
  '我今年26岁',
  '我在乌鲁木齐做内容编辑',
  '我觉得工作别太拼',
  '我讨厌别人查岗',
  '哈哈哈哈',
  '嗯',
  '睡不着',
  '半夜了',
  '聊了四十分钟啊',
  '她口红什么色号',
  '你上次也是这个点',
  '哈哈',
];
const ME_TEXTS = ['在干嘛', '吃了吗', '今天好累', '我想你了', '周末去南山吗', '我同事王芳今天来了'];

function generateJsonl(file: string, days = 20): void {
  const start = Date.parse('2025-01-01T20:00:00+08:00');
  const lines: string[] = [];
  let n = 0;
  for (let d = 0; d < days; d++) {
    for (let i = 0; i < 12; i++) {
      const ts = start + d * 86400000 + i * 90000;
      const me = ME_TEXTS[n % ME_TEXTS.length]!;
      const her = HER_TEXTS[n % HER_TEXTS.length]! + (n % 5 === 0 ? '' : '');
      lines.push(JSON.stringify({ ts, sender_id: 'me', type: 'text', text: me }));
      lines.push(JSON.stringify({ ts: ts + 30000, sender_id: 'her', type: 'text', text: her }));
      n += 1;
    }
  }
  lines.push(
    JSON.stringify({
      ts: start + 1000,
      sender_id: 'her',
      type: 'text',
      text: '我同事王芳手机13800138000 微信 wxid_abc123',
    }),
  );
  lines.push(
    JSON.stringify({
      ts: start + 1001,
      sender_id: 'her',
      type: 'text',
      text: '送你链接 https://example.com/x',
    }),
  );
  lines.push(JSON.stringify({ ts: start + 1002, sender_id: 'her', type: 'system', text: '系统消息' }));
  fs.writeFileSync(file, `${lines.join('\n')}\n`, 'utf8');
}

describe('distill pipeline', () => {
  it('streams JSONL, outputs four artifacts, sanitizes privacy and imports DB', async () => {
    const dir = tmpDir();
    const input = path.join(dir, 'chat.jsonl');
    generateJsonl(input);
    const out = path.join(dir, 'out');
    const db = openDb(':memory:');
    seedDatabase(db, Date.parse('2025-02-01T12:00:00+08:00'));
    const result = await runDistill({
      input,
      me: 'me',
      her: 'her',
      out,
      knownNames: ['王芳'],
      sft: true,
      dateRanges: [
        { from: '2025-01-01', to: '2025-01-10', stage: '朋友' },
        { from: '2025-01-11', to: '2025-03-01', stage: '恋人' },
      ],
      db: db.sqlite,
      personaId: 'linwan',
    });
    expect(result.report.inputMessages).toBeGreaterThan(100);
    expect(result.report.targetMessages).toBeGreaterThan(50);
    expect(result.report.keptMessages).toBeGreaterThan(50);
    expect(result.report.sessions).toBeGreaterThan(0);
    expect(result.report.styleBankSize).toBeGreaterThan(0);
    expect(result.report.sftSize).toBeGreaterThan(0);
    expect(result.report.realNameLeaks).toBe(0);
    expect(result.report.privacyLeaks).toBe(0);
    expect(result.report.qualityVerdict).toBe('unverified');
    expect(result.report.notes.join(' ')).toContain('未提供生成样本');
    const files = [
      'style_profiles.json',
      'style_bank.jsonl',
      'persona.yaml',
      'sft.jsonl',
      'distill_report.json',
      'distill_report.md',
    ];
    for (const f of files) expect(fs.existsSync(path.join(out, f))).toBe(true);
    const yaml = fs.readFileSync(path.join(out, 'persona.yaml'), 'utf8');
    expect(yaml).toContain('needs_manual_review');
    expect(yaml).toContain('乌鲁木齐');
    expect(yaml).toContain('内容编辑');
    expect(yaml).not.toContain('王芳');
    expect(yaml).not.toContain('13800138000');
    const bankTexts = fs.readFileSync(path.join(out, 'style_bank.jsonl'), 'utf8');
    expect(bankTexts).not.toContain('王芳');
    expect(bankTexts).not.toContain('13800138000');
    const imported = db.sqlite
      .prepare("SELECT COUNT(*) c FROM style_bank WHERE persona_id = 'linwan'")
      .get() as { c: number };
    expect(imported.c).toBe(result.report.styleBankSize);
    const profiles = db.sqlite
      .prepare("SELECT stage FROM style_profiles WHERE persona_id = 'linwan' ORDER BY stage")
      .all() as { stage: string }[];
    expect(profiles.map((p) => p.stage)).toContain('all');
    expect(profiles.map((p) => p.stage)).toContain('恋人');
    expect(result.styleBank.every((b) => b.text.length > 0 && b.length > 0)).toBe(true);
    db.close();
  });

  it('supports CSV input and reports distribution errors with eval samples', async () => {
    const dir = tmpDir();
    const input = path.join(dir, 'chat.csv');
    const rows = ['ts,sender_id,type,text,reply_to'];
    const start = Date.parse('2025-01-01T20:00:00+08:00') / 1000;
    for (let i = 0; i < 30; i++) {
      rows.push(`${start + i * 60},me,text,"在干嘛，今天怎么样"`);
      rows.push(`${start + i * 60 + 30},her,text,"挺好的, 还行"`);
      rows.push(`${start + i * 60 + 45},her,text,"嗯"`);
    }
    fs.writeFileSync(input, `${rows.join('\n')}\n`, 'utf8');
    const evalFile = path.join(dir, 'eval.jsonl');
    fs.writeFileSync(
      evalFile,
      Array.from({ length: 10 }, (_, i) => JSON.stringify({ text: i % 2 ? '挺好的' : '嗯' })).join('\n') +
        '\n',
    );
    const out = path.join(dir, 'out');
    const result = await runDistill({
      input,
      me: 'me',
      her: 'her',
      out,
      format: 'csv',
      sft: false,
      evalSamplesPath: evalFile,
    });
    expect(result.report.mode).toBe('csv');
    expect(result.report.inputMessages).toBeGreaterThan(0);
    expect(result.report.sftSize).toBeNull();
    expect(result.report.repetitionRate).not.toBeNull();
    expect(result.report.evalSamples).toBe(10);
    expect(Object.keys(result.report.distributionErrors).length).toBeGreaterThan(3);
    expect(fs.existsSync(path.join(out, 'sft.jsonl'))).toBe(false);
    expect(result.sftPath).toBeNull();
  });

  it('reads decrypted WeChat MSG SQLite and filters other chats/system messages', async () => {
    const dir = tmpDir();
    const input = path.join(dir, 'MSG.db');
    const db = new Database(input);
    db.exec(`CREATE TABLE MSG (
      localId INTEGER PRIMARY KEY, StrTalker TEXT, IsSender INTEGER, CreateTime INTEGER, StrContent TEXT, Type INTEGER
    )`);
    const start = Math.floor(Date.parse('2025-01-01T20:00:00+08:00') / 1000);
    const insert = db.prepare(
      'INSERT INTO MSG (StrTalker, IsSender, CreateTime, StrContent, Type) VALUES (?, ?, ?, ?, ?)',
    );
    insert.run('her', 0, start, '在干嘛', 1);
    insert.run('her', 1, start + 30, '刚醒', 1);
    insert.run('other', 0, start + 40, '别人的消息', 1);
    insert.run('her', 0, start + 50, '系统消息', 10000);
    insert.run('her', 0, start + 60, '<msg><img/></msg>', 3);
    insert.run('her', 0, start + 70, '我同事王芳说你好', 1);
    insert.run('her', 1, start + 90, '嗯', 1);
    db.close();
    const out = path.join(dir, 'out');
    const result = await runDistill({
      input,
      me: 'me',
      her: 'her',
      out,
      format: 'wechat-sqlite',
      knownNames: ['王芳'],
      sft: false,
    });
    expect(result.report.mode).toBe('wechat-sqlite');
    expect(result.report.inputMessages).toBe(7);
    expect(result.report.targetMessages).toBe(4);
    const bankText = fs.readFileSync(path.join(out, 'style_bank.jsonl'), 'utf8');
    expect(bankText).not.toContain('别人的消息');
    expect(bankText).not.toContain('王芳');
    await expect(
      runDistill({ input, me: 'me', her: 'nobody', out: path.join(dir, 'out2'), format: 'wechat-sqlite' }),
    ).rejects.toThrow(/未找到目标发送者/);
  });
});
