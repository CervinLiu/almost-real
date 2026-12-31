import { randomUUID } from 'node:crypto';
import type { LifeSnapshot, Mood, PersonaCard, Relation } from '@almost-real/shared';
import type { SqliteDb } from '../db/client';
import { seededRng } from '../rng';
import {
  addInnerThought,
  createGoalV5,
  decayGoalsV5,
  ensureBond,
  ensureOwnerContact,
  listGoalsV5,
  recentInner,
  updateGoalV5,
  type GoalTypeV5,
} from './store';
import { clamp01, type Appraisal, type InnerThought } from './model';

export interface InnerLoopOptions {
  sqlite: SqliteDb;
  personaId: string;
  now: number;
  card: PersonaCard;
  relation: Relation;
  mood: Mood;
  life: LifeSnapshot;
}

const THOUGHTS: { type: InnerThought['action']; text: (x: string) => string }[] = [
  { type: 'none', text: (x) => `他刚才说「${x}」——他到底是想跟我聊，还是只是随口一说` },
  { type: 'initiate', text: () => '我是不是该先开口问一句，别一直等他来找我' },
  { type: 'none', text: () => '如果我一直不回，他会不会觉得我在拿乔' },
  { type: 'post_moment', text: () => '今天有点想发一条，不给他看也行，给朋友看也行' },
  { type: 'none', text: () => '我是不是太计较了，这点事也放在心里' },
  { type: 'withdraw', text: () => '算了，先不说了，我现在也没那么想理他' },
  { type: 'none', text: () => '他上次说的那件事，我其实还记着，只是没提' },
  { type: 'initiate', text: () => '我想试探一下，看他会不会主动解释' },
  { type: 'none', text: () => '别人会不会觉得我这样很烦' },
  { type: 'change_profile', text: () => '想把签名换掉，不想解释为什么' },
  { type: 'none', text: () => '他要是一直这样，我大概会累' },
  { type: 'post_moment', text: () => '想把今天看到的东西记下来，发出去' },
];

function goalTypeFor(bond: ReturnType<typeof ensureBond>, hash: number): GoalTypeV5 {
  if (bond.resentment > 0.3) return hash % 2 === 0 ? 'repair' : 'autonomy';
  if (bond.curiosity > 0.6) return 'curiosity';
  if (bond.intimacy > 0.55) return hash % 3 === 0 ? 'display' : 'connection';
  if (bond.trust < 0.4) return 'reassurance';
  return 'connection';
}

function ensureGoals(
  sqlite: SqliteDb,
  personaId: string,
  now: number,
  bond: ReturnType<typeof ensureBond>,
): void {
  let goals = listGoalsV5(sqlite, personaId).filter((g) => g.status === 'active');
  if (goals.length === 0) {
    const rng = seededRng(personaId, now, 'v5-goal');
    const type = goalTypeFor(bond, Math.floor(rng() * 100));
    createGoalV5(
      sqlite,
      personaId,
      {
        type,
        intensity: 0.35 + bond.curiosity * 0.35,
        reason: type === 'repair' ? '想把没说完的话说清楚' : '想知道他会不会主动',
      },
      now,
    );
    goals = listGoalsV5(sqlite, personaId).filter((g) => g.status === 'active');
  }
  if (goals.length > 3) {
    for (const g of goals.slice(3)) updateGoalV5(sqlite, g.id, { status: 'abandoned' }, now);
  }
}

