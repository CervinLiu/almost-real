import { randomUUID } from 'node:crypto';
import type { GoalView } from '@almost-real/shared';
import type { SqliteDb } from '../db/client';
import { seededRng } from '../rng';
import { dayKey, dateAt } from '../time';

export type GoalType = GoalView['type'];

export const GOAL_TEMPLATES: Record<
  GoalType,
  { title: string; strategy: string; texts: string[]; defaultDays: number; cap: number; description: string }
> = {
  relationship: {
    title: '关系推进',
    strategy: '自然地多参与一点他的日常',
    texts: ['今天过得怎么样', '刚看到个事 想跟你说', '你今天忙不忙', '晚上有空聊会儿吗'],
    defaultDays: 30,
    cap: 0.65,
    description: '不索取承诺，只增加共同在场的时刻',
  },
  habit: {
    title: '习惯改变',
    strategy: '试着带他一起把作息往前提一点',
    texts: ['今天想早点睡 你也是', '别再熬夜了 我先睡', '明天一起吃早饭吧', '晚上别喝咖啡了'],
    defaultDays: 30,
    cap: 0.6,
    description: '用自己的节奏影响他，不说教',
  },
  self_disclosure: {
    title: '自我揭示',
    strategy: '隔几天说一件自己的小事，让他慢慢了解你',
    texts: [
      '今天路上看到一只猫 蹲在店门口',
      '刚翻到一张以前在喀什拍的照片',
      '我今天有点想吃拌面',
      '刚才剪视频剪到眼睛疼',
    ],
    defaultDays: 30,
    cap: 0.55,
    description: '暴露自己的日常与感受，不一次性说完',
  },
  explicit: {
    title: '明确要求',
    strategy: '用轻松的方式提一次想要的东西',
    texts: ['周末能陪我出去走走吗', '帮我带杯咖啡吧', '晚上想听你说话', '下次路过帮我带个烤包子'],
    defaultDays: 14,
    cap: 0.7,
    description: '直接但不逼迫，被拒也保留体面',
  },
};

export function rowToGoal(row: Record<string, unknown>): GoalView {
  return {
    id: String(row.id),
    personaId: String(row.persona_id),
    title: String(row.title),
    type: String(row.type) as GoalType,
    deadline: row.deadline === null || row.deadline === undefined ? null : Number(row.deadline),
    progress: Number(row.progress ?? 0),
    strategy: String(row.strategy ?? ''),
    naturalnessCap: Number(row.naturalness_cap ?? 0.6),
    status: String(row.status ?? 'active') as GoalView['status'],
    priority: Number(row.priority ?? 0),
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0),
  };
}

export function listGoals(sqlite: SqliteDb, personaId: string): GoalView[] {
  const rows = sqlite
    .prepare(
      "SELECT * FROM goals WHERE persona_id = ? AND COALESCE(source, 'console') = 'console' ORDER BY priority DESC, created_at ASC",
    )
    .all(personaId) as Record<string, unknown>[];
  return rows.map(rowToGoal);
}

export function getGoal(sqlite: SqliteDb, personaId: string, id: string): GoalView | null {
  const row = sqlite.prepare('SELECT * FROM goals WHERE id = ? AND persona_id = ?').get(id, personaId) as
    Record<string, unknown> | undefined;
  return row ? rowToGoal(row) : null;
}

export interface CreateGoalInput {
  title?: string;
  type: GoalType;
  deadlineDays?: number;
  strategy?: string;
  naturalnessCap?: number;
  priority?: number;
  template?: GoalType;
}

export function createGoal(
  sqlite: SqliteDb,
  personaId: string,
  input: CreateGoalInput,
  now: number,
): GoalView {
  const type = input.template ?? input.type;
  const tpl = GOAL_TEMPLATES[type] ?? GOAL_TEMPLATES.relationship;
  const deadlineDays = Math.max(1, input.deadlineDays ?? tpl.defaultDays);
  const cap = Math.min(1, Math.max(0.1, input.naturalnessCap ?? tpl.cap));
  const id = `goal-${randomUUID()}`;
  sqlite
    .prepare(
      `INSERT INTO goals (id, persona_id, title, type, deadline, progress, strategy, naturalness_cap, status, priority, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'active', ?, ?, ?)`,
    )
    .run(
      id,
      personaId,
      (input.title ?? tpl.title).slice(0, 60),
      type,
      now + deadlineDays * 86400000,
      (input.strategy ?? tpl.strategy).slice(0, 200),
      cap,
      input.priority ?? 0,
      now,
      now,
    );
  return getGoal(sqlite, personaId, id)!;
}

