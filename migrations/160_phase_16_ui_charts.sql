-- Phase 16: UI Charts and Controls
-- Migration 160

-- Fills table for chart markers
-- Note: This may already exist from earlier phases, so using IF NOT EXISTS
CREATE TABLE IF NOT EXISTS fills (
  id INTEGER PRIMARY KEY,
  order_id INTEGER,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER,
  direction TEXT NOT NULL,  -- 'long' or 'short'
  quantity INTEGER NOT NULL,
  fill_price_cents INTEGER NOT NULL,
  slippage_cents INTEGER,
  timestamp INTEGER NOT NULL,
  signal_reason TEXT,
  is_entry INTEGER NOT NULL DEFAULT 1,  -- 1 for entry, 0 for exit
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fills_symbol_time
  ON fills(symbol, timestamp);
CREATE INDEX IF NOT EXISTS idx_fills_instance_time
  ON fills(instance_id, timestamp);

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
DROP INDEX IF EXISTS idx_fills_instance_time;
DROP INDEX IF EXISTS idx_fills_symbol_time;
-- Note: fills table may be from earlier phase, don't drop
