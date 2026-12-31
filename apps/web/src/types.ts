export interface StateMessage {
  id: string;
  role: string;
  bubbles: string[];
  sentAt: number | null;
  deliveredAt: number | null;
  readAt: number | null;
  meta: {
    proactive?: boolean;
    noReply?: boolean;
    mask?: string;
    generatedBy?: string;
    reviewOk?: boolean;
    antiDesign?: string | null;
    readNoReply?: boolean;
  };
}

export interface StateSnapshot {
  serverNow: number;
  persona: {
    id: string;
    name: string;
    age: number;
    city: string;
    district: string;
    job: string;
    relation: string;
  };
  relation: {
    stage: number;
    stageName: string;
    xp: number;
    trust: number;
    security: number;
    irritation: number;
    gates: string[];
    unresolved: string[];
    petName: string | null;
    nextStageXp: number | null;
  };
  mood: {
    valence: number;
    arousal: number;
    irritation: number;
    security: number;
    sarcasmStage: number;
    cooldownUntil: number | null;
  };
  life: {
    ts: number;
    location: string;
    activity: string;
    energy: number;
    health: string;
    cycleDay: number;
    sleepDebt: number;
  };
  messages: StateMessage[];
  pendingDeliveries: number;
  provider: string;
  version: string;
  platform?: string;
  capabilities?: Record<string, boolean>;
  deviationCount?: number;
  onboardingCompleted?: boolean;
  model?: { provider: string; model: string; costCapReached: boolean; dailyCostCapCny: number };
}
