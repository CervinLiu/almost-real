import { randomUUID } from 'node:crypto';
import type { PersonaCard, ScheduleBlock, Stage } from '@almost-real/shared';
import type { SqliteDb } from '../db/client';
import { seededRng } from '../rng';
import { addDays, dateAt, dayKey, weekKey } from '../time';
import { loadRelation } from '../db/seed';
import { listShards } from './memory';

export interface InterestView {
  id: string;
  node: string;
  depth: number;
  weight: number;
  source: string;
  lastTouched: number;
}

export interface OpinionView {
  id: string;
  topic: string;
  stance: string;
  confidence: number;
  evidence: string[];
  updatedAt: number;
  source?: string;
}

export interface VocabView {
  id: string;
  word: string;
  freq: number;
  firstSeen: number;
  lastSeen: number;
  source: string;
}

export function loadInterests(db: SqliteDb, personaId: string): InterestView[] {
  const rows = db
    .prepare('SELECT * FROM interest_graph WHERE persona_id = ? ORDER BY depth DESC, weight DESC, node ASC')
    .all(personaId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    node: String(r.node),
    depth: Number(r.depth),
    weight: Number(r.weight),
    source: String(r.source ?? ''),
    lastTouched: Number(r.last_touched),
  }));
}

export function loadOpinions(db: SqliteDb, personaId: string): OpinionView[] {
  const rows = db
    .prepare('SELECT * FROM opinions WHERE persona_id = ? ORDER BY confidence DESC, topic ASC')
    .all(personaId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    topic: String(r.topic),
    stance: String(r.stance),
    confidence: Number(r.confidence),
    evidence: JSON.parse(String(r.evidence_json ?? '[]')) as string[],
    updatedAt: Number(r.updated_at),
    source: String(r.source ?? 'fact'),
  }));
}

export function loadVocab(db: SqliteDb, personaId: string): VocabView[] {
  const rows = db
    .prepare('SELECT * FROM vocab_drift WHERE persona_id = ? ORDER BY last_seen DESC')
    .all(personaId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    word: String(r.word),
    freq: Number(r.freq),
    firstSeen: Number(r.first_seen),
    lastSeen: Number(r.last_seen),
    source: String(r.source ?? ''),
  }));
}

export function selectVocabForPrompt(db: SqliteDb, personaId: string, now: number): string[] {
  const recent = db
    .prepare(
      `SELECT bubbles_json FROM messages WHERE persona_id = ? AND role = 'assistant' AND sent_at IS NOT NULL
       ORDER BY sent_at DESC LIMIT 50`,
    )
    .all(personaId) as { bubbles_json: string }[];
  const recentText = recent.map((r) => r.bubbles_json).join(' ');
  const words = loadVocab(db, personaId).filter(
    (v) => v.lastSeen > now - 30 * 86400000 && !recentText.includes(v.word),
  );
  return words.slice(0, 2).map((v) => v.word);
}

export function learnWord(
  db: SqliteDb,
  personaId: string,
  word: string,
  source: string,
  now: number,
): { added: boolean } {
  const clean = word.trim();
  if (!clean || clean.length > 8 || clean.length < 2) return { added: false };
  const existing = db
    .prepare('SELECT id, freq FROM vocab_drift WHERE persona_id = ? AND word = ?')
    .get(personaId, clean) as { id: string; freq: number } | undefined;
  if (existing) {
    db.prepare('UPDATE vocab_drift SET freq = freq + 1, last_seen = ? WHERE id = ?').run(now, existing.id);
    return { added: false };
  }
  db.prepare(
    `INSERT INTO vocab_drift (id, persona_id, word, freq, first_seen, last_seen, source)
     VALUES (?, ?, ?, 1, ?, ?, ?)`,
  ).run(`vocab-${randomUUID()}`, personaId, clean, now, now, source);
  return { added: true };
}

