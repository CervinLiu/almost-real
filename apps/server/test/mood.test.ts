import { describe, expect, it } from 'vitest';
import {
  applyMoodDelta,
  applyRepair,
  clampMood,
  computeJealousyIntensity,
  decayMood,
  defaultMood,
  isInCooldown,
  moodLabel,
  paralinguistic,
  progressSarcasm,
  repairLevelFromText,
  shouldSayItOut,
  triggerJealousy,
} from '../src/state/mood';
import { createInitialRelation } from '../src/state/relation';
import { seededRng } from '../src/rng';

const HOUR = 3600 * 1000;

describe('jealousy & sarcasm', () => {
  it('computes intensity by formula', () => {
    expect(computeJealousyIntensity({ frequency: 1, freshness: 1, comparison: 1, security: 0 })).toBeCloseTo(
      1,
      5,
    );
    expect(computeJealousyIntensity({ frequency: 0, freshness: 0, comparison: 0, security: 1 })).toBe(0);
    expect(
      computeJealousyIntensity({ frequency: 0.5, freshness: 0.5, comparison: 0, security: 0.5 }),
    ).toBeCloseTo(0.4, 5);
    expect(computeJealousyIntensity({ frequency: 9, freshness: 9, comparison: 9, security: -1 })).toBe(1);
  });

  it('does not trigger before stage 3', () => {
    const rel = { ...createInitialRelation(), stage: 2 as const };
    const res = triggerJealousy(
      defaultMood(),
      rel,
      { frequency: 1, freshness: 1, comparison: 1 },
      1000,
      () => 0.5,
    );
    expect(res.triggered).toBe(false);
    expect(res.mood.sarcasmStage).toBe(0);
  });

  it('triggers at stage 3+, raises irritation and advances stage on retrigger', () => {
    const rel = { ...createInitialRelation(), stage: 4 as const, security: 0.5 };
    const now = 1_000_000;
    const first = triggerJealousy(
      defaultMood(),
      rel,
      { frequency: 1, freshness: 1, comparison: 0.5 },
      now,
      () => 0.5,
    );
    expect(first.triggered).toBe(true);
    expect(first.intensity).toBeGreaterThan(0.5);
    expect(first.mood.irritation).toBeCloseTo(first.intensity, 5);
    expect(first.mood.sarcasmStage).toBe(0);
    expect(first.mood.lastTriggerAt).toBe(now);
    expect(first.mood.sarcasmNextAt).toBe(now + 3 * HOUR);
    expect(first.mood.security).toBeLessThan(0.5);
    const second = triggerJealousy(
      first.mood,
      rel,
      { frequency: 1, freshness: 1, comparison: 0.5 },
      now + 1000,
      () => 0.5,
    );
    expect(second.mood.sarcasmStage).toBe(1);
    // 低强度不触发
    const weak = triggerJealousy(
      defaultMood(),
      rel,
      { frequency: 0, freshness: 0, comparison: 0 },
      now,
      () => 0.5,
    );
    expect(weak.triggered).toBe(false);
  });

  it('progresses one stage per 2-4h and caps at 4', () => {
    const rng = seededRng('sarcasm');
    let mood = defaultMood();
    mood = { ...mood, irritation: 0.8, sarcasmStage: 0, sarcasmNextAt: 1000 };
    const step = progressSarcasm(mood, 1000, rng);
    expect(step.advanced).toBe(true);
    expect(step.mood.sarcasmStage).toBe(1);
    expect(step.mood.sarcasmNextAt).toBeGreaterThan(1000);
    // 连续推进到封顶
    let current = step.mood;
    for (let i = 0; i < 10; i++) {
      current = progressSarcasm(current, (current.sarcasmNextAt ?? 0) + 1, rng).mood;
    }
    expect(current.sarcasmStage).toBe(4);
    expect(current.sarcasmNextAt).toBeNull();
    const noChange = progressSarcasm({ ...mood, sarcasmNextAt: null }, 5000, rng);
    expect(noChange.advanced).toBe(false);
    const low = progressSarcasm({ ...mood, irritation: 0, sarcasmStage: 0, sarcasmNextAt: 100 }, 500, rng);
    expect(low.advanced).toBe(false);
  });
});

