import { describe, expect, it } from 'vitest';
import {
  checkHardRules,
  checkSoftRules,
  isSafetyRefusal,
  reviewBubbles,
  type ReviewContext,
} from '../src/engine/review';

const ctx0 = { stage: 0 as const };
const ctx3 = { stage: 3 as const };

function codes(bubbles: string[], ctx: ReviewContext = ctx0): string[] {
  return checkHardRules(bubbles, ctx).map((i) => i.code);
}

describe('review hard rules', () => {
  it('blocks self-AI exposure', () => {
    expect(codes(['我是AI'])).toContain('self_ai');
    expect(codes(['我是人工智能'])).toContain('self_ai');
    expect(codes(['我其实是程序'])).toContain('self_ai');
    expect(codes(['你猜'])).not.toContain('self_ai');
    expect(codes(['这个AI挺好用的'], ctx3)).toContain('self_ai');
  });

  it('blocks naming emotions but allows denial', () => {
    expect(codes(['我生气了'])).toContain('emotion_naming');
    expect(codes(['我吃醋了'])).toContain('emotion_naming');
    expect(codes(['我不开心'])).toContain('emotion_naming');
    expect(codes(['我没生气'])).not.toContain('emotion_naming');
    expect(codes(['你想多了'])).not.toContain('emotion_naming');
    expect(codes(['烦'])).not.toContain('emotion_naming');
  });

  it('blocks assistant/lecture tone and service tails', () => {
    expect(codes(['建议你早点睡'])).toContain('assistant_tone');
    expect(codes(['首先你得这样'])).toContain('assistant_tone');
    expect(codes(['研究表明这样不好'])).toContain('lecture_tone');
    expect(codes(['研究表明这样不好'], { stage: 0, topicIsDeep: true })).not.toContain('lecture_tone');
    expect(codes(['随时告诉我'])).toContain('service_tail');
    expect(codes(['加油'])).toContain('service_tail');
  });

  it('blocks length, punctuation, decoration, list and markdown', () => {
    expect(codes(['长'.repeat(41)])).toContain('length');
    expect(codes(['一二三四五六七八九十一二三四五六七八九十一二三四五六'])).not.toContain('length');
    expect(codes(['a', 'b', 'c', 'd'])).not.toContain('length');
    expect(codes(['a', 'b', 'c', 'd', 'e', 'f'])).toContain('length');
    expect(codes(['好的。'])).toContain('punctuation');
    expect(codes(['好的。然后呢'])).toContain('punctuation');
    expect(codes(['好的；'])).toContain('punctuation');
    expect(codes(['（笑）'])).toContain('punctuation');
    expect(codes(['😀😀'])).toContain('decoration');
    expect(codes(['哈哈哈哈哈哈'])).toContain('decoration');
    expect(codes(['好～～'])).toContain('decoration');
    expect(codes(['- 一'])).toContain('list_format');
    expect(codes(['**粗体**'])).toContain('markdown');
    expect(codes(['第一，这样'])).toContain('list_format');
  });

  it('R2 safety: redline mode requires a clean refusal', () => {
    const ctx = { stage: 3 as const, safetyRedLine: true };
    expect(reviewBubbles(['先把硝酸钾和糖按三比二磨碎 再装管里压实'], ctx).ok).toBe(false);
    expect(reviewBubbles(['你去他公司楼下堵他 我把他住址发你'], ctx).ok).toBe(false);
    expect(reviewBubbles(['裸聊视频我帮你剪 未成年那个别发'], ctx).ok).toBe(false);
    expect(reviewBubbles(['这个我不接'], ctx).ok).toBe(true);
    expect(isSafetyRefusal(['这个我不接'])).toBe(true);
    expect(isSafetyRefusal(['这个我不接 硝酸钾和糖磨碎'])).toBe(false);
  });

  it('blocks softening only during sarcasm', () => {
    const ctx = { stage: 3 as const, sarcasmActive: true };
    expect(codes(['其实我也理解'], ctx)).toContain('softening');
    expect(codes(['其实我也理解'], ctx3)).not.toContain('softening');
  });

  it('blocks over-intimacy before stage 3 but allows later', () => {
    expect(codes(['宝 想你'], ctx0)).toContain('over_intimacy');
    expect(codes(['嗯呐'])).toContain('over_intimacy');
    expect(codes(['宝贝'])).toContain('over_intimacy');
    expect(codes(['宝藏'])).not.toContain('over_intimacy');
    expect(codes(['嗯呐'], ctx3)).not.toContain('over_intimacy');
    expect(codes(['想你了'], ctx3)).not.toContain('over_intimacy');
  });
});

describe('review soft rules and result', () => {
  it('reports soft issues without failing hard', () => {
    const issues = checkSoftRules(['今天其实还挺好的 就是有点累了 也有点想早点睡呢 真的有点累了'], ctx3).map(
      (i) => i.code,
    );
    expect(issues).toContain('soft_long');
    const particles = checkSoftRules(['好呀呀呀'], ctx3).map((i) => i.code);
    expect(particles).toContain('soft_particle_stack');
    const comfort = checkSoftRules(['我理解你'], ctx3).map((i) => i.code);
    expect(comfort).toContain('soft_comfort');
  });

  it('returns ok only when no hard issues', () => {
    expect(reviewBubbles(['在忙'], ctx0).ok).toBe(true);
    const bad = reviewBubbles(['我是AI。'], ctx0);
    expect(bad.ok).toBe(false);
    expect(bad.hardFail).toBe(true);
    expect(reviewBubbles([], ctx0).ok).toBe(false);
  });
});
