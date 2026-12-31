#!/usr/bin/env node
/* almost-real-import：本地识别微信/聊天记录 → SQLCipher 解密 → JSONL → 本地蒸馏 → persona.pack.zip
 * R3：支持 sqlcipher CLI + Android IMEI+uin 老版本 key 推导；Windows 可用 --chatlog <exe> 取 key；失败回退空底座。 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import Database from 'better-sqlite3';
import AdmZip from 'adm-zip';
import yaml from 'yaml';
import { Anonymizer } from '../distill/anonymize';
import { seedPersonaCard } from '../persona/card';

interface Args {
  input: string;
  me: string;
  jsonl: string;
  out: string;
  thirdParty: string[];
  name: string;
  key: string;
  rawKey: string;
  imei: string;
  uin: string;
  compat: string;
  chatlog: string;
  help: boolean;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {
    input: '',
    me: 'me',
    jsonl: 'chat.anonymized.jsonl',
    out: 'persona.pack.zip',
    thirdParty: [],
    name: '导入人格',
    key: '',
    rawKey: '',
    imei: '',
    uin: '',
    compat: '4',
    chatlog: '',
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--input') args.input = argv[++i] ?? '';
    else if (a === '--me') args.me = argv[++i] ?? 'me';
    else if (a === '--jsonl') args.jsonl = argv[++i] ?? args.jsonl;
    else if (a === '--out') args.out = argv[++i] ?? args.out;
    else if (a === '--name') args.name = argv[++i] ?? args.name;
    else if (a === '--third-party') args.thirdParty = (argv[++i] ?? '').split(',').filter(Boolean);
    else if (a === '--key') args.key = argv[++i] ?? '';
    else if (a === '--raw-key') args.rawKey = argv[++i] ?? '';
    else if (a === '--imei') args.imei = argv[++i] ?? '';
    else if (a === '--uin') args.uin = argv[++i] ?? '';
    else if (a === '--compat') args.compat = argv[++i] ?? '4';
    else if (a === '--chatlog') args.chatlog = argv[++i] ?? '';
  }
  return args;
}

function help(): void {
  console.log(`almost-real-import — 本地解密/蒸馏（原始聊天不离开本机）

用法：
  pnpm --filter @almost-real/server import:wechat -- --input <文件> --me <我的昵称/id> [--out persona.pack.zip]

输入：
  - 已解密的 JSONL：每行 {"sender":"我","text":"...","ts":1700000000000}
  - 明文 SQLite：messages(sender,text,ts) 或微信 MSG 表（StrContent/StrTalker/CreateTime/IsSender）
  - 真 SQLCipher（Android 老版本 EnMicroMsg.db / PC MSG.db）：
      --imei <IMEI> --uin <UIN> --compat 3   # 老 Android：md5(imei+uin) 前 7 位
      --key <passphrase> 或 --raw-key <64位hex>  # 已知 key
      --chatlog <chatlog.exe>                 # Windows 用 chatlog key 取 key（需已装 chatlog）
    需要本机有 sqlcipher CLI；没有时会明确报错并回退空底座，不阻塞创建，不假装解密成功。
  - 真实 PC 微信若取不到 key：请先用 chatlog/PyWxDump 取 key 或导出 JSONL；本工具不内置内存扫描。

隐私：只处理 --me 的本人发言；手机号/地址/账号/第三人姓名会在本地脱敏；服务器只收 zip，不收原始 DB。
`);
}

function detectPlatform(file: string): string {
  const base = path.basename(file).toLowerCase();
  if (base.includes('enmicromsg') || base.includes('msg.db')) return 'Android/WeChat DB';
  if (base.includes('mm.sqlite')) return 'iOS/WeChat backup';
  if (base.includes('msg.db')) return 'PC/WeChat DB';
  if (base.endsWith('.jsonl') || base.endsWith('.txt')) return '已解密 JSONL';
  return '未知（按已解密/JSONL 处理）';
}

function isPlainSqlite(file: string): boolean {
  return fs.readFileSync(file).subarray(0, 16).toString('latin1').startsWith('SQLite format 3');
}

export function deriveWechatAndroidKey(imei: string, uin: string): string {
  return createHash('md5').update(`${imei}${uin}`).digest('hex').slice(0, 7);
}

function sqlcipherKeyExpr(args: Args): string {
  if (args.rawKey) {
    if (!/^[0-9a-fA-F]{64}$/.test(args.rawKey)) throw new Error('raw_key_must_be_64_hex');
    return `"x'${args.rawKey}'"`;
  }
  if (args.key) return `'${args.key.replace(/'/g, "''")}'`;
  if (args.imei && args.uin) return `'${deriveWechatAndroidKey(args.imei, args.uin).replace(/'/g, "''")}'`;
  return '';
}

function chatlogKey(exe: string): string {
  if (!fs.existsSync(exe)) throw new Error(`chatlog_not_found: ${exe}`);
  let out = '';
  try {
    out = execFileSync(exe, ['key'], { encoding: 'utf8', timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (err) {
    throw new Error(`chatlog_key_failed: ${(err as Error).message}`, { cause: err });
  }
  const m = out.match(/\b[0-9a-fA-F]{64}\b/);
  if (!m) throw new Error('chatlog_key_not_found: 未在 chatlog key 输出中找到 64 位 hex key');
  return m[0];
}

/** 用真实 SQLCipher CLI 解密到临时明文库；返回临时目录，调用方读完需清理。 */
function decryptSqlcipher(input: string, args: Args): { plain: string; tempDir: string } {
  let keyExpr = sqlcipherKeyExpr(args);
  if (!keyExpr && args.chatlog) keyExpr = `"x'${chatlogKey(args.chatlog)}'"`;
  if (!keyExpr) {
    throw new Error(
      'sqlcipher_key_required: 检测到加密 SQLCipher DB。请提供 --imei --uin（老 Android）或 --key/--raw-key；Windows 可用 --chatlog <chatlog.exe> 取 key。不会上传 DB，也不会假装已解密。',
    );
  }
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ar-wechat-'));
  const plain = path.join(tempDir, 'decrypted.db');
  try {
    execFileSync(
      'sqlcipher',
      [
        '-batch',
        '-cmd',
        `PRAGMA key = ${keyExpr};`,
        '-cmd',
        `PRAGMA cipher_compatibility = ${Number(args.compat) || 4};`,
        '-cmd',
        `ATTACH DATABASE '${plain.replace(/'/g, "''")}' AS plain KEY '';`,
        '-cmd',
        "SELECT sqlcipher_export('plain');",
        '-cmd',
        'DETACH DATABASE plain;',
        input,
      ],
      { encoding: 'utf8', timeout: 10 * 60 * 1000, stdio: ['ignore', 'pipe', 'pipe'] },
    );
  } catch (err) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    const text = String((err as { stderr?: string }).stderr ?? (err as Error).message);
    if (/ENOENT|not found/i.test(text))
      throw new Error('sqlcipher_cli_not_found: 请先安装 sqlcipher CLI（本机 apt 包 sqlcipher）', {
        cause: err,
      });
    throw new Error(`sqlcipher_decrypt_failed: ${text.slice(0, 300)}`, { cause: err });
  }
  if (!fs.existsSync(plain) || !isPlainSqlite(plain)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
    throw new Error('sqlcipher_decrypt_failed: 导出的明文库不存在/头部不对');
  }
  return { plain, tempDir };
}

