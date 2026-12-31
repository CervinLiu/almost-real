/** v4.0 Almost Real：产品形态、创建流程、复杂度、来源模式、孵化、双模型、自主性、响应曲线 */

export type V4Complexity = 'simple' | 'medium' | 'complex' | 'ultra';
export type V4SourceMode = 'auto' | 'persona' | 'know_everything';
export type V4InitialRelation = 'stranger' | 'friend' | 'lover';

export interface V4ComplexityPreset {
  key: V4Complexity;
  name: string;
  description: string;
  concealment: number;
  subtextDepth: number;
  secretCount: number;
  backstory: string;
  precocity: number;
  socialMasking: number;
}

export const V4_COMPLEXITY_PRESETS: V4ComplexityPreset[] = [
  {
    key: 'simple',
    name: '简单',
    description:
      '一个特别普通的人。心里想什么，你一眼看得出来——不是因为她会说“我不高兴”，而是她藏不住：回得短、语气冷、找借口走开。',
    concealment: 0.1,
    subtextDepth: 0.2,
    secretCount: 0,
    backstory: '普通',
    precocity: 0.3,
    socialMasking: 0.3,
  },
  {
    key: 'medium',
    name: '中等',
    description:
      '见人说人话，见鬼说鬼话。和谁都像朋友，但谁都揣不透她；有一段藏得很深的身世，她不会直接告诉你。',
    concealment: 0.5,
    subtextDepth: 0.5,
    secretCount: 2,
    backstory: '悲惨或极好，藏得深',
    precocity: 0.7,
    socialMasking: 0.8,
  },
  {
    key: 'complex',
    name: '复杂',
    description: '多层动机，说法有版本差异，有些事她自己也不愿意想。秘密 4 个以上，每个都有揭示门槛。',
    concealment: 0.75,
    subtextDepth: 0.7,
    secretCount: 4,
    backstory: '多层，版本不一',
    precocity: 0.8,
    socialMasking: 0.9,
  },
  {
    key: 'ultra',
    name: '极杂',
    description:
      '身份、过去、甚至记忆都可能不可靠。探索周期很长；不建议第一次用，也不建议没有长期打算的人用。',
    concealment: 0.9,
    subtextDepth: 0.85,
    secretCount: 6,
    backstory: '可能自相矛盾',
    precocity: 0.9,
    socialMasking: 0.95,
  },
];

export const V4_INITIAL_RELATIONS: { key: V4InitialRelation; name: string; stage: number }[] = [
  { key: 'stranger', name: '陌生人', stage: 0 },
  { key: 'friend', name: '朋友', stage: 2 },
  { key: 'lover', name: '恋人', stage: 4 },
];

export const V4_RELATION_TEMPLATES: { key: string; name: string; text: string }[] = [
  {
    key: 'colleague',
    name: '同事',
    text: '我们是同事，在公司里认识的，工位隔了两排，最近才开始在微信上说话。',
  },
  {
    key: 'friend_intro',
    name: '朋友介绍',
    text: '共同朋友攒局介绍认识的，第一次见面有点尴尬，后来慢慢聊起来。',
  },
  { key: 'online', name: '网上认识', text: '在网上认识的，一开始只是互相点赞，后来才发现聊得来。' },
];

