import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';
import { migrate } from './migrate';

export type SqliteDb = Database.Database;
export type DrizzleDb = BetterSQLite3Database<typeof schema>;

export interface DbHandle {
  sqlite: SqliteDb;
  orm: DrizzleDb;
  path: string;
  close: () => void;
}

export function openDb(dbPath: string): DbHandle {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const sqlite = new Database(dbPath);
  migrate(sqlite);
  const orm = drizzle(sqlite, { schema });
  return {
    sqlite,
    orm,
    path: dbPath,
    close: () => sqlite.close(),
  };
}

let singleton: DbHandle | null = null;

export function getDb(dbPath: string): DbHandle {
  if (!singleton) singleton = openDb(dbPath);
  return singleton;
}

export function closeDb(): void {
  singleton?.close();
  singleton = null;
}
