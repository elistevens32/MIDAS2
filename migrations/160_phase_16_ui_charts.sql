-- Phase 16: UI Charts and Controls
-- Migration 160

-- UP

-- Note: fills table is now defined in initial schema with all needed columns

-- Control action log - tracks all control actions with who and when
CREATE TABLE IF NOT EXISTS control_actions (
  id INTEGER PRIMARY KEY,
  action TEXT NOT NULL,
  source TEXT NOT NULL,  -- 'ui', 'telegram', 'api', 'system'
  user TEXT NOT NULL,
  detail_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_control_actions_time
  ON control_actions(created_at);
CREATE INDEX IF NOT EXISTS idx_control_actions_action
  ON control_actions(action);

-- Instance states for enable/disable without restart
CREATE TABLE IF NOT EXISTS instance_states (
  instance_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 1,
  changed_by TEXT,
  changed_at INTEGER
);

-- DOWN

DROP TABLE IF EXISTS instance_states;
DROP INDEX IF EXISTS idx_control_actions_action;
DROP INDEX IF EXISTS idx_control_actions_time;
DROP TABLE IF EXISTS control_actions;
-- Note: fills table and indexes are managed by initial schema