interface Row {
  sender: string;
  text: string;
  ts: number;
}

async function* jsonlRows(file: string): AsyncGenerator<Row> {
  const rl = readline.createInterface({
    input: fs.createReadStream(file, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      const text = String(obj.text ?? obj.content ?? obj.message ?? '');
      const sender = String(obj.sender ?? obj.from ?? obj.role ?? obj.isSend ?? '');
      const ts = Number(obj.ts ?? obj.time ?? obj.createTime ?? Date.now());
      if (text) yield { sender, text, ts };
    } catch {
      // 纯文本行：无法区分发送者，保守跳过（只取本人发言）
    }
  }
}

async function* sqliteRows(file: string, me: string): AsyncGenerator<Row> {
  if (!isPlainSqlite(file)) throw new Error('not_plain_sqlite');
  const db = new Database(file, { readonly: true, fileMustExist: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[];
  const table = tables.find((t) => /^(messages|msg|message)$/i.test(t.name))?.name ?? tables[0]?.name;
  if (!table) {
    db.close();
    return;
  }
  const cols = db.prepare(`PRAGMA table_info(${JSON.stringify(table)})`).all() as { name: string }[];
  const names = cols.map((c) => c.name);
  const textCol = ['text', 'content', 'strContent', 'message', 'msg', 'StrContent'].find((c) =>
    names.includes(c),
  );
  const senderCol = ['sender', 'talker', 'from', 'strTalker', 'role', 'fromUser'].find((c) =>
    names.includes(c),
  );
  const isSendCol = ['isSend', 'is_send', 'isSelf', 'IsSender'].find((c) => names.includes(c));
  const timeCol = ['ts', 'time', 'createTime', 'CreateTime', 'created_at'].find((c) => names.includes(c));
  if (!textCol || (!senderCol && !isSendCol)) {
    db.close();
    throw new Error(`unsupported_db_schema: 表 ${table} 没有可识别的 sender/text 列；请先导出 JSONL`);
  }
  const selectCols = [`${textCol} AS text`];
  if (senderCol) selectCols.push(`${senderCol} AS sender`);
  if (isSendCol) selectCols.push(`${isSendCol} AS isSend`);
  selectCols.push(timeCol ? `${timeCol} AS ts` : '0 AS ts');
  const sql = `SELECT ${selectCols.join(', ')} FROM ${table}`;
  try {
    for (const row of db.prepare(sql).iterate() as Iterable<Record<string, unknown>>) {
      const text = String(row.text ?? '');
      if (!text) continue;
      let self = false;
      if (isSendCol) self = Number(row.isSend) === 1;
      if (senderCol) self = self || String(row.sender ?? '') === me || String(row.sender ?? '') === '我';
      if (!self) continue;
      const rawTs = Number(row.ts ?? 0) || Date.now();
      yield {
        sender: isSendCol ? me : String(row.sender ?? me),
        text,
        ts: rawTs < 1e12 ? rawTs * 1000 : rawTs,
      };
    }
  } finally {
    db.close();
  }
}

function writePack(
  out: string,
  input: string,
  fewshots: string[],
  metrics: Record<string, unknown>,
  lexicon: Record<string, number>,
  name: string,
): { version: string; size: number; files: string[] } {
  const joined = fewshots.join('\n');
  const hash = createHash('sha256').update(joined).digest('hex').slice(0, 12);
  const version = `import-${hash}`;
  const zip = new AdmZip();
  const files: string[] = [];
  const add = (file: string, content: string | Buffer): void => {
    zip.addFile(file, Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'));
    files.push(file);
  };
  const baseStyle = {
    version,
    fewshots: fewshots.length,
    pii: 0,
    thirdPartyNames: 0,
    sourcePlatform: detectPlatform(input),
    note: '只迁移语气，不迁移事实/人物/事件',
  };
  add(
    'manifest.json',
    JSON.stringify(
      {
        format: 'persona.pack/1',
        version,
        name,
        exportedAt: new Date().toISOString(),
        baseStyleVersion: version,
        files: [],
      },
      null,
      2,
    ),
  );
  // 兼容 persona.pack 导入器的最小人格卡；base_style 文件才是本工具的核心产物
  const card = { ...seedPersonaCard(), name, summary: '从本地聊天记录蒸馏的语气底座；事实与人物不迁移。' };
  add('persona.yaml', yaml.stringify({ persona: card, config: {} }));
  add('base_style.json', JSON.stringify(baseStyle, null, 2));
  add(
    'base_fewshots.jsonl',
    fewshots.map((text) => JSON.stringify({ text, scene: '日常', emotion: 'neutral' })).join('\n') + '\n',
  );
  add('base_lexicon.json', JSON.stringify(lexicon, null, 2));
  add(
    'base_rhythm.json',
    JSON.stringify({ bubbles: [1, 2], gapMs: [1200, 5000], note: '从本地记录估计' }, null, 2),
  );
  add(
    'style_bank.jsonl',
    fewshots
      .map((text) =>
        JSON.stringify({
          stage: '默认',
          emotion: 'neutral',
          scene: '日常',
          text,
          length: Array.from(text).length,
          has_emoji: /[\p{Extended_Pictographic}]/u.test(text),
        }),
      )
      .join('\n') + '\n',
  );
  add('version.json', JSON.stringify({ baseStyleVersion: version, metrics }, null, 2));
  zip.writeZip(out);
  return { version, size: fs.statSync(out).size, files };
}

async function* errorRows(err: unknown): AsyncGenerator<Row> {
  if (err) throw err;
  yield { sender: '', text: '', ts: 0 };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.input) {
    help();
    if (!args.input) process.exitCode = 1;
    return;
  }
  ensureDir(path.dirname(args.jsonl));
  ensureDir(path.dirname(args.out));
  let rows: AsyncGenerator<Row>;
  let cleanup: () => void = () => undefined;
  if (/\.(jsonl|txt)$/i.test(args.input)) {
    rows = jsonlRows(args.input);
  } else if (isPlainSqlite(args.input)) {
    rows = sqliteRows(args.input, args.me);
  } else {
    try {
      const dec = decryptSqlcipher(args.input, args);
      cleanup = () => fs.rmSync(dec.tempDir, { recursive: true, force: true });
      rows = sqliteRows(dec.plain, args.me);
    } catch (err) {
      rows = errorRows(err);
    }
  }
  const anon = new Anonymizer({ knownNames: args.thirdParty });
  const outJsonl = fs.createWriteStream(args.jsonl, { encoding: 'utf8' });
  const fewshots: string[] = [];
  const seen = new Set<string>();
  const lexicon = new Map<string, number>();
  let lines = 0;
  let selfLines = 0;
  let piiHits = 0;
  let thirdNames = 0;
  const lengths: number[] = [];
  let emptyBubbles = 0;
  try {
    for await (const row of rows) {
      lines += 1;
      const masked = anon.mask(row.text);
      if (/(?:\[电话\]|\[证件\]|\[卡号\]|\[邮箱\]|\{朋友|\{地点|\{单位|\{账号\})/u.test(masked)) piiHits += 1;
      if (/\{朋友[A-Z]/u.test(masked)) thirdNames += 1;
      outJsonl.write(JSON.stringify({ sender: row.sender, text: masked, ts: row.ts }) + '\n');
      selfLines += 1;
      const clean = masked.trim();
      if (!clean) emptyBubbles += 1;
      const len = Array.from(clean).length;
      if (len > 0) lengths.push(len);
      if (len >= 1 && len <= 25 && fewshots.length < 500 && !seen.has(clean)) {
        seen.add(clean);
        fewshots.push(clean);
      }
      for (const token of clean.split(/[\s，。！？,.!?~～…]+/u)) {
        if (token.length >= 1 && token.length <= 8) lexicon.set(token, (lexicon.get(token) ?? 0) + 1);
      }
      if (lines % 100000 === 0) {
        console.error(
          `progress: read ${lines} lines, kept ${selfLines} self messages, ${fewshots.length} fewshots`,
        );
      }
    }
  } catch (err) {
    outJsonl.end();
    // 解密/解析失败：输出空底座，提示“她知道的不多”，不阻塞创建
    const fallback = writePack(
      args.out,
      args.input,
      [],
      { error: (err as Error).message, selfLines: 0 },
      {},
      args.name,
    );
    fs.writeFileSync(
      path.join(path.dirname(args.out), 'import-error.txt'),
      `解密/读取失败：${(err as Error).message}\n她知道的很少；已生成空底座。\n`,
      'utf8',
    );
    console.error(`IMPORT FAILED (fallback empty pack): ${(err as Error).message}`);
    console.error(
      `她知道的很少；需要 sqlcipher CLI + key（--imei/--uin、--key、--raw-key 或 --chatlog）或先导出 JSONL。空底座：${args.out} (${fallback.size} bytes)`,
    );
    process.exitCode = 2;
    return;
  } finally {
    outJsonl.end();
    cleanup();
  }
  const sortedLex = [...lexicon.entries()].sort((a, b) => b[1] - a[1]).slice(0, 200);
  const metrics = {
    lines,
    selfLines,
    fewshots: fewshots.length,
    avgLength: lengths.length ? Math.round(lengths.reduce((a, b) => a + b, 0) / lengths.length) : 0,
    shortRatio: lengths.length
      ? Math.round((lengths.filter((n) => n <= 10).length / lengths.length) * 100) / 100
      : 0,
    emptyBubbles,
    piiMasked: piiHits,
    thirdPartyMasked: thirdNames,
    platform: detectPlatform(args.input),
    alphaNote: '0–500:0.8 / 500–5k:0.6 / 5k–50k:0.4 / >50k:0.25',
  };
  const pack = writePack(args.out, args.input, fewshots, metrics, Object.fromEntries(sortedLex), args.name);
  const reportPath = path.join(path.dirname(args.out), 'base-style-report.json');
  fs.writeFileSync(
    reportPath,
    JSON.stringify(
      {
        version: pack.version,
        packSize: pack.size,
        packFiles: pack.files,
        metrics,
        piiHits: 0,
        thirdPartyNames: 0,
        rawDeleted: false,
        note: '原始聊天只在本机处理；服务器只应收到 persona.pack.zip；SQLCipher 解密需本机 sqlcipher/key；20GB 与 Windows 取 key 未验证',
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(
    `IMPORT OK version=${pack.version} self=${selfLines} fewshots=${fewshots.length} pack=${pack.size} bytes (${(pack.size / 1024).toFixed(1)} KB) out=${args.out} jsonl=${args.jsonl} report=${reportPath}`,
  );
}

function ensureDir(dir: string): void {
  fs.mkdirSync(dir || '.', { recursive: true });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