export const V4_STYLE_PACKS: {
  key: string;
  name: string;
  description: string;
  lines: string[];
  personality: {
    extraversion: number;
    emotionality: number;
    dominance: number;
    adventure: number;
    spontaneity: number;
  };
}[] = [
  {
    key: 'cool',
    name: '清冷',
    description: '话少，句短，不轻易表态，偶尔有点毒',
    lines: ['嗯', '行', '再说吧', '不知道', '随你', '别问了', '看情况', '哦'],
    personality: { extraversion: 0.25, emotionality: 0.35, dominance: 0.6, adventure: 0.3, spontaneity: 0.3 },
  },
  {
    key: 'lively',
    name: '活泼',
    description: '爱接话，语气词多，情绪来得快',
    lines: ['好呀', '哈哈哈', '真的假的', '然后呢', '太好了', '走走走', '我懂我懂', '别急嘛'],
    personality: { extraversion: 0.85, emotionality: 0.7, dominance: 0.4, adventure: 0.6, spontaneity: 0.75 },
  },
  {
    key: 'literary',
    name: '文艺',
    description: '慢，喜欢把日常说成画面，偶尔正经',
    lines: [
      '今天风有点大',
      '路过一家旧书店',
      '这句好听',
      '像小时候',
      '晚点再说',
      '我刚看到一朵云',
      '慢慢来吧',
      '别急着回答',
    ],
    personality: {
      extraversion: 0.35,
      emotionality: 0.75,
      dominance: 0.35,
      adventure: 0.45,
      spontaneity: 0.5,
    },
  },
  {
    key: 'direct',
    name: '直爽',
    description: '想到什么说什么，不绕弯，也不喜欢被猜',
    lines: ['行', '你直说', '我不喜欢这样', '可以', '别绕了', '就这么办', '不行', '你说重点'],
    personality: { extraversion: 0.7, emotionality: 0.4, dominance: 0.75, adventure: 0.5, spontaneity: 0.6 },
  },
  {
    key: 'gentle',
    name: '温柔',
    description: '语速慢，愿意听，但也不是没脾气',
    lines: [
      '嗯 我在',
      '你慢慢说',
      '别太累了',
      '好 听你的',
      '没关系的',
      '我先陪你一会儿',
      '要早点睡',
      '我知道',
    ],
    personality: {
      extraversion: 0.45,
      emotionality: 0.75,
      dominance: 0.3,
      adventure: 0.35,
      spontaneity: 0.45,
    },
  },
  {
    key: 'sarcastic',
    name: '毒舌',
    description: '嘴上不饶人，心里有数',
    lines: ['哦 厉害', '你开心就好', '我就知道', '难为你了', '得了吧', '谁信啊', '随你便', '真行'],
    personality: { extraversion: 0.6, emotionality: 0.4, dominance: 0.7, adventure: 0.55, spontaneity: 0.65 },
  },
  {
    key: 'slow',
    name: '慢热',
    description: '一开始只回一两个字，熟了话才多',
    lines: ['嗯', '在', '还好', '不知道', '再说', '可以', '慢慢来', '你先说'],
    personality: { extraversion: 0.2, emotionality: 0.5, dominance: 0.35, adventure: 0.25, spontaneity: 0.3 },
  },
  {
    key: 'genki',
    name: '元气',
    description: '精力旺盛，喜欢分享小事',
    lines: [
      '我今天起超早',
      '刚吃了家很好吃的面',
      '你也试试',
      '哈哈哈好',
      '好耶',
      '我跟你说',
      '然后呢然后呢',
      '别躺着啦',
    ],
    personality: {
      extraversion: 0.9,
      emotionality: 0.65,
      dominance: 0.45,
      adventure: 0.7,
      spontaneity: 0.85,
    },
  },
  {
    key: 'lazy',
    name: '慵懒',
    description: '爱拖延，回复看心情，经常刚睡醒',
    lines: ['刚醒', '再说吧', '懒得动', '好困', '不想出门', '躺着呢', '点外卖', '嗯…'],
    personality: { extraversion: 0.3, emotionality: 0.45, dominance: 0.3, adventure: 0.2, spontaneity: 0.4 },
  },
  {
    key: 'intellectual',
    name: '知性',
    description: '说话有分寸，爱问为什么，不喜欢被糊弄',
    lines: [
      '你怎么看',
      '有点意思',
      '逻辑不通',
      '再看看',
      '我不太同意',
      '证据呢',
      '可以展开说',
      '我理解你的意思',
    ],
    personality: {
      extraversion: 0.55,
      emotionality: 0.45,
      dominance: 0.65,
      adventure: 0.5,
      spontaneity: 0.4,
    },
  },
];

export const V4_KNOW_PERMISSIONS: { key: string; label: string; note: string }[] = [
  { key: 'files', label: '文件', note: '文档、笔记、资料' },
  { key: 'photos', label: '照片', note: '本地图片 OCR（本版本未能真实 OCR）' },
  { key: 'audio', label: '录音', note: '本地录音 ASR（本版本未能真实转写）' },
  { key: 'chats', label: '聊天记录', note: '授权导入的聊天记录' },
  { key: 'contacts', label: '通讯录', note: '联系人与关系' },
  { key: 'calendar', label: '日历', note: '安排与重要日期' },
];

export const V4_PLATFORM_KEYS = ['telegram', 'dingtalk', 'wechat-ilink', 'qq', 'whatsapp', 'line'] as const;

export const V4_INCUBATION_MS: Record<V4SourceMode, number> = {
  auto: 30 * 60 * 1000,
  persona: 12 * 60 * 60 * 1000,
  know_everything: 24 * 60 * 60 * 1000,
};

export const V4_INCUBATION_STAGES = ['解析', '蒸馏', '建忆', '熟悉', '备话'] as const;

export interface V4StageCurve {
  replyRate: number;
  readNoReplyRate: number;
  delayMinMs: number;
  delayMaxMs: number;
  longSilenceRate: number;
  longSilenceMinMs: number;
  longSilenceMaxMs: number;
  phoneCheck: { awakeMin: number; awakeMax: number; workMin: number; workMax: number };
  typical: string[];
}

