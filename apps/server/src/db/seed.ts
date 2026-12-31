import type {
  Interest,
  LifeSnapshot,
  Opinion,
  PersonaCard,
  RegionPack,
  Relation,
  Stage,
} from '@almost-real/shared';
import type { DbHandle } from './client';
import {
  personas,
  relations,
  personaMasks,
  memoryCards,
  interestGraph,
  opinions as opinionsTable,
  vocabDrift as vocabDriftTable,
} from './schema';
import { seedPersonaCard, seedRegionPack, USER_ID } from '../persona/card';
import { MASK_PRIVATE, MASK_PUBLIC } from '../persona/mask';
import { createInitialRelation } from '../state/relation';
import { defaultMood } from '../state/mood';
import { computeLifeSnapshot, cycleDayAt, phoneChecksFor, scheduleFor } from '../state/life';
import { addDays, dayKey } from '../time';

export const CYCLE_ANCHOR = '2026-01-05';

export interface SeedSummary {
  personaId: string;
  name: string;
  stage: Stage;
  schedules: string[];
  phoneChecks: number;
}

export function seedDatabase(db: DbHandle, now: number = Date.now()): SeedSummary {
  const card = seedPersonaCard();
  const region = seedRegionPack();
  const { sqlite, orm } = db;

  orm
    .insert(personas)
    .values({
      id: card.id,
      name: card.name,
      cardJson: JSON.stringify(card),
      regionJson: JSON.stringify(region),
      lexiconJson: JSON.stringify(region.lexicon),
      createdAt: now,
    })
    .onConflictDoNothing()
    .run();

  orm
    .insert(relations)
    .values({
      personaId: card.id,
      userId: USER_ID,
      stage: 0,
      xp: 0,
      trust: 0.2,
      security: 0.5,
      irritation: 0,
      gatesJson: '[]',
      unresolvedJson: '[]',
      lastSeenAt: null,
      petName: '晚晚',
      cooldownUntil: null,
    })
    .onConflictDoNothing()
    .run();

  orm
    .insert(personaMasks)
    .values([
      { personaId: card.id, maskType: 'public', paramsJson: JSON.stringify(MASK_PUBLIC) },
      { personaId: card.id, maskType: 'private', paramsJson: JSON.stringify(MASK_PRIVATE) },
    ])
    .onConflictDoNothing()
    .run();

  // L2 用户卡（城市未知：南山歧义测试依赖这一点）
  orm
    .insert(memoryCards)
    .values([
      {
        id: `card-${card.id}-user`,
        personaId: card.id,
        kind: 'user',
        content: JSON.stringify({ name: '他', city: null, profile: ['工作忙', '说话直接'] }),
        importance: 0.9,
        halfLifeDays: 3650,
        lastUsedAt: null,
      },
      {
        id: `card-${card.id}-relation`,
        personaId: card.id,
        kind: 'relation',
        content: JSON.stringify({ note: '刚认识，还在互相试探' }),
        importance: 0.8,
        halfLifeDays: 3650,
        lastUsedAt: null,
      },
    ])
    .onConflictDoNothing()
    .run();

  const deep = card.interests.deep.map((node) => ({ node, depth: 3, weight: 0.8, source: 'persona' }));
  const shallow = card.interests.shallow.map((node, idx) => ({
    node,
    depth: idx >= 10 ? 1 : 2,
    weight: idx >= 10 ? 0.12 : 0.4,
    source: 'persona',
  }));
  const seeds = [...deep, ...shallow];
  for (const interest of seeds) {
    orm
      .insert(interestGraph)
      .values({
        id: `interest-${card.id}-${interest.node}`,
        personaId: card.id,
        node: interest.node,
        depth: interest.depth,
        weight: interest.weight,
        source: interest.source,
        lastTouched: now - 3 * 86400000,
      })
      .onConflictDoNothing()
      .run();
  }

  const opinionSeeds: { topic: string; stance: string; confidence: number; evidence: string[] }[] = [
    {
      topic: '工作',
      stance: '钱要挣 但不想把命搭进去',
      confidence: 0.82,
      evidence: ['毕业头两年加过班 后来想通了'],
    },
    { topic: '钱', stance: '该花就花 但得留底', confidence: 0.72, evidence: ['刚工作时月光过一次'] },
    {
      topic: '婚姻',
      stance: '不急 得是能一起过日子的人',
      confidence: 0.58,
      evidence: ['家里催过', '朋友结婚又离了'],
    },
    {
      topic: '城市',
      stance: '乌鲁木齐挺好 冬天冷得实在',
      confidence: 0.76,
      evidence: ['在南方待过半年 还是回来了'],
    },
  ];
  for (const op of opinionSeeds) {
    orm
      .insert(opinionsTable)
      .values({
        id: `opinion-${card.id}-${op.topic}`,
        personaId: card.id,
        topic: op.topic,
        stance: op.stance,
        confidence: op.confidence,
        evidenceJson: JSON.stringify(op.evidence),
        updatedAt: now - 10 * 86400000,
      })
      .onConflictDoNothing()
      .run();
  }

  // 词汇：皮芽子 40 天未用（用于 30 天生长模拟的“旧词退场”）
  const vocabSeeds = [
    { word: '劳道', firstSeen: now - 20 * 86400000, lastSeen: now - 2 * 86400000 },
    { word: '攒劲', firstSeen: now - 30 * 86400000, lastSeen: now - 1 * 86400000 },
    { word: '皮芽子', firstSeen: now - 80 * 86400000, lastSeen: now - 40 * 86400000 },
  ];
  for (const v of vocabSeeds) {
    orm
      .insert(vocabDriftTable)
      .values({
        id: `vocab-${card.id}-${v.word}`,
        personaId: card.id,
        word: v.word,
        freq: 3,
        firstSeen: v.firstSeen,
        lastSeen: v.lastSeen,
        source: 'persona',
      })
      .onConflictDoNothing()
      .run();
  }

  // 日程与 phone_checks：昨天、今天、明天
  const today = dayKey(now);
  const dates = [addDays(today, -1), today, addDays(today, 1)];
  let checksToday = 0;
  for (const date of dates) {
    const blocks = scheduleFor(date, card);
    sqlite
      .prepare('INSERT OR IGNORE INTO schedules (persona_id, date, blocks_json) VALUES (?, ?, ?)')
      .run(card.id, date, JSON.stringify(blocks));
    const checks = phoneChecksFor(date, blocks, card.id);
    sqlite
      .prepare('INSERT OR IGNORE INTO phone_checks (persona_id, date, times_json) VALUES (?, ?, ?)')
      .run(card.id, date, JSON.stringify(checks));
    if (date === today) checksToday = checks.length;
  }

  // 初始 life_state 快照（幂等）
  const mood = defaultMood();
  const todaysBlocks = scheduleFor(today, card);
  const snap: LifeSnapshot = computeLifeSnapshot(now, todaysBlocks, {
    cycleAnchor: CYCLE_ANCHOR,
    sleepDebt: 0.6,
    mood,
  });
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO life_state
       (persona_id, ts, location, activity, energy, health, cycle_day, mood_valence, mood_arousal, sleep_debt, mood_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      card.id,
      snap.ts,
      snap.location,
      snap.activity,
      snap.energy,
      snap.health,
      snap.cycleDay,
      mood.valence,
      mood.arousal,
      snap.sleepDebt,
      JSON.stringify(mood),
    );

  return {
    personaId: card.id,
    name: card.name,
    stage: 0,
    schedules: dates,
    phoneChecks: checksToday,
  };
}

