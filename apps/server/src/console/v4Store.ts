import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config as envConfig } from '../config';
import type { SqliteDb } from '../db/client';
import type { WorkshopFile } from './workshop';

export interface SourceFileRef {
  name: string;
  path: string;
  size: number;
}

export function uploadsDir(): string {
  return path.join(envConfig.repoRoot, 'data', 'uploads');
}

export function setPersonaSecret(
  sqlite: SqliteDb,
  personaId: string,
  slot: 'frontstage' | 'backstage',
  apiKey: string,
  now = Date.now(),
): void {
  if (!apiKey) return;
  sqlite
    .prepare(
      `INSERT INTO persona_secrets (persona_id, slot, api_key, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(persona_id, slot) DO UPDATE SET api_key = excluded.api_key, updated_at = excluded.updated_at`,
    )
    .run(personaId, slot, apiKey, now);
}

export function getPersonaSecret(
  sqlite: SqliteDb,
  personaId: string,
  slot: 'frontstage' | 'backstage',
): string | null {
  const row = sqlite
    .prepare('SELECT api_key FROM persona_secrets WHERE persona_id = ? AND slot = ?')
    .get(personaId, slot) as { api_key: string } | undefined;
  return row?.api_key || null;
}

export function createUpload(
  sqlite: SqliteDb,
  filename: string,
  now = Date.now(),
): { id: string; filename: string; path: string; size: number } {
  const id = `up-${randomUUID()}`;
  const dir = uploadsDir();
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, `${id}.bin`);
  fs.writeFileSync(filePath, Buffer.alloc(0));
  const safeName = path.basename(filename || 'upload.bin').slice(0, 160);
  sqlite
    .prepare(
      'INSERT INTO uploads (id, filename, path, size, persona_id, created_at) VALUES (?, ?, ?, 0, NULL, ?)',
    )
    .run(id, safeName, filePath, now);
  return { id, filename: safeName, path: filePath, size: 0 };
}

export function appendUpload(
  sqlite: SqliteDb,
  uploadId: string,
  dataBase64: string,
): { ok: boolean; size: number; error?: string } {
  const row = sqlite.prepare('SELECT path, size FROM uploads WHERE id = ?').get(uploadId) as
    { path: string; size: number } | undefined;
  if (!row) return { ok: false, size: 0, error: 'upload_not_found' };
  const buf = Buffer.from(dataBase64, 'base64');
  fs.appendFileSync(row.path, buf);
  const size = Number(row.size) + buf.length;
  sqlite.prepare('UPDATE uploads SET size = ? WHERE id = ?').run(size, uploadId);
  return { ok: true, size };
}

export function uploadInfo(
  sqlite: SqliteDb,
  uploadId: string,
): { id: string; filename: string; path: string; size: number } | null {
  const row = sqlite.prepare('SELECT * FROM uploads WHERE id = ?').get(uploadId) as
    Record<string, unknown> | undefined;
  if (!row) return null;
  return {
    id: String(row.id),
    filename: String(row.filename),
    path: String(row.path),
    size: Number(row.size),
  };
}

function walk(dir: string, out: string[]): void {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(jsonl|json|txt|md|docx|csv)$/i.test(entry.name) && !entry.name.startsWith('.'))
      out.push(full);
  }
}

export function resolveSourceFiles(
  sqlite: SqliteDb,
  source: { files?: WorkshopFile[]; uploadIds?: string[]; path?: string },
  jobId: string,
): SourceFileRef[] {
  const out: SourceFileRef[] = [];
  if (Array.isArray(source.uploadIds)) {
    for (const uid of source.uploadIds) {
      const info = uploadInfo(sqlite, String(uid));
      if (info) out.push({ name: info.filename, path: info.path, size: info.size });
    }
  }
  if (source.path) {
    const resolved = path.resolve(String(source.path));
    if (fs.existsSync(resolved)) {
      const stat = fs.statSync(resolved);
      if (stat.isDirectory()) {
        const files: string[] = [];
        walk(resolved, files);
        for (const file of files.slice(0, 500))
          out.push({ name: path.basename(file), path: file, size: fs.statSync(file).size });
      } else {
        out.push({ name: path.basename(resolved), path: resolved, size: stat.size });
      }
    }
  }
  if (Array.isArray(source.files)) {
    const dir = path.join(uploadsDir(), jobId);
    fs.mkdirSync(dir, { recursive: true });
    source.files.forEach((file, index) => {
      const safe = `${index}-${path
        .basename(file.name || 'file.txt')
        .replace(/[^\w.-]/g, '_')
        .slice(0, 100)}`;
      const target = path.join(dir, safe);
      const buf =
        file.encoding === 'base64' ? Buffer.from(file.content, 'base64') : Buffer.from(file.content, 'utf8');
      fs.writeFileSync(target, buf);
      out.push({ name: file.name, path: target, size: buf.length });
    });
  }
  return out;
}
