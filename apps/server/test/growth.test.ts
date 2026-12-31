import { describe, expect, it } from 'vitest';
import { openDb } from '../src/db/client';
import { seedDatabase } from '../src/db/seed';
import { seedPersonaCard } from '../src/persona/card';
import { scheduleFor } from '../src/state/life';
import {
  generateDailySeeds,
  isForbiddenProactive,
  learnWord,
  loadInterests,
  loadOpinions,
  loadSeeds,
  loadVocab,
  pickProactiveSeed,
  proactiveSlotCount,
  proactiveSlotsForDay,
  recordOpinionContact,
  retireOldVocab,
  runWeeklyMaintenance,
  selectVocabForPrompt,
} from '../src/state/growth';
import { dayKey } from '../src/time';
import { seededRng } from '../src/rng';

const NOW = Date.parse('2026-12-28T19:00:00+08:00');
const card = seedPersonaCard();

function fresh() {
  const db = openDb(':memory:');
  seedDatabase(db, NOW);
  return db;
}

describe('daily seeds & proactive slots', () => {
  it('generates 3-5 seeds once per day', () => {
    const db = fresh();
    const date = dayKey(NOW);
    const blocks = scheduleFor(date, card);
    const n = generateDailySeeds(db.sqlite, 'linwan', date, card, blocks);
    expect(n).toBeGreaterThanOrEqual(3);
    expect(n).toBeLessThanOrEqual(5);
    const again = generateDailySeeds(db.sqlite, 'linwan', date, card, blocks);
    expect(again).toBe(0);
    const seeds = loadSeeds(db.sqlite, 'linwan', date);
    expect(seeds.length).toBe(n);
    expect(seeds.some((s) => s.source === 'life')).toBe(true);
    expect(new Set(seeds.map((s) => s.text)).size).toBe(seeds.length);
    const picked = pickProactiveSeed(db.sqlite, 'linwan', date, NOW);
    expect(picked).not.toBeNull();
    expect(picked!.used).toBe(false);
    expect(isForbiddenProactive(picked!.text)).toBe(false);
  });

  it('slot counts follow stage', () => {
    const rng = seededRng('slots');
    expect(proactiveSlotCount(0, rng)).toBe(0);
    expect(proactiveSlotCount(3, rng)).toBe(1);
    for (let i = 0; i < 30; i++) {
      const c = proactiveSlotCount(4, rng);
      expect(c === 1 || c === 2).toBe(true);
      const c5 = proactiveSlotCount(5, rng);
      expect(c5 === 0 || c5 === 1).toBe(true);
    }
    expect(proactiveSlotsForDay('linwan', '2026-12-28', 0)).toEqual([]);
    expect(proactiveSlotsForDay('linwan', '2026-12-28', 3)).toHaveLength(1);
    expect(proactiveSlotsForDay('linwan', '2026-12-28', 4).length).toBeGreaterThanOrEqual(1);
    expect(isForbiddenProactive('早安 今天天气不错')).toBe(true);
    expect(isForbiddenProactive('今天同事拉我吃牛肉面')).toBe(false);
  });
});

describe('opinions, vocab and weekly drift', () => {
  it('forms opinions after two contacts and changes only with new evidence', () => {
    const db = fresh();
    const first = recordOpinionContact(
      db.sqlite,
      'linwan',
      { topic: '咖啡', stance: '太苦 不喝', evidence: '喝了一口 苦' },
      NOW,
    );
    expect(first.created).toBe(false);
    const second = recordOpinionContact(
      db.sqlite,
      'linwan',
      { topic: '咖啡', stance: '太苦 不喝', evidence: '同事买了 也没喝完' },
      NOW + 1000,
    );
    expect(second.created).toBe(true);
    expect(second.stance).toBe('太苦 不喝');
    expect(loadOpinions(db.sqlite, 'linwan').some((o) => o.topic === '咖啡')).toBe(true);

    const noEvidence = recordOpinionContact(
      db.sqlite,
      'linwan',
      { topic: '城市', stance: '想去成都' },
      NOW + 2000,
    );
    expect(noEvidence.changed).toBe(false);
    const sameEvidence = recordOpinionContact(
      db.sqlite,
      'linwan',
      { topic: '城市', stance: '想去成都', evidence: '在南方待过半年 还是回来了' },
      NOW + 3000,
    );
    expect(sameEvidence.changed).toBe(false);
    const changed = recordOpinionContact(
      db.sqlite,
      'linwan',
      { topic: '城市', stance: '可能去成都待两年', evidence: '成都那边有个机会' },
      NOW + 4000,
    );
    expect(changed.changed).toBe(true);
    expect(loadOpinions(db.sqlite, 'linwan').find((o) => o.topic === '城市')?.stance).toBe(
      '可能去成都待两年',
    );
  });

  it('learns words, retires old words and limits prompt vocab by recent use', () => {
    const db = fresh();
    const added = learnWord(db.sqlite, 'linwan', '露营', 'conversation', NOW);
    expect(added.added).toBe(true);
    learnWord(db.sqlite, 'linwan', '露营', 'conversation', NOW + 1000);
    const again = learnWord(db.sqlite, 'linwan', '露营', 'conversation', NOW + 2000);
    expect(again.added).toBe(false);
    const retired = retireOldVocab(db.sqlite, 'linwan', NOW);
    expect(retired).toContain('皮芽子');
    expect(loadVocab(db.sqlite, 'linwan').some((v) => v.word === '皮芽子')).toBe(false);
    expect(learnWord(db.sqlite, 'linwan', 'x', 'conversation', NOW).added).toBe(false);
    const vocab = selectVocabForPrompt(db.sqlite, 'linwan', NOW);
    expect(vocab.length).toBeLessThanOrEqual(2);
    // 最近 50 条助手消息里出现过的词不再提供
    db.sqlite
      .prepare(
        "INSERT INTO messages (id, persona_id, role, bubbles_json, sent_at, meta_json) VALUES ('v1','linwan','assistant','[\"露营啊\"]',?, '{}')",
      )
      .run(NOW);
    expect(selectVocabForPrompt(db.sqlite, 'linwan', NOW)).not.toContain('露营');
  });

  it('weekly maintenance adds at most one interest, degrades untouched, and is idempotent', () => {
    const db = fresh();
    db.sqlite
      .prepare(
        "UPDATE interest_graph SET weight = 0.12, depth = 1, last_touched = ? WHERE persona_id = 'linwan' AND node = '读书'",
      )
      .run(NOW - 31 * 86400000);
    const report = runWeeklyMaintenance(db.sqlite, 'linwan', NOW);
    expect(report.ran).toBe(true);
    expect(report.retiredWords).toContain('皮芽子');
    expect(report.addedInterest).not.toBeNull();
    expect(report.degraded.some((d) => d.node === '读书' && d.to === 0)).toBe(true);
    expect(loadInterests(db.sqlite, 'linwan').some((i) => i.node === report.addedInterest)).toBe(true);
    const dup = runWeeklyMaintenance(db.sqlite, 'linwan', NOW);
    expect(dup.ran).toBe(false);
    // 下一周再跑
    const next = runWeeklyMaintenance(db.sqlite, 'linwan', NOW + 8 * 86400000);
    expect(next.ran).toBe(true);
  });
});
