import { describe, expect, it } from 'vitest';
import {
  MAX_BUBBLE_GAP_MS,
  MIN_BUBBLE_GAP_MS,
  planBubbleOffsets,
  shortestBubble,
  splitTextIntoBubbles,
  trimBubbles,
} from '../src/engine/bubbles';
import { seededRng } from '../src/rng';

describe('bubbles', () => {
  it('plans 1-3 bubbles with gaps 1.5-6s', () => {
    const rng = seededRng('bubble-test');
    for (let trial = 0; trial < 500; trial++) {
      const count = 1 + (trial % 3);
      const offsets = planBubbleOffsets(count, rng);
      expect(offsets).toHaveLength(count);
      expect(offsets[0]).toBe(0);
      for (let i = 1; i < offsets.length; i++) {
        const gap = offsets[i]! - offsets[i - 1]!;
        expect(gap).toBeGreaterThanOrEqual(MIN_BUBBLE_GAP_MS);
        expect(gap).toBeLessThanOrEqual(MAX_BUBBLE_GAP_MS);
      }
    }
    expect(planBubbleOffsets(9, rng)).toHaveLength(3);
    expect(planBubbleOffsets(0, rng)).toHaveLength(1);
  });

  it('splits long text and trims bubbles', () => {
    expect(splitTextIntoBubbles('嗯|然后呢|行')).toEqual(['嗯', '然后呢', '行']);
    expect(splitTextIntoBubbles('a\nb\nc\nd')).toHaveLength(3);
    expect(splitTextIntoBubbles('   ')).toEqual([]);
    expect(trimBubbles([' 嗯 ', '', '行', '四', '五'])).toEqual(['嗯', '行', '四']);
    expect(shortestBubble(['然后呢', '嗯', '好的'])).toBe('嗯');
    expect(shortestBubble(['', '  '])).toBe('哦');
  });
});
