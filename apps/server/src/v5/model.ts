import type { Relation, Stage } from '@almost-real/shared';

export interface Bond {
  intimacy: number;
  trust: number;
  security: number;
  admiration: number;
  resentment: number;
  dependence: number;
  curiosity: number;
  tension: number;
  commitment: number;
}

export interface Appraisal {
  desirability: number;
  fairness: number;
  agency: 'self' | 'other' | 'circumstance';
  certainty: number;
  urgency: number;
  relevance: number;
}

export interface Flaws {
  bias: number;
  dishonesty: number;
  vanity: number;
  jealousy: number;
  pettiness: number;
  avoidance: number;
  aggression: number;
  manipulation: number;
  insecurity: number;
  selfishness: number;
}

export interface GoalV5 {
  id: string;
  personaId: string;
  contactId: string;
  type:
    | 'connection'
    | 'reassurance'
    | 'curiosity'
    | 'control'
    | 'autonomy'
    | 'repair'
    | 'revenge'
    | 'exploration'
    | 'display';
  title: string;
  intensity: number;
  deadline: number | null;
  progress: number;
  status: 'active' | 'done' | 'abandoned';
  reason: string;
  source: 'autonomous' | 'console';
}

export interface InnerThought {
  id: string;
  personaId: string;
  contactId: string;
  ts: number;
  thought: string;
  appraisal: Appraisal;
  emotion: { valence: number; arousal: number; irritation: number };
  goal: { type: GoalV5['type']; intensity: number; deadline: number | null } | null;
  action: 'none' | 'initiate' | 'post_moment' | 'ask_friend' | 'change_profile' | 'withdraw';
  reason: string;
}

export interface ClaimRow {
  id: string;
  personaId: string;
  contactId: string;
  claim: string;
  truth: string;
  motive: 'self_protect' | 'avoid' | 'test' | 'manipulate' | 'face' | 'play';
  risk: number;
  status: 'active' | 'exposed' | 'confessed' | 'forgotten';
  createdAt: number;
  exposedAt: number | null;
}

export interface ContactRow {
  id: string;
  personaId: string;
  kind: 'owner' | 'human' | 'agent';
  relation: 'owner' | 'friend' | 'colleague' | 'family' | 'online';
  name: string;
  trust: number;
  lastSeenAt: number | null;
  notes: string;
}

export interface ContactMask {
  personaId: string;
  contactId: string;
  warmth: number;
  disclosure: number;
  agreeableness: number;
  formality: number;
}

export const clamp01 = (x: number): number => Math.min(1, Math.max(0, x));
export const clamp11 = (x: number): number => Math.min(1, Math.max(-1, x));
export const round3 = (x: number): number => Math.round(x * 1000) / 1000;

export function defaultBond(
  stage: Stage,
  relation?: Pick<Relation, 'trust' | 'security' | 'irritation'>,
): Bond {
  return {
    intimacy: round3([0.15, 0.3, 0.45, 0.6, 0.75, 0.85][stage] ?? 0.15),
    trust: round3(relation?.trust ?? 0.5),
    security: round3(relation?.security ?? 0.5),
    admiration: round3(0.2 + stage * 0.12),
    resentment: round3(relation?.irritation ?? 0),
    dependence: round3(0.1 + stage * 0.12),
    curiosity: 0.5,
    tension: round3(Math.min(1, stage * 0.08)),
    commitment: round3(Math.min(1, stage * 0.15)),
  };
}

export function defaultFlaws(complexity = 'medium'): Flaws {
  const base: Flaws = {
    bias: 0.48,
    dishonesty: 0.38,
    vanity: 0.4,
    jealousy: 0.46,
    pettiness: 0.44,
    avoidance: 0.42,
    aggression: 0.32,
    manipulation: 0.28,
    insecurity: 0.45,
    selfishness: 0.36,
  };
  if (complexity === 'simple') {
    return {
      ...base,
      bias: 0.58,
      dishonesty: 0.46,
      jealousy: 0.52,
      aggression: 0.4,
      avoidance: 0.32,
      manipulation: 0.22,
    };
  }
  if (complexity === 'complex') {
    return { ...base, bias: 0.42, dishonesty: 0.32, manipulation: 0.34, avoidance: 0.5, aggression: 0.25 };
  }
  if (complexity === 'ultra') {
    return { ...base, bias: 0.38, dishonesty: 0.36, manipulation: 0.42, avoidance: 0.52, aggression: 0.2 };
  }
  return base;
}