describe('repair', () => {
  it('classifies apology specificity', () => {
    expect(repairLevelFromText('对不起').level).toBe(0);
    expect(repairLevelFromText('别生气了').generic).toBe(true);
    expect(repairLevelFromText('我错了').level).toBe(0.1);
    const specific = repairLevelFromText('刚才是同事小周找我帮忙改稿，没回消息，下次我提前说');
    expect(specific.specific).toBe(true);
    expect(specific.level).toBe(1);
    expect(repairLevelFromText('因为刚才在开会 手机静音了 下次注意').level).toBe(1);
    expect(repairLevelFromText('刚才是同事小周找我帮忙改稿，手机没看到').level).toBe(0.6);
    expect(repairLevelFromText('今天天气不错').level).toBe(0);
  });

  it('specific repair lowers stage and starts 2-6h cooldown; generic does nothing', () => {
    const mood = { ...defaultMood(), sarcasmStage: 3, irritation: 0.9, security: 0.3 };
    const generic = applyRepair(mood, 0, 1000, () => 0.5);
    expect(generic).toBe(mood);
    const specific = applyRepair(mood, 1, 1000, () => 0.5);
    expect(specific.sarcasmStage).toBe(2.5);
    expect(specific.irritation).toBeLessThan(mood.irritation);
    expect(specific.cooldownUntil).toBe(1000 + 4 * HOUR);
    expect(isInCooldown(specific, 1000 + 1000)).toBe(true);
    const noStage = applyRepair({ ...mood, sarcasmStage: 0, irritation: 0.4 }, 0.5, 1000, () => 0.5);
    expect(noStage.sarcasmStage).toBe(0);
    expect(noStage.sarcasmNextAt).toBeNull();
  });

  it('say-it-out only at stage 4, uncooled, sarcasm stage 4', () => {
    const mood = { ...defaultMood(), sarcasmStage: 4 };
    expect(shouldSayItOut(mood, 4, 0, () => 0.1)).toBe(true);
    expect(shouldSayItOut(mood, 4, 0, () => 0.9)).toBe(false);
    expect(shouldSayItOut(mood, 3, 0, () => 0.1)).toBe(false);
    expect(shouldSayItOut({ ...mood, cooldownUntil: 999 }, 4, 0, () => 0.01)).toBe(false);
    expect(shouldSayItOut({ ...mood, sarcasmStage: 2 }, 4, 0, () => 0.01)).toBe(false);
  });
});

describe('mood math', () => {
  it('paralinguistic factors follow 8.4', () => {
    const f = paralinguistic({ ...defaultMood(), irritation: 0.5 });
    expect(f.lengthFactor).toBeCloseTo(0.8, 5);
    expect(f.delayFactor).toBeCloseTo(2.5, 5);
    expect(f.periodRateDelta).toBeCloseTo(0.3, 5);
    expect(f.emojiFactor).toBeCloseTo(0.5, 5);
    expect(f.nicknameProbabilityFactor).toBe(0);
    expect(f.proactiveFactor).toBeCloseTo(0.5, 5);
    expect(paralinguistic(defaultMood()).lengthFactor).toBe(1);
  });

  it('decays over time and clamps', () => {
    const mood = { ...defaultMood(), valence: 1, arousal: 1, irritation: 0.8, security: 0.9 };
    const decayed = decayMood(mood, 4 * HOUR);
    expect(decayed.valence).toBeCloseTo(Math.exp(-1), 2);
    expect(decayed.irritation).toBeLessThan(0.8);
    expect(decayMood(mood, 0)).toBe(mood);
    expect(
      clampMood({ ...mood, valence: 9, arousal: -5, irritation: 3, security: -1, sarcasmStage: 99 })
        .sarcasmStage,
    ).toBe(4);
    const delta = applyMoodDelta(defaultMood(), { valence: 0.4, arousal: -0.2 });
    expect(delta.valence).toBeCloseTo(0.4, 5);
    expect(delta.arousal).toBeCloseTo(0.15, 5);
    expect(moodLabel(defaultMood())).toBe('平稳');
    expect(moodLabel({ ...defaultMood(), irritation: 0.9 })).toBe('冷淡');
    expect(moodLabel({ ...defaultMood(), valence: 0.8 })).toBe('开心');
    expect(moodLabel({ ...defaultMood(), valence: -0.5 })).toBe('低落');
    expect(isInCooldown({ ...defaultMood(), cooldownUntil: 100 }, 50)).toBe(true);
    expect(isInCooldown({ ...defaultMood(), cooldownUntil: 100 }, 150)).toBe(false);
  });
});
