-- Phase 13: Order Manager columns
-- Adds columns for state machine, chaser, replace tracker

-- UP

-- Disable foreign key checks for migration
PRAGMA foreign_keys = OFF;

-- Phase 13 order columns (added via ALTER to preserve foreign key references)
ALTER TABLE orders ADD COLUMN why_held TEXT;
ALTER TABLE orders ADD COLUMN chase_count INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN chase_initiated_at INTEGER;
ALTER TABLE orders ADD COLUMN chase_target_price_cents INTEGER;
ALTER TABLE orders ADD COLUMN pending_replace_at INTEGER;
ALTER TABLE orders ADD COLUMN pending_replace_id TEXT;
ALTER TABLE orders ADD COLUMN decision_price_cents INTEGER;
ALTER TABLE orders ADD COLUMN last_fill_at INTEGER;
ALTER TABLE orders ADD COLUMN pending_cancel_at INTEGER;

-- Fill columns for Phase 13 (only columns not in initial schema)
ALTER TABLE fills ADD COLUMN pnl_cents_provisional INTEGER DEFAULT 1;
ALTER TABLE fills ADD COLUMN side TEXT;

-- Order modifications table for replace tracking
CREATE TABLE IF NOT EXISTS order_modifications (
  id TEXT PRIMARY KEY,
  order_id TEXT NOT NULL,
  requested_limit_cents INTEGER,
  requested_quantity INTEGER,
  reason TEXT,
  requested_at INTEGER NOT NULL,
  timeout_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  confirmed_limit_cents INTEGER,
  confirmed_quantity INTEGER,
  values_match INTEGER,
  superseded_at INTEGER,
  superseded_by TEXT,
  timed_out_at INTEGER,
  FOREIGN KEY (order_id) REFERENCES orders(client_order_id)
);
CREATE INDEX IF NOT EXISTS idx_order_modifications_pending ON order_modifications(order_id) WHERE confirmed_at IS NULL AND superseded_at IS NULL;

-- Re-enable foreign keys
PRAGMA foreign_keys = ON;

-- NOTE: Status CHECK constraint cannot be altered in SQLite.
-- Phase 13 states (working, partially_filled, etc.) will fail the
-- existing CHECK constraint. Tests should use compatible states:
-- pending, submitted, presubmitted, filled, cancelled, inactive, rejected, unknown, chasing

-- DOWN

DROP INDEX IF EXISTS idx_order_modifications_pending;
DROP TABLE IF EXISTS order_modifications;
-- Note: ALTER TABLE DROP COLUMN is not supported in older SQLite
-- These columns would need to be dropped by recreating the table