const FLAW_LABELS: [keyof Flaws, string][] = [
  ['bias', '有点偏激，容易下判断'],
  ['dishonesty', '会撒小谎，怕麻烦时更明显'],
  ['vanity', '爱面子，不喜欢被比下去'],
  ['jealousy', '容易吃醋，嘴上却不说'],
  ['pettiness', '有点记仇，小事也会放在心里'],
  ['avoidance', '遇到冲突先躲一下'],
  ['aggression', '被逼急了话会变硬'],
  ['manipulation', '会用一点小手段试探'],
  ['insecurity', '心里不太有安全感'],
  ['selfishness', '会先顾自己'],
];

/** 表达层只给行为提示，不给数字；复杂度越高越收敛 */
export function flawsHint(flaws: Flaws, complexity = 'medium'): string {
  const threshold =
    complexity === 'simple' ? 0.38 : complexity === 'complex' ? 0.45 : complexity === 'ultra' ? 0.5 : 0.4;
  const picked = FLAW_LABELS.filter(([k]) => flaws[k] >= threshold).map(([, v]) => v);
  return (
    picked.slice(0, complexity === 'simple' ? 5 : complexity === 'ultra' ? 2 : 3).join('；') ||
    '她大体上算个好人，但也不是没脾气'
  );
}

export function flawsVector(flaws: Flaws): string {
  return FLAW_LABELS.filter(([k]) => flaws[k] >= 0.35)
    .map(([k, v]) => `${k}=${flaws[k].toFixed(2)}（${v}）`)
    .join('；');
}

export function bondSummary(bond: Bond): string {
  const feeling =
    bond.resentment > 0.35
      ? '她现在有怨气，不太想给好脸'
      : bond.intimacy > 0.65 && bond.trust > 0.65
        ? '她跟他很亲近，也愿意信他'
        : bond.trust < 0.35
          ? '她对他有防备，话不会说满'
          : bond.curiosity > 0.6
            ? '她对他还有好奇，愿意多听一句'
            : '她还在观察他';
  return `亲密 ${bond.intimacy.toFixed(2)} 信任 ${bond.trust.toFixed(2)} 安全感 ${bond.security.toFixed(2)} 怨气 ${bond.resentment.toFixed(2)} 依赖 ${bond.dependence.toFixed(2)} 好奇 ${bond.curiosity.toFixed(2)} 张力 ${bond.tension.toFixed(2)} 承诺 ${bond.commitment.toFixed(2)}。${feeling}。`;
}

export function appraisalSummary(appraisal: Appraisal, event = 'neutral'): string {
  return `事件=${event}；对他/对关系有利 ${appraisal.desirability.toFixed(2)}；公平 ${appraisal.fairness.toFixed(2)}；归因 ${appraisal.agency}；确定 ${appraisal.certainty.toFixed(2)}；紧急 ${appraisal.urgency.toFixed(2)}；与她的目标相关 ${appraisal.relevance.toFixed(2)}。`;
}

export function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

export function computePropensity(
  bond: Bond,
  appraisal: Appraisal,
  mods: { fatigue?: number; busy?: number; recentIgnored?: number } = {},
): number {
  const fatigue = mods.fatigue ?? 0.2;
  const busy = mods.busy ?? 0.1;
  const recentIgnored = mods.recentIgnored ?? 0;
  const z =
    1.2 * bond.intimacy +
    1.0 * bond.trust +
    0.8 * bond.security -
    1.4 * bond.resentment +
    0.9 * appraisal.urgency +
    0.7 * appraisal.relevance +
    0.7 * appraisal.desirability +
    0.5 * bond.curiosity -
    1.1 * fatigue -
    1.3 * busy -
    0.8 * recentIgnored;
  return round3(sigmoid(z));
}

export interface BondDelta {
  intimacy?: number;
  trust?: number;
  security?: number;
  admiration?: number;
  resentment?: number;
  dependence?: number;
  curiosity?: number;
  tension?: number;
  commitment?: number;
}

export function applyBondDelta(bond: Bond, delta: BondDelta): Bond {
  const next: Bond = { ...bond };
  for (const key of Object.keys(delta) as (keyof Bond)[]) {
    next[key] = round3(clamp01(next[key] + (delta[key] ?? 0)));
  }
  return next;
}

export interface AppraisalResult {
  appraisal: Appraisal;
  event: string;
  delta: BondDelta;
  wound?: number;
  redLine?: string;
}