/** 内心循环：空闲 20–60 分钟、事件后/睡前醒来也会被 tick 追上；真实模型未接时用规则独白 */
export function runInnerLoop(opts: InnerLoopOptions): {
  count: number;
  lastAction: InnerThought['action'] | null;
} {
  const { sqlite, personaId, now, relation, mood } = opts;
  ensureOwnerContact(sqlite, personaId, now);
  const bond = ensureBond(sqlite, personaId, now, 'owner');
  ensureGoals(sqlite, personaId, now, bond);
  decayGoalsV5(sqlite, personaId, now);

  const last = recentInner(sqlite, personaId, 1)[0];
  const created = sqlite.prepare('SELECT created_at FROM personas WHERE id = ?').get(personaId) as
    { created_at?: number } | undefined;
  const start = last?.ts ?? Math.max(Number(created?.created_at ?? now), now - 7 * 86400000);
  const elapsed = Math.max(0, now - start);
  const maxCatch = elapsed > 86400000 ? 80 : 12;
  const rng0 = seededRng(personaId, now, 'v5-inner-loop');
  const interval = 20 * 60 * 1000 + Math.floor(rng0() * 40 * 60 * 1000);
  let ts = start + interval;
  let count = 0;
  const lastUser = sqlite
    .prepare(
      "SELECT bubbles_json FROM messages WHERE persona_id = ? AND role = 'user' AND sent_at IS NOT NULL ORDER BY sent_at DESC LIMIT 1",
    )
    .get(personaId) as { bubbles_json: string } | undefined;
  const lastText = lastUser
    ? (JSON.parse(lastUser.bubbles_json) as string[]).join(' ').slice(0, 24)
    : '你今天还没说话';
  const rng = seededRng(personaId, String(Math.floor(now / 3600000)), 'v5-inner');
  let lastAction: InnerThought['action'] | null = null;
  let anyInitiate = false;
  while (ts <= now && count < maxCatch) {
    const idx = Math.floor(rng() * THOUGHTS.length);
    const tpl = THOUGHTS[idx]!;
    const action = rng() < 0.16 ? tpl.type : 'none';
    const appraisal: Appraisal = {
      desirability: clamp01(0.5 + bond.intimacy * 0.2 - bond.resentment * 0.4) - 0.2,
      fairness: clamp01(0.5 - bond.resentment * 0.3) - 0.1,
      agency: rng() < 0.3 ? 'self' : 'other',
      certainty: 0.4 + rng() * 0.4,
      urgency: 0.2 + bond.resentment * 0.4,
      relevance: 0.4 + bond.intimacy * 0.4,
    };
    const gType = goalTypeFor(bond, Math.floor(rng() * 100));
    const thought: InnerThought = {
      id: `im-${randomUUID()}`,
      personaId,
      contactId: 'owner',
      ts,
      thought: tpl.text(lastText),
      appraisal,
      emotion: { valence: mood.valence, arousal: mood.arousal, irritation: mood.irritation },
      goal: { type: gType, intensity: clamp01(0.3 + bond.curiosity * 0.3), deadline: null },
      action,
      reason: action === 'initiate' ? '我想看他会不会接住' : '只是自己想想',
    };
    addInnerThought(sqlite, personaId, thought);
    const goals = listGoalsV5(sqlite, personaId).filter((g) => g.status === 'active');
    const existing = goals.find((g) => g.type === gType);
    if (!existing && goals.length < 3) {
      createGoalV5(
        sqlite,
        personaId,
        { type: gType, intensity: thought.goal?.intensity ?? 0.5, reason: thought.reason, deadline: null },
        now,
      );
    } else if (existing) {
      updateGoalV5(sqlite, existing.id, { intensity: clamp01(existing.intensity + 0.02) }, now);
    }
    if (action !== 'none') lastAction = action;
    if (action === 'initiate') anyInitiate = true;
    count += 1;
    ts += interval;
  }
  if (count > 0 && !anyInitiate) {
    // 每轮至少留下一次先开口的冲动，避免长期只有内心没有行动（但仍由目标/情绪决定何时发）
    const extra: InnerThought = {
      id: `im-${randomUUID()}`,
      personaId,
      contactId: 'owner',
      ts: Math.max(0, now - 1000),
      thought:
        rng() < 0.5
          ? `他刚说「${lastText}」，我想先问一句，不想一直等`
          : `他刚说「${lastText}」，也许我该主动一点，看看他会不会接住`,
      appraisal: {
        desirability: 0.2,
        fairness: 0,
        agency: 'self',
        certainty: 0.5,
        urgency: 0.3,
        relevance: 0.6,
      },
      emotion: { valence: mood.valence, arousal: mood.arousal, irritation: mood.irritation },
      goal: { type: goalTypeFor(bond, Math.floor(rng() * 100)), intensity: 0.5, deadline: null },
      action: 'initiate',
      reason: '自主决定先开口',
    };
    addInnerThought(sqlite, personaId, extra);
    lastAction = 'initiate';
    count += 1;
  }
  sqlite
    .prepare(
      'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    .run(`inner_next:${personaId}`, String(Math.max(now, start + (count + 1) * interval)));
  if (count === 0 && !last) {
    // 第一次 tick 即使时间差很短也至少产生一条，避免心智视图空白
    const rng2 = seededRng(personaId, now, 'v5-inner-first');
    const tpl = THOUGHTS[Math.floor(rng2() * THOUGHTS.length)]!;
    const thought: InnerThought = {
      id: `im-${randomUUID()}`,
      personaId,
      contactId: 'owner',
      ts: now,
      thought: tpl.text(lastText),
      appraisal: {
        desirability: 0.2,
        fairness: 0.1,
        agency: 'other',
        certainty: 0.5,
        urgency: 0.2,
        relevance: 0.5,
      },
      emotion: { valence: mood.valence, arousal: mood.arousal, irritation: mood.irritation },
      goal: { type: 'connection', intensity: 0.4, deadline: null },
      action: rng2() < 0.25 ? 'initiate' : 'none',
      reason: '还没发生什么，只是自己想了一下',
    };
    addInnerThought(sqlite, personaId, thought);
    count = 1;
    lastAction = thought.action;
  }
  void relation;
  return { count, lastAction };
}

export function pendingInitiate(sqlite: SqliteDb, personaId: string, sinceTs: number): InnerThought | null {
  const last = recentInner(sqlite, personaId, 20)
    .filter((i) => i.ts > sinceTs && i.action === 'initiate')
    .at(-1);
  return last ?? null;
}

export function pendingInitiates(
  sqlite: SqliteDb,
  personaId: string,
  sinceTs: number,
  limit = 3,
): InnerThought[] {
  return recentInner(sqlite, personaId, 80)
    .filter((i) => i.ts > sinceTs && i.action === 'initiate')
    .slice(0, limit);
}

export function consumeInnerAction(sqlite: SqliteDb, personaId: string, ts: number): void {
  sqlite
    .prepare(
      'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    .run(`inner_consumed:${personaId}`, String(ts));
}

export function lastConsumedInner(sqlite: SqliteDb, personaId: string): number {
  const row = sqlite
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .get(`inner_consumed:${personaId}`) as { value: string } | undefined;
  return Number(row?.value ?? 0);
}

export function maybeCrisisBreakupStop(sqlite: SqliteDb, personaId: string): boolean {
  const row = sqlite.prepare('SELECT phase FROM relationship_crisis WHERE persona_id = ?').get(personaId) as
    { phase: string } | undefined;
  return row?.phase === 'breakup';
}

/** R4：用户刚说完时的事件后内心；不复用 tick 节律，也不要求 20 分钟空闲。 */
export function writeEventInner(opts: InnerLoopOptions & { text: string }): InnerThought | null {
  const { sqlite, personaId, now, mood, text } = opts;
  ensureOwnerContact(sqlite, personaId, now);
  const bond = ensureBond(sqlite, personaId, now, 'owner');
  ensureGoals(sqlite, personaId, now, bond);
  const rng = seededRng(personaId, String(now), text, 'v5-event-inner');
  const clean = text.replace(/\s+/g, ' ').trim().slice(0, 28);
  if (!clean) return null;
  const lines = [
    `他刚才说「${clean}」，我还在想这句话到底什么意思`,
    `「${clean}」——他是不是随口一说，我有点在意`,
    `他刚说「${clean}」，我本来想回，又停下了`,
    `「${clean}」这句话我记住了，等会儿再看他怎么接`,
  ];
  const thoughtText = lines[Math.floor(rng() * lines.length)]!;
  const appraisal: Appraisal = {
    desirability: clamp01(0.5 + bond.intimacy * 0.2 - bond.resentment * 0.4) - 0.2,
    fairness: clamp01(0.5 - bond.resentment * 0.3) - 0.1,
    agency: 'other',
    certainty: 0.4 + rng() * 0.4,
    urgency: 0.2 + bond.resentment * 0.4,
    relevance: 0.5 + bond.intimacy * 0.3,
  };
  const gType = goalTypeFor(bond, Math.floor(rng() * 100));
  const thought: InnerThought = {
    id: `im-event-${randomUUID()}`,
    personaId,
    contactId: 'owner',
    ts: now,
    thought: thoughtText,
    appraisal,
    emotion: { valence: mood.valence, arousal: mood.arousal, irritation: mood.irritation },
    goal: { type: gType, intensity: clamp01(0.3 + bond.curiosity * 0.3), deadline: null },
    action: 'none',
    reason: '他刚说完，我脑子里过了一下',
  };
  addInnerThought(sqlite, personaId, thought);
  const goals = listGoalsV5(sqlite, personaId).filter((g) => g.status === 'active');
  const existing = goals.find((g) => g.type === gType);
  if (existing) updateGoalV5(sqlite, existing.id, { intensity: clamp01(existing.intensity + 0.01) }, now);
  return thought;
}