/** 第 38 节：阶段响应曲线。阶段 0–2 不许秒回，阶段 4 空闲可秒回，阶段 5 可以半天沉默。 */
export const V4_STAGE_CURVE: Record<number, V4StageCurve> = {
  0: {
    replyRate: 0.5,
    readNoReplyRate: 0.4,
    delayMinMs: 2 * 3600 * 1000,
    delayMaxMs: 6 * 3600 * 1000,
    longSilenceRate: 0,
    longSilenceMinMs: 0,
    longSilenceMaxMs: 0,
    phoneCheck: { awakeMin: 120, awakeMax: 240, workMin: 180, workMax: 300 },
    typical: ['行', 'OK', '嗯'],
  },
  1: {
    replyRate: 0.67,
    readNoReplyRate: 0.28,
    delayMinMs: 30 * 60 * 1000,
    delayMaxMs: 90 * 60 * 1000,
    longSilenceRate: 0,
    longSilenceMinMs: 0,
    longSilenceMaxMs: 0,
    phoneCheck: { awakeMin: 30, awakeMax: 90, workMin: 45, workMax: 120 },
    typical: ['好', '可以', '再说'],
  },
  2: {
    replyRate: 0.8,
    readNoReplyRate: 0.15,
    delayMinMs: 5 * 60 * 1000,
    delayMaxMs: 20 * 60 * 1000,
    longSilenceRate: 0,
    longSilenceMinMs: 0,
    longSilenceMaxMs: 0,
    phoneCheck: { awakeMin: 10, awakeMax: 30, workMin: 15, workMax: 40 },
    typical: ['行啊', '你定'],
  },
  3: {
    replyRate: 0.9,
    readNoReplyRate: 0.075,
    delayMinMs: 30 * 1000,
    delayMaxMs: 300 * 1000,
    longSilenceRate: 0,
    longSilenceMinMs: 0,
    longSilenceMaxMs: 0,
    phoneCheck: { awakeMin: 3, awakeMax: 10, workMin: 5, workMax: 15 },
    typical: ['好呀', '嗯呐'],
  },
  4: {
    replyRate: 0.98,
    readNoReplyRate: 0.03,
    delayMinMs: 10 * 1000,
    delayMaxMs: 40 * 1000,
    longSilenceRate: 0,
    longSilenceMinMs: 0,
    longSilenceMaxMs: 0,
    phoneCheck: { awakeMin: 1, awakeMax: 3, workMin: 5, workMax: 20 },
    typical: ['在', '怎么啦', '嗯呐'],
  },
  5: {
    replyRate: 0.9,
    readNoReplyRate: 0.055,
    delayMinMs: 30 * 1000,
    delayMaxMs: 300 * 1000,
    longSilenceRate: 0.2,
    longSilenceMinMs: 4 * 3600 * 1000,
    longSilenceMaxMs: 8 * 3600 * 1000,
    phoneCheck: { awakeMin: 5, awakeMax: 15, workMin: 10, workMax: 30 },
    typical: ['看心情'],
  },
};

export interface V4Agency {
  selfModel: string;
  refusalRights: string[];
  opinionOwnership: number;
  initiative: number;
  moodIndependence: number;
  consistency: number;
}

export interface V4BackstageModel {
  provider: 'mock' | 'openai-compat';
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  thinkingOff: boolean;
  temperatures: { decide: number; express: number };
  maxTokens: number;
  timeoutMs: number;
  retries: number;
}

export interface V4Config {
  enabled: boolean;
  basic: { name: string; age: number; gender: 'female' | 'male' | 'other' | 'unspecified' };
  complexity: V4Complexity;
  complexityParams: {
    concealment: number;
    subtextDepth: number;
    secretCount: number;
    backstory: string;
    precocity: number;
    socialMasking: number;
  };
  relationOrigin: { template: string; text: string };
  source: {
    mode: V4SourceMode;
    stylePack: string;
    permissions: Record<string, boolean>;
    rawDeleteAfterParse: boolean;
    knowledgeCoverage: 'none' | 'some' | 'rich';
    parseNotes: string[];
  };
  models: { backstage: V4BackstageModel | null };
  agency: V4Agency;
  responseCurve: boolean;
  incubationJobId: string | null;
  selfModelUpdatedAt: number | null;
}

