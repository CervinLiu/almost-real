import { randomUUID } from 'node:crypto';
import type { ShardState, Stage } from '@almost-real/shared';
import type { SqliteDb } from '../db/client';
import {
  extractEntities,
  ftsQueryFromEntities,
  ftsTokens,
  nextShardState,
  rankShards,
  validateAttribution,
} from './retrieval';
import { dayKey, endOfDay, startOfDay } from '../time';
import { emotionOf, sentimentScore } from '../engine/sentiment';
import { checkHardRules } from '../engine/review';

export interface MessageRow {
  id: string;
  role: string;
  bubbles: string[];
  sentAt: number | null;
  readAt: number | null;
  meta: Record<string, unknown>;
}

export interface L0Row {
  ts: number;
  role: string;
  gist: string;
  topics: string[];
  emotion: string;
}

export interface StoredShard {
  id: string;
  personaId: string;
  title: string;
  aliases: string[];
  startAt: number;
  endAt: number;
  summary: string;
  facts: string[];
  openLoops: string[];
  emotion: { valence?: number; labels?: string[] };
  keywords: string[];
  messageIds: string[];
  importance: number;
  state: ShardState;
}

export interface RetrievedShard {
  shard: StoredShard;
  usage: 'fact' | 'association' | 'fuzzy';
  score: number;
  reasons: string[];
}

export interface MemoryCard {
  id: string;
  kind: string;
  content: string;
  importance: number;
}

export interface MemoryBundle {
  l0: L0Row[];
  shards: RetrievedShard[];
  cards: MemoryCard[];
  queryEntities: string[];
}

const SEAL_GAP_MS = 30 * 60 * 1000;
const EXPLICIT_SWITCH = /(对了|说个事|换个话题|换个事|另外|聊点别的|不聊这个了)/u;
const CLOSURE =
  /^(行|好|好的|嗯|嗯嗯|哦|睡了|先这样|先睡了|晚安|拜拜|就这样|回头聊|先忙|去忙了)[吧啊了呢。.!！~～\s]*$/u;

export function rowToMessages(rows: Record<string, unknown>[]): MessageRow[] {
  return rows.map((r) => ({
    id: String(r.id),
    role: String(r.role),
    bubbles: JSON.parse(String(r.bubbles_json ?? '[]')) as string[],
    sentAt: r.sent_at === null || r.sent_at === undefined ? null : Number(r.sent_at),
    readAt: r.read_at === null || r.read_at === undefined ? null : Number(r.read_at),
    meta: JSON.parse(String(r.meta_json ?? '{}')) as Record<string, unknown>,
  }));
}

export function messageText(m: MessageRow): string {
  return m.bubbles.join(' ');
}

