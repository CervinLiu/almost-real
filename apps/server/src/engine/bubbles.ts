export const MIN_BUBBLE_GAP_MS = 1500;
export const MAX_BUBBLE_GAP_MS = 6000;
export const MAX_BUBBLES = 3;

/** 为 n 条气泡生成发送偏移（毫秒），首条 0，后续间隔 1.5–6 秒 */
export function planBubbleOffsets(count: number, rng: () => number): number[] {
  const n = Math.min(MAX_BUBBLES, Math.max(1, Math.floor(count)));
  const offsets = [0];
  for (let i = 1; i < n; i++) {
    const gap = MIN_BUBBLE_GAP_MS + rng() * (MAX_BUBBLE_GAP_MS - MIN_BUBBLE_GAP_MS);
    offsets.push(offsets[i - 1] + Math.round(gap));
  }
  return offsets;
}

/** 把长文本按标点/换行切成最多 3 条；用于模板兜底和超长拆分 */
export function splitTextIntoBubbles(text: string, maxCount = 3): string[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const parts = cleaned
    .split(/[|\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= maxCount) return parts;
  return parts.slice(0, maxCount);
}

/** 选最短的一条（第二次审查失败时的兜底） */
export function shortestBubble(bubbles: string[]): string {
  const nonEmpty = bubbles.map((b) => b.trim()).filter(Boolean);
  if (nonEmpty.length === 0) return '哦';
  return nonEmpty.reduce((a, b) => (Array.from(a).length <= Array.from(b).length ? a : b));
}

export function trimBubbles(bubbles: string[], maxCount = MAX_BUBBLES): string[] {
  return bubbles
    .map((b) => b.trim())
    .filter(Boolean)
    .slice(0, maxCount);
}
