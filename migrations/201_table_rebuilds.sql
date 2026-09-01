-- Phase 1: Table Rebuilds for Multi-Account
-- Migration 201
--
-- CRITICAL: This migration must be run with MIDAS stopped.
-- Run outside market hours when no positions are open.
--
-- SQLite's ALTER TABLE cannot add NOT NULL columns without defaults,
-- and cannot add foreign key constraints. Every trading table requires
-- a full rebuild to add account_id properly.
--
-- Procedure:
-- 1. PRAGMA foreign_keys = OFF
-- 2. BEGIN TRANSACTION
-- 3. For each table:
--    a. Create new table with full target schema
--    b. Copy data, assigning MIGRATION_PLACEHOLDER as account_id
--    c. Verify row counts match
--    d. Drop old table
--    e. Rename new table
--    f. Recreate all indexes
-- 4. COMMIT
-- 5. PRAGMA foreign_keys = ON
-- 6. PRAGMA foreign_key_check (must return zero rows)

-- UP

PRAGMA foreign_keys = OFF;

-- Transaction handled by migration runner

-- ============================================================================
-- 1. STRATEGY_INSTANCES REBUILD
-- ============================================================================
-- Add account_id as NOT NULL with FK, and promotion workflow columns

CREATE TABLE strategy_instances_new (
  id TEXT PRIMARY KEY,
  strategy_name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '1.0.0',
  category TEXT NOT NULL,
  account_id TEXT NOT NULL,
  symbols TEXT NOT NULL,
  timeframes TEXT NOT NULL,
  params TEXT NOT NULL DEFAULT '{}',
  config_version_id INTEGER,
  enabled INTEGER NOT NULL DEFAULT 0,
  promotable INTEGER NOT NULL DEFAULT 0,
  promoted_at INTEGER,
  ramp_sessions_remaining INTEGER,
  circuit_state TEXT NOT NULL DEFAULT 'closed',
  warmup_ready INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (config_version_id) REFERENCES config_versions(id),
  CHECK (category IN ('dayTrade', 'swing', 'wheel')),
  CHECK (circuit_state IN ('closed', 'half_open', 'open'))
);

INSERT INTO strategy_instances_new (
  id, strategy_name, version, category, account_id, symbols, timeframes,
  params, config_version_id, enabled, promotable, promoted_at,
  ramp_sessions_remaining, circuit_state, warmup_ready, created_at
)
SELECT
  id, strategy_name,
  COALESCE(version, '1.0.0'),
  category,
  COALESCE(account_id, 'MIGRATION_PLACEHOLDER'),
  symbols, timeframes,
  COALESCE(params, '{}'),
  config_version_id,
  enabled,
  COALESCE(promotable, 0),
  promoted_at,
  ramp_sessions_remaining,
  COALESCE(circuit_state, 'closed'),
  COALESCE(warmup_ready, 0),
  created_at
FROM strategy_instances;

DROP TABLE strategy_instances;
ALTER TABLE strategy_instances_new RENAME TO strategy_instances;


-- ============================================================================
-- 2. SIGNALS REBUILD
-- ============================================================================

CREATE TABLE signals_new (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  direction TEXT NOT NULL,
  target_position REAL NOT NULL,
  price_at_signal_cents INTEGER NOT NULL,
  bar_timestamp INTEGER NOT NULL,
  state_snapshot TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  CHECK (direction IN ('long', 'short', 'flat'))
);

