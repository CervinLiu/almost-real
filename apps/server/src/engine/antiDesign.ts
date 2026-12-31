import { ANTI_DESIGN_RATES, type AntiDesignKind } from '@almost-real/shared';

/**
 * 6.4 反“设计感”：10% 无聊、5% 不接梗、3% 记错、2% 换话题。
 * 用一次均匀抽样划分互斥区间，边际比例精确等于配置值。
 */
export function rollAntiDesign(rng: () => number): AntiDesignKind | null {
  const u = rng();
  let acc = 0;
  const order: AntiDesignKind[] = ['boring', 'missed_joke', 'misremember', 'topic_switch'];
  for (const kind of order) {
    acc += ANTI_DESIGN_RATES[kind];
    if (u < acc) return kind;
  }
  return null;
}

export const ANTI_DESIGN_RATE_MAP = ANTI_DESIGN_RATES;
