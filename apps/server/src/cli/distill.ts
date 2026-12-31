import path from 'node:path';
import { config } from '../config';
import { openDb } from '../db/client';
import { seedDatabase } from '../db/seed';
import { PERSONA_ID } from '../persona/card';
import { runDistill, type DistillDateRange } from '../distill/pipeline';

interface Args {
  [key: string]: string | boolean | undefined;
}

function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    if (
      key === 'no-sft' ||
      key === 'no-import' ||
      key === 'purge-input' ||
      key === 'keep-temp' ||
      key === 'help'
    ) {
      out[key] = true;
      continue;
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) {
      out[key] = true;
    } else {
      out[key] = value;
      i += 1;
    }
  }
  return out;
}

function parseStageMap(raw: string | undefined): DistillDateRange[] | undefined {
  if (!raw) return undefined;
  return raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [range, stage] = part.split('=');
      const [from, to] = (range ?? '').split('..');
      if (!from || !to || !stage)
        throw new Error(`stage-map 格式错误：${part}（应为 YYYY-MM-DD..YYYY-MM-DD=阶段）`);
      return { from, to, stage };
    });
}

function usage(): void {
  console.log(`用法：
  pnpm distill --input <MSG.db|chat.jsonl|chat.csv> --me <我的id> --her <她的id> --out <输出目录> [选项]

选项：
  --format wechat-sqlite|jsonl|csv  指定输入格式（默认按扩展名识别）
  --names "张三,李四"               额外指定需要脱敏的真名（建议提供）
  --stage-map "2023-01-01..2023-06-01=陌生,2023-06-02..2024-01-01=朋友"
  --no-sft                          不生成 sft.jsonl
  --eval-samples <file.jsonl>       100 条生成样本，用于计算分布误差与复述率
  --no-import                       不写入本地 SQLite（style_profiles/style_bank）
  --keep-temp                       保留 .distill-tmp.sqlite
  --purge-input                     成功后删除原始输入文件（危险，需明确指定）
  --max-bank <n>                    风格库上限（默认 2000）
`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.input || !args.me || !args.her || !args.out) {
    usage();
    process.exitCode = args.help ? 0 : 1;
    return;
  }
  const input = path.resolve(String(args.input));
  const out = path.resolve(String(args.out));
  const names = args.names
    ? String(args.names)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;
  let dbHandle: ReturnType<typeof openDb> | null = null;
  if (!args['no-import']) {
    dbHandle = openDb(config.databasePath);
    seedDatabase(dbHandle, Date.now());
  }
  const result = await runDistill({
    input,
    me: String(args.me),
    her: String(args.her),
    out,
    format: args.format as 'wechat-sqlite' | 'jsonl' | 'csv' | undefined,
    dateRanges: parseStageMap(args['stage-map'] ? String(args['stage-map']) : undefined),
    knownNames: names,
    sft: !args['no-sft'],
    evalSamplesPath: args['eval-samples'] ? path.resolve(String(args['eval-samples'])) : undefined,
    keepTemp: Boolean(args['keep-temp']),
    purgeInput: Boolean(args['purge-input']),
    maxStyleBank: args['max-bank'] ? Number.parseInt(String(args['max-bank']), 10) : undefined,
    db: dbHandle?.sqlite,
    personaId: dbHandle ? PERSONA_ID : undefined,
    onProgress: (records, phase) => {
      if (records % 100000 === 0) console.error(`[distill] ${phase} ${records}`);
    },
  });
  console.log(
    JSON.stringify(
      {
        msg: 'distill_done',
        out,
        report: result.report,
        files: [
          'style_profiles.json',
          'style_bank.jsonl',
          'persona.yaml',
          result.sftPath ? 'sft.jsonl' : '(sft skipped)',
          'distill_report.md',
          'distill_report.json',
        ],
        importedToDb: Boolean(dbHandle),
      },
      null,
      2,
    ),
  );
  dbHandle?.close();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