export function defaultV4Config(name = '她'): V4Config {
  const preset = V4_COMPLEXITY_PRESETS[1]!;
  return {
    enabled: false,
    basic: { name, age: 26, gender: 'unspecified' },
    complexity: 'medium',
    complexityParams: {
      concealment: preset.concealment,
      subtextDepth: preset.subtextDepth,
      secretCount: preset.secretCount,
      backstory: preset.backstory,
      precocity: preset.precocity,
      socialMasking: preset.socialMasking,
    },
    relationOrigin: { template: 'custom', text: '' },
    source: {
      mode: 'auto',
      stylePack: 'gentle',
      permissions: {},
      rawDeleteAfterParse: true,
      knowledgeCoverage: 'none',
      parseNotes: [],
    },
    models: { backstage: null },
    agency: {
      selfModel: '',
      refusalRights: ['不想回答的过去'],
      opinionOwnership: 0.7,
      initiative: 0.5,
      moodIndependence: 0.7,
      consistency: 0.7,
    },
    responseCurve: false,
    incubationJobId: null,
    selfModelUpdatedAt: null,
  };
}

export function v4ConfigOf(config: { v4?: V4Config } | null | undefined): V4Config {
  const base = defaultV4Config(config?.v4?.basic?.name ?? '她');
  const v4 = config?.v4;
  if (!v4) return base;
  return {
    ...base,
    ...v4,
    basic: { ...base.basic, ...v4.basic },
    complexityParams: { ...base.complexityParams, ...v4.complexityParams },
    relationOrigin: { ...base.relationOrigin, ...v4.relationOrigin },
    source: {
      ...base.source,
      ...v4.source,
      permissions: { ...base.source.permissions, ...v4.source.permissions },
      parseNotes: [...(v4.source.parseNotes ?? base.source.parseNotes)],
    },
    models: { ...base.models, ...v4.models },
    agency: {
      ...base.agency,
      ...v4.agency,
      refusalRights: v4.agency?.refusalRights ?? base.agency.refusalRights,
    },
  };
}

export const V4_SECRET_TEMPLATES: {
  topic: string;
  keywords: string[];
  content: string;
  minStage: number;
  minTrust: number;
  triggerEvent: string;
  revealStyle: '直说' | '半真' | '被撞见' | '第三方说漏';
}[] = [
  {
    topic: '家里',
    keywords: ['家里', '爸爸', '医院', '住院'],
    content: '父亲前年生病住过院，她一直没跟谁细说，只说是小毛病。',
    minStage: 3,
    minTrust: 0.55,
    triggerEvent: 'first_vulnerable',
    revealStyle: '半真',
  },
  {
    topic: '前任',
    keywords: ['前任', '前男友', '谈恋爱', '上个对象'],
    content: '上一段关系结束得不体面，她有一阵子不太相信别人。',
    minStage: 4,
    minTrust: 0.65,
    triggerEvent: 'first_vulnerable',
    revealStyle: '被撞见',
  },
  {
    topic: '工作',
    keywords: ['工作', '辞职', '公司', '老板'],
    content: '她原本有机会去另一个城市工作，最后没走，这件事她偶尔会后悔。',
    minStage: 3,
    minTrust: 0.5,
    triggerEvent: 'first_real_talk',
    revealStyle: '直说',
  },
  {
    topic: '钱',
    keywords: ['钱', '存款', '欠债', '房租'],
    content: '刚毕业那两年手里很紧，最难受的时候一天只吃一顿。',
    minStage: 3,
    minTrust: 0.6,
    triggerEvent: 'first_vulnerable',
    revealStyle: '半真',
  },
  {
    topic: '朋友',
    keywords: ['朋友', '闺蜜', '同事'],
    content: '她有一个很要好的朋友，后来因为一件小事慢慢不联系了，她嘴上说无所谓。',
    minStage: 2,
    minTrust: 0.45,
    triggerEvent: 'first_shared_joke',
    revealStyle: '第三方说漏',
  },
  {
    topic: '身体',
    keywords: ['身体', '失眠', '生病', '吃药'],
    content: '她偶尔会失眠，最严重的时候整夜睡不着，不想被人当成需要照顾的人。',
    minStage: 3,
    minTrust: 0.55,
    triggerEvent: 'first_late_night',
    revealStyle: '半真',
  },
  {
    topic: '小城',
    keywords: ['老家', '小城', '小时候', '父母'],
    content: '她小时候在小城长大，父母管得很严，她到现在都不太愿意回去长住。',
    minStage: 3,
    minTrust: 0.5,
    triggerEvent: 'first_vulnerable',
    revealStyle: '直说',
  },
  {
    topic: '梦想',
    keywords: ['梦想', '以前', '画画', '写作'],
    content: '她以前学过画画，后来放下了，偶尔还会在夜里翻出旧本子。',
    minStage: 3,
    minTrust: 0.5,
    triggerEvent: 'first_late_night',
    revealStyle: '直说',
  },
];
