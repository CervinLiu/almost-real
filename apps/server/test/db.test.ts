import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/client';
import { migrate } from '../src/db/migrate';
import { seedDatabase } from '../src/db/seed';
import { tables } from './helpers';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DOMAIN_TABLES = [
  'personas',
  'life_state',
  'schedules',
  'phone_checks',
  'relations',
  'persona_masks',
  'messages',
  'deliveries',
  'session_stream',
  'topic_shards',
  'memory_cards',
  'weekly_summaries',
  'posts',
  'ooc_logs',
  'llm_calls',
  'style_profiles',
  'style_bank',
  'interest_graph',
  'opinions',
  'vocab_drift',
  'topic_seeds',
];

describe('schema & migrations', () => {
  it('creates 21 domain tables, FTS5 and indexes; migration is rerunnable', () => {
    const db = openDb(':memory:');
    const names = tables(db);
    for (const t of DOMAIN_TABLES) expect(names).toContain(t);
    expect(names).toContain('topic_shards_fts');
    expect(DOMAIN_TABLES).toHaveLength(21);
    const indexes = db.sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%'")
      .all() as { name: string }[];
    for (const idx of [
      'idx_messages_persona_sent',
      'idx_deliveries_status_due',
      'idx_session_stream_persona_ts',
      'idx_topic_shards_persona_state',
      'idx_style_bank_persona_stage_emotion',
      'idx_interest_graph_persona_depth',
      'idx_llm_calls_ts',
    ]) {
      expect(indexes.map((i) => i.name)).toContain(idx);
    }
    const versionBefore = db.sqlite.pragma('user_version', { simple: true });
    const rerun = migrate(db.sqlite);
    expect(rerun.applied).toBe(0);
    expect(db.sqlite.pragma('user_version', { simple: true })).toBe(versionBefore);
    // 内存库不支持 WAL；用临时文件库验证 WAL
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'companion-db-'));
    const fileDb = openDb(path.join(dir, 'test.sqlite'));
    expect(fileDb.sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    fileDb.close();
    fs.rmSync(dir, { recursive: true, force: true });
    const fts = db.sqlite.prepare("SELECT sql FROM sqlite_master WHERE name = 'topic_shards_fts'").get() as {
      sql: string;
    };
    expect(fts.sql).toContain('fts5');
    db.close();
  });

  it('seed is idempotent and complete', () => {
    const db = openDb(':memory:');
    const now = Date.parse('2026-12-28T19:00:00+08:00');
    const first = seedDatabase(db, now);
    seedDatabase(db, now);
    const personaCount = Number(
      (db.sqlite.prepare('SELECT COUNT(*) c FROM personas').get() as { c: number }).c,
    );
    expect(personaCount).toBe(1);
    expect(first.phoneChecks).toBeGreaterThan(0);
    expect(first.schedules).toHaveLength(3);
    const card = JSON.parse(
      (db.sqlite.prepare('SELECT card_json FROM personas').get() as { card_json: string }).card_json,
    );
    expect(card.job).toBe('内容编辑');
    expect(card.city).toBe('乌鲁木齐');
    expect(card.opinions.length).toBeGreaterThanOrEqual(3);
    expect(card.stories.length).toBe(3);
    expect(card.taboos.length).toBe(4);
    expect(card.friends.length).toBeGreaterThanOrEqual(3);
    expect(card.schedule.workStart).toBeTruthy();
    const interests = Number(
      (db.sqlite.prepare('SELECT COUNT(*) c FROM interest_graph WHERE depth = 3').get() as { c: number }).c,
    );
    expect(interests).toBeGreaterThanOrEqual(3);
    const shallow = Number(
      (db.sqlite.prepare('SELECT COUNT(*) c FROM interest_graph WHERE depth = 2').get() as { c: number }).c,
    );
    expect(shallow).toBeGreaterThanOrEqual(10);
    db.close();
  });
});
