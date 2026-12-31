import type { V4Config } from './v4';

/** v3.5 控制台类型（第 22 节） */

export type AttachmentType = 'secure' | 'anxious' | 'avoidant' | 'disorganized';
export type ConflictStyle = 'cold_war' | 'outburst' | 'reason' | 'coquetry' | 'vanish';
export type UpgradeSpeed = 'slow' | 'medium' | 'fast';
export type TypoLevel = 'off' | 'low' | 'medium';
export type HabitatMode = 'official' | 'unofficial';
export type HabitatStatus = 'unverified' | 'connected' | 'degraded' | 'error';

export interface MaskParamsConfig {
  warmth: number;
  sharpness: number;
  disclosure: number;
  dependence: number;
  patience: number;
}

export interface IdentityConfig {
  version: number;
  image: {
    nickname: string;
    id: string;
    signature: string;
    avatarUrl: string | null;
    avatarHistory: string[];
    avatarAutoChangeFrequency: 'never' | 'weekly' | 'monthly';
    momentsCover: string;
    moments: {
      frequencyPerDay: number;
      imageTextRatio: number;
      style: 'life' | 'literary' | 'sarcastic';
      withImages: boolean;
      photoTopics: string[];
    };
    photoStyle: { themes: string[]; filter: string; composition: string };
    voice: { ttsVoice: string; speed: number; pitch: number; catchphrasePronunciation: string };
    typingSpeed: number;
    emojiSet: string[];
    punctuationHabits: string;
    typoLevel: TypoLevel;
    onlineStatus: 'invisible' | 'visible' | 'partner_only';
  };
  personality: {
    sliders: {
      extraversion: number;
      emotionality: number;
      dominance: number;
      adventure: number;
      spontaneity: number;
    };
    relationshipSliders: {
      clinginess: number;
      proactiveFrequency: number;
      jealousySensitivity: number;
      sarcasmIntensity: number;
      apologyDifficulty: number;
    };
    toneSliders: { sentenceLength: number; particleDensity: number };
    attachment: AttachmentType;
    conflictStyle: ConflictStyle;
    values: string[];
    taboos: string[];
    boundaries: string[];
    catchphrases: string[];
    moneyView: string;
    familyView: string;
    workView: string;
    preset: string;
  };
  tone: {
    /** 是否让表达层按本配置做确定性调制（mock 可按此做分布验收；真实模型由 prompt 引导） */
    enforced: boolean;
    lengthDistribution: { short: number; mid: number; long: number };
    particleDensity: { 呢: number; 哦: number; 呀: number; 嘛: number; 啦: number; 嗯呐: number };
    emojiFrequency: number;
    emojiSet: string[];
    punctuation: { period: number; ellipsis: number; exclamation: number; question: number };
    burstDistribution: { one: number; two: number; three: number; more: number };
    typoLevel: TypoLevel;
    addressByStage: Record<string, string>;
    dialect: { word: string; meaning: string; maxFrequency: number }[];
    formality: { public: number; private: number };
    typingSpeed: number;
  };
  life: {
    city: string;
    district: string;
    radiusKm: number;
    job: string;
    companyType: string;
    commute: string;
    commuteMinutes: number;
    schedule: {
      wake: string;
      workStart: string;
      lunchStart: string;
      lunchEnd: string;
      workEnd: string;
      sleep: string;
    };
    workdays: number[];
    cycle: { length: number; startDate: string; allergies: string[]; coldProbability: number };
    social: { alias: string; relation: string; frequency: number }[];
    eventFrequency: { dinner: number; overtime: number; shopping: number; movie: number; home: number };
    momentsPerDay: number;
    phoneCheck: { awakeMin: number; awakeMax: number; workMin: number; workMax: number };
    weekendMode: 'normal' | 'late';
  };
  interests: {
    deep: { name: string; weight: number; related: string[] }[];
    shallow: string[];
    blacklist: string[];
  };
  relation: {
    initialStage: number;
    upgradeSpeed: UpgradeSpeed;
    gates: string[];
    unresolved: string[];
    address: string;
    clinginess: number;
    proactiveFrequency: number;
    jealousySensitivity: number;
    sarcasmIntensity: number;
    apologyDifficulty: number;
    masks: { public: MaskParamsConfig; private: MaskParamsConfig };
  };
  platform: { primaryPlatform: string };
  model: {
    provider: 'mock' | 'openai-compat';
    baseUrl: string;
    model: string;
    /** 只存环境变量名，不存明文 key */
    apiKeyEnv: string;
    thinkingOff: boolean;
    temperatures: { decide: number; express: number };
    maxTokens: number;
    timeoutMs: number;
    retries: number;
    fallbackModel: string;
    dailyCostCapCny: number;
  };
  prompts: {
    constitutionOverride: string;
    expressTemplateOverride: string;
    reviewRulesEnabled: Record<string, boolean>;
  };
  v4?: V4Config;
  onboarding: {
    completed: boolean;
    skippedFeed: boolean;
    feedSummary: string;
    startedAt: number | null;
    habitatConnected: boolean;
  };
}

export interface HabitatCapabilities {
  dm: boolean;
  group: boolean;
  media: boolean;
  voice: boolean;
  typing: boolean;
  readReceipt: boolean;
  proactive: boolean;
  addContact: boolean;
  moments: boolean;
}