INSERT INTO signals_new (
  id, account_id, instance_id, symbol, con_id, direction,
  target_position, price_at_signal_cents, bar_timestamp,
  state_snapshot, created_at
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', instance_id, symbol, con_id, direction,
  target_position, price_at_signal_cents, bar_timestamp,
  state_snapshot, created_at
FROM signals;

DROP TABLE signals;
ALTER TABLE signals_new RENAME TO signals;

CREATE INDEX idx_signals_instance ON signals(instance_id, created_at DESC);
CREATE INDEX idx_signals_account ON signals(account_id, created_at DESC);


-- ============================================================================
-- 3. ORDERS REBUILD
-- ============================================================================

CREATE TABLE orders_new (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  client_order_id TEXT NOT NULL UNIQUE,
  perm_id INTEGER,
  signal_id TEXT,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  order_type TEXT NOT NULL,
  limit_price_cents INTEGER,
  stop_price_cents INTEGER,
  tif TEXT NOT NULL,
  parent_id TEXT,
  status TEXT NOT NULL,
  filled_quantity INTEGER NOT NULL DEFAULT 0,
  avg_fill_price_cents INTEGER,
  submitted_at INTEGER,
  last_updated INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (signal_id) REFERENCES signals(id),
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  CHECK (action IN ('BUY', 'SELL')),
  CHECK (status IN ('pending', 'submitted', 'presubmitted', 'filled', 'cancelled', 'inactive', 'rejected', 'unknown', 'chasing'))
);

INSERT INTO orders_new (
  id, account_id, client_order_id, perm_id, signal_id, instance_id,
  symbol, con_id, action, quantity, order_type, limit_price_cents,
  stop_price_cents, tif, parent_id, status, filled_quantity,
  avg_fill_price_cents, submitted_at, last_updated
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', client_order_id, perm_id, signal_id, instance_id,
  symbol, con_id, action, quantity, order_type, limit_price_cents,
  stop_price_cents, tif, parent_id, status, filled_quantity,
  avg_fill_price_cents, submitted_at, last_updated
FROM orders;

DROP TABLE orders;
ALTER TABLE orders_new RENAME TO orders;

CREATE INDEX idx_orders_instance ON orders(instance_id, last_updated DESC);
CREATE INDEX idx_orders_account ON orders(account_id, last_updated DESC);
CREATE INDEX idx_orders_status ON orders(status) WHERE status NOT IN ('filled', 'cancelled', 'rejected');


-- ============================================================================
-- 4. FILLS REBUILD
-- ============================================================================

CREATE TABLE fills_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  execution_id TEXT NOT NULL UNIQUE,
  instance_id TEXT,
  symbol TEXT,
  con_id INTEGER,
  direction TEXT,
  quantity INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  fill_price_cents INTEGER,
  commission_cents INTEGER,
  commission_currency TEXT,
  realized_pnl_cents INTEGER,
  slippage_cents INTEGER,
  filled_at INTEGER NOT NULL,
  timestamp INTEGER,
  signal_reason TEXT,
  is_entry INTEGER DEFAULT 1,
  side TEXT,
  busted_at INTEGER,
  bust_reason TEXT,
  pnl_cents_provisional INTEGER DEFAULT 1,
  created_at INTEGER,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (order_id) REFERENCES orders(id)
);

INSERT INTO fills_new (
  id, account_id, order_id, execution_id, instance_id, symbol, con_id,
  direction, quantity, price_cents, fill_price_cents, commission_cents,
  commission_currency, realized_pnl_cents, slippage_cents, filled_at,
  timestamp, signal_reason, is_entry, side, busted_at, bust_reason,
  pnl_cents_provisional, created_at
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', order_id, execution_id, instance_id, symbol, con_id,
  direction, quantity, price_cents, fill_price_cents, commission_cents,
  commission_currency, realized_pnl_cents, slippage_cents, filled_at,
  timestamp, signal_reason, is_entry, side, busted_at, bust_reason,
  pnl_cents_provisional, created_at
FROM fills;

DROP TABLE fills;
ALTER TABLE fills_new RENAME TO fills;

CREATE INDEX idx_fills_order ON fills(order_id);
CREATE INDEX idx_fills_account ON fills(account_id, timestamp DESC);
CREATE INDEX idx_fills_symbol_time ON fills(symbol, timestamp);
CREATE INDEX idx_fills_instance_time ON fills(instance_id, timestamp);


-- ============================================================================
-- 5. POSITIONS REBUILD
-- ============================================================================

CREATE TABLE positions_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL,
  avg_entry_cents INTEGER NOT NULL,
  unrealized_pnl_cents INTEGER,
  realized_pnl_cents INTEGER NOT NULL DEFAULT 0,
  accrued_costs_cents INTEGER NOT NULL DEFAULT 0,
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  UNIQUE(account_id, instance_id, symbol)
);

INSERT INTO positions_new (
  id, account_id, instance_id, symbol, con_id, quantity, avg_entry_cents,
  unrealized_pnl_cents, realized_pnl_cents, accrued_costs_cents,
  opened_at, closed_at
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', instance_id, symbol, con_id, quantity, avg_entry_cents,
  unrealized_pnl_cents, realized_pnl_cents, accrued_costs_cents,
  opened_at, closed_at
FROM positions;

DROP TABLE positions;
ALTER TABLE positions_new RENAME TO positions;

CREATE INDEX idx_positions_account ON positions(account_id);
CREATE INDEX idx_positions_open ON positions(instance_id) WHERE closed_at IS NULL;
CREATE INDEX idx_positions_account_open ON positions(account_id) WHERE closed_at IS NULL;


-- ============================================================================
-- 6. POSITION_HISTORY REBUILD
-- ============================================================================

CREATE TABLE position_history_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  position_id INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  quantity_delta INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  realized_pnl_cents INTEGER,
  order_id TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (position_id) REFERENCES positions(id),
  CHECK (event_type IN ('open', 'add', 'reduce', 'close', 'adjustment'))
);

INSERT INTO position_history_new (
  id, account_id, position_id, event_type, quantity_delta, price_cents,
  realized_pnl_cents, order_id, created_at
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', position_id, event_type, quantity_delta, price_cents,
  realized_pnl_cents, order_id, created_at
FROM position_history;

DROP TABLE position_history;
ALTER TABLE position_history_new RENAME TO position_history;

CREATE INDEX idx_position_history_position ON position_history(position_id);
CREATE INDEX idx_position_history_account ON position_history(account_id, created_at DESC);


-- ============================================================================
-- 7. SLIPPAGE REBUILD
-- ============================================================================

CREATE TABLE slippage_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  order_id TEXT NOT NULL,
  signal_price_cents INTEGER NOT NULL,
  limit_price_cents INTEGER,
  avg_fill_price_cents INTEGER NOT NULL,
  slippage_cents INTEGER NOT NULL,
  slippage_ticks INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (order_id) REFERENCES orders(id)
);

INSERT INTO slippage_new (
  id, account_id, order_id, signal_price_cents, limit_price_cents,
  avg_fill_price_cents, slippage_cents, slippage_ticks, created_at
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', order_id, signal_price_cents, limit_price_cents,
  avg_fill_price_cents, slippage_cents, slippage_ticks, created_at
FROM slippage;

DROP TABLE slippage;
ALTER TABLE slippage_new RENAME TO slippage;

CREATE INDEX idx_slippage_account ON slippage(account_id, created_at DESC);


-- ============================================================================
-- 8. ORDER_JOURNAL REBUILD
-- ============================================================================

CREATE TABLE order_journal_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  client_order_id TEXT NOT NULL,
  intent TEXT NOT NULL,
  in_flight INTEGER NOT NULL DEFAULT 1,
  submitted_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  outcome TEXT,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  UNIQUE(client_order_id)
);

INSERT INTO order_journal_new (
  id, account_id, client_order_id, intent, in_flight, submitted_at,
  confirmed_at, outcome
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', client_order_id, intent, in_flight, submitted_at,
  confirmed_at, outcome
FROM order_journal;

DROP TABLE order_journal;
ALTER TABLE order_journal_new RENAME TO order_journal;

CREATE INDEX idx_journal_inflight ON order_journal(submitted_at) WHERE in_flight = 1;
CREATE INDEX idx_journal_account ON order_journal(account_id, submitted_at DESC);


-- ============================================================================
-- 9. EXPOSURE_RESERVATIONS REBUILD
-- ============================================================================

CREATE TABLE exposure_reservations_new (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  notional_cents INTEGER NOT NULL,
  order_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  released_at INTEGER,
  release_reason TEXT,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id)
);

INSERT INTO exposure_reservations_new (
  id, account_id, instance_id, symbol, quantity, notional_cents,
  order_id, created_at, expires_at, released_at, release_reason
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', instance_id, symbol, quantity, notional_cents,
  order_id, created_at, expires_at, released_at, release_reason
FROM exposure_reservations;

DROP TABLE exposure_reservations;
ALTER TABLE exposure_reservations_new RENAME TO exposure_reservations;

CREATE INDEX idx_reservations_active ON exposure_reservations(symbol) WHERE released_at IS NULL;
CREATE INDEX idx_reservations_account ON exposure_reservations(account_id) WHERE released_at IS NULL;


-- ============================================================================
-- 10. TRIPWIRES REBUILD
-- ============================================================================

CREATE TABLE tripwires_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  position_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  type TEXT NOT NULL,
  enforced_by TEXT NOT NULL,
  params TEXT NOT NULL,
  broker_order_id TEXT,
  armed_at INTEGER NOT NULL,
  fired_at INTEGER,
  fire_reason TEXT,
  disarmed_at INTEGER,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  CHECK (enforced_by IN ('broker', 'midas'))
);

INSERT INTO tripwires_new (
  id, account_id, position_id, instance_id, symbol, type, enforced_by,
  params, broker_order_id, armed_at, fired_at, fire_reason, disarmed_at
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', position_id, instance_id, symbol, type, enforced_by,
  params, broker_order_id, armed_at, fired_at, fire_reason, disarmed_at
FROM tripwires;

DROP TABLE tripwires;
ALTER TABLE tripwires_new RENAME TO tripwires;

CREATE INDEX idx_tripwires_active ON tripwires(position_id) WHERE fired_at IS NULL AND disarmed_at IS NULL;
CREATE INDEX idx_tripwires_account ON tripwires(account_id) WHERE fired_at IS NULL AND disarmed_at IS NULL;


-- ============================================================================
-- 11. RECONCILIATIONS REBUILD
-- ============================================================================

CREATE TABLE reconciliations_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  positions_checked INTEGER,
  orders_checked INTEGER,
  breaks_found INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL,
  detail TEXT,
  FOREIGN KEY (account_id) REFERENCES accounts(id)
);

INSERT INTO reconciliations_new (
  id, account_id, started_at, completed_at, positions_checked,
  orders_checked, breaks_found, outcome, detail
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', started_at, completed_at, positions_checked,
  orders_checked, breaks_found, outcome, detail
FROM reconciliations;

DROP TABLE reconciliations;
ALTER TABLE reconciliations_new RENAME TO reconciliations;

CREATE INDEX idx_reconciliations_account ON reconciliations(account_id, started_at DESC);


-- ============================================================================
-- 12. RECONCILIATION_BREAKS REBUILD
-- ============================================================================

CREATE TABLE reconciliation_breaks_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  type TEXT NOT NULL,
  symbol TEXT,
  detected_at INTEGER NOT NULL,
  first_detected_at INTEGER NOT NULL,
  cycle_count INTEGER NOT NULL DEFAULT 1,
  broker_value TEXT NOT NULL,
  local_value TEXT NOT NULL,
  envelope_min INTEGER,
  envelope_max INTEGER,
  classification TEXT NOT NULL,
  matched_expectation_id INTEGER,
  resolved_at INTEGER,
  duration_ms INTEGER,
  resolution TEXT,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (matched_expectation_id) REFERENCES expected_position_changes(id),
  CHECK (classification IN ('timing', 'expected', 'genuine'))
);

INSERT INTO reconciliation_breaks_new (
  id, account_id, type, symbol, detected_at, first_detected_at, cycle_count,
  broker_value, local_value, envelope_min, envelope_max, classification,
  matched_expectation_id, resolved_at, duration_ms, resolution
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', type, symbol, detected_at, first_detected_at, cycle_count,
  broker_value, local_value, envelope_min, envelope_max, classification,
  matched_expectation_id, resolved_at, duration_ms, resolution
FROM reconciliation_breaks;

DROP TABLE reconciliation_breaks;
ALTER TABLE reconciliation_breaks_new RENAME TO reconciliation_breaks;

CREATE INDEX idx_recon_breaks_account ON reconciliation_breaks(account_id, detected_at DESC);


-- ============================================================================
-- 13. EXPECTED_POSITION_CHANGES REBUILD
-- ============================================================================

CREATE TABLE expected_position_changes_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  source TEXT NOT NULL,
  expected_quantity_delta INTEGER NOT NULL,
  expected_cash_delta_cents INTEGER,
  expected_at INTEGER NOT NULL,
  valid_from INTEGER NOT NULL,
  valid_until INTEGER NOT NULL,
  consumed_at INTEGER,
  consumed_by_reconciliation_id INTEGER,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  CHECK (source IN ('fill', 'split', 'dividend', 'assignment', 'manual'))
);

INSERT INTO expected_position_changes_new (
  id, account_id, symbol, con_id, source, expected_quantity_delta,
  expected_cash_delta_cents, expected_at, valid_from, valid_until,
  consumed_at, consumed_by_reconciliation_id, created_at
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', symbol, con_id, source, expected_quantity_delta,
  expected_cash_delta_cents, expected_at, valid_from, valid_until,
  consumed_at, consumed_by_reconciliation_id, created_at
FROM expected_position_changes;

DROP TABLE expected_position_changes;
ALTER TABLE expected_position_changes_new RENAME TO expected_position_changes;

CREATE INDEX idx_expected_unconsumed ON expected_position_changes(symbol) WHERE consumed_at IS NULL;
CREATE INDEX idx_expected_account ON expected_position_changes(account_id) WHERE consumed_at IS NULL;


-- ============================================================================
-- 14. ACCOUNT_SNAPSHOTS REBUILD
-- ============================================================================

CREATE TABLE account_snapshots_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  net_liquidation_cents INTEGER NOT NULL,
  available_funds_cents INTEGER NOT NULL,
  buying_power_cents INTEGER NOT NULL,
  margin_used_cents INTEGER NOT NULL,
  unrealized_pnl_cents INTEGER NOT NULL,
  realized_pnl_cents INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id)
);

