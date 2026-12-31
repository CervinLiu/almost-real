import type { StyleProfileMetrics } from '@almost-real/shared';
import { extractEntities } from '../state/retrieval';
import { EMOJI_REGEX } from '@almost-real/shared';

export const SCENES = [
  '日常问候',
  '撒娇',
  '生气',
  '讽刺',
  '关心',
  '拒绝',
  '调侃',
  '深夜',
  '吵架',
  '和好',
] as const;
export type Scene = (typeof SCENES)[number];

export function classifyScene(text: string, hour: number): Scene {
  if (/(晚安|睡了|熬夜|半夜|睡不着|困了|凌晨)/u.test(text)) return '深夜';
  if (/(对不起|我错了|和好|算了吧|别气了|原谅|行吧 这次)/u.test(text)) return '和好';
  if (/(闭嘴|滚|过分|生气|气死|凭什么|你行你上)/u.test(text)) return '吵架';
  if (/(不用|不去了|没空|懒得|你自己|随你|拒绝)/u.test(text)) return '拒绝';
  if (/(累不累|吃了吗|早点睡|多穿|注意身体|别熬|照顾好|喝点热水)/u.test(text)) return '关心';
  if (/(嗯呐|想你|亲亲|抱抱|宝|懒得动|你过来|撒娇|要你陪)/u.test(text)) return '撒娇';
  if (/(挺好的|真体贴|难得|太阳打西边|你开心就好|呵呵|你们玩|真棒)/u.test(text)) return '讽刺';
  if (/(哦|嗯|行|知道了)$/u.test(text.trim()) || /(生气|不高兴|不说话|随便)/u.test(text)) return '生气';
  if (/(哈哈|笑死|绝了|又来了|说人话|你猜|梗|搞笑)/u.test(text)) return '调侃';
  if (/(早|晚安|在干嘛|在吗|吃没|忙吗|你好)/u.test(text)) return '日常问候';
  return hour >= 23 || hour < 5 ? '深夜' : '日常问候';
}

export function emotionLabel(text: string): string {
  if (/(哈哈|笑死|开心|好开心|喜欢|棒|赞)/u.test(text)) return 'positive';
  if (/(生气|烦|讨厌|气死|无语|滚)/u.test(text)) return 'angry';
  if (/(难过|想哭|伤心|委屈|失望|崩溃)/u.test(text)) return 'sad';
  if (/(想你|亲爱的|宝|抱抱|亲亲|嗯呐)/u.test(text)) return 'flirty';
  if (/(累|困|加班|熬夜)/u.test(text)) return 'tired';
  return 'neutral';
}

export function visibleLength(text: string): number {
  return Array.from(
    text.replace(/\[(?:图片|语音|表情|视频|emoji:[0-9a-fA-F]+|链接|电话|证件|卡号|邮箱)\]/gu, ''),
  ).length;
}

export function countEmoji(text: string): number {
  return (text.match(new RegExp(EMOJI_REGEX.source, 'gu')) ?? []).length;
}

export function normalizeEmoji(text: string): string {
  return text.replace(new RegExp(EMOJI_REGEX.source, 'gu'), (ch) => {
    const cp = ch.codePointAt(0);
    return cp ? `[emoji:${cp.toString(16)}]` : '[emoji]';
  });
}

export function isPlaceholderOnly(text: string): boolean {
  const stripped = text.replace(/\[[^\]]+\]/gu, '').trim();
  return stripped.length === 0;
}

export function percentileFromHistogram(hist: number[], p: number): number {
  const total = hist.reduce((a, b) => a + b, 0);
  if (total === 0) return 0;
  const target = Math.ceil(total * p);
  let acc = 0;
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i] ?? 0;
    if (acc >= target) return i;
  }
  return hist.length - 1;
}