export function appendStream(
  db: SqliteDb,
  personaId: string,
  ts: number,
  role: string,
  gist: string,
  topics: string[] = [],
  emotion = 'neutral',
): void {
  db.prepare(
    `INSERT INTO session_stream (id, persona_id, ts, role, gist, topics_json, emotion)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    `stream-${randomUUID()}`,
    personaId,
    ts,
    role,
    gist.slice(0, 120),
    JSON.stringify(topics.slice(0, 8)),
    emotion,
  );
}

export function appendMessageStream(
  db: SqliteDb,
  personaId: string,
  role: string,
  text: string,
  ts: number,
  topics: string[],
  emotion?: string,
): void {
  const speaker = role === 'user' ? '他' : personaName(db, personaId);
  const emo = emotion ?? emotionOf(text);
  const topicText = topics.slice(0, 2).join('、');
  appendStream(
    db,
    personaId,
    ts,
    role,
    `${speaker}（${emo}${topicText ? `/${topicText}` : ''}）：${text.slice(0, 70)}`,
    topics,
    emo,
  );
}

function personaName(db: SqliteDb, personaId: string): string {
  const row = db.prepare('SELECT name FROM personas WHERE id = ?').get(personaId) as
    { name?: string } | undefined;
  return row?.name || '她';
}

function lastSealedEnd(db: SqliteDb, personaId: string): number {
  const row = db
    .prepare('SELECT COALESCE(MAX(end_at), 0) AS end_at FROM topic_shards WHERE persona_id = ?')
    .get(personaId) as { end_at: number };
  return Number(row?.end_at ?? 0);
}

export function openMessages(db: SqliteDb, personaId: string, now: number): MessageRow[] {
  const since = lastSealedEnd(db, personaId);
  const rows = db
    .prepare(
      `SELECT * FROM messages
       WHERE persona_id = ? AND sent_at IS NOT NULL AND sent_at <= ? AND sent_at > ?
         AND role IN ('user','assistant')
         AND bubbles_json != '[]'
       ORDER BY sent_at ASC, rowid ASC`,
    )
    .all(personaId, now, since) as Record<string, unknown>[];
  return rowToMessages(rows);
}

export interface SealDecision {
  seal: boolean;
  reason: string;
  includeLast: boolean;
}

/** 切分信号：显式切换、实体突变、间隔>30min、对话闭合、每12轮兜底、情绪跳变>0.6 */
export function evaluateSealSignal(messages: MessageRow[]): SealDecision {
  if (messages.length === 0) return { seal: false, reason: 'empty', includeLast: false };
  const last = messages[messages.length - 1]!;
  const lastText = messageText(last);
  if (last.role === 'user') {
    if (CLOSURE.test(lastText.trim())) return { seal: true, reason: 'closure', includeLast: true };
    if (EXPLICIT_SWITCH.test(lastText)) return { seal: true, reason: 'explicit_switch', includeLast: false };
  }
  const userMsgs = messages.filter((m) => m.role === 'user');
  if (userMsgs.length >= 12 || messages.length >= 24) {
    return { seal: true, reason: 'turn_limit', includeLast: true };
  }
  if (messages.length >= 2) {
    const prev = messages[messages.length - 2]!;
    const gap = (last.sentAt ?? 0) - (prev.sentAt ?? 0);
    if (gap > SEAL_GAP_MS) {
      return { seal: true, reason: 'gap', includeLast: last.role === 'user' ? false : true };
    }
  }
  if (userMsgs.length >= 2) {
    const prevUser = userMsgs[userMsgs.length - 2]!;
    const newUser = userMsgs[userMsgs.length - 1]!;
    const prevText = messageText(prevUser);
    const newText = messageText(newUser);
    const jump = Math.abs(sentimentScore(newText) - sentimentScore(prevText));
    if (jump > 0.6) {
      return { seal: true, reason: 'emotion_jump', includeLast: last.role === 'user' ? false : true };
    }
    const prevEntities = extractEntities(prevText);
    const newEntities = extractEntities(newText);
    const overlap = newEntities.some((e) => prevEntities.includes(e));
    if (prevEntities.length > 0 && newEntities.length > 0 && !overlap) {
      return { seal: true, reason: 'entity_shift', includeLast: last.role === 'user' ? false : true };
    }
  }
  return { seal: false, reason: 'none', includeLast: true };
}

export function topEntity(text: string, dictionary: string[] = []): string | null {
  const entities = extractEntities(text, { dictionary });
  const counts = new Map<string, number>();
  for (const e of entities) counts.set(e, (counts.get(e) ?? 0) + 1);
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
  return sorted[0]?.[0] ?? null;
}

export function buildShard(messages: MessageRow[], now: number): Omit<StoredShard, 'id' | 'personaId'> {
  const ordered = [...messages].sort((a, b) => (a.sentAt ?? 0) - (b.sentAt ?? 0));
  const texts = ordered.map((m) => ({ role: m.role, text: messageText(m), ts: m.sentAt ?? now }));
  const allText = texts.map((t) => t.text).join(' ');
  const userText = texts
    .filter((t) => t.role === 'user')
    .map((t) => t.text)
    .join(' ');
  const herText = texts
    .filter((t) => t.role !== 'user')
    .map((t) => t.text)
    .join(' ');
  const userTexts = texts.filter((t) => t.role === 'user').map((t) => t.text);
  const entities = extractEntities(allText, { limit: 40 });
  const counts = new Map<string, number>();
  const countIn = (haystack: string, needle: string): number => {
    let count = 0;
    let idx = 0;
    while ((idx = haystack.indexOf(needle, idx)) >= 0) {
      count += 1;
      idx += needle.length;
    }
    return count;
  };
  for (const e of entities) {
    // 话题标题以“他说过的”为主：用户文本权重 ×2
    counts.set(e, countIn(userText, e) * 2 + countIn(herText, e));
  }
  const sorted = [...counts.entries()]
    .filter(([e]) => e.length >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
  const title = sorted[0]?.[0] ?? (userTexts[0] ?? allText).slice(0, 8);
  const keywords = sorted.slice(0, 8).map(([e]) => e);
  const facts = userTexts.slice(-5).map((t) => `他：${t.slice(0, 100)}`);
  const openLoops = userTexts
    .filter((t) => /[?？]|吗|什么|怎么|哪|多少|是不是|能不能|好不好/u.test(t))
    .slice(-3)
    .map((t) => t.slice(0, 60));
  const summary = texts
    .slice(-8)
    .map((t) => `${t.role === 'user' ? '他' : '她'}：${t.text.slice(0, 36)}`)
    .join('；')
    .slice(0, 150);
  const userCount = userTexts.length;
  const turns = texts.length;
  const importance = Math.min(
    0.85,
    Math.max(0.15, 0.2 + 0.05 * userCount + 0.04 * facts.length + (turns >= 4 ? 0.1 : 0)),
  );
  const avg = texts.reduce((sum, t) => sum + sentimentScore(t.text), 0) / Math.max(1, texts.length);
  const labels = [...new Set(texts.map((t) => emotionOf(t.text)).filter((e) => e !== 'neutral'))];
  return {
    title,
    aliases: keywords.slice(0, 4),
    startAt: texts[0]?.ts ?? now,
    endAt: texts[texts.length - 1]?.ts ?? now,
    summary,
    facts,
    openLoops,
    emotion: { valence: Math.round(avg * 100) / 100, labels },
    keywords,
    messageIds: ordered.map((m) => m.id),
    importance: Math.round(importance * 100) / 100,
    state: 'closed',
  };
}

export function indexShardFts(db: SqliteDb, shardId: string, tokens: string[]): void {
  db.prepare('DELETE FROM topic_shards_fts WHERE shard_id = ?').run(shardId);
  db.prepare('INSERT INTO topic_shards_fts (shard_id, tokens) VALUES (?, ?)').run(shardId, tokens.join(' '));
}

export function sealShard(
  db: SqliteDb,
  personaId: string,
  messages: MessageRow[],
  now: number,
): StoredShard | null {
  if (messages.length === 0) return null;
  const built = buildShard(messages, now);
  const id = `shard-${randomUUID()}`;
  db.prepare(
    `INSERT INTO topic_shards
     (id, persona_id, title, aliases_json, start_at, end_at, summary, facts_json, open_loops_json,
      emotion_json, keywords_json, message_ids_json, importance, state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    personaId,
    built.title,
    JSON.stringify(built.aliases),
    built.startAt,
    built.endAt,
    built.summary,
    JSON.stringify(built.facts),
    JSON.stringify(built.openLoops),
    JSON.stringify(built.emotion),
    JSON.stringify(built.keywords),
    JSON.stringify(built.messageIds),
    built.importance,
    built.state,
  );
  const tokens = ftsTokens(
    [built.title, built.summary, built.keywords.join(' '), built.aliases.join(' ')].join(' '),
  );
  indexShardFts(db, id, tokens);
  return { ...built, id, personaId };
}

/** 按主题把一段消息分成消息簇；同一簇只保留一个主话题，冰水/咖啡不混 */
export function clusterMessagesByTopic(messages: MessageRow[]): MessageRow[][] {
  const clusters: MessageRow[][] = [];
  let current: MessageRow[] = [];
  let topics = new Set<string>();
  let userCount = 0;
  const addToCurrent = (m: MessageRow): void => {
    current.push(m);
    if (m.role === 'user') {
      userCount += 1;
      for (const e of extractEntities(messageText(m), { limit: 16 })) {
        if (e.length >= 2) topics.add(e);
      }
    }
  };
  for (const m of messages) {
    if (m.role === 'user') {
      const text = messageText(m);
      // 收尾/告别的短句仍属于当前话题，不新开簇
      if (CLOSURE.test(text.trim())) {
        addToCurrent(m);
        continue;
      }
      const ents = extractEntities(text, { limit: 16 }).filter((e) => e.length >= 2);
      const overlap = ents.some((e) => topics.has(e));
      // 旧话题已有至少 2 轮，且新消息与旧话题实体零交集：开新簇
      if (current.length > 0 && userCount >= 2 && ents.length > 0 && !overlap) {
        clusters.push(current);
        current = [];
        topics = new Set();
        userCount = 0;
      }
    }
    addToCurrent(m);
  }
  if (current.length > 0) clusters.push(current);
  return clusters;
}

/** 在生成回复之前调用：有新消息就按信号把上一段封成 L1 分片（按主题分簇） */
export function maybeSealOnIncoming(
  db: SqliteDb,
  personaId: string,
  now: number,
): { sealed: boolean; reason: string; shardId?: string } {
  const open = openMessages(db, personaId, now);
  if (open.length === 0) return { sealed: false, reason: 'empty' };
  const decision = evaluateSealSignal(open);
  const staleGap = open.length > 1 && now - (open[open.length - 1]?.sentAt ?? now) > SEAL_GAP_MS;
  if (!decision.seal && !staleGap) return { sealed: false, reason: 'none' };
  // 一天最多 8 片：到达上限后不再封新片（留待次日或 L0 检索）
  const dayCount = db
    .prepare('SELECT COUNT(*) AS c FROM topic_shards WHERE persona_id = ? AND end_at >= ? AND end_at < ?')
    .get(personaId, startOfDay(now), endOfDay(now)) as { c: number };
  if (Number(dayCount.c) >= 8) return { sealed: false, reason: 'daily_cap' };
  const reason = decision.seal ? decision.reason : 'idle_30m';
  const slice = decision.seal && !decision.includeLast ? open.slice(0, -1) : open;
  if (slice.length === 0) return { sealed: false, reason };
  const clusters = clusterMessagesByTopic(slice).filter((c) => c.some((m) => m.role === 'user'));
  if (clusters.length === 0) return { sealed: false, reason };
  let lastId: string | undefined;
  let sealedAny = false;
  for (const cluster of clusters) {
    const used = Number(
      (
        db
          .prepare(
            'SELECT COUNT(*) AS c FROM topic_shards WHERE persona_id = ? AND end_at >= ? AND end_at < ?',
          )
          .get(personaId, startOfDay(now), endOfDay(now)) as { c: number }
      ).c,
    );
    if (used >= 8) break;
    const shard = sealShard(db, personaId, cluster, now);
    if (shard) {
      sealedAny = true;
      lastId = shard.id;
    }
  }
  return sealedAny ? { sealed: true, reason, shardId: lastId } : { sealed: false, reason: 'daily_cap' };
}

export function rowToShard(row: Record<string, unknown>): StoredShard {
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    title: String(row.title),
    aliases: JSON.parse(String(row.aliases_json ?? '[]')) as string[],
    startAt: Number(row.start_at),
    endAt: Number(row.end_at),
    summary: String(row.summary ?? ''),
    facts: JSON.parse(String(row.facts_json ?? '[]')) as string[],
    openLoops: JSON.parse(String(row.open_loops_json ?? '[]')) as string[],
    emotion: JSON.parse(String(row.emotion_json ?? '{}')) as { valence?: number; labels?: string[] },
    keywords: JSON.parse(String(row.keywords_json ?? '[]')) as string[],
    messageIds: JSON.parse(String(row.message_ids_json ?? '[]')) as string[],
    importance: Number(row.importance),
    state: String(row.state ?? 'closed') as ShardState,
  };
}

