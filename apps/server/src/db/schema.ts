import { integer, primaryKey, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/** 第 13 节：21 张领域表。所有时间戳为 epoch 毫秒。 */

export const personas = sqliteTable('personas', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  cardJson: text('card_json').notNull(),
  regionJson: text('region_json').notNull(),
  lexiconJson: text('lexicon_json').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const lifeState = sqliteTable(
  'life_state',
  {
    personaId: text('persona_id').notNull(),
    ts: integer('ts').notNull(),
    location: text('location').notNull(),
    activity: text('activity').notNull(),
    energy: real('energy').notNull(),
    health: text('health').notNull(),
    cycleDay: integer('cycle_day').notNull(),
    moodValence: real('mood_valence').notNull(),
    moodArousal: real('mood_arousal').notNull(),
    sleepDebt: real('sleep_debt').notNull(),
    moodJson: text('mood_json'),
  },
  (t) => [primaryKey({ columns: [t.personaId, t.ts] })],
);

export const schedules = sqliteTable(
  'schedules',
  {
    personaId: text('persona_id').notNull(),
    date: text('date').notNull(),
    blocksJson: text('blocks_json').notNull(),
  },
  (t) => [primaryKey({ columns: [t.personaId, t.date] })],
);

export const phoneChecks = sqliteTable(
  'phone_checks',
  {
    personaId: text('persona_id').notNull(),
    date: text('date').notNull(),
    timesJson: text('times_json').notNull(),
  },
  (t) => [primaryKey({ columns: [t.personaId, t.date] })],
);

export const relations = sqliteTable(
  'relations',
  {
    personaId: text('persona_id').notNull(),
    userId: text('user_id').notNull(),
    stage: integer('stage').notNull().default(0),
    xp: real('xp').notNull().default(0),
    trust: real('trust').notNull().default(0.2),
    security: real('security').notNull().default(0.5),
    irritation: real('irritation').notNull().default(0),
    gatesJson: text('gates_json').notNull().default('[]'),
    unresolvedJson: text('unresolved_json').notNull().default('[]'),
    lastSeenAt: integer('last_seen_at'),
    petName: text('pet_name'),
    cooldownUntil: integer('cooldown_until'),
  },
  (t) => [primaryKey({ columns: [t.personaId, t.userId] })],
);

export const personaMasks = sqliteTable(
  'persona_masks',
  {
    personaId: text('persona_id').notNull(),
    maskType: text('mask_type').notNull(),
    paramsJson: text('params_json').notNull(),
  },
  (t) => [primaryKey({ columns: [t.personaId, t.maskType] })],
);

export const messages = sqliteTable('messages', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  role: text('role').notNull(),
  bubblesJson: text('bubbles_json').notNull(),
  sentAt: integer('sent_at'),
  deliveredAt: integer('delivered_at'),
  readAt: integer('read_at'),
  metaJson: text('meta_json').notNull().default('{}'),
});

export const deliveries = sqliteTable('deliveries', {
  id: text('id').primaryKey(),
  messageId: text('message_id').notNull(),
  dueAt: integer('due_at').notNull(),
  status: text('status').notNull().default('pending'),
  bubblesJson: text('bubbles_json').notNull(),
});

export const sessionStream = sqliteTable('session_stream', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  ts: integer('ts').notNull(),
  role: text('role').notNull(),
  gist: text('gist').notNull(),
  topicsJson: text('topics_json').notNull().default('[]'),
  emotion: text('emotion').notNull().default('neutral'),
});

export const topicShards = sqliteTable('topic_shards', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  title: text('title').notNull(),
  aliasesJson: text('aliases_json').notNull().default('[]'),
  startAt: integer('start_at').notNull(),
  endAt: integer('end_at').notNull(),
  summary: text('summary').notNull(),
  factsJson: text('facts_json').notNull().default('[]'),
  openLoopsJson: text('open_loops_json').notNull().default('[]'),
  emotionJson: text('emotion_json').notNull().default('{}'),
  keywordsJson: text('keywords_json').notNull().default('[]'),
  messageIdsJson: text('message_ids_json').notNull().default('[]'),
  importance: real('importance').notNull().default(0.5),
  state: text('state').notNull().default('active'),
});

export const memoryCards = sqliteTable('memory_cards', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  kind: text('kind').notNull(),
  content: text('content').notNull(),
  importance: real('importance').notNull().default(0.5),
  halfLifeDays: real('half_life_days').notNull().default(30),
  lastUsedAt: integer('last_used_at'),
});

export const weeklySummaries = sqliteTable(
  'weekly_summaries',
  {
    personaId: text('persona_id').notNull(),
    week: text('week').notNull(),
    summary: text('summary').notNull(),
  },
  (t) => [primaryKey({ columns: [t.personaId, t.week] })],
);

export const posts = sqliteTable('posts', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  ts: integer('ts').notNull(),
  text: text('text').notNull(),
  imageUrl: text('image_url'),
});

export const oocLogs = sqliteTable('ooc_logs', {
  id: text('id').primaryKey(),
  messageId: text('message_id').notNull(),
  category: text('category').notNull(),
  note: text('note').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const llmCalls = sqliteTable('llm_calls', {
  id: text('id').primaryKey(),
  ts: integer('ts').notNull(),
  layer: text('layer').notNull(),
  model: text('model').notNull(),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  costCny: real('cost_cny').notNull().default(0),
  latencyMs: integer('latency_ms').notNull().default(0),
  ok: integer('ok').notNull().default(1),
});

export const styleProfiles = sqliteTable('style_profiles', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  stage: text('stage').notNull(),
  metricsJson: text('metrics_json').notNull(),
  createdAt: integer('created_at').notNull(),
});

export const styleBank = sqliteTable('style_bank', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  stage: text('stage').notNull(),
  emotion: text('emotion').notNull(),
  scene: text('scene').notNull(),
  text: text('text').notNull(),
  length: integer('length').notNull(),
  hasEmoji: integer('has_emoji').notNull(),
});

export const interestGraph = sqliteTable('interest_graph', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  node: text('node').notNull(),
  depth: integer('depth').notNull(),
  weight: real('weight').notNull(),
  source: text('source').notNull(),
  lastTouched: integer('last_touched').notNull(),
});

export const opinions = sqliteTable('opinions', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  topic: text('topic').notNull(),
  stance: text('stance').notNull(),
  confidence: real('confidence').notNull(),
  evidenceJson: text('evidence_json').notNull().default('[]'),
  updatedAt: integer('updated_at').notNull(),
});

export const vocabDrift = sqliteTable('vocab_drift', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  word: text('word').notNull(),
  freq: integer('freq').notNull().default(1),
  firstSeen: integer('first_seen').notNull(),
  lastSeen: integer('last_seen').notNull(),
  source: text('source').notNull(),
});

export const topicSeeds = sqliteTable('topic_seeds', {
  id: text('id').primaryKey(),
  personaId: text('persona_id').notNull(),
  date: text('date').notNull(),
  source: text('source').notNull(),
  text: text('text').notNull(),
  weight: real('weight').notNull(),
  used: integer('used').notNull().default(0),
});
