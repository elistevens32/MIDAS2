-- Migration 203: Phase 9 Promotion Workflow Tables
--
-- Creates tables for tracking promotion/demotion events and global kills.
-- These tables support the promotion workflow functionality.

-- UP

-- Promotion events table - logs all promotion, demotion, auto-demotion events
CREATE TABLE IF NOT EXISTS promotion_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor TEXT,
  reason TEXT,
  criteria_state TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  CHECK (event_type IN ('promoted', 'demoted', 'auto_demoted', 'promotion_refused'))
);

CREATE INDEX IF NOT EXISTS idx_promotion_events_instance ON promotion_events(instance_id);
CREATE INDEX IF NOT EXISTS idx_promotion_events_account ON promotion_events(account_id);
CREATE INDEX IF NOT EXISTS idx_promotion_events_type ON promotion_events(event_type);
CREATE INDEX IF NOT EXISTS idx_promotion_events_created ON promotion_events(created_at);

-- Global kill events table - logs all global kill actions
CREATE TABLE IF NOT EXISTS global_kill_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  killed_by TEXT,
  reason TEXT,
  instance_count INTEGER NOT NULL,
  success_count INTEGER NOT NULL,
  failure_count INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_global_kill_events_created ON global_kill_events(created_at);
