import { describe, expect, it } from 'vitest';
import {
  applyXpEvent,
  canUpgrade,
  createInitialRelation,
  forceStage,
  grantGate,
  hasRequiredGates,
  relationDepth,
  requiredGatesFor,
  stageThresholdFor,
} from '../src/state/relation';
import { DOWNGRADE_COOLDOWN_MS, STAGE_XP_THRESHOLDS } from '@almost-real/shared';

const NOW = 1_700_000_000_000;

describe('XP, gates and downgrade', () => {
  it('applies XP rules and clamps at 0', () => {
    let rel = createInitialRelation();
    rel = applyXpEvent(rel, 'share', NOW).relation;
    expect(rel.xp).toBe(2);
    expect(rel.trust).toBeGreaterThan(0.2);
    expect(rel.lastSeenAt).toBe(NOW);
    rel = applyXpEvent(rel, 'conflict_repair', NOW).relation;
    expect(rel.xp).toBe(10);
    rel = applyXpEvent(rel, 'missed_appointment', NOW).relation;
    expect(rel.xp).toBe(5);
    rel = applyXpEvent(rel, 'betrayal', NOW).relation;
    expect(rel.xp).toBe(0);
    expect(rel.trust).toBeLessThan(0.2);
    const pushy = applyXpEvent(createInitialRelation(), 'pushy', NOW).relation;
    expect(pushy.security).toBeLessThan(0.5);
    expect(applyXpEvent(createInitialRelation(), 'ghost_24h', NOW).relation.security).toBeLessThan(0.5);
  });

  it('needs both XP and event gate to upgrade', () => {
    let rel = { ...createInitialRelation(), xp: 29 };
    const up = applyXpEvent(rel, 'share', NOW);
    expect(up.relation.xp).toBe(31);
    expect(up.relation.stage).toBe(0);
    rel = grantGate(up.relation, 'first_real_talk', NOW).relation;
    expect(rel.stage).toBe(1);
    expect(rel.gates).toContain('first_real_talk');
    rel = { ...rel, xp: 79 };
    rel = applyXpEvent(rel, 'share', NOW).relation;
    expect(rel.stage).toBe(1);
    rel = grantGate(rel, 'first_shared_joke', NOW).relation;
    expect(rel.stage).toBe(2);
  });

  it('downgrades when XP drops below threshold and enters cooldown', () => {
    const rel = {
      ...createInitialRelation(),
      stage: 2 as const,
      xp: 80,
      gates: ['first_real_talk', 'first_shared_joke'],
    };
    const down = applyXpEvent(rel, 'missed_appointment', NOW);
    expect(down.downgraded).toBe(true);
    expect(down.relation.stage).toBe(1);
    expect(down.relation.cooldownUntil).toBe(NOW + DOWNGRADE_COOLDOWN_MS);
    expect(canUpgrade(down.relation, NOW)).toBe(false);
    const faster = applyXpEvent(down.relation, 'share', NOW);
    expect(faster.relation.stage).toBe(1);
    // 冷却结束后 XP 足够则自动升回
    const rel2 = { ...down.relation, xp: 80 };
    const afterCooldown = applyXpEvent(rel2, 'share', NOW + DOWNGRADE_COOLDOWN_MS + 1);
    expect(afterCooldown.relation.stage).toBe(2);
  });

  it('betrayal forces downgrade even with high XP', () => {
    const rel = {
      ...createInitialRelation(),
      stage: 3 as const,
      xp: 300,
      gates: ['first_real_talk', 'first_shared_joke', 'first_late_night'],
    };
    const res = applyXpEvent(rel, 'betrayal', NOW);
    expect(res.relation.stage).toBe(2);
    expect(res.downgraded).toBe(true);
    expect(res.relation.cooldownUntil).toBe(NOW + DOWNGRADE_COOLDOWN_MS);
    // stage 0 不会低于 0
    const zero = applyXpEvent(createInitialRelation(), 'betrayal', NOW).relation;
    expect(zero.stage).toBe(0);
    expect(zero.cooldownUntil).toBeNull();
  });

  it('helper functions', () => {
    expect(relationDepth(5)).toBe(1);
    expect(requiredGatesFor(3)).toEqual(['first_late_night']);
    const rel = { ...createInitialRelation(), gates: ['first_real_talk'] };
    expect(hasRequiredGates(rel, 1)).toBe(true);
    expect(hasRequiredGates(rel, 2)).toBe(false);
    expect(stageThresholdFor(4)).toBe(STAGE_XP_THRESHOLDS[4]);
    const forced = forceStage({ ...createInitialRelation(), cooldownUntil: 5 }, 4);
    expect(forced.stage).toBe(4);
    expect(forced.xp).toBeGreaterThanOrEqual(STAGE_XP_THRESHOLDS[4]!);
    expect(forced.cooldownUntil).toBeNull();
    expect(canUpgrade({ ...rel, stage: 5, xp: 9999 }, NOW)).toBe(false);
    expect(canUpgrade({ ...rel, xp: 30, gates: ['first_real_talk'] }, NOW)).toBe(true);
  });
});
