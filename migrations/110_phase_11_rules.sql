-- Phase 11: Rules Engine
-- Migration 110

-- UP

-- Rule evaluations - tracks every evaluation (vetoed or permitted)
CREATE TABLE IF NOT EXISTS rule_evaluations (
  id INTEGER PRIMARY KEY,
  signal_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL,
  normalized_target REAL NOT NULL,
  timestamp INTEGER NOT NULL,
  vetoed INTEGER NOT NULL,  -- 0 or 1
  rules_evaluated INTEGER NOT NULL,
  exit_guard_applied INTEGER NOT NULL DEFAULT 0,  -- 0 or 1
  evaluation_ms REAL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rule_evaluations_instance_time
  ON rule_evaluations(instance_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_rule_evaluations_symbol_time
  ON rule_evaluations(symbol, timestamp);
CREATE INDEX IF NOT EXISTS idx_rule_evaluations_vetoed
  ON rule_evaluations(vetoed, timestamp);

-- Rule blocks - detailed record of each vetoed signal
-- CRITICAL: Records BOTH vetoers AND in-scope rules that passed
CREATE TABLE IF NOT EXISTS rule_blocks (
  id INTEGER PRIMARY KEY,
  eval_id INTEGER NOT NULL,
  signal_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL,
  normalized_target REAL NOT NULL,
  timestamp INTEGER NOT NULL,
  bar_open_time INTEGER,
  price_at_block INTEGER,  -- Price in cents
  vetoing_rules_json TEXT NOT NULL,   -- JSON array of vetoing rules
  passing_rules_json TEXT NOT NULL,   -- JSON array of passing rules (CRITICAL)
  skipped_rules_json TEXT,            -- JSON array of skipped rules (circuit breaker)
  created_at INTEGER NOT NULL,
  FOREIGN KEY (eval_id) REFERENCES rule_evaluations(id)
);

CREATE INDEX IF NOT EXISTS idx_rule_blocks_instance_time
  ON rule_blocks(instance_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_rule_blocks_symbol_time
  ON rule_blocks(symbol, timestamp);

-- Rule block details - individual rule results for indexing
CREATE TABLE IF NOT EXISTS rule_block_details (
  id INTEGER PRIMARY KEY,
  block_id INTEGER NOT NULL,
  rule_id TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  content_hash TEXT,
  result TEXT NOT NULL,  -- 'veto' or 'pass'
  reason TEXT,
  detail_json TEXT,
  FOREIGN KEY (block_id) REFERENCES rule_blocks(id)
);

CREATE INDEX IF NOT EXISTS idx_rule_block_details_rule_id
  ON rule_block_details(rule_id);
CREATE INDEX IF NOT EXISTS idx_rule_block_details_block_id
  ON rule_block_details(block_id);

-- Rule health - circuit breaker state and metrics
CREATE TABLE IF NOT EXISTS rule_health (
  rule_id TEXT PRIMARY KEY,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  total_failures INTEGER NOT NULL DEFAULT 0,
  total_successes INTEGER NOT NULL DEFAULT 0,
  circuit_state TEXT NOT NULL DEFAULT 'closed',  -- 'closed', 'open', 'half_open'
  last_failure_time INTEGER,
  recorded_at INTEGER NOT NULL
);

-- Rule configuration snapshots - for audit trail
CREATE TABLE IF NOT EXISTS rule_config_snapshots (
  id INTEGER PRIMARY KEY,
  rule_id TEXT NOT NULL,
  version TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  config_json TEXT NOT NULL,
  applies_to_json TEXT NOT NULL,
  parameters_json TEXT,
  enabled INTEGER NOT NULL,
  snapshot_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rule_config_snapshots_rule_id
  ON rule_config_snapshots(rule_id, snapshot_at);

-- DOWN

DROP INDEX IF EXISTS idx_rule_config_snapshots_rule_id;
DROP TABLE IF EXISTS rule_config_snapshots;
DROP TABLE IF EXISTS rule_health;
DROP INDEX IF EXISTS idx_rule_block_details_block_id;
DROP INDEX IF EXISTS idx_rule_block_details_rule_id;
DROP TABLE IF EXISTS rule_block_details;
DROP INDEX IF EXISTS idx_rule_blocks_symbol_time;
DROP INDEX IF EXISTS idx_rule_blocks_instance_time;
DROP TABLE IF EXISTS rule_blocks;
DROP INDEX IF EXISTS idx_rule_evaluations_vetoed;
DROP INDEX IF EXISTS idx_rule_evaluations_symbol_time;
DROP INDEX IF EXISTS idx_rule_evaluations_instance_time;
DROP TABLE IF EXISTS rule_evaluations;
