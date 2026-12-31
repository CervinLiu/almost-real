import {
  DOWNGRADE_COOLDOWN_MS,
  STAGE_XP_THRESHOLDS,
  UPGRADE_GATES,
  XP_RULES,
  type Relation,
  type Stage,
  type XpEventName,
} from '@almost-real/shared';

export function createInitialRelation(): Relation {
  return {
    stage: 0,
    xp: 0,
    trust: 0.2,
    security: 0.5,
    irritation: 0,
    gates: [],
    unresolved: [],
    lastSeenAt: null,
    petName: null,
    cooldownUntil: null,
  };
}

export function relationDepth(stage: Stage): number {
  return stage / 5;
}

export function requiredGatesFor(target: Stage): string[] {
  return UPGRADE_GATES[target] ?? [];
}

export function hasRequiredGates(relation: Relation, target: Stage): boolean {
  return requiredGatesFor(target).every((g) => relation.gates.includes(g));
}

export function canUpgrade(relation: Relation, now: number): boolean {
  if (relation.stage >= 5) return false;
  if (relation.cooldownUntil !== null && relation.cooldownUntil > now) return false;
  const target = (relation.stage + 1) as Stage;
  if (relation.xp < (STAGE_XP_THRESHOLDS[target] ?? Infinity)) return false;
  return hasRequiredGates(relation, target);
}

function applyUpgrades(relation: Relation, now: number): { relation: Relation; upgraded: boolean } {
  let current = relation;
  let upgraded = false;
  while (canUpgrade(current, now)) {
    current = { ...current, stage: (current.stage + 1) as Stage };
    upgraded = true;
  }
  return { relation: current, upgraded };
}

export interface RelationChange {
  relation: Relation;
  xpDelta: number;
  stageBefore: Stage;
  stageAfter: Stage;
  upgraded: boolean;
  downgraded: boolean;
}

/** 加分/扣分；XP 跌破当前阶段阈值或背叛事件可降级（降一级并冷却） */
export function applyXpEvent(
  relation: Relation,
  event: XpEventName,
  now: number,
  multiplier = 1,
): RelationChange {
  const delta = Math.round(XP_RULES[event] * multiplier * 100) / 100;
  const stageBefore = relation.stage;
  let next: Relation = {
    ...relation,
    xp: Math.max(0, relation.xp + delta),
    lastSeenAt: now,
  };

  if (event === 'share') next.trust = Math.min(1, next.trust + 0.02);
  if (event === 'serious_reply') next.trust = Math.min(1, next.trust + 0.01);
  if (event === 'shared_event') next.trust = Math.min(1, next.trust + 0.05);
  if (event === 'conflict_repair') next.trust = Math.min(1, next.trust + 0.08);
  if (event === 'betrayal') next.trust = Math.max(0, next.trust - 0.3);
  if (event === 'pushy') next.security = Math.max(0, next.security - 0.08);
  if (event === 'ghost_24h') next.security = Math.max(0, next.security - 0.05);
  if (event === 'share') next.security = Math.min(1, next.security + 0.01);

  let downgraded = false;
  const threshold = next.stage > 0 ? (STAGE_XP_THRESHOLDS[next.stage] ?? 0) : 0;
  // ★ 降级迟滞：刚过阈值的内容不被一次小事件打回；越高的阶段缓冲越大
  const buffer = Math.max(4, Math.ceil(threshold * 0.05));
  const belowThreshold = next.stage > 0 && next.xp < threshold - buffer;
  if (event === 'betrayal' || belowThreshold) {
    if (next.stage > 0) {
      next = {
        ...next,
        stage: (next.stage - 1) as Stage,
        cooldownUntil: now + DOWNGRADE_COOLDOWN_MS,
      };
      downgraded = true;
    }
  }

  const after = applyUpgrades(next, now);
  next = after.relation;
  return {
    relation: next,
    xpDelta: delta,
    stageBefore,
    stageAfter: next.stage,
    upgraded: after.upgraded,
    downgraded,
  };
}

/** 事件门：第一次深夜长聊等；满足 XP 后自动升级 */
export function grantGate(relation: Relation, gate: string, now: number): RelationChange {
  const stageBefore = relation.stage;
  let next: Relation = relation.gates.includes(gate)
    ? relation
    : { ...relation, gates: [...relation.gates, gate] };
  const after = applyUpgrades(next, now);
  next = after.relation;
  return {
    relation: next,
    xpDelta: 0,
    stageBefore,
    stageAfter: next.stage,
    upgraded: after.upgraded,
    downgraded: false,
  };
}

/** 测试/调试：强制阶段（清冷却，保留 XP 与门） */
export function forceStage(relation: Relation, stage: Stage): Relation {
  const threshold = STAGE_XP_THRESHOLDS[stage] ?? 0;
  return {
    ...relation,
    stage,
    xp: Math.max(relation.xp, threshold),
    cooldownUntil: null,
  };
}

export function stageThresholdFor(stage: Stage): number {
  return STAGE_XP_THRESHOLDS[stage] ?? 0;
}
