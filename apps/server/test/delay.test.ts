import { describe, expect, it } from 'vitest';
import {
  MAX_DELAY_SECONDS,
  MIN_DELAY_SECONDS,
  clampDeliveryTime,
  computeDelaySeconds,
  gaussian,
  humanBaseDelaySeconds,
  isSleeping,
  nextSleepStart,
  plannedDelaySeconds,
} from '../src/engine/delay';
import { seededRng } from '../src/rng';

const HOUR = 3600 * 1000;
const blocks = [
  { start: '00:00', end: '07:40', type: 'sleep' },
  { start: '07:40', end: '23:30', type: 'home' },
  { start: '23:30', end: '00:00', type: 'sleep' },
];
const blocksByDay = () => blocks;

describe('delay', () => {
  it('human base delay median is about 25s and within [5,3600]', () => {
    const rng = seededRng('delay-test');
    const values = Array.from({ length: 5000 }, () => humanBaseDelaySeconds(rng));
    const sorted = [...values].sort((a, b) => a - b);
    expect(sorted[Math.floor(sorted.length / 2)]!).toBeGreaterThan(18);
    expect(sorted[Math.floor(sorted.length / 2)]!).toBeLessThan(32);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(MIN_DELAY_SECONDS);
    expect(Math.max(...values)).toBeLessThanOrEqual(3600);
    expect(Number.isFinite(gaussian(rng))).toBe(true);
  });

  it('applies stage factor, irritation and cooldown', () => {
    expect(computeDelaySeconds(20, { stageFactor: 1.5, irritation: 0.3 })).toBe(57);
    expect(computeDelaySeconds(20, { stageFactor: 1, irritation: 0 })).toBe(20);
    expect(computeDelaySeconds(20, { stageFactor: 1, irritation: 0, cooldown: true })).toBe(25);
    expect(computeDelaySeconds(1, { stageFactor: 1, irritation: 0 })).toBe(5);
    expect(computeDelaySeconds(999999, { stageFactor: 2, irritation: 1 })).toBe(MAX_DELAY_SECONDS);
  });

  it('clamps delivery inside 5s..6h and before sleep', () => {
    const day = Date.parse('2026-12-28T10:00:00+08:00');
    expect(clampDeliveryTime(day, 5, blocksByDay)).toBe(day + 5000);
    expect(clampDeliveryTime(day, 3600, blocksByDay)).toBe(day + 3600 * 1000);
    const late = Date.parse('2026-12-28T23:20:00+08:00');
    const due = clampDeliveryTime(late, 3600, blocksByDay);
    const sleepStart = Date.parse('2026-12-28T23:30:00+08:00');
    expect(due).toBe(sleepStart - 1000);
    expect(plannedDelaySeconds(late, due)).toBe(599);
    // 距离睡眠不足 5 秒时仍保证 5 秒下限
    const almost = sleepStart - 2000;
    expect(clampDeliveryTime(almost, 60, blocksByDay)).toBe(almost + 5000);
    // 超过 6 小时仍夹到 6 小时
    const early = Date.parse('2026-12-28T08:00:00+08:00');
    expect(clampDeliveryTime(early, 99999, blocksByDay)).toBe(early + 6 * HOUR);
  });

  it('finds sleep windows', () => {
    const day = Date.parse('2026-12-28T10:00:00+08:00');
    expect(nextSleepStart(day, blocksByDay)).toBe(Date.parse('2026-12-28T23:30:00+08:00'));
    expect(nextSleepStart(Date.parse('2026-12-28T23:50:00+08:00'), blocksByDay)).toBe(
      Date.parse('2026-12-29T23:30:00+08:00'),
    );
    expect(isSleeping(Date.parse('2026-12-28T03:00:00+08:00'), blocks)).toBe(true);
    expect(isSleeping(day, blocks)).toBe(false);
  });
});