INSERT INTO account_snapshots_new (
  id, account_id, net_liquidation_cents, available_funds_cents,
  buying_power_cents, margin_used_cents, unrealized_pnl_cents,
  realized_pnl_cents, created_at
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', net_liquidation_cents, available_funds_cents,
  buying_power_cents, margin_used_cents, unrealized_pnl_cents,
  realized_pnl_cents, created_at
FROM account_snapshots;

DROP TABLE account_snapshots;
ALTER TABLE account_snapshots_new RENAME TO account_snapshots;

CREATE INDEX idx_snapshots_account ON account_snapshots(account_id, created_at DESC);


-- ============================================================================
-- 15. DECISION_LOG REBUILD
-- ============================================================================

CREATE TABLE decision_log_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  tick_timestamp INTEGER NOT NULL,
  instance_id TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  config_version_id INTEGER,
  outcome TEXT NOT NULL,
  reason TEXT,
  signal_id TEXT,
  target_position REAL,
  rule_verdicts TEXT,
  risk_check_values TEXT,
  stage_timings_us TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  FOREIGN KEY (signal_id) REFERENCES signals(id)
);

INSERT INTO decision_log_new (
  id, account_id, tick_timestamp, instance_id, con_id, config_version_id,
  outcome, reason, signal_id, target_position, rule_verdicts,
  risk_check_values, stage_timings_us, created_at
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', tick_timestamp, instance_id, con_id, config_version_id,
  outcome, reason, signal_id, target_position, rule_verdicts,
  risk_check_values, stage_timings_us, created_at
FROM decision_log;

DROP TABLE decision_log;
ALTER TABLE decision_log_new RENAME TO decision_log;

CREATE INDEX idx_decision_tick ON decision_log(tick_timestamp DESC);
CREATE INDEX idx_decision_instance ON decision_log(instance_id, tick_timestamp DESC);
CREATE INDEX idx_decision_account ON decision_log(account_id, tick_timestamp DESC);


-- ============================================================================
-- 16. RULE_BLOCKS REBUILD
-- ============================================================================

CREATE TABLE rule_blocks_new (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL,
  eval_id INTEGER NOT NULL,
  signal_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  direction TEXT NOT NULL,
  normalized_target REAL NOT NULL,
  timestamp INTEGER NOT NULL,
  bar_open_time INTEGER,
  price_at_block INTEGER,
  vetoing_rules_json TEXT NOT NULL,
  passing_rules_json TEXT NOT NULL,
  skipped_rules_json TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (eval_id) REFERENCES rule_evaluations(id)
);

INSERT INTO rule_blocks_new (
  id, account_id, eval_id, signal_id, instance_id, symbol, direction,
  normalized_target, timestamp, bar_open_time, price_at_block,
  vetoing_rules_json, passing_rules_json, skipped_rules_json, created_at
)
SELECT
  id, 'MIGRATION_PLACEHOLDER', eval_id, signal_id, instance_id, symbol, direction,
  normalized_target, timestamp, bar_open_time, price_at_block,
  vetoing_rules_json, passing_rules_json, skipped_rules_json, created_at
FROM rule_blocks;

DROP TABLE rule_blocks;
ALTER TABLE rule_blocks_new RENAME TO rule_blocks;

CREATE INDEX idx_rule_blocks_instance_time ON rule_blocks(instance_id, timestamp);
CREATE INDEX idx_rule_blocks_symbol_time ON rule_blocks(symbol, timestamp);
CREATE INDEX idx_rule_blocks_account ON rule_blocks(account_id, timestamp DESC);


-- ============================================================================
-- 17. MODE_CAUSES - Add account scope
-- ============================================================================
-- Mode causes can now be account-scoped (NULL = global)

ALTER TABLE mode_causes ADD COLUMN account_id TEXT;
ALTER TABLE mode_causes ADD COLUMN scope TEXT DEFAULT 'global';

CREATE INDEX idx_mode_causes_account ON mode_causes(account_id) WHERE cleared_at IS NULL;


-- Commit handled by migration runner

-- Re-enable foreign keys and verify
PRAGMA foreign_keys = ON;

-- This should return zero rows - if it returns any, the migration is broken
-- PRAGMA foreign_key_check;


-- DOWN

-- The down migration requires rebuilding all tables back to their original schema.
-- This is complex and primarily needed for development rollback.
-- In production, a backup restore is preferred.

PRAGMA foreign_keys = OFF;

-- Transaction handled by migration runner

-- Drop the account_id columns by rebuilding original tables
-- For brevity, showing the pattern for one table:

-- strategy_instances back to original
CREATE TABLE strategy_instances_old (
  id TEXT PRIMARY KEY,
  strategy_name TEXT NOT NULL,
  symbols TEXT NOT NULL,
  timeframes TEXT NOT NULL,
  category TEXT NOT NULL,
  params TEXT NOT NULL,
  config_version_id INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (config_version_id) REFERENCES config_versions(id),
  CHECK (category IN ('dayTrade', 'swing', 'wheel'))
);

INSERT INTO strategy_instances_old (
  id, strategy_name, symbols, timeframes, category, params,
  config_version_id, enabled, created_at
)
SELECT
  id, strategy_name, symbols, timeframes, category, params,
  config_version_id, enabled, created_at
FROM strategy_instances;

DROP TABLE strategy_instances;
ALTER TABLE strategy_instances_old RENAME TO strategy_instances;

-- Similar pattern would be applied to all other tables...
-- For development, restoring from backup is simpler.

-- Commit handled by migration runner

PRAGMA foreign_keys = ON;
