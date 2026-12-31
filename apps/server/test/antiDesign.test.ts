import { describe, expect, it } from 'vitest';
import { rollAntiDesign } from '../src/engine/antiDesign';
import { seededRng } from '../src/rng';

describe('anti-design rates', () => {
  it('matches 10% / 5% / 3% / 2% statistically', () => {
    const rng = seededRng('anti-design-test');
    const counts: Record<string, number> = {
      boring: 0,
      missed_joke: 0,
      misremember: 0,
      topic_switch: 0,
      null: 0,
    };
    const N = 200_000;
    for (let i = 0; i < N; i++) {
      const kind = rollAntiDesign(rng);
      counts[kind ?? 'null'] = (counts[kind ?? 'null'] ?? 0) + 1;
    }
    expect(counts.boring! / N).toBeGreaterThan(0.095);
    expect(counts.boring! / N).toBeLessThan(0.105);
    expect(counts.missed_joke! / N).toBeGreaterThan(0.045);
    expect(counts.missed_joke! / N).toBeLessThan(0.055);
    expect(counts.misremember! / N).toBeGreaterThan(0.025);
    expect(counts.misremember! / N).toBeLessThan(0.035);
    expect(counts.topic_switch! / N).toBeGreaterThan(0.015);
    expect(counts.topic_switch! / N).toBeLessThan(0.025);
    expect(counts.null! / N).toBeGreaterThan(0.78);
  });
});
