import { describe, expect, it } from 'vitest';
import {
  decayedImportance,
  entityOverlap,
  extractEntities,
  ftsQueryFromEntities,
  ftsTokens,
  nextShardState,
  rankShards,
  scoreShard,
  timeDecayFactor,
  validateAttribution,
} from '../src/state/retrieval';

const NOW = Date.parse('2026-12-28T12:00:00+08:00');

const iceShard = {
  id: 'ice',
  title: '冰水',
  summary: '他说冰水好喝 加柠檬',
  keywords: ['冰水', '柠檬', '好喝'],
  importance: 0.5,
  endAt: NOW - 3600 * 1000,
};
const coffeeShard = {
  id: 'coffee',
  title: '咖啡',
  summary: '他说咖啡太苦',
  keywords: ['咖啡', '苦'],
  importance: 0.5,
  endAt: NOW - 1800 * 1000,
};
const oldShard = { ...iceShard, id: 'old', endAt: NOW - 200 * 86400000 };

describe('entity & fts helpers', () => {
  it('extracts Chinese entities', () => {
    expect(extractEntities('冰水到底好不好喝')).toContain('冰水');
    expect(extractEntities('咖啡是不是太苦了')).toContain('咖啡');
    expect(extractEntities('我们聊过咖啡吗')).toContain('咖啡');
    expect(extractEntities('hello world 123')).toContain('world');
    expect(extractEntities('', { dictionary: ['南山'] })).toEqual([]);
    expect(extractEntities('乌鲁木齐南山下雪了', { dictionary: ['南山'] })).toContain('南山');
    expect(extractEntities('冰水', { limit: 1 }).length).toBeLessThanOrEqual(1);
    expect(extractEntities('嗯嗯')).toEqual([]);
  });

  it('builds FTS tokens and queries', () => {
    const tokens = ftsTokens('冰水好喝 咖啡苦');
    expect(tokens).toContain('冰水');
    expect(tokens).toContain('咖啡');
    expect(tokens.length).toBeLessThanOrEqual(500);
    expect(ftsQueryFromEntities(['冰水', '咖啡'])).toBe('"冰水" OR "咖啡"');
    expect(ftsQueryFromEntities(['a'])).toBeNull();
    expect(ftsQueryFromEntities([])).toBeNull();
    expect(ftsQueryFromEntities(['冰水"'])).toBeNull();
  });
});

describe('scoring & attribution', () => {
  it('scores matching shards above non-matching and newer above older', () => {
    const query = extractEntities('冰水到底好不好喝');
    const ice = scoreShard({ queryEntities: query, shard: iceShard, ftsMatch: true, now: NOW });
    const coffee = scoreShard({ queryEntities: query, shard: coffeeShard, ftsMatch: false, now: NOW });
    expect(ice).toBeGreaterThan(coffee);
    expect(timeDecayFactor(iceShard.endAt, NOW)).toBeGreaterThan(timeDecayFactor(oldShard.endAt, NOW));
    const oldScore = scoreShard({ queryEntities: query, shard: oldShard, ftsMatch: true, now: NOW });
    expect(ice).toBeGreaterThan(oldScore);
    expect(entityOverlap(['冰水', '柠檬'], '冰水 柠檬 好喝')).toBe(1);
    expect(entityOverlap(['咖啡'], '冰水 柠檬')).toBe(0);
    expect(entityOverlap([], 'x')).toBe(0);
    const ranked = rankShards(
      query,
      [
        { ...iceShard, ftsMatch: true },
        { ...coffeeShard, ftsMatch: false },
      ],
      NOW,
    );
    expect(ranked[0]!.shard.id).toBe('ice');
    expect(ranked[0]!.ftsMatch).toBe(true);
  });

  it('validates attribution: fact, association, time/person fail', () => {
    const query = extractEntities('冰水那次我说了啥');
    const fact = validateAttribution({
      queryText: '冰水那次我说了啥',
      queryEntities: query,
      shard: iceShard,
      now: NOW,
      personaId: 'p1',
      otherTopics: ['咖啡'],
    });
    expect(fact.ok).toBe(true);
    expect(fact.canUseAsFact).toBe(true);
    const cross = validateAttribution({
      queryText: '咖啡和冰水哪个更伤胃',
      queryEntities: extractEntities('咖啡和冰水哪个更伤胃'),
      shard: iceShard,
      now: NOW,
      personaId: 'p1',
      otherTopics: ['咖啡'],
    });
    expect(cross.ok).toBe(false);
    expect(cross.canUseAsAssociation).toBe(true);
    const unrelated = validateAttribution({
      queryText: '今天吃什么',
      queryEntities: extractEntities('今天吃什么'),
      shard: iceShard,
      now: NOW,
      personaId: 'p1',
      otherTopics: ['咖啡'],
    });
    expect(unrelated.ok).toBe(false);
    expect(unrelated.canUseAsAssociation).toBe(false);
    const future = validateAttribution({
      queryText: '冰水',
      queryEntities: ['冰水'],
      shard: { ...iceShard, endAt: NOW + 3600000 },
      now: NOW,
      personaId: 'p1',
    });
    expect(future.reasons).toContain('时间不合理');
    const person = validateAttribution({
      queryText: '冰水',
      queryEntities: ['冰水'],
      shard: { ...iceShard, personaId: 'other' },
      now: NOW,
      personaId: 'p1',
    });
    expect(person.reasons).toContain('人物不一致');
  });

  it('fuzzy decay after 7 days with importance < 0.3', () => {
    const eightDays = NOW + 8 * 86400000;
    expect(nextShardState('closed', 0.2, NOW, eightDays)).toBe('fuzzy');
    expect(nextShardState('closed', 0.6, NOW, eightDays)).toBe('closed');
    expect(nextShardState('fuzzy', 0.9, NOW, NOW)).toBe('fuzzy');
    expect(nextShardState('closed', 0.2, NOW, NOW + 3600000)).toBe('closed');
    expect(decayedImportance(0.4, NOW, NOW + 30 * 86400000, 30)).toBeCloseTo(0.2, 2);
  });
});
