/** 公共类型：状态、决策、表达、记忆、蒸馏。所有时间戳均为 epoch 毫秒（Asia/Shanghai 仅用于展示/日程）。 */

export type Stage = 0 | 1 | 2 | 3 | 4 | 5;

export const MASK_VALUES = [
  '冷淡',
  '客气',
  '阴阳',
  '反话',
  '过度具体',
  '第三方投射',
  '直接',
  '撒娇',
  '沉默',
] as const;
export type Mask = (typeof MASK_VALUES)[number];

export type TargetLength = 'short' | 'mid' | 'long';
export type ShardState = 'active' | 'closed' | 'cold' | 'fuzzy';
export type DayBlockType =
  'sleep' | 'wake' | 'commute' | 'work' | 'meal' | 'break' | 'offwork' | 'phone' | 'event' | 'home';

export interface PersonaCard {
  id: string;
  name: string;
  age: number;
  city: string;
  district: string;
  job: string;
  relation: string;
  summary: string;
  values: string[];
  personality: string[];
  schedule: {
    wake: string;
    sleep: string;
    workStart: string;
    workEnd: string;
    workdays: number[];
  };
  friends: { alias: string; relation: string; note: string }[];
  interests: { deep: string[]; shallow: string[] };
  opinions: { topic: string; stance: string }[];
  catchphrases: string[];
  taboos: string[];
  stories: string[];
  languageHabits: string[];
  region: string;
  flaws?: Flaws;
}

export interface RegionPlace {
  name: string;
  aliases: string[];
  localCues: string[];
  otherCityCues: string[];
  facts: string[];
  personal: string[];
}

export interface RegionPack {
  region: string;
  city: string;
  places: RegionPlace[];
  lexicon: { word: string; meaning: string }[];
  speech: string;
}

export interface Mood {
  valence: number;
  arousal: number;
  irritation: number;
  security: number;
  sarcasmStage: number;
  cooldownUntil: number | null;
  /** 下一次讽刺阶段推进的候选时刻（2–4 小时后） */
  sarcasmNextAt?: number | null;
  /** 最近一次嫉妒触发时刻 */
  lastTriggerAt?: number | null;
}

export interface Relation {
  stage: Stage;
  xp: number;
  trust: number;
  security: number;
  irritation: number;
  gates: string[];
  unresolved: string[];
  lastSeenAt: number | null;
  petName: string | null;
  cooldownUntil: number | null;
}

export interface LifeSnapshot {
  ts: number;
  location: string;
  activity: string;
  energy: number;
  health: 'good' | 'tired' | 'cold' | 'period' | 'sick';
  cycleDay: number;
  sleepDebt: number;
  mood: Mood;
}

export interface ScheduleBlock {
  start: string; // HH:mm
  end: string;
  type: DayBlockType;
  label: string;
  location: string;
  event?: string;
}

export type PerceptionEmotion = 'neutral' | 'positive' | 'negative' | 'sad' | 'angry' | 'tired' | 'flirty';

export interface RegionMention {
  place: string;
  resolution: 'local' | 'other' | 'ambiguous';
  hint?: string;
}

export interface Perception {
  text: string;
  entities: string[];
  topics: string[];
  sentiment: number;
  emotion: PerceptionEmotion;
  question: boolean;
  userSharing: boolean;
  mentionsOtherWoman: boolean;
  mentionComparison: boolean;
  lateNight: boolean;
  correction: boolean;
  repair: { level: number; specific: boolean; generic: boolean };
  deepInterestHits: string[];
  shallowInterestHits: string[];
  regionMentions: RegionMention[];
  vocabCandidates: string[];
  isProactiveReply?: boolean;
}

export type AntiDesignKind = 'boring' | 'missed_joke' | 'misremember' | 'topic_switch';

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

