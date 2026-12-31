import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

// 时区固定为 Asia/Shanghai（中国无夏令时，用固定 +08:00 计算）
process.env.TZ = 'Asia/Shanghai';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(here, '../../..');
dotenv.config({ path: path.join(REPO_ROOT, '.env') });

function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  return Number.isFinite(n) ? n : fallback;
}
function envFloat(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : fallback;
}

export function legacyCreateEnabled(): boolean {
  return process.env.ALLOW_LEGACY_CREATE === '1' || process.env.NODE_ENV === 'test';
}

export const config = {
  repoRoot: REPO_ROOT,
  host: process.env.HOST ?? '127.0.0.1',
  port: envInt('PORT', 8787),
  databasePath: path.resolve(REPO_ROOT, process.env.DATABASE_PATH ?? './data/companion.sqlite'),
  artifactsDir: path.resolve(REPO_ROOT, process.env.ARTIFACTS_DIR ?? './artifacts'),
  llm: {
    provider: process.env.LLM_PROVIDER ?? 'mock',
    baseUrl: process.env.LLM_BASE_URL ?? 'https://api.deepseek.com',
    apiKey: process.env.LLM_API_KEY ?? '',
    model: process.env.LLM_MODEL ?? 'deepseek-flash',
    timeoutMs: envInt('LLM_TIMEOUT_MS', 20000),
    retries: 1,
    inputPricePerM: envFloat('LLM_INPUT_PRICE_CNY_PER_M', 0.5),
    outputPricePerM: envFloat('LLM_OUTPUT_PRICE_CNY_PER_M', 2),
    thinkingOffJson: process.env.LLM_THINKING_OFF_JSON ?? '{"thinking":{"type":"disabled"}}',
  },
  telegram: {
    token: process.env.TELEGRAM_BOT_TOKEN ?? '',
    chatId: process.env.TELEGRAM_CHAT_ID ?? '',
    pollMs: envInt('TELEGRAM_POLL_MS', 2000),
  },
  wechat: {
    baseUrl: process.env.WECHAT_ILINK_BASE_URL ?? '',
    token: process.env.WECHAT_ILINK_TOKEN ?? '',
  },
  simulator: {
    defaultRangeDays: envInt('SIM_DAYS', 3),
  },
  auth: {
    setupToken: process.env.SETUP_TOKEN || randomBytes(6).toString('hex'),
    required:
      process.env.AUTH_REQUIRED === '1' ||
      (process.env.AUTH_REQUIRED !== '0' && process.env.AUTH_DISABLED !== '1'),
  },
  search: {
    provider: process.env.SEARCH_PROVIDER || 'mock',
    baseUrl: process.env.SEARCH_BASE_URL || '',
    apiKey: process.env.SEARCH_API_KEY || '',
    timeoutMs: Math.max(1000, Number(process.env.SEARCH_TIMEOUT_MS || 6000)),
    cacheTtlMs: Math.max(60000, Number(process.env.SEARCH_CACHE_TTL_MS || 3600000)),
  },
  debugRoutes:
    process.env.DEBUG_ROUTES === '1' ||
    (process.env.DEBUG_ROUTES !== '0' && process.env.NODE_ENV !== 'production'),
  backstage: {
    provider: process.env.LLM_BACKSTAGE_PROVIDER ?? process.env.LLM_PROVIDER ?? 'mock',
    baseUrl: process.env.LLM_BACKSTAGE_BASE_URL ?? process.env.LLM_BASE_URL ?? 'https://api.deepseek.com',
    apiKey: process.env.LLM_BACKSTAGE_API_KEY ?? process.env.LLM_API_KEY ?? '',
    model: process.env.LLM_BACKSTAGE_MODEL ?? process.env.LLM_MODEL ?? 'deepseek-flash',
    apiKeyEnv: process.env.LLM_BACKSTAGE_API_KEY_ENV ?? 'LLM_BACKSTAGE_API_KEY',
  },
  frontstage: {
    apiKeyEnv: process.env.LLM_FRONTSTAGE_API_KEY_ENV ?? 'LLM_API_KEY',
  },
  privacy: {
    // 绝对不外发的字段
    neverExpose: ['systemPrompt'] as const,
  },
} as const;

export type AppConfig = typeof config;

export const SERVER_VERSION = '4.2.0';