export function retireOldVocab(db: SqliteDb, personaId: string, now: number): string[] {
  const cutoff = now - 30 * 86400000;
  const rows = db
    .prepare('SELECT word FROM vocab_drift WHERE persona_id = ? AND last_seen < ?')
    .all(personaId, cutoff) as { word: string }[];
  if (rows.length === 0) return [];
  db.prepare('DELETE FROM vocab_drift WHERE persona_id = ? AND last_seen < ?').run(personaId, cutoff);
  return rows.map((r) => r.word);
}

export interface OpinionContact {
  topic: string;
  stance?: string;
  evidence?: string;
}

export function recordOpinionContact(
  db: SqliteDb,
  personaId: string,
  contact: OpinionContact,
  now: number,
): { changed: boolean; created: boolean; stance: string | null } {
  const topic = contact.topic.trim();
  if (!topic) return { changed: false, created: false, stance: null };
  const existing = db
    .prepare('SELECT * FROM opinions WHERE persona_id = ? AND topic = ?')
    .get(personaId, topic) as Record<string, unknown> | undefined;
  const evidence = contact.evidence?.trim();
  if (existing) {
    const oldEvidence = JSON.parse(String(existing.evidence_json ?? '[]')) as string[];
    const merged = evidence && !oldEvidence.includes(evidence) ? [...oldEvidence, evidence] : oldEvidence;
    const oldStance = String(existing.stance);
    let stance = oldStance;
    let confidence = Math.min(0.95, Number(existing.confidence) + 0.05);
    let changed = false;
    // 改变需要新证据，且总共至少 2 条证据，不能一句话就转向
    if (
      contact.stance &&
      contact.stance.trim() !== oldStance &&
      evidence &&
      evidence !== '' &&
      merged.length >= 2
    ) {
      stance = contact.stance.trim();
      confidence = 0.55;
      changed = true;
    }
    db.prepare(
      'UPDATE opinions SET stance = ?, confidence = ?, evidence_json = ?, updated_at = ? WHERE id = ?',
    ).run(stance, confidence, JSON.stringify(merged), now, String(existing.id));
    return { changed, created: false, stance };
  }

  const pendingId = `pending-opinion-${personaId}-${topic}`;
  const pendingRow = db.prepare('SELECT content FROM memory_cards WHERE id = ?').get(pendingId) as
    { content: string } | undefined;
  const pending = pendingRow
    ? (JSON.parse(pendingRow.content) as { evidence: string[]; contacts: number; stance?: string })
    : { evidence: [] as string[], contacts: 0, stance: contact.stance };
  pending.contacts += 1;
  if (evidence) pending.evidence = [...new Set([...pending.evidence, evidence])];
  if (contact.stance) pending.stance = contact.stance;
  if (pending.contacts >= 2 && pending.stance) {
    const id = `opinion-${randomUUID()}`;
    db.prepare(
      `INSERT INTO opinions (id, persona_id, topic, stance, confidence, evidence_json, updated_at)
       VALUES (?, ?, ?, ?, 0.45, ?, ?)`,
    ).run(id, personaId, topic, pending.stance, JSON.stringify(pending.evidence), now);
    db.prepare('DELETE FROM memory_cards WHERE id = ?').run(pendingId);
    return { changed: true, created: true, stance: pending.stance };
  }
  db.prepare(
    `INSERT INTO memory_cards (id, persona_id, kind, content, importance, half_life_days, last_used_at)
     VALUES (?, ?, ?, ?, 0.3, 90, NULL)
     ON CONFLICT(id) DO UPDATE SET content = excluded.content`,
  ).run(pendingId, personaId, `pending_opinion:${topic}`, JSON.stringify(pending));
  return { changed: false, created: false, stance: null };
}

const INTEREST_TEMPLATES = [
  '突然有点想{node}了',
  '刷到{node}的视频 有点手痒',
  '好久没{node}了',
  '{node}这个东西 越琢磨越有意思',
  '今天同事聊起{node} 我又来劲了',
  '要是周末能去{node}就好了',
  '最近有点迷{node}',
  '昨天梦到在{node}',
  '看见别人{node} 我也想',
  '最近脑子里全是{node}',
  '有个{node}的念头 一直没去',
  '今天差点就去{node}了',
  '又开始惦记{node}了',
  '跟朋友说好周末去{node}',
  '{node}这件事 我还没弄明白',
  '看了半天{node}的东西',
  '有点后悔上次{node}没尽兴',
  '等天暖了 得去{node}',
];