export function listShards(db: SqliteDb, personaId: string, limit = 300): StoredShard[] {
  const rows = db
    .prepare('SELECT * FROM topic_shards WHERE persona_id = ? ORDER BY end_at DESC LIMIT ?')
    .all(personaId, limit) as Record<string, unknown>[];
  return rows.map(rowToShard);
}

export function retrieveMemory(
  db: SqliteDb,
  personaId: string,
  queryText: string,
  now: number,
  dictionary: string[] = [],
): MemoryBundle {
  const queryEntities = extractEntities(queryText, { dictionary });
  const allShards = listShards(db, personaId, 100000);
  const ftsQuery = ftsQueryFromEntities(queryEntities);
  let ftsIds = new Set<string>();
  if (ftsQuery) {
    try {
      const rows = db
        .prepare('SELECT shard_id FROM topic_shards_fts WHERE topic_shards_fts MATCH ? LIMIT 2000')
        .all(ftsQuery) as { shard_id: string }[];
      ftsIds = new Set(rows.map((r) => r.shard_id));
    } catch {
      ftsIds = new Set();
    }
  }
  const ranked = rankShards(
    queryEntities,
    allShards.map((s) => ({
      id: s.id,
      title: s.title,
      summary: s.summary,
      keywords: s.keywords,
      importance: s.importance,
      endAt: s.endAt,
      ftsMatch: ftsIds.has(s.id),
    })),
    now,
  );
  const shardById = new Map(allShards.map((s) => [s.id, s]));
  const out: RetrievedShard[] = [];
  for (const item of ranked) {
    if (out.length >= 3) break;
    const shard = shardById.get(item.shard.id);
    if (!shard) continue;
    if (item.score < 0.25) continue;
    const attr = validateAttribution({
      queryText,
      queryEntities,
      shard: { ...item.shard, personaId: shard.personaId },
      now,
      personaId,
      otherTopics: allShards.filter((s) => s.id !== shard.id).map((s) => s.title),
    });
    const fuzzy = shard.state === 'fuzzy';
    let usage: RetrievedShard['usage'] | null = null;
    if (fuzzy) usage = 'fuzzy';
    else if (attr.canUseAsFact) usage = 'fact';
    else if (attr.canUseAsAssociation) usage = 'association';
    if (!usage) continue;
    out.push({ shard, usage, score: item.score, reasons: attr.reasons });
  }
  const l0Rows = db
    .prepare(
      `SELECT ts, role, gist, topics_json, emotion FROM session_stream
       WHERE persona_id = ? ORDER BY ts DESC, rowid DESC LIMIT 40`,
    )
    .all(personaId) as Record<string, unknown>[];
  const l0: L0Row[] = l0Rows.reverse().map((r) => ({
    ts: Number(r.ts),
    role: String(r.role),
    gist: String(r.gist),
    topics: JSON.parse(String(r.topics_json ?? '[]')) as string[],
    emotion: String(r.emotion ?? 'neutral'),
  }));
  const cardRows = db
    .prepare(
      `SELECT id, kind, content, importance FROM memory_cards
       WHERE persona_id = ? AND kind IN ('user','relation','long_term') ORDER BY importance DESC LIMIT 8`,
    )
    .all(personaId) as { id: string; kind: string; content: string; importance: number }[];
  const cards: MemoryCard[] = cardRows.map((r) => ({
    id: r.id,
    kind: r.kind,
    content: r.content,
    importance: Number(r.importance),
  }));
  return { l0, shards: out, cards, queryEntities };
}