export function basicTextMetrics(texts: string[]): {
  avgLength: number;
  lengthP50: number;
  lengthP90: number;
  singleCharRatio: number;
  periodRate: number;
  questionRate: number;
  emojiRate: number;
  particles: Record<string, number>;
} {
  const acc = new MetricsAccumulator();
  let ts = 0;
  const session = 0;
  for (const text of texts) {
    ts += 60_000;
    acc.addMessage({
      ts,
      senderIsHer: true,
      text,
      stage: 'all',
      sessionId: session,
      isNewSession: false,
      stylistic: true,
    });
  }
  const m = acc.finalize();
  return {
    avgLength: m.avgLength,
    lengthP50: m.lengthP50,
    lengthP90: m.lengthP90,
    singleCharRatio: m.singleCharRatio,
    periodRate: m.periodRate,
    questionRate: m.questionRate,
    emojiRate: m.emojiRate,
    particles: m.particles,
  };
}

const ADDRESS_TERMS = ['你', '宝', '宝贝', '亲爱的', '哥哥', '老公', '名字'];
const TOPIC_KEYWORDS = [
  '工作',
  '加班',
  '滑雪',
  '咖啡',
  '火锅',
  '猫',
  '剧',
  '旅行',
  '拍照',
  '朋友',
  '家里',
  '天气',
  '吃饭',
  '睡觉',
  '钱',
  '衣服',
  '化妆',
  '运动',
  '音乐',
  '电影',
  '书',
  '新疆',
  '南山',
  '雪山',
  '美食',
  '拌面',
  '奶茶',
  '游戏',
  '宠物',
  '上班',
  '下班',
  '周末',
  '节日',
  '生日',
  '吵架',
  '买东西',
  '外卖',
  '减肥',
  '演唱会',
  '考试',
  '同事',
];
const TYPO_PATTERNS = ['在嘛', '次饭', '酱紫', '稀饭', '有木有', '肿么', '神马', '介个'];

export interface AccumulateMessage {
  ts: number;
  senderIsHer: boolean;
  text: string;
  stage: string;
  sessionId: number;
  isNewSession: boolean;
  stylistic: boolean;
}

/** 流式统计：长度、标点、语气词、emoji、连发、响应、主动、称呼、话题、错别字 */
export class MetricsAccumulator {
  private herCount = 0;
  private lengthHist = new Array<number>(201).fill(0);
  private lengthSum = 0;
  private particles: Record<string, number> = { 呢: 0, 哦: 0, 呀: 0, 嘛: 0, 啦: 0, 嗯呐: 0 };
  private periodCount = 0;
  private questionCount = 0;
  private ellipsisCount = 0;
  private exclamationCount = 0;
  private emojiCount = 0;
  private emojiMsgs = 0;
  private kaomojiMsgs = 0;
  private sessionCount = 0;
  private herInitiated = 0;
  private replyLatencies: number[] = [];
  private awaitingReply = false;
  private lastUserTs: number | null = null;
  private burstHist = { one: 0, two: 0, three: 0, more: 0 };
  private currentBurst = 0;
  private lastMsgTs: number | null = null;
  private lastMsgWasHer = false;
  private addressTerms = new Map<string, { stage: string; term: string; from: number }>();
  private topicCounts = new Map<string, number>();
  private typoCounts = new Map<string, number>();

  addMessage(m: AccumulateMessage): void {
    const isNewSession =
      m.isNewSession || (this.lastMsgTs === null ? false : m.ts - this.lastMsgTs > 30 * 60 * 1000);
    if (m.isNewSession) {
      this.sessionCount += 1;
      if (m.senderIsHer) this.herInitiated += 1;
      this.flushBurst();
      this.awaitingReply = false;
      this.lastUserTs = null;
    }
    if (isNewSession && !m.isNewSession) {
      this.flushBurst();
      this.awaitingReply = false;
    }
    void isNewSession;
    if (m.senderIsHer) {
      if (this.lastMsgWasHer && this.lastMsgTs !== null && m.ts - this.lastMsgTs <= 2 * 60 * 1000) {
        this.currentBurst += 1;
      } else {
        this.flushBurst();
        this.currentBurst = 1;
      }
      if (this.awaitingReply && this.lastUserTs !== null) {
        const latency = (m.ts - this.lastUserTs) / 1000;
        if (latency >= 0 && latency <= 6 * 3600) {
          if (this.replyLatencies.length < 20000) this.replyLatencies.push(latency);
          else {
            const idx = Math.floor(((m.ts % 100000) / 100000) * 20000);
            this.replyLatencies[idx] = latency;
          }
        }
        this.awaitingReply = false;
      }
      if (m.stylistic) this.addHerText(m);
      this.lastUserTs = null;
    } else {
      this.flushBurst();
      this.awaitingReply = true;
      this.lastUserTs = m.ts;
    }
    this.lastMsgTs = m.ts;
    this.lastMsgWasHer = m.senderIsHer;
  }