const NEW_INTEREST_POOL = ['露营', '羽毛球', '胶片摄影', '脱口秀', '骑行', '陶艺', '桌游', '手冲咖啡'];

export interface SeedView {
  id: string;
  date: string;
  source: string;
  text: string;
  weight: number;
  used: boolean;
}

export function loadSeeds(db: SqliteDb, personaId: string, date: string): SeedView[] {
  const rows = db
    .prepare('SELECT * FROM topic_seeds WHERE persona_id = ? AND date = ? ORDER BY weight DESC, id ASC')
    .all(personaId, date) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: String(r.id),
    date: String(r.date),
    source: String(r.source),
    text: String(r.text),
    weight: Number(r.weight),
    used: Number(r.used) === 1,
  }));
}

function insertSeed(
  db: SqliteDb,
  personaId: string,
  date: string,
  source: string,
  text: string,
  weight: number,
): void {
  const clean = text.trim();
  if (!clean) return;
  const exists = db
    .prepare('SELECT 1 FROM topic_seeds WHERE persona_id = ? AND date = ? AND text = ?')
    .get(personaId, date, clean);
  if (exists) return;
  db.prepare(
    'INSERT INTO topic_seeds (id, persona_id, date, source, text, weight, used) VALUES (?, ?, ?, ?, ?, ?, 0)',
  ).run(`seed-${randomUUID()}`, personaId, date, source, clean, weight);
}

/** 每天 3–5 个话题种子（life / open_loop / interest / memory / mood） */
export function generateDailySeeds(
  db: SqliteDb,
  personaId: string,
  date: string,
  card: PersonaCard,
  blocks: ScheduleBlock[],
): number {
  const existing = db
    .prepare('SELECT COUNT(*) AS c FROM topic_seeds WHERE persona_id = ? AND date = ?')
    .get(personaId, date) as { c: number };
  if (Number(existing.c) > 0) return 0;

  const rng = seededRng(personaId, date, 'seeds');
  const events = blocks.filter((b) => b.type === 'event');
  const seeds: { source: string; text: string; weight: number }[] = [];

  if (events.length > 0) {
    const first = events[Math.floor(rng() * events.length)]!;
    seeds.push({ source: 'life', text: `今天${first.event ?? first.label}`, weight: 0.65 });
    if (events.length > 1) {
      const second = events[Math.floor(rng() * events.length)]!;
      if (second !== first) {
        seeds.push({ source: 'life', text: `今天${second.event ?? second.label}`, weight: 0.6 });
      }
    }
  }

  const interests = loadInterests(db, personaId).filter((i) => i.depth >= 2);
  for (let i = 0; i < 2 && interests.length > 0; i++) {
    const interest = interests[Math.floor(rng() * interests.length)]!;
    const template = INTEREST_TEMPLATES[Math.floor(rng() * INTEREST_TEMPLATES.length)]!;
    const text = template.replace('{node}', interest.node);
    seeds.push({ source: 'interest', text, weight: 0.5 - i * 0.05 });
  }

  const shards = listShards(db, personaId, 20);
  const loopShard = shards.find((s) => s.openLoops.length > 0 && s.state !== 'fuzzy');
  if (loopShard) {
    const loop = loopShard.openLoops[0]!;
    seeds.push({ source: 'open_loop', text: `上次没聊完的 ${loop.slice(0, 12)}`, weight: 0.55 });
  }

  const l0 = db
    .prepare('SELECT gist FROM session_stream WHERE persona_id = ? ORDER BY ts DESC LIMIT 5')
    .all(personaId) as { gist: string }[];
  if (l0.length > 0) {
    seeds.push({ source: 'memory', text: `昨天聊到的 ${l0[0]!.gist.slice(2, 14)}`, weight: 0.4 });
  }

  const moodSeeds = ['今天有点累', '有点想吃火锅', '睡过头了 刚缓过来', '今天想早点睡'];
  seeds.push({
    source: 'mood',
    text: moodSeeds[Math.floor(rng() * moodSeeds.length)]!,
    weight: 0.3,
  });

  for (const seed of seeds.slice(0, 5)) {
    insertSeed(db, personaId, date, seed.source, seed.text, seed.weight);
  }
  return loadSeeds(db, personaId, date).length;
}

