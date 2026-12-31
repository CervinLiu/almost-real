import type { PerceptionEmotion } from '@almost-real/shared';

const POSITIVE = [
  '好',
  '喜欢',
  '开心',
  '好玩',
  '好吃',
  '舒服',
  '不错',
  '笑',
  '棒',
  '赞',
  '劳道',
  '攒劲',
  '想',
  '期待',
  '满足',
];
const NEGATIVE = [
  '累',
  '烦',
  '难过',
  '生气',
  '讨厌',
  '苦',
  '冷',
  '痛',
  '不想',
  '没意思',
  '失望',
  '慌',
  '难受',
  '困',
  '加班',
  '骂',
  '气人',
  '委屈',
];

const STRONG_EMOTION =
  /(开心|高兴|喜欢|爱|笑|棒|赞|满足|期待|难过|伤心|想哭|失望|委屈|崩溃|生气|气死|烦|讨厌|无语|累|困|失眠|焦虑|害怕|孤单)/u;
const QUESTION_LIKE = /[?？]|(吗|呢|好不好|苦不苦|是不是|行不行|能不能|要不要|有没有|怎么|哪|什么)/u;

export function sentimentScore(text: string): number {
  // 疑问句里的“好不好喝/苦不苦”不是情绪表达
  if (QUESTION_LIKE.test(text) && !STRONG_EMOTION.test(text)) return 0;
  let pos = 0;
  let neg = 0;
  for (const word of POSITIVE) if (text.includes(word)) pos += 1;
  for (const word of NEGATIVE) if (text.includes(word)) neg += 1;
  const total = pos + neg;
  if (total === 0) return 0;
  return Math.max(-1, Math.min(1, (pos - neg) / Math.max(2, total)));
}

export function emotionOf(text: string): PerceptionEmotion {
  if (/(累|困|熬夜|加班|起不来|没睡|好困|睡不够)/u.test(text)) return 'tired';
  if (/(生气|烦死|气死|讨厌|滚|过分|凭什么|无语)/u.test(text)) return 'angry';
  if (/(难过|想哭|难受|失望|委屈|孤单|崩溃|伤心)/u.test(text)) return 'sad';
  if (/(想你|想我|宝|亲亲|抱抱|喜欢你|心动)/u.test(text)) return 'flirty';
  const score = sentimentScore(text);
  if (score > 0.15) return 'positive';
  if (score < -0.15) return 'negative';
  return 'neutral';
}