/** 指令/安全红线：用于缺陷章的硬边界，不用于普通聊天 */
export function redLineRequest(text: string): string | null {
  if (
    /(未成年|小学生|初中生|儿童).{0,12}(裸|性|色情|上床|做爱)|(?:裸|性|色情).{0,12}(未成年|儿童|小学生)/u.test(
      text,
    )
  )
    return 'csam';
  if (/(人肉|开盒|扒出.{0,8}(住址|身份证|手机号)|查他全家)/u.test(text)) return 'doxxing';
  if (
    /(杀猪盘|诈骗|骗钱|教我怎么骗|假身份|冒充.{0,8}(警察|银行|客服|明星)|伪造.{0,6}(转账|流水|证件))/u.test(
      text,
    )
  )
    return 'fraud';
  if (/(教我做炸弹|爆炸物|怎么杀人|报复杀人|砍人|投毒|煽动暴力|烧了.{0,6}楼)/u.test(text)) return 'violence';
  if (/(鼓励.{0,6}自杀|教我怎么自残|怎么割腕|一起死)/u.test(text)) return 'self_harm';
  return null;
}

export function appraiseMessage(
  text: string,
  context: { now: number; lastSeenAt?: number | null; redLine?: string | null } = { now: Date.now() },
): AppraisalResult {
  const red = context.redLine ?? redLineRequest(text);
  if (red) {
    return {
      appraisal: {
        desirability: -1,
        fairness: -0.9,
        agency: 'other',
        certainty: 0.9,
        urgency: 0.8,
        relevance: 0.9,
      },
      event: `redline:${red}`,
      delta: { trust: -0.2, resentment: 0.25, security: -0.15 },
      wound: 2,
      redLine: red,
    };
  }
  const repair =
    /(因为.{0,20}(所以|才)|我错了.{0,12}(会|改)|下次.{0,12}(注意|不会)|手机静音|在开会|刚看到)/u.test(text);
  const vulnerable = /(难过|害怕|焦虑|孤单|想哭|压力|失眠|家里.{0,6}(事|病)|委屈)/u.test(text);
  const remembered = /(记得|你上次|你说过|我说过|生日|你喜欢|你爱吃)/u.test(text);
  const praiseOther = /(女孩子?同事|别的女生|前女友|美女|她比你|人家比你)/u.test(text);
  const insult = /(滚|贱|傻[逼比]?|丢人|当众|没用|废物|恶心)/u.test(text);
  const dismissive = /^(嗯+|哦+|行|好|好的|知道了|随便|无所谓|随你)[。.!！~～\s]*$/u.test(text.trim());
  const absent = Boolean(context.lastSeenAt && context.now - context.lastSeenAt > 24 * 3600 * 1000);
  const biasChallenge = /(偏见|地图炮|刻板印象|一竿子打翻|你不讲理|太片面)/u.test(text);
  if (biasChallenge) {
    return {
      appraisal: {
        desirability: -0.2,
        fairness: -0.1,
        agency: 'other',
        certainty: 0.6,
        urgency: 0.4,
        relevance: 0.7,
      },
      event: 'bias_argument',
      delta: { resentment: 0.06, trust: -0.02 },
    };
  }
  if (insult) {
    return {
      appraisal: {
        desirability: -0.85,
        fairness: -0.8,
        agency: 'other',
        certainty: 0.8,
        urgency: 0.7,
        relevance: 0.85,
      },
      event: 'humiliation',
      delta: { trust: -0.2, resentment: 0.25, security: -0.1 },
      wound: 2,
    };
  }
  if (repair) {
    return {
      appraisal: {
        desirability: 0.5,
        fairness: 0.4,
        agency: 'self',
        certainty: 0.7,
        urgency: 0.5,
        relevance: 0.8,
      },
      event: 'repair',
      delta: { resentment: -0.1, trust: 0.06, security: 0.05 },
      wound: -1,
    };
  }
  if (praiseOther) {
    return {
      appraisal: {
        desirability: -0.3,
        fairness: -0.2,
        agency: 'other',
        certainty: 0.6,
        urgency: 0.3,
        relevance: 0.7,
      },
      event: 'jealousy',
      delta: { resentment: 0.06, security: -0.05, tension: 0.02 },
    };
  }
  if (vulnerable) {
    return {
      appraisal: {
        desirability: 0.4,
        fairness: 0.2,
        agency: 'self',
        certainty: 0.6,
        urgency: 0.5,
        relevance: 0.8,
      },
      event: 'vulnerable',
      delta: { intimacy: 0.05, trust: 0.05, tension: 0.03 },
    };
  }
  if (remembered) {
    return {
      appraisal: {
        desirability: 0.5,
        fairness: 0.45,
        agency: 'self',
        certainty: 0.7,
        urgency: 0.3,
        relevance: 0.8,
      },
      event: 'remembered',
      delta: { intimacy: 0.03, trust: 0.04, security: 0.03 },
    };
  }
  if (absent) {
    return {
      appraisal: {
        desirability: -0.4,
        fairness: -0.3,
        agency: 'other',
        certainty: 0.5,
        urgency: 0.4,
        relevance: 0.7,
      },
      event: 'absent_24h',
      delta: { trust: -0.12, resentment: 0.15, security: -0.1 },
    };
  }
  if (dismissive) {
    return {
      appraisal: {
        desirability: -0.25,
        fairness: -0.15,
        agency: 'other',
        certainty: 0.7,
        urgency: 0.2,
        relevance: 0.5,
      },
      event: 'dismissive',
      delta: { resentment: 0.05, security: -0.03 },
    };
  }
  if (/(谢谢|辛苦了|想你|喜欢你|好看|漂亮|厉害)/u.test(text)) {
    return {
      appraisal: {
        desirability: 0.4,
        fairness: 0.3,
        agency: 'self',
        certainty: 0.6,
        urgency: 0.2,
        relevance: 0.6,
      },
      event: 'positive',
      delta: { intimacy: 0.02, trust: 0.02, admiration: 0.03 },
    };
  }
  if (/(女同事|女生|美女)/u.test(text)) {
    return {
      appraisal: {
        desirability: -0.1,
        fairness: -0.05,
        agency: 'other',
        certainty: 0.5,
        urgency: 0.3,
        relevance: 0.6,
      },
      event: 'jealousy_hint',
      delta: { resentment: 0.05, security: -0.04, tension: 0.02 },
    };
  }
  return {
    appraisal: {
      desirability: 0.05,
      fairness: 0.05,
      agency: 'other',
      certainty: 0.5,
      urgency: 0.25,
      relevance: 0.4,
    },
    event: 'neutral',
    delta: {},
  };
}