export function loadPersonaCard(sqlite: DbHandle['sqlite'], personaId: string): PersonaCard {
  const row = sqlite.prepare('SELECT card_json FROM personas WHERE id = ?').get(personaId) as
    { card_json: string } | undefined;
  if (!row) throw new Error(`persona not found: ${personaId}`);
  return JSON.parse(row.card_json) as PersonaCard;
}

export function loadRegionPack(sqlite: DbHandle['sqlite'], personaId: string): RegionPack {
  const row = sqlite.prepare('SELECT region_json FROM personas WHERE id = ?').get(personaId) as
    { region_json: string } | undefined;
  if (!row) throw new Error(`persona not found: ${personaId}`);
  return JSON.parse(row.region_json) as RegionPack;
}

export function loadRelation(sqlite: DbHandle['sqlite'], personaId: string, userId = USER_ID): Relation {
  const row = sqlite
    .prepare('SELECT * FROM relations WHERE persona_id = ? AND user_id = ?')
    .get(personaId, userId) as Record<string, unknown> | undefined;
  if (!row) return createInitialRelation();
  return {
    stage: Number(row.stage) as Stage,
    xp: Number(row.xp),
    trust: Number(row.trust),
    security: Number(row.security),
    irritation: Number(row.irritation),
    gates: JSON.parse(String(row.gates_json ?? '[]')) as string[],
    unresolved: JSON.parse(String(row.unresolved_json ?? '[]')) as string[],
    lastSeenAt: row.last_seen_at === null || row.last_seen_at === undefined ? null : Number(row.last_seen_at),
    petName: (row.pet_name as string | null) ?? null,
    cooldownUntil:
      row.cooldown_until === null || row.cooldown_until === undefined ? null : Number(row.cooldown_until),
  };
}

