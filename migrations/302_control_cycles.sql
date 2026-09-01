-- Migration 302: Control Cycles Table
--
-- Tracks every cycle of the control strategy test harness.
-- Each cycle asserts its own correctness and records pass/fail.
--
-- Critical fields:
-- - failure_stage: which of 20 pipeline stages a cycle died at (makes funnel work)
-- - checks_passed/checks_failed: JSON arrays of check names
-- - evaluations_count/signals_count/orders_count: for detecting no-op delta bugs
--
-- Outcomes:
-- - completed: normal close
-- - stopped_out: tripwire fired (valid, not a failure)
-- - entry_failed: entry order rejected
-- - timeout: state hung for > 120s
-- - session_end: force-closed before market close
-- - interrupted: MIDAS restarted mid-cycle
-- - failed: one or more checks failed
-- - in_progress: cycle currently running

-- UP

CREATE TABLE IF NOT EXISTS control_cycles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cycle_number INTEGER NOT NULL,
  instance_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  direction TEXT NOT NULL,              -- long | short | flip
  seed TEXT NOT NULL,
  intended_hold_ms INTEGER NOT NULL,
  actual_hold_ms INTEGER,
  opened_at INTEGER,
  closed_at INTEGER,
  intended_qty INTEGER,
  filled_qty INTEGER,
  entry_order_id TEXT,
  exit_order_id TEXT,
  entry_decision_price_cents INTEGER,
  entry_fill_price_cents INTEGER,
  exit_decision_price_cents INTEGER,
  exit_fill_price_cents INTEGER,
  snapshot_age_ms INTEGER,              -- staleness of the quote used for stop/target
  tripwires_armed INTEGER,
  tripwires_disarmed INTEGER,
  recon_open_result TEXT,
  recon_flat_result TEXT,
  expected_pnl_cents INTEGER,
  recorded_pnl_cents INTEGER,
  commission_cents INTEGER,
  evaluations_count INTEGER,            -- should be ~9; more signals than 1 is a bug
  signals_count INTEGER,
  orders_count INTEGER,                 -- MUST be 1 for entry
  checks_passed TEXT,                   -- JSON array
  checks_failed TEXT,                   -- JSON array with {check, actual, expected}
  outcome TEXT NOT NULL DEFAULT 'in_progress',
  failure_stage TEXT,                   -- which pipeline stage, if failed
  entry_filled INTEGER DEFAULT 0,       -- 1 once position first becomes non-zero
  stuck_in_phase TEXT,                  -- which phase hung, if timeout
  flip_leg INTEGER,                     -- 1 or 2, null if not a flip
  pending_qty_at_check INTEGER,         -- pendingQuantity when checked
  created_at INTEGER NOT NULL,

  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id)
);

-- Fast lookup by cycle number (most recent first)
CREATE INDEX IF NOT EXISTS idx_cycles_number ON control_cycles(cycle_number DESC);

-- Fast lookup of failed cycles for debugging
CREATE INDEX IF NOT EXISTS idx_cycles_failed ON control_cycles(cycle_number DESC)
  WHERE outcome = 'failed';

-- Fast lookup of timeouts (critical failures)
CREATE INDEX IF NOT EXISTS idx_cycles_timeout ON control_cycles(cycle_number DESC)
  WHERE outcome = 'timeout';

-- Lookup by instance for per-instance metrics
CREATE INDEX IF NOT EXISTS idx_cycles_instance ON control_cycles(instance_id, cycle_number DESC);

-- Lookup by outcome for aggregate statistics
CREATE INDEX IF NOT EXISTS idx_cycles_outcome ON control_cycles(outcome);

-- DOWN

DROP INDEX IF EXISTS idx_cycles_outcome;
DROP INDEX IF EXISTS idx_cycles_instance;
DROP INDEX IF EXISTS idx_cycles_timeout;
DROP INDEX IF EXISTS idx_cycles_failed;
DROP INDEX IF EXISTS idx_cycles_number;
DROP TABLE IF EXISTS control_cycles;