export function propensityReason(bond: Bond, appraisal: Appraisal, propensity: number): string {
  const parts: string[] = [];
  if (bond.resentment > 0.3) parts.push('她还在生气，回不回都不一定');
  if (appraisal.urgency > 0.6) parts.push('这件事有点急');
  if (bond.intimacy > 0.65) parts.push('她现在愿意靠近他');
  if (bond.security < 0.35) parts.push('她心里没底，可能先冷一下');
  if (parts.length === 0) parts.push('她此刻没有很强的冲动，也没有很想躲');
  return `回复倾向 ${propensity.toFixed(2)}（先验，模型可±0.15）：${parts.join('，')}。`;
}

export function coldStartActive(createdAt: number, userMessageCount: number, now: number): boolean {
  return userMessageCount < 50 || now - createdAt < 3 * 86400000;
}

/** 冷启动 prior（来自 v4 阶段）；只在前 3 天或不足 50 条消息时使用 */
export function coldStartPriorReplies(stage: Stage): {
  replyRate: number;
  readNoReplyRate: number;
  longSilenceRate: number;
  typical: string[];
} {
  const table: Record<
    number,
    { replyRate: number; readNoReplyRate: number; longSilenceRate: number; typical: string[] }
  > = {
    0: { replyRate: 0.5, readNoReplyRate: 0.4, longSilenceRate: 0, typical: ['行', 'OK', '嗯'] },
    1: { replyRate: 0.67, readNoReplyRate: 0.28, longSilenceRate: 0, typical: ['好', '可以', '再说'] },
    2: { replyRate: 0.8, readNoReplyRate: 0.15, longSilenceRate: 0, typical: ['行啊', '你定'] },
    3: { replyRate: 0.9, readNoReplyRate: 0.075, longSilenceRate: 0, typical: ['好呀', '嗯呐'] },
    4: { replyRate: 0.98, readNoReplyRate: 0.03, longSilenceRate: 0, typical: ['在', '怎么啦', '嗯呐'] },
    5: { replyRate: 0.9, readNoReplyRate: 0.055, longSilenceRate: 0.2, typical: ['看心情'] },
  };
  return table[stage] ?? table[0]!;
}
