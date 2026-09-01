-- Migration 300: Phase 12 Control Center - Audit Trail
--
-- Creates the control_actions table for tracking all control center actions.
-- This is an audit trail with permanent retention.
-- Note: Drops and recreates table from migration 160 with expanded schema.

-- UP

-- Drop old schema from migration 160
DROP INDEX IF EXISTS idx_control_actions_time;
DROP INDEX IF EXISTS idx_control_actions_action;
DROP TABLE IF EXISTS control_actions;

-- Create new schema with full audit trail fields
CREATE TABLE control_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  previous_state TEXT,
  new_state TEXT,
  reason TEXT,
  result TEXT NOT NULL,
  account_id TEXT,
  metadata TEXT
);

CREATE INDEX IF NOT EXISTS idx_control_actions_time ON control_actions(timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_control_actions_actor ON control_actions(actor);
CREATE INDEX IF NOT EXISTS idx_control_actions_action ON control_actions(action);
CREATE INDEX IF NOT EXISTS idx_control_actions_account ON control_actions(account_id);