export interface PlatformBindingView {
  id: string;
  personaId: string;
  platform: string;
  mode: HabitatMode;
  capabilities: HabitatCapabilities;
  exposure: number;
  risk: number;
  status: HabitatStatus;
  lastError: string | null;
  warmupStart: number | null;
  acknowledgements: Record<string, boolean>;
  createdAt: number;
  updatedAt: number;
}

export interface GoalView {
  id: string;
  personaId: string;
  title: string;
  type: 'relationship' | 'habit' | 'self_disclosure' | 'explicit';
  deadline: number | null;
  progress: number;
  strategy: string;
  naturalnessCap: number;
  status: 'active' | 'paused' | 'abandoned' | 'done';
  priority: number;
  createdAt: number;
  updatedAt: number;
}

export interface DemandView {
  id: string;
  personaId: string;
  text: string;
  frequency: 'daily' | 'weekly' | 'once';
  lastRaisedAt: number | null;
  compliance: { ts: number; event: string; note: string }[];
  resentment: number;
  active: boolean;
  occasion: string;
  reactionStrength: number;
  createdAt: number;
}

export const CONSOLE_TABS = [
  '形象',
  '人格',
  '语气',
  '生活',
  '兴趣',
  '关系',
  '暗线目标',
  '要求',
  '敏感词',
  '记忆',
  '平台',
  '模型',
  '提示词',
  '调试',
  '版本与人格包',
] as const;

export const DEFAULT_CAPABILITIES: Record<string, HabitatCapabilities> = {
  local: {
    dm: true,
    group: false,
    media: true,
    voice: true,
    typing: true,
    readReceipt: true,
    proactive: true,
    addContact: false,
    moments: true,
  },
  telegram: {
    dm: true,
    group: true,
    media: true,
    voice: true,
    typing: true,
    readReceipt: false,
    proactive: true,
    addContact: false,
    moments: false,
  },
  'wechat-ilink': {
    dm: true,
    group: false,
    media: true,
    voice: true,
    typing: true,
    readReceipt: false,
    proactive: false,
    addContact: false,
    moments: false,
  },
  qq: {
    dm: true,
    group: true,
    media: true,
    voice: true,
    typing: true,
    readReceipt: false,
    proactive: true,
    addContact: false,
    moments: false,
  },
  dingtalk: {
    dm: true,
    group: true,
    media: true,
    voice: false,
    typing: false,
    readReceipt: true,
    proactive: true,
    addContact: false,
    moments: false,
  },
  whatsapp: {
    dm: true,
    group: false,
    media: true,
    voice: true,
    typing: true,
    readReceipt: true,
    proactive: false,
    addContact: false,
    moments: false,
  },
  line: {
    dm: true,
    group: false,
    media: true,
    voice: false,
    typing: false,
    readReceipt: false,
    proactive: false,
    addContact: false,
    moments: false,
  },
  pwa: {
    dm: true,
    group: false,
    media: true,
    voice: true,
    typing: true,
    readReceipt: true,
    proactive: true,
    addContact: false,
    moments: true,
  },
};

/** 平台展示元数据（控制台卡片用） */
export const HABITAT_CATALOG: {
  platform: string;
  name: string;
  kind: 'official_bot' | 'personal_api' | 'self_hosted' | 'unofficial';
  exposure: number;
  risk: number;
  note: string;
}[] = [
  {
    platform: 'local',
    name: '本地 Web / PWA',
    kind: 'self_hosted',
    exposure: 0.05,
    risk: 0,
    note: '完全可控，无平台标识；需要自己打开',
  },
  {
    platform: 'telegram',
    name: 'Telegram',
    kind: 'official_bot',
    exposure: 0.9,
    risk: 0.05,
    note: '带 bot 标识，无已读回执',
  },
  {
    platform: 'wechat-ilink',
    name: '微信 iLink（ClawBot）',
    kind: 'personal_api',
    exposure: 0.85,
    risk: 0.15,
    note: '仅 iOS、仅私聊、不能主动推送；未验证前 unverified',
  },
  {
    platform: 'qq',
    name: 'QQ 官方 Bot',
    kind: 'official_bot',
    exposure: 0.85,
    risk: 0.05,
    note: '带 bot 标识',
  },
  {
    platform: 'dingtalk',
    name: '钉钉',
    kind: 'official_bot',
    exposure: 0.8,
    risk: 0.05,
    note: '企业机器人标识',
  },
  {
    platform: 'whatsapp',
    name: 'WhatsApp Business',
    kind: 'official_bot',
    exposure: 0.55,
    risk: 0.1,
    note: '商家标识、模板消息受限',
  },
  {
    platform: 'line',
    name: 'LINE 官方号',
    kind: 'official_bot',
    exposure: 0.7,
    risk: 0.1,
    note: '主动推送计费受限',
  },
  {
    platform: 'pwa',
    name: '自建 PWA',
    kind: 'self_hosted',
    exposure: 0.05,
    risk: 0,
    note: '无平台标识，但需要用户主动打开',
  },
];

export const WARMUP_DAYS = 14;
export const WARMUP_RATE = 0.2;
export const NORMAL_MESSAGES_PER_MINUTE = 10;
export const DUPLICATE_WINDOW_MS = 3600 * 1000;
export const DUPLICATE_LIMIT = 3;
