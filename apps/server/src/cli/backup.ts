import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config';
import { openDb } from '../db/client';

function stamp(): string {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function main(): void {
  const args = process.argv.slice(2);
  if (args[0] === '--restore') {
    const src = args[1];
    if (!src || !fs.existsSync(src)) throw new Error('restore_file_required');
    fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });
    fs.copyFileSync(src, config.databasePath);
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${config.databasePath}${suffix}`;
      if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
    }
    console.log(`restored ${src} -> ${config.databasePath}`);
    return;
  }
  const dir = path.join(config.repoRoot, 'data', 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `almost-real-${stamp()}.sqlite`);
  const db = openDb(config.databasePath);
  try {
    db.sqlite.pragma('wal_checkpoint(TRUNCATE)');
    db.sqlite.pragma('optimize');
    fs.copyFileSync(config.databasePath, dest);
  } finally {
    db.close();
  }
  console.log(`backup ${dest} (${fs.statSync(dest).size} bytes)`);
}

main();
