import type { Database } from 'better-sqlite3';

/** 幂等迁移：CREATE IF NOT EXISTS + PRAGMA user_version。 */
export const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: 'initial-21-tables',
    sql: `
CREATE TABLE IF NOT EXISTS personas (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, card_json TEXT NOT NULL, region_json TEXT NOT NULL,
  lexicon_json TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS life_state (
  persona_id TEXT NOT NULL, ts INTEGER NOT NULL, location TEXT NOT NULL, activity TEXT NOT NULL,
  energy REAL NOT NULL, health TEXT NOT NULL, cycle_day INTEGER NOT NULL, mood_valence REAL NOT NULL,
  mood_arousal REAL NOT NULL, sleep_debt REAL NOT NULL, mood_json TEXT,
  PRIMARY KEY (persona_id, ts)
);
CREATE TABLE IF NOT EXISTS schedules (
  persona_id TEXT NOT NULL, date TEXT NOT NULL, blocks_json TEXT NOT NULL, PRIMARY KEY (persona_id, date)
);
CREATE TABLE IF NOT EXISTS phone_checks (
  persona_id TEXT NOT NULL, date TEXT NOT NULL, times_json TEXT NOT NULL, PRIMARY KEY (persona_id, date)
);
CREATE TABLE IF NOT EXISTS relations (
  persona_id TEXT NOT NULL, user_id TEXT NOT NULL, stage INTEGER NOT NULL DEFAULT 0, xp REAL NOT NULL DEFAULT 0,
  trust REAL NOT NULL DEFAULT 0.2, security REAL NOT NULL DEFAULT 0.5, irritation REAL NOT NULL DEFAULT 0,
  gates_json TEXT NOT NULL DEFAULT '[]', unresolved_json TEXT NOT NULL DEFAULT '[]', last_seen_at INTEGER,
  pet_name TEXT, cooldown_until INTEGER, PRIMARY KEY (persona_id, user_id)
);
CREATE TABLE IF NOT EXISTS persona_masks (
  persona_id TEXT NOT NULL, mask_type TEXT NOT NULL, params_json TEXT NOT NULL,
  PRIMARY KEY (persona_id, mask_type)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, role TEXT NOT NULL, bubbles_json TEXT NOT NULL,
  sent_at INTEGER, delivered_at INTEGER, read_at INTEGER, meta_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY, message_id TEXT NOT NULL, due_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', bubbles_json TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS session_stream (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, ts INTEGER NOT NULL, role TEXT NOT NULL,
  gist TEXT NOT NULL, topics_json TEXT NOT NULL DEFAULT '[]', emotion TEXT NOT NULL DEFAULT 'neutral'
);
CREATE TABLE IF NOT EXISTS topic_shards (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, title TEXT NOT NULL, aliases_json TEXT NOT NULL DEFAULT '[]',
  start_at INTEGER NOT NULL, end_at INTEGER NOT NULL, summary TEXT NOT NULL, facts_json TEXT NOT NULL DEFAULT '[]',
  open_loops_json TEXT NOT NULL DEFAULT '[]', emotion_json TEXT NOT NULL DEFAULT '{}',
  keywords_json TEXT NOT NULL DEFAULT '[]', message_ids_json TEXT NOT NULL DEFAULT '[]',
  importance REAL NOT NULL DEFAULT 0.5, state TEXT NOT NULL DEFAULT 'active'
);
CREATE TABLE IF NOT EXISTS memory_cards (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL,
  importance REAL NOT NULL DEFAULT 0.5, half_life_days REAL NOT NULL DEFAULT 30, last_used_at INTEGER
);
CREATE TABLE IF NOT EXISTS weekly_summaries (
  persona_id TEXT NOT NULL, week TEXT NOT NULL, summary TEXT NOT NULL, PRIMARY KEY (persona_id, week)
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, ts INTEGER NOT NULL, text TEXT NOT NULL, image_url TEXT
);
CREATE TABLE IF NOT EXISTS ooc_logs (
  id TEXT PRIMARY KEY, message_id TEXT NOT NULL, category TEXT NOT NULL, note TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS llm_calls (
  id TEXT PRIMARY KEY, ts INTEGER NOT NULL, layer TEXT NOT NULL, model TEXT NOT NULL,
  prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
  cost_cny REAL NOT NULL DEFAULT 0, latency_ms INTEGER NOT NULL DEFAULT 0, ok INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS style_profiles (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, stage TEXT NOT NULL, metrics_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS style_bank (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, stage TEXT NOT NULL, emotion TEXT NOT NULL,
  scene TEXT NOT NULL, text TEXT NOT NULL, length INTEGER NOT NULL, has_emoji INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS interest_graph (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, node TEXT NOT NULL, depth INTEGER NOT NULL,
  weight REAL NOT NULL, source TEXT NOT NULL, last_touched INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS opinions (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, topic TEXT NOT NULL, stance TEXT NOT NULL,
  confidence REAL NOT NULL, evidence_json TEXT NOT NULL DEFAULT '[]', updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS vocab_drift (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, word TEXT NOT NULL, freq INTEGER NOT NULL DEFAULT 1,
  first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, source TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS topic_seeds (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, date TEXT NOT NULL, source TEXT NOT NULL,
  text TEXT NOT NULL, weight REAL NOT NULL, used INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_messages_persona_sent ON messages(persona_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_messages_persona_read ON messages(persona_id, read_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_status_due ON deliveries(status, due_at);
CREATE INDEX IF NOT EXISTS idx_deliveries_message ON deliveries(message_id);
CREATE INDEX IF NOT EXISTS idx_session_stream_persona_ts ON session_stream(persona_id, ts);
CREATE INDEX IF NOT EXISTS idx_topic_shards_persona_state ON topic_shards(persona_id, state);
CREATE INDEX IF NOT EXISTS idx_style_bank_persona_stage_emotion ON style_bank(persona_id, stage, emotion);
CREATE INDEX IF NOT EXISTS idx_interest_graph_persona_depth ON interest_graph(persona_id, depth);
CREATE INDEX IF NOT EXISTS idx_llm_calls_ts ON llm_calls(ts);
CREATE INDEX IF NOT EXISTS idx_memory_cards_persona_kind ON memory_cards(persona_id, kind);
CREATE INDEX IF NOT EXISTS idx_topic_seeds_persona_date ON topic_seeds(persona_id, date);
CREATE INDEX IF NOT EXISTS idx_posts_persona_ts ON posts(persona_id, ts);
CREATE INDEX IF NOT EXISTS idx_life_state_persona_ts ON life_state(persona_id, ts);

CREATE VIRTUAL TABLE IF NOT EXISTS topic_shards_fts USING fts5(shard_id UNINDEXED, tokens);
`,
  },
  {
    version: 2,
    name: 'v3.5-console',
    sql: `
CREATE TABLE IF NOT EXISTS identity_configs (
  persona_id TEXT PRIMARY KEY, config_json TEXT NOT NULL, default_config_json TEXT NOT NULL,
  deviations_json TEXT NOT NULL DEFAULT '[]', sources_json TEXT NOT NULL DEFAULT '{}',
  feed_json TEXT NOT NULL DEFAULT '{}', version INTEGER NOT NULL DEFAULT 1, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS config_versions (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, version INTEGER NOT NULL, config_json TEXT NOT NULL,
  summary TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS prompt_versions (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, title TEXT NOT NULL, type TEXT NOT NULL,
  deadline INTEGER, progress REAL NOT NULL DEFAULT 0, strategy TEXT NOT NULL,
  naturalness_cap REAL NOT NULL DEFAULT 0.6, status TEXT NOT NULL DEFAULT 'active',
  priority INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS goal_moves (
  id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, persona_id TEXT NOT NULL, ts INTEGER NOT NULL,
  message_text TEXT NOT NULL, intent TEXT NOT NULL, progress_delta REAL NOT NULL DEFAULT 0,
  naturalness REAL NOT NULL DEFAULT 0, risk REAL NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS demands (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, text TEXT NOT NULL, frequency TEXT NOT NULL,
  last_raised_at INTEGER, compliance_json TEXT NOT NULL DEFAULT '[]', resentment REAL NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1, occasion TEXT NOT NULL DEFAULT '', reaction_strength REAL NOT NULL DEFAULT 0.5,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS demand_events (
  id TEXT PRIMARY KEY, demand_id TEXT NOT NULL, persona_id TEXT NOT NULL, ts INTEGER NOT NULL,
  event TEXT NOT NULL, note TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS sensitive_words (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, category TEXT NOT NULL, word TEXT NOT NULL,
  created_at INTEGER NOT NULL, UNIQUE(persona_id, category, word)
);
CREATE TABLE IF NOT EXISTS platform_bindings (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, platform TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'official',
  capabilities_json TEXT NOT NULL, exposure REAL NOT NULL DEFAULT 0, risk REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unverified', config_json TEXT NOT NULL DEFAULT '{}',
  acknowledgements_json TEXT NOT NULL DEFAULT '{}', warmup_start INTEGER, last_error TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_events (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, platform TEXT NOT NULL, ts INTEGER NOT NULL,
  event TEXT NOT NULL, detail TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

ALTER TABLE topic_shards ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE memory_cards ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
ALTER TABLE llm_calls ADD COLUMN persona_id TEXT;
ALTER TABLE messages ADD COLUMN platform TEXT NOT NULL DEFAULT 'local';

CREATE INDEX IF NOT EXISTS idx_config_versions_persona ON config_versions(persona_id, version);
CREATE INDEX IF NOT EXISTS idx_prompt_versions_persona ON prompt_versions(persona_id, kind, created_at);
CREATE INDEX IF NOT EXISTS idx_goal_moves_goal_ts ON goal_moves(goal_id, ts);
CREATE INDEX IF NOT EXISTS idx_demands_persona ON demands(persona_id, active);
CREATE INDEX IF NOT EXISTS idx_sensitive_persona_category ON sensitive_words(persona_id, category);
CREATE INDEX IF NOT EXISTS idx_platform_bindings_persona ON platform_bindings(persona_id, platform);
CREATE INDEX IF NOT EXISTS idx_platform_events_persona_ts ON platform_events(persona_id, platform, ts);
CREATE INDEX IF NOT EXISTS idx_llm_calls_persona_ts ON llm_calls(persona_id, ts);
`,
  },
  {
    version: 3,
    name: 'v4-almost-real',
    sql: `
CREATE TABLE IF NOT EXISTS auth_users (
  id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS identity_secrets (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, topic TEXT NOT NULL, keywords_json TEXT NOT NULL DEFAULT '[]',
  content TEXT NOT NULL, min_stage INTEGER NOT NULL DEFAULT 0, min_trust REAL NOT NULL DEFAULT 0,
  trigger_event TEXT NOT NULL DEFAULT '', reveal_style TEXT NOT NULL DEFAULT '直说',
  revealed_at INTEGER, version_note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL,
  UNIQUE(persona_id, topic)
);
CREATE TABLE IF NOT EXISTS incubation_jobs (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, mode TEXT NOT NULL, duration_ms INTEGER NOT NULL,
  started_at INTEGER NOT NULL, ends_at INTEGER NOT NULL, paused_at INTEGER, completed_at INTEGER,
  status TEXT NOT NULL DEFAULT 'running', stage INTEGER NOT NULL DEFAULT 0, progress REAL NOT NULL DEFAULT 0,
  logs_json TEXT NOT NULL DEFAULT '[]', plan_json TEXT NOT NULL DEFAULT '{}',
  degraded INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_knowledge (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL, sensitivity TEXT NOT NULL DEFAULT 'normal', source TEXT NOT NULL DEFAULT '',
  permission TEXT NOT NULL DEFAULT 'files', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS self_models (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, week TEXT NOT NULL, summary TEXT NOT NULL,
  detail_json TEXT NOT NULL DEFAULT '{}', source_model TEXT NOT NULL DEFAULT 'rule', created_at INTEGER NOT NULL,
  UNIQUE(persona_id, week)
);
CREATE TABLE IF NOT EXISTS mood_causes (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, date TEXT NOT NULL, cause TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '', valence_delta REAL NOT NULL DEFAULT 0, created_at INTEGER NOT NULL,
  UNIQUE(persona_id, date)
);
CREATE TABLE IF NOT EXISTS mind_interventions (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, kind TEXT NOT NULL, detail_json TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_auth_sessions_expires ON auth_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_secrets_persona ON identity_secrets(persona_id, min_stage);
CREATE INDEX IF NOT EXISTS idx_incubation_persona ON incubation_jobs(persona_id, status);
CREATE INDEX IF NOT EXISTS idx_user_knowledge_persona ON user_knowledge(persona_id, sensitivity);
CREATE INDEX IF NOT EXISTS idx_self_models_persona ON self_models(persona_id, week);
CREATE INDEX IF NOT EXISTS idx_mood_causes_persona_date ON mood_causes(persona_id, date);
CREATE INDEX IF NOT EXISTS idx_mind_interventions_persona ON mind_interventions(persona_id, created_at);
`,
  },
  {
    version: 4,
    name: 'v4-mind-turns',
    sql: `
CREATE TABLE IF NOT EXISTS mind_turns (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, message_id TEXT NOT NULL, inner TEXT NOT NULL DEFAULT '',
  decision_json TEXT NOT NULL DEFAULT '{}', prompt_tokens INTEGER, latency_ms INTEGER, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mind_turns_persona ON mind_turns(persona_id, created_at);
`,
  },
  {
    version: 5,
    name: 'v4.2-repair-r1-r5',
    sql: `
CREATE TABLE IF NOT EXISTS curve_decisions (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, ts INTEGER NOT NULL, stage INTEGER NOT NULL,
  replied INTEGER NOT NULL, read_no_reply INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_curve_decisions_persona_ts ON curve_decisions(persona_id, ts);
CREATE TABLE IF NOT EXISTS persona_secrets (
  persona_id TEXT NOT NULL, slot TEXT NOT NULL, api_key TEXT NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY(persona_id, slot)
);
CREATE TABLE IF NOT EXISTS uploads (
  id TEXT PRIMARY KEY, filename TEXT NOT NULL DEFAULT '', path TEXT NOT NULL, size INTEGER NOT NULL DEFAULT 0,
  persona_id TEXT, created_at INTEGER NOT NULL
);
ALTER TABLE incubation_jobs ADD COLUMN processed_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE incubation_jobs ADD COLUMN total_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE incubation_jobs ADD COLUMN checkpoint_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE incubation_jobs ADD COLUMN source_json TEXT NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS idx_uploads_persona ON uploads(persona_id);
`,
  },
  {
    version: 6,
    name: 'v5.1-dynamics-social-flaws',
    sql: `
CREATE TABLE IF NOT EXISTS bonds (
  persona_id TEXT NOT NULL, contact_id TEXT NOT NULL DEFAULT 'owner',
  intimacy REAL NOT NULL DEFAULT 0.3, trust REAL NOT NULL DEFAULT 0.5, security REAL NOT NULL DEFAULT 0.5,
  admiration REAL NOT NULL DEFAULT 0.3, resentment REAL NOT NULL DEFAULT 0, dependence REAL NOT NULL DEFAULT 0.2,
  curiosity REAL NOT NULL DEFAULT 0.5, tension REAL NOT NULL DEFAULT 0.1, commitment REAL NOT NULL DEFAULT 0.1,
  updated_at INTEGER NOT NULL, PRIMARY KEY (persona_id, contact_id)
);
CREATE TABLE IF NOT EXISTS appraisals (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, message_id TEXT, contact_id TEXT NOT NULL DEFAULT 'owner',
  desirability REAL NOT NULL, fairness REAL NOT NULL, agency TEXT NOT NULL,
  certainty REAL NOT NULL, urgency REAL NOT NULL, relevance REAL NOT NULL,
  event TEXT NOT NULL DEFAULT 'neutral', created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_appraisals_persona_created ON appraisals(persona_id, created_at);
CREATE TABLE IF NOT EXISTS inner_monologue (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, contact_id TEXT NOT NULL DEFAULT 'owner', ts INTEGER NOT NULL,
  thought TEXT NOT NULL, appraisal_json TEXT NOT NULL DEFAULT '{}', emotion_json TEXT NOT NULL DEFAULT '{}',
  goal_json TEXT NOT NULL DEFAULT '{}', action TEXT NOT NULL DEFAULT 'none', reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_inner_persona_ts ON inner_monologue(persona_id, ts);
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT NOT NULL, persona_id TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'human', relation TEXT NOT NULL DEFAULT 'friend',
  name TEXT NOT NULL DEFAULT '', trust REAL NOT NULL DEFAULT 0.4, last_seen_at INTEGER, notes TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL, PRIMARY KEY (persona_id, id)
);
CREATE INDEX IF NOT EXISTS idx_contacts_persona ON contacts(persona_id);
CREATE TABLE IF NOT EXISTS contact_masks (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, contact_id TEXT NOT NULL,
  warmth REAL NOT NULL DEFAULT 0.4, disclosure REAL NOT NULL DEFAULT 0.2,
  agreeableness REAL NOT NULL DEFAULT 0.4, formality REAL NOT NULL DEFAULT 0.4, updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_contact_masks_unique ON contact_masks(persona_id, contact_id);
CREATE TABLE IF NOT EXISTS claims (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, contact_id TEXT NOT NULL DEFAULT 'owner',
  claim TEXT NOT NULL, truth TEXT NOT NULL, motive TEXT NOT NULL DEFAULT 'self_protect', risk REAL NOT NULL DEFAULT 0.4,
  status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, exposed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_claims_persona_status ON claims(persona_id, status);
CREATE TABLE IF NOT EXISTS red_lines (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, type TEXT NOT NULL, severity INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS wounds (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, source TEXT NOT NULL, severity INTEGER NOT NULL DEFAULT 1,
  repaired_at INTEGER, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wounds_persona ON wounds(persona_id, repaired_at);
CREATE TABLE IF NOT EXISTS relationship_crisis (
  persona_id TEXT PRIMARY KEY, phase TEXT NOT NULL DEFAULT 'none', started_at INTEGER,
  resolved_at INTEGER, reason TEXT NOT NULL DEFAULT '', updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS base_style (
  id TEXT PRIMARY KEY, version TEXT NOT NULL UNIQUE, metrics_json TEXT NOT NULL DEFAULT '{}',
  fewshots_path TEXT NOT NULL DEFAULT '', lexicon_json TEXT NOT NULL DEFAULT '[]',
  rhythm_json TEXT NOT NULL DEFAULT '{}', license TEXT NOT NULL DEFAULT 'BASE_STYLE_LICENSE',
  fewshots_json TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS contact_messages (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, contact_id TEXT NOT NULL, role TEXT NOT NULL,
  text TEXT NOT NULL, ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_contact_messages ON contact_messages(persona_id, contact_id, ts);
CREATE TABLE IF NOT EXISTS post_comments (
  id TEXT PRIMARY KEY, persona_id TEXT NOT NULL, post_id TEXT NOT NULL, contact_id TEXT NOT NULL,
  text TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS post_likes (
  post_id TEXT NOT NULL, persona_id TEXT NOT NULL, contact_id TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (post_id, contact_id)
);
CREATE INDEX IF NOT EXISTS idx_post_comments_post ON post_comments(post_id);
ALTER TABLE goals ADD COLUMN contact_id TEXT;
ALTER TABLE goals ADD COLUMN intensity REAL NOT NULL DEFAULT 0.5;
ALTER TABLE goals ADD COLUMN source TEXT NOT NULL DEFAULT 'console';
ALTER TABLE goals ADD COLUMN reason TEXT NOT NULL DEFAULT '';
ALTER TABLE opinions ADD COLUMN source TEXT NOT NULL DEFAULT 'fact';
CREATE INDEX IF NOT EXISTS idx_bonds_persona ON bonds(persona_id);
CREATE INDEX IF NOT EXISTS idx_goals_persona_status ON goals(persona_id, status);
CREATE INDEX IF NOT EXISTS idx_goals_source ON goals(persona_id, source);
INSERT OR IGNORE INTO contacts (id, persona_id, kind, relation, name, trust, notes, created_at)
  SELECT 'owner', id, 'owner', 'owner', name, 1, '', created_at FROM personas;
INSERT OR IGNORE INTO bonds (persona_id, contact_id, intimacy, trust, security, admiration, resentment, dependence, curiosity, tension, commitment, updated_at)
  SELECT r.persona_id, 'owner',
    CASE r.stage WHEN 0 THEN 0.15 WHEN 1 THEN 0.3 WHEN 2 THEN 0.45 WHEN 3 THEN 0.6 WHEN 4 THEN 0.75 ELSE 0.85 END,
    r.trust, r.security, MIN(1, 0.2 + r.stage * 0.12), r.irritation, MIN(1, 0.1 + r.stage * 0.12), 0.5,
    MIN(1, r.stage * 0.08), MIN(1, r.stage * 0.15), COALESCE(r.last_seen_at, 0)
  FROM relations r WHERE 1;
`,
  },
  {
    version: 7,
    name: 'v5.1-backstage-search',
    sql: `
CREATE TABLE IF NOT EXISTS search_cache (
  id TEXT PRIMARY KEY, query TEXT NOT NULL, provider TEXT NOT NULL, results_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_search_cache_query ON search_cache(query, provider, expires_at);
`,
  },
];

export function migrate(db: Database): { from: number; to: number; applied: number } {
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('foreign_keys = ON');
  const from = Number(db.pragma('user_version', { simple: true }) ?? 0);
  let applied = 0;
  for (const migration of MIGRATIONS) {
    if (migration.version <= from) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(migration.sql);
      db.pragma(`user_version = ${migration.version}`);
      db.exec('COMMIT');
      applied += 1;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
  const to = Number(db.pragma('user_version', { simple: true }) ?? 0);
  return { from, to, applied };
}
