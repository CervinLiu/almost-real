import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';

const logDir = path.join(config.repoRoot, 'data', 'logs');
const logFile = path.join(logDir, 'server.log');

export interface LogFields {
  [key: string]: unknown;
}

/** JSON lines 本地日志；绝不记录 system prompt、inner、消息正文、密钥 */
export function logJson(level: 'info' | 'warn' | 'error', msg: string, fields: LogFields = {}): void {
  const line = JSON.stringify({ ts: new Date().toISOString(), level, msg, ...fields });
  try {
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(logFile, `${line}\n`);
  } catch {
    // 日志文件写入失败不阻断服务
  }
  if (level === 'error') console.error(line);
  else console.log(line);
}