export function listGoalMoves(
  sqlite: SqliteDb,
  personaId: string,
  goalId?: string,
): Record<string, unknown>[] {
  const rows = goalId
    ? (sqlite
        .prepare('SELECT * FROM goal_moves WHERE persona_id = ? AND goal_id = ? ORDER BY ts ASC')
        .all(personaId, goalId) as Record<string, unknown>[])
    : (sqlite
        .prepare('SELECT * FROM goal_moves WHERE persona_id = ? ORDER BY ts ASC LIMIT 500')
        .all(personaId) as Record<string, unknown>[]);
  return rows.map((r) => ({
    id: r.id,
    goalId: r.goal_id,
    ts: Number(r.ts),
    messageText: String(r.message_text),
    intent: String(r.intent),
    progressDelta: Number(r.progress_delta),
    naturalness: Number(r.naturalness),
    risk: Number(r.risk),
  }));
}

export function activeGoalConflicts(goals: GoalView[]): string | null {
  const active = goals.filter((g) => g.status === 'active');
  if (active.length > 1) {
    return `当前有 ${active.length} 个活跃目标，按优先级 ${active.map((g) => `${g.title}(p${g.priority})`).join(' > ')} 依次执行；同时推进容易显得刻意`;
  }
  return null;
}

/** 每日为每个 active goal 生成一个 move（自然度不超过 cap），并推进进度 */
export function runGoalEngine(sqlite: SqliteDb, personaId: string, now: number): number {
  const goals = listGoals(sqlite, personaId).filter((g) => g.status === 'active');
  if (goals.length === 0) return 0;
  let moves = 0;
  const today = dayKey(now);
  for (const goal of goals) {
    if (goal.deadline !== null && now > goal.deadline) {
      sqlite.prepare("UPDATE goals SET status = 'done', updated_at = ? WHERE id = ?").run(now, goal.id);
      continue;
    }
    const start = dateAt(today, 0);
    const end = dateAt(today, 24 * 60);
    const existing = sqlite
      .prepare('SELECT 1 FROM goal_moves WHERE goal_id = ? AND ts >= ? AND ts < ?')
      .get(goal.id, start, end);
    if (existing) continue;
    const tpl = GOAL_TEMPLATES[goal.type] ?? GOAL_TEMPLATES.relationship;
    const rng = seededRng(personaId, goal.id, today, 'goal-move');
    const cap = Math.min(1, Math.max(0.05, goal.naturalnessCap));
    const naturalness = Math.round(Math.min(cap, 0.2 + rng() * Math.max(0.01, cap - 0.2)) * 1000) / 1000;
    const risk = Math.round(Math.max(0, naturalness - cap * 0.8) * 1000) / 1000;
    const text = tpl.texts[Math.floor(rng() * tpl.texts.length)]!;
    const delta = Math.round((0.015 + 0.02 * (1 - naturalness)) * 1000) / 1000;
    const ts = dateAt(today, 10 * 60 + Math.floor(rng() * 480));
    sqlite
      .prepare(
        `INSERT INTO goal_moves (id, goal_id, persona_id, ts, message_text, intent, progress_delta, naturalness, risk, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        `gm-${randomUUID()}`,
        goal.id,
        personaId,
        Math.min(ts, now),
        text,
        goal.strategy,
        delta,
        naturalness,
        risk,
        now,
      );
    const progress = Math.min(1, Math.round((goal.progress + delta) * 1000) / 1000);
    const status: GoalView['status'] = progress >= 1 ? 'done' : goal.status;
    sqlite
      .prepare('UPDATE goals SET progress = ?, status = ?, updated_at = ? WHERE id = ?')
      .run(progress, status, now, goal.id);
    moves += 1;
  }
  return moves;
}

export function updateGoal(
  sqlite: SqliteDb,
  personaId: string,
  id: string,
  patch: Partial<
    Pick<GoalView, 'status' | 'naturalnessCap' | 'strategy' | 'title' | 'priority' | 'deadline'>
  >,
  now: number,
): GoalView | null {
  const goal = getGoal(sqlite, personaId, id);
  if (!goal) return null;
  const status = patch.status ?? goal.status;
  const cap =
    patch.naturalnessCap !== undefined
      ? Math.min(1, Math.max(0.05, patch.naturalnessCap))
      : goal.naturalnessCap;
  const strategy = patch.strategy ?? goal.strategy;
  const title = patch.title ?? goal.title;
  const priority = patch.priority ?? goal.priority;
  const deadline = patch.deadline !== undefined ? patch.deadline : goal.deadline;
  sqlite
    .prepare(
      'UPDATE goals SET title = ?, status = ?, naturalness_cap = ?, strategy = ?, priority = ?, deadline = ?, updated_at = ? WHERE id = ?',
    )
    .run(title.slice(0, 60), status, cap, strategy.slice(0, 200), priority, deadline, now, id);
  return getGoal(sqlite, personaId, id);
}