export interface Decision {
  saw: boolean;
  willReply: boolean;
  delaySeconds: number;
  moodDelta: { valence: number; arousal: number };
  sarcasmStage: number;
  intent: string;
  mask: Mask;
  bubbleCount: number;
  targetLength: TargetLength;
  forbidden: string[];
  mustNotAnswer: boolean;
  callback: string | null;
  interestHint: string | null;
  antiDesign?: AntiDesignKind | null;
  propensity?: number;
  goalServed?: string | null;
  reason?: string;
}

export interface Expression {
  inner: string;
  bubbles: string[];
}

export type ReviewSeverity = 'hard' | 'soft';
export type ReviewCode =
  | 'self_ai'
  | 'emotion_naming'
  | 'assistant_tone'
  | 'lecture_tone'
  | 'length'
  | 'punctuation'
  | 'decoration'
  | 'service_tail'
  | 'softening'
  | 'over_intimacy'
  | 'list_format'
  | 'markdown'
  | 'soft_long'
  | 'soft_particle_stack'
  | 'soft_comfort'
  | 'persona_drift'
  | 'pleasing'
  | 'ai_vibe'
  | 'sensitive_hard'
  | 'soft_avoid'
  | 'sentient_claim'
  | 'brand_mention'
  | 'safety_refusal';

export interface ReviewIssue {
  code: ReviewCode;
  severity: ReviewSeverity;
  detail: string;
}

export interface ReviewResult {
  ok: boolean;
  issues: ReviewIssue[];
  hardFail: boolean;
}

export interface Interest {
  node: string;
  depth: 0 | 1 | 2 | 3;
  weight: number;
  source: string;
  lastTouched: number;
}

export interface Opinion {
  topic: string;
  stance: string;
  confidence: number;
  evidence: string[];
  updatedAt: number;
}

export interface StyleProfileMetrics {
  totalMessages: number;
  avgLength: number;
  lengthP50: number;
  lengthP90: number;
  singleCharRatio: number;
  shortRatio: number;
  longRatio: number;
  periodRate: number;
  questionRate: number;
  ellipsisRate: number;
  exclamationRate: number;
  particles: Record<string, number>;
  emojiRate: number;
  kaomojiRate: number;
  emojiPer100: number;
  burstDistribution: { one: number; two: number; three: number; more: number };
  replyLatencyMedianSec: number | null;
  replyLatencyP90Sec: number | null;
  initiationRatio: number;
  addressTerms: { stage: string; term: string; from: number }[];
  topicDistribution: Record<string, number>;
  typos: { pattern: string; count: number }[];
}

export interface StyleBankEntry {
  stage: string;
  emotion: string;
  scene: string;
  text: string;
  length: number;
  hasEmoji: boolean;
}

export interface DistillQualityReport {
  mode: string;
  inputMessages: number;
  targetMessages: number;
  keptMessages: number;
  sessions: number;
  styleBankSize: number;
  sftSize: number | null;
  distributionErrors: Record<string, { real: number; generated: number; error: number }>;
  repetitionRate: number | null;
  realNameLeaks: number;
  privacyLeaks: number;
  peakMemoryMb: number;
  qualityVerdict: 'pass' | 'fail' | 'unverified';
  notes: string[];
  stageCounts?: Record<string, number>;
  evalSamples?: number;
  generatedSamples?: number;
}

export interface DistillResult {
  profile: StyleProfileMetrics;
  styleBank: StyleBankEntry[];
  personaYaml: string;
  sftPath: string | null;
  report: DistillQualityReport;
}

export interface PersonaSeedSummary {
  id: string;
  name: string;
  age: number;
  city: string;
  district: string;
  job: string;
  stage: Stage;
}

export interface DecisionMeta {
  decision: Decision;
  review: { attempts: number; issues: ReviewIssue[]; finalIssues: ReviewIssue[] };
  promptTokens?: number;
  completionTokens?: number;
  latencyMs?: number;
  generatedBy: 'llm' | 'mock' | 'fallback';
}