export function compressOldStream(db: SqliteDb, personaId: string, now: number): number {
  const cutoff = now - 24 * 3600 * 1000;
  const rows = db
    .prepare(
      'SELECT id, ts, gist FROM session_stream WHERE persona_id = ? AND ts <= ? ORDER BY ts ASC LIMIT 2000',
    )
    .all(personaId, cutoff) as { id: string; ts: number; gist: string }[];
  if (rows.length === 0) return 0;
  const byDay = new Map<string, string[]>();
  const ids: string[] = [];
  for (const row of rows) {
    const key = dayKey(row.ts);
    const arr = byDay.get(key) ?? [];
    arr.push(row.gist);
    byDay.set(key, arr);
    ids.push(row.id);
  }
  const insertCard = db.prepare(
    `INSERT INTO memory_cards (id, persona_id, kind, content, importance, half_life_days, last_used_at)
     VALUES (?, ?, 'day_summary', ?, 0.4, 180, NULL) ON CONFLICT(id) DO NOTHING`,
  );
  for (const [date, gists] of byDay) {
    insertCard.run(`daysum-${personaId}-${date}`, personaId, `${date}：${gists.join('；').slice(0, 500)}`);
  }
  const del = db.prepare('DELETE FROM session_stream WHERE id = ?');
  const tx = db.transaction((list: string[]) => {
    for (const id of list) del.run(id);
  });
  tx(ids);
  return ids.length;
}

/** 主动遗忘：importance < 0.3 且 7 天未碰 → fuzzy（只剩标题） */
export function applyFuzzyForgotten(db: SqliteDb, personaId: string, now: number): number {
  const shards = listShards(db, personaId);
  let changed = 0;
  for (const shard of shards) {
    if (shard.state === 'fuzzy') continue;
    const next = nextShardState(shard.state, shard.importance, shard.endAt, now);
    if (next === 'fuzzy') {
      db.prepare(
        `UPDATE topic_shards SET state = 'fuzzy', summary = '', facts_json = '[]', open_loops_json = '[]', emotion_json = '{}'
         WHERE id = ?`,
      ).run(shard.id);
      indexShardFts(
        db,
        shard.id,
        ftsTokens(`${shard.title} ${shard.aliases.join(' ')} ${shard.keywords.join(' ')}`),
      );
      changed += 1;
    }
  }
  return changed;
}

export function isCleanBubble(text: string, stage: Stage = 0): boolean {
  return checkHardRules([text], { stage }).length === 0;
}