export function proactiveSlotCount(stage: Stage, rng: () => number): number {
  if (stage === 0) return 0;
  if (stage === 1) return rng() < 1 / 7 ? 1 : 0;
  if (stage === 2) return rng() < 2.5 / 7 ? 1 : 0;
  if (stage === 3) return 1;
  if (stage === 4) return rng() < 0.5 ? 2 : 1;
  return rng() < 0.5 ? 1 : 0;
}

/** 每天主动开口的时刻（10:00–12:00、15:30–18:30），确定性 */
export function proactiveSlotsForDay(personaId: string, date: string, stage: Stage): number[] {
  const rng = seededRng(personaId, date, 'proactive');
  const count = proactiveSlotCount(stage, rng);
  const slots: number[] = [];
  for (let i = 0; i < count; i++) {
    if (i === 0) {
      slots.push(dateAt(date, 10 * 60 + Math.floor(rng() * 120)));
    } else {
      slots.push(dateAt(date, 15 * 60 + 30 + Math.floor(rng() * 180)));
    }
  }
  return slots;
}

export function isForbiddenProactive(text: string): boolean {
  return /(早安|晚安|早上好|晚上好|天气|节日|快乐|祝福|降温|升温|预报)/u.test(text);
}

export function pickProactiveSeed(
  db: SqliteDb,
  personaId: string,
  date: string,
  now: number,
): SeedView | null {
  const seeds = loadSeeds(db, personaId, date).filter((s) => !s.used);
  const usedTexts = new Set(
    (
      db
        .prepare(
          `SELECT bubbles_json FROM messages WHERE persona_id = ? AND role = 'assistant'
           AND sent_at IS NOT NULL AND sent_at > ?`,
        )
        .all(personaId, now - 30 * 86400000) as { bubbles_json: string }[]
    ).map((r) => r.bubbles_json),
  );
  for (const seed of seeds) {
    if (seed.text.length > 30) continue;
    if (isForbiddenProactive(seed.text)) continue;
    if ([...usedTexts].some((t) => (JSON.parse(t) as string[]).join(' ') === seed.text)) continue;
    return seed;
  }
  return null;
}

export function markSeedUsed(db: SqliteDb, seedId: string): void {
  db.prepare('UPDATE topic_seeds SET used = 1 WHERE id = ?').run(seedId);
}

export function generateWeeklySummary(db: SqliteDb, personaId: string, now: number, week: string): string {
  const since = now - 7 * 86400000;
  const msgCount = db
    .prepare(
      'SELECT COUNT(*) AS c FROM messages WHERE persona_id = ? AND sent_at IS NOT NULL AND sent_at > ?',
    )
    .get(personaId, since) as { c: number };
  const topics = db
    .prepare(`SELECT gist FROM session_stream WHERE persona_id = ? AND ts > ? ORDER BY ts DESC LIMIT 200`)
    .all(personaId, since) as { gist: string }[];
  const shards = db
    .prepare(
      'SELECT title FROM topic_shards WHERE persona_id = ? AND end_at > ? ORDER BY importance DESC LIMIT 5',
    )
    .all(personaId, since) as { title: string }[];
  const relation = loadRelation(db, personaId);
  const summary =
    `本周（${week}）消息 ${msgCount.c} 条；聊到：${shards.map((s) => s.title).join('、') || '无'}；关系阶段 ${relation.stage}；近况：${topics
      .slice(0, 3)
      .map((t) => t.gist.slice(0, 24))
      .join('；')}`.slice(0, 600);
  return summary;
}

export interface WeeklyReport {
  week: string;
  ran: boolean;
  addedInterest: string | null;
  degraded: { node: string; from: number; to: number }[];
  reinforced: string[];
  retiredWords: string[];
  opinionChanges: number;
}

