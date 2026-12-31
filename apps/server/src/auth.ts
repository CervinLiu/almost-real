import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import type { SqliteDb } from './db/client';
import { config as envConfig } from './config';

export const SESSION_COOKIE = 'ar_session';
export const SESSION_TTL_MS = 30 * 24 * 3600 * 1000;

export function hashPassword(password: string, salt = randomBytes(16).toString('hex')): string {
  const hash = scryptSync(password, salt, 32).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split(':');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const next = scryptSync(password, salt, 32);
  const prev = Buffer.from(hash, 'hex');
  if (prev.length !== next.length) return false;
  return timingSafeEqual(prev, next);
}

export interface AuthUser {
  id: string;
  name: string;
  createdAt: number;
}

export function countUsers(sqlite: SqliteDb): number {
  return Number((sqlite.prepare('SELECT COUNT(*) AS c FROM auth_users').get() as { c: number }).c);
}

/** 首次使用直接创建；此后必须姓名+密码一致。不验证、不发邮件、不绑手机。 */
export function loginOrRegister(
  sqlite: SqliteDb,
  input: { name: string; password: string },
  now = Date.now(),
): { ok: true; token: string; user: AuthUser } | { ok: false; error: string } {
  const name = input.name.trim().slice(0, 40);
  const password = String(input.password ?? '');
  if (!name || password.length < 1) return { ok: false, error: 'name_and_password_required' };
  if (name.length > 24) return { ok: false, error: 'name_too_long' };
  const existingCount = countUsers(sqlite);
  let user: { id: string; name: string; password_hash: string; created_at: number };
  if (existingCount === 0) {
    const id = `user-${randomUUID()}`;
    const passwordHash = hashPassword(password);
    sqlite
      .prepare('INSERT INTO auth_users (id, name, password_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(id, name, passwordHash, now);
    user = { id, name, password_hash: passwordHash, created_at: now };
  } else {
    const row = sqlite.prepare('SELECT * FROM auth_users WHERE name = ?').get(name) as
      typeof user | undefined;
    if (!row || !verifyPassword(password, row.password_hash))
      return { ok: false, error: 'invalid_name_or_password' };
    user = row;
  }
  const token = randomBytes(32).toString('hex');
  sqlite.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now);
  sqlite
    .prepare('INSERT INTO auth_sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, user.id, now, now + SESSION_TTL_MS);
  return { ok: true, token, user: { id: user.id, name: user.name, createdAt: user.created_at } };
}

export function sessionUser(sqlite: SqliteDb, token: string | undefined, now = Date.now()): AuthUser | null {
  if (!token) return null;
  const row = sqlite
    .prepare(
      `SELECT u.id, u.name, u.created_at FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id
       WHERE s.token = ? AND s.expires_at > ?`,
    )
    .get(token, now) as { id: string; name: string; created_at: number } | undefined;
  if (!row) return null;
  return { id: row.id, name: row.name, createdAt: row.created_at };
}

export function logout(sqlite: SqliteDb, token: string | undefined): void {
  if (token) sqlite.prepare('DELETE FROM auth_sessions WHERE token = ?').run(token);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function sessionCookie(token: string, maxAgeSeconds = SESSION_TTL_MS / 1000): string {
  const secure = process.env.COOKIE_SECURE === '1' ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure}`;
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function registerAuthRoutes(app: any, getSqlite: () => SqliteDb | null): void {
  app.get('/api/auth/me', async (request: any) => {
    const sqlite = getSqlite();
    if (!sqlite) return { authenticated: false };
    const user = sessionUser(sqlite, parseCookies(request.headers?.cookie)[SESSION_COOKIE]);
    return user ? { authenticated: true, name: user.name } : { authenticated: false };
  });
  app.post('/api/auth/login', async (request: any, reply: any) => {
    const sqlite = getSqlite();
    if (!sqlite) return reply.status(503).send({ error: 'auth_unavailable' });
    const body = (request.body ?? {}) as { name?: string; password?: string; setupToken?: string };
    if (countUsers(sqlite) === 0) {
      // R4：公网首登不能被抢占；只允许本机直连或持有启动日志/环境变量里的 SETUP_TOKEN。
      const forwarded = Boolean(
        request.headers?.['x-forwarded-for'] ||
        request.headers?.['x-real-ip'] ||
        request.headers?.['forwarded'],
      );
      const ip = String(request.ip ?? '');
      const local =
        !forwarded && (ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1' || ip === '');
      const tokenOk = String(body.setupToken ?? '') === envConfig.auth.setupToken;
      if (!local && !tokenOk) return reply.status(403).send({ error: 'setup_token_required' });
    }
    const result = loginOrRegister(sqlite, {
      name: String(body.name ?? ''),
      password: String(body.password ?? ''),
    });
    if (!result.ok) return reply.status(401).send({ error: result.error });
    reply.header('set-cookie', sessionCookie(result.token));
    return { ok: true, name: result.user.name };
  });
  app.post('/api/auth/logout', async (request: any, reply: any) => {
    const sqlite = getSqlite();
    if (sqlite) logout(sqlite, parseCookies(request.headers?.cookie)[SESSION_COOKIE]);
    reply.header('set-cookie', clearSessionCookie());
    return { ok: true };
  });
}