  private addHerText(m: AccumulateMessage): void {
    const text = m.text.trim();
    const len = visibleLength(text);
    this.herCount += 1;
    this.lengthSum += len;
    this.lengthHist[Math.min(200, len)] = (this.lengthHist[Math.min(200, len)] ?? 0) + 1;
    if (text.includes('。')) this.periodCount += 1;
    if (/[?？]/u.test(text)) this.questionCount += 1;
    if (/(\.\.\.|……)/u.test(text)) this.ellipsisCount += 1;
    if (/[!！]/u.test(text)) this.exclamationCount += 1;
    for (const p of Object.keys(this.particles)) {
      if (p === '嗯呐') {
        if (text.includes(p)) this.particles[p] = (this.particles[p] ?? 0) + 1;
      } else {
        const occ = (text.match(new RegExp(p, 'gu')) ?? []).length;
        if (occ > 0) this.particles[p] = (this.particles[p] ?? 0) + occ;
      }
    }
    const emoji = countEmoji(text);
    this.emojiCount += emoji;
    if (emoji > 0) this.emojiMsgs += 1;
    if (/[（(][^）)]{1,8}[）)]/u.test(text)) this.kaomojiMsgs += 1;
    for (const term of ADDRESS_TERMS) {
      if (text.includes(term)) {
        const key = `${m.stage}::${term}`;
        if (!this.addressTerms.has(key)) {
          this.addressTerms.set(key, { stage: m.stage, term, from: m.ts });
        }
      }
    }
    for (const topic of TOPIC_KEYWORDS) {
      if (text.includes(topic)) this.topicCounts.set(topic, (this.topicCounts.get(topic) ?? 0) + 1);
    }
    for (const typo of TYPO_PATTERNS) {
      if (text.includes(typo)) this.typoCounts.set(typo, (this.typoCounts.get(typo) ?? 0) + 1);
    }
  }

  private flushBurst(): void {
    if (this.currentBurst <= 0) return;
    if (this.currentBurst === 1) this.burstHist.one += 1;
    else if (this.currentBurst === 2) this.burstHist.two += 1;
    else if (this.currentBurst === 3) this.burstHist.three += 1;
    else this.burstHist.more += 1;
    this.currentBurst = 0;
  }

  finalize(): StyleProfileMetrics {
    this.flushBurst();
    const total = Math.max(1, this.herCount);
    const histTotal = this.lengthHist.reduce((a, b) => a + b, 0);
    const sum = this.lengthSum;
    const pctOf = (pred: (len: number) => boolean): number => {
      let c = 0;
      for (let i = 0; i < this.lengthHist.length; i++) if (pred(i)) c += this.lengthHist[i] ?? 0;
      return histTotal === 0 ? 0 : c / histTotal;
    };
    const lat = [...this.replyLatencies].sort((a, b) => a - b);
    const latPct = (p: number): number | null => {
      if (lat.length === 0) return null;
      return Math.round(lat[Math.min(lat.length - 1, Math.floor(lat.length * p))]!);
    };
    const bursts = this.burstHist;
    const burstTotal = Math.max(1, bursts.one + bursts.two + bursts.three + bursts.more);
    const topicTotal = [...this.topicCounts.values()].reduce((a, b) => a + b, 0);
    const topicDistribution: Record<string, number> = {};
    for (const [topic, count] of [...this.topicCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
      topicDistribution[topic] = Math.round((count / Math.max(1, topicTotal)) * 1000) / 1000;
    }
    return {
      totalMessages: this.herCount,
      avgLength: Math.round((sum / total) * 100) / 100,
      lengthP50: percentileFromHistogram(this.lengthHist, 0.5),
      lengthP90: percentileFromHistogram(this.lengthHist, 0.9),
      singleCharRatio: Math.round(pctOf((l) => l === 1) * 1000) / 1000,
      shortRatio: Math.round(pctOf((l) => l >= 2 && l <= 10) * 1000) / 1000,
      longRatio: Math.round(pctOf((l) => l > 20) * 1000) / 1000,
      periodRate: Math.round((this.periodCount / total) * 1000) / 1000,
      questionRate: Math.round((this.questionCount / total) * 1000) / 1000,
      ellipsisRate: Math.round((this.ellipsisCount / total) * 1000) / 1000,
      exclamationRate: Math.round((this.exclamationCount / total) * 1000) / 1000,
      particles: Object.fromEntries(
        Object.entries(this.particles).map(([k, v]) => [k, Math.round((v / total) * 1000) / 1000]),
      ),
      emojiRate: Math.round((this.emojiMsgs / total) * 1000) / 1000,
      kaomojiRate: Math.round((this.kaomojiMsgs / total) * 1000) / 1000,
      emojiPer100: Math.round((this.emojiCount / total) * 100 * 100) / 100,
      burstDistribution: {
        one: Math.round((bursts.one / burstTotal) * 1000) / 1000,
        two: Math.round((bursts.two / burstTotal) * 1000) / 1000,
        three: Math.round((bursts.three / burstTotal) * 1000) / 1000,
        more: Math.round((bursts.more / burstTotal) * 1000) / 1000,
      },
      replyLatencyMedianSec: latPct(0.5),
      replyLatencyP90Sec: latPct(0.9),
      initiationRatio: Math.round((this.herInitiated / Math.max(1, this.sessionCount)) * 1000) / 1000,
      addressTerms: [...this.addressTerms.values()].sort((a, b) => a.from - b.from),
      topicDistribution,
      typos: [...this.typoCounts.entries()].map(([pattern, count]) => ({ pattern, count })),
    };
  }
}