/** 每周维护：兴趣漂移（每周最多+1）、词汇退场、周报；幂等（按 week 标记） */
export function runWeeklyMaintenance(db: SqliteDb, personaId: string, now: number): WeeklyReport {
  const week = weekKey(now);
  const existing = db
    .prepare('SELECT 1 FROM weekly_summaries WHERE persona_id = ? AND week = ?')
    .get(personaId, week);
  if (existing) {
    return {
      week,
      ran: false,
      addedInterest: null,
      degraded: [],
      reinforced: [],
      retiredWords: [],
      opinionChanges: 0,
    };
  }
  // 每周漂移由 seed（周）决定；当前只做确定性新增/衰减
  const interests = loadInterests(db, personaId);
  const since = now - 7 * 86400000;
  const recentText = (
    (db
      .prepare('SELECT gist FROM session_stream WHERE persona_id = ? AND ts > ? LIMIT 500')
      .all(personaId, since) as { gist: string }[]) ?? []
  )
    .map((r) => r.gist)
    .join(' ');
  const shardText = listShards(db, personaId, 50)
    .filter((s) => s.endAt > since)
    .map((s) => `${s.title} ${s.keywords.join(' ')} ${s.summary}`)
    .join(' ');
  const touchedText = `${recentText} ${shardText}`;

  const reinforced: string[] = [];
  const degraded: { node: string; from: number; to: number }[] = [];
  for (const interest of interests) {
    let weight = interest.weight;
    let depth = interest.depth;
    let lastTouched = interest.lastTouched;
    if (touchedText.includes(interest.node)) {
      weight = Math.min(1, weight + 0.1);
      lastTouched = now;
      reinforced.push(interest.node);
    } else if (now - interest.lastTouched > 28 * 86400000) {
      weight = Math.max(0, Math.round((weight - 0.1) * 1000) / 1000);
      if (weight < 0.1 && depth > 0) {
        depth = depth - 1;
        // ★ 降级时重置权重，避免 3→2→1→0 一路抹平且 weight=0 长不回来
        weight = 0.3;
        degraded.push({ node: interest.node, from: interest.depth, to: depth });
      } else if (weight < 0.05) {
        weight = 0.05;
      }
    }
    if (weight !== interest.weight || depth !== interest.depth || lastTouched !== interest.lastTouched) {
      db.prepare('UPDATE interest_graph SET weight = ?, depth = ?, last_touched = ? WHERE id = ?').run(
        weight,
        depth,
        lastTouched,
        interest.id,
      );
    }
  }

  let addedInterest: string | null = null;
  const existingNodes = new Set(interests.map((i) => i.node));
  const weekIndex = Math.floor((now - Date.parse('2026-01-01T00:00:00+08:00')) / (7 * 86400000));
  const candidate =
    NEW_INTEREST_POOL[
      ((weekIndex % NEW_INTEREST_POOL.length) + NEW_INTEREST_POOL.length) % NEW_INTEREST_POOL.length
    ]!;
  if (!existingNodes.has(candidate)) {
    db.prepare(
      `INSERT INTO interest_graph (id, persona_id, node, depth, weight, source, last_touched)
       VALUES (?, ?, ?, 1, 0.2, 'life', ?)`,
    ).run(`interest-${personaId}-${candidate}`, personaId, candidate, now);
    addedInterest = candidate;
  }

  const retiredWords = retireOldVocab(db, personaId, now);
  const summary = generateWeeklySummary(db, personaId, now, week);
  db.prepare('INSERT OR REPLACE INTO weekly_summaries (persona_id, week, summary) VALUES (?, ?, ?)').run(
    personaId,
    week,
    summary,
  );
  return {
    week,
    ran: true,
    addedInterest,
    degraded,
    reinforced,
    retiredWords,
    opinionChanges: 0,
  };
}

export function weekStart(dateKey: string): string {
  return weekKey(Date.parse(`${dateKey}T00:00:00+08:00`));
}

export function nextWeekDate(date: string): string {
  return addDays(date, 7);
}

export { dayKey };
