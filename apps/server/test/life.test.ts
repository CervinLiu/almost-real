import { describe, expect, it } from 'vitest';
import { seedPersonaCard } from '../src/persona/card';
import {
  advanceSleepDebt,
  blockAt,
  blockAtMinute,
  computeLifeSnapshot,
  cycleDayAt,
  generateDaySchedule,
  generatePhoneChecks,
  isColdDay,
  phoneChecksFor,
  scheduleFor,
} from '../src/state/life';
import { defaultMood } from '../src/state/mood';
import { dayKey, parseHhmm } from '../src/time';
import { seededRng } from '../src/rng';

const card = seedPersonaCard();

function assertCoverage(blocks: ReturnType<typeof scheduleFor>): void {
  let cursor = 0;
  for (const b of blocks) {
    expect(parseHhmm(b.start)).toBe(cursor);
    const end = parseHhmm(b.end) === 0 ? 1440 : parseHhmm(b.end);
    expect(end).toBeGreaterThan(cursor);
    cursor = end;
  }
  expect(cursor).toBe(1440);
}

describe('schedule generation', () => {
  it('workday covers 24h with 2-4 events and work blocks', () => {
    const blocks = generateDaySchedule('2026-12-28', card, seededRng('sched-work'));
    assertCoverage(blocks);
    expect(blocks.some((b) => b.type === 'sleep' && b.start === '00:00')).toBe(true);
    expect(blocks.some((b) => b.type === 'sleep' && b.end === '00:00')).toBe(true);
    expect(blocks.some((b) => b.type === 'work')).toBe(true);
    const events = blocks.filter((b) => b.type === 'event');
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events.length).toBeLessThanOrEqual(4);
    expect(events.every((e) => Boolean(e.event) && Boolean(e.location))).toBe(true);
  });

  it('weekend has no work blocks and 3-4 events', () => {
    const blocks = generateDaySchedule('2026-12-27', card, seededRng('sched-weekend'));
    assertCoverage(blocks);
    expect(blocks.some((b) => b.type === 'work')).toBe(false);
    const events = blocks.filter((b) => b.type === 'event');
    expect(events.length).toBeGreaterThanOrEqual(3);
    expect(events.length).toBeLessThanOrEqual(4);
  });

  it('same date+persona is deterministic', () => {
    const a = scheduleFor('2026-12-28', card);
    const b = scheduleFor('2026-12-28', card);
    expect(a).toEqual(b);
  });
});

describe('phone checks & life snapshot', () => {
  it('never checks during sleep and has enough checks while awake', () => {
    const date = '2026-12-28';
    const blocks = scheduleFor(date, card);
    const checks = generatePhoneChecks(date, blocks, seededRng('checks'));
    expect(checks.length).toBeGreaterThan(10);
    for (const t of checks) {
      const minute =
        new Date(t + 8 * 3600 * 1000).getUTCHours() * 60 + new Date(t + 8 * 3600 * 1000).getUTCMinutes();
      const block = blockAtMinute(blocks, minute);
      expect(block?.type).not.toBe('sleep');
    }
    const checks2 = phoneChecksFor(date, blocks, 'linwan');
    expect(checks2[0]).toBeGreaterThan(0);
  });

  it('computes consistent snapshot', () => {
    const date = '2026-12-28';
    const blocks = scheduleFor(date, card);
    const mood = defaultMood();
    const noon = Date.parse(`${date}T12:30:00+08:00`);
    const snap = computeLifeSnapshot(noon, blocks, { cycleAnchor: '2026-01-05', sleepDebt: 0.5, mood });
    expect(snap.location).toBeTruthy();
    expect(snap.activity).toBeTruthy();
    expect(snap.energy).toBeGreaterThanOrEqual(0.1);
    expect(snap.energy).toBeLessThanOrEqual(1);
    expect(snap.cycleDay).toBeGreaterThanOrEqual(1);
    expect(snap.cycleDay).toBeLessThanOrEqual(28);
    expect(['good', 'tired', 'cold', 'period', 'sick']).toContain(snap.health);
    const night = computeLifeSnapshot(Date.parse(`${date}T03:00:00+08:00`), blocks, {
      cycleAnchor: '2026-01-05',
      sleepDebt: 0.5,
      mood,
    });
    expect(night.activity).toBe('睡觉');
    expect(night.energy).toBeLessThan(0.4);
    expect(blockAt(noon, blocks)?.type).toBeTruthy();
    expect(cycleDayAt(noon, '2026-01-05')).toBeGreaterThanOrEqual(1);
    expect(typeof isColdDay(date)).toBe('boolean');
  });

  it('sleep debt rises while awake and falls while asleep', () => {
    const blocksByDay = (date: string) => scheduleFor(date, card);
    const noon = Date.parse('2026-12-28T12:00:00+08:00');
    const awake = advanceSleepDebt(1, noon, noon + 2 * 3600 * 1000, blocksByDay);
    expect(awake).toBeGreaterThan(1);
    const night = Date.parse('2026-12-28T23:00:00+08:00');
    const slept = advanceSleepDebt(1, night, night + 4 * 3600 * 1000, blocksByDay);
    expect(slept).toBeLessThan(1);
    expect(advanceSleepDebt(1, noon, noon, blocksByDay)).toBe(1);
    expect(dayKey(noon)).toBe('2026-12-28');
  });
});