/** 聊天场景候选句到风格库条目的转换 */
export interface StyleCandidate {
  stage: string;
  emotion: string;
  scene: string;
  text: string;
  length: number;
  hasEmoji: boolean;
}

export function candidateFromText(text: string, stage: string, hour: number): StyleCandidate | null {
  const trimmed = text.trim();
  if (!trimmed || isPlaceholderOnly(trimmed)) return null;
  if (/https?:\/\//u.test(trimmed)) return null;
  const len = visibleLength(trimmed);
  if (len < 1 || len > 40) return null;
  return {
    stage,
    emotion: emotionLabel(trimmed),
    scene: classifyScene(trimmed, hour),
    text: trimmed,
    length: len,
    hasEmoji: countEmoji(trimmed) > 0,
  };
}

export function tokenizeForSft(text: string): string[] {
  return extractEntities(text, { limit: 4 });
}

export class StreamingCsv {
  private headers: string[] = [];
  private fields: string[] = [];
  private current = '';
  private inQuotes = false;
  private headerParsed = false;

  push(chunk: string): Record<string, string>[] {
    const rows: Record<string, string>[] = [];
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]!;
      if (this.inQuotes) {
        if (ch === '"') {
          if (chunk[i + 1] === '"') {
            this.current += '"';
            i += 1;
          } else {
            this.inQuotes = false;
          }
        } else {
          this.current += ch;
        }
        continue;
      }
      if (ch === '"') {
        this.inQuotes = true;
      } else if (ch === ',') {
        this.fields.push(this.current);
        this.current = '';
      } else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && chunk[i + 1] === '\n') i += 1;
        this.fields.push(this.current);
        this.current = '';
        if (this.fields.some((f) => f.length > 0)) {
          if (!this.headerParsed) {
            this.headers = this.fields.map((f) => f.trim());
            this.headerParsed = true;
          } else {
            const row: Record<string, string> = {};
            this.headers.forEach((h, idx) => {
              row[h] = this.fields[idx] ?? '';
            });
            rows.push(row);
          }
        }
        this.fields = [];
      } else {
        this.current += ch;
      }
    }
    return rows;
  }

  flush(): Record<string, string>[] {
    if (this.current.length > 0 || this.fields.length > 0) {
      this.fields.push(this.current);
      this.current = '';
      if (this.headerParsed) {
        const row: Record<string, string> = {};
        this.headers.forEach((h, idx) => {
          row[h] = this.fields[idx] ?? '';
        });
        this.fields = [];
        return [row];
      }
    }
    return [];
  }
}