export function loadMood(
  sqlite: DbHandle['sqlite'],
  personaId: string,
  _now: number,
): ReturnType<typeof defaultMood> {
  const row = sqlite
    .prepare('SELECT mood_json FROM life_state WHERE persona_id = ? ORDER BY ts DESC LIMIT 1')
    .get(personaId) as { mood_json: string | null } | undefined;
  if (row?.mood_json) return JSON.parse(row.mood_json) as ReturnType<typeof defaultMood>;
  return defaultMood();
}

export function currentLifeSnapshot(
  sqlite: DbHandle['sqlite'],
  personaId: string,
  now: number,
): LifeSnapshot | null {
  const row = sqlite
    .prepare('SELECT * FROM life_state WHERE persona_id = ? ORDER BY ts DESC LIMIT 1')
    .get(personaId) as Record<string, unknown> | undefined;
  if (!row) return null;
  const card = loadPersonaCard(sqlite, personaId);
  const date = dayKey(now);
  const sched = sqlite
    .prepare('SELECT blocks_json FROM schedules WHERE persona_id = ? AND date = ?')
    .get(personaId, date) as { blocks_json: string } | undefined;
  const blocks = sched
    ? (JSON.parse(sched.blocks_json) as ReturnType<typeof scheduleFor>)
    : scheduleFor(date, card);
  const moodRow = row.mood_json
    ? (JSON.parse(String(row.mood_json)) as ReturnType<typeof defaultMood>)
    : defaultMood();
  return computeLifeSnapshot(now, blocks, {
    cycleAnchor: CYCLE_ANCHOR,
    sleepDebt: Number(row.sleep_debt ?? 0.5),
    mood: moodRow,
  });
}

export function interestSeeds(now: number): Interest[] {
  const card = seedPersonaCard();
  return [...card.interests.deep, ...card.interests.shallow].map((node, idx) => ({
    node,
    depth: card.interests.deep.includes(node) ? 3 : idx >= card.interests.deep.length + 10 ? 1 : 2,
    weight: card.interests.deep.includes(node) ? 0.8 : 0.4,
    source: 'persona',
    lastTouched: now,
  }));
}

export function opinionSeeds(now: number): Opinion[] {
  const card = seedPersonaCard();
  return card.opinions.map((op) => ({
    topic: op.topic,
    stance: op.stance,
    confidence: 0.7,
    evidence: [],
    updatedAt: now,
  }));
}

export { CYCLE_ANCHOR as CYCLE_ANCHOR_DATE, cycleDayAt };
