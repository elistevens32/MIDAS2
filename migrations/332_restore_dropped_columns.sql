-- Migration 332: Restore columns dropped by migration 201, add broker order mapping
--
-- PROBLEM: Migration 201 rebuilt the trading tables to add account_id, but the
-- rebuilt `orders` and `decision_log` tables left out columns that migrations
-- 002/130/140 had added and that the code still reads and writes
-- (decision_price_cents, last_fill_at, chase_count, evaluation_id, stages, ...).
-- On a freshly migrated database every write to those columns failed.
--
-- CHANGE (additive only, no data rewritten):
-- 1. Re-add the dropped columns (nullable, same types/defaults as before 201).
-- 2. Add the broker order mapping MIDAS needs to match IBKR events:
--      broker_order_id  - IBKR's numeric orderId (events are keyed on it)
--      order_ref        - the orderRef string sent to IBKR (= client_order_id)
--      oca_group, is_protective, is_exit, bracket role
-- 3. Indexes for the broker-id lookup and the working-order scan.
--
-- IDEMPOTENT: databases built another way may already have some of these
-- columns. The marker below makes the runner skip an ADD COLUMN whose column
-- already exists (see src/core/migrations.js).
-- @idempotent-add-column

-- UP

ALTER TABLE orders ADD COLUMN why_held TEXT;
ALTER TABLE orders ADD COLUMN chase_count INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN chase_initiated_at INTEGER;
ALTER TABLE orders ADD COLUMN chase_target_price_cents INTEGER;
ALTER TABLE orders ADD COLUMN pending_replace_at INTEGER;
ALTER TABLE orders ADD COLUMN pending_replace_id TEXT;
ALTER TABLE orders ADD COLUMN decision_price_cents INTEGER;
ALTER TABLE orders ADD COLUMN last_fill_at INTEGER;
ALTER TABLE orders ADD COLUMN pending_cancel_at INTEGER;
ALTER TABLE orders ADD COLUMN broker_order_id INTEGER;
ALTER TABLE orders ADD COLUMN order_ref TEXT;
ALTER TABLE orders ADD COLUMN oca_group TEXT;
ALTER TABLE orders ADD COLUMN bracket_role TEXT;
ALTER TABLE orders ADD COLUMN is_protective INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN is_exit INTEGER DEFAULT 0;
ALTER TABLE orders ADD COLUMN reject_reason TEXT;
ALTER TABLE orders ADD COLUMN created_at INTEGER;

ALTER TABLE decision_log ADD COLUMN evaluation_id TEXT;
ALTER TABLE decision_log ADD COLUMN symbol TEXT;
ALTER TABLE decision_log ADD COLUMN bar_timestamp INTEGER;
ALTER TABLE decision_log ADD COLUMN stages TEXT;
ALTER TABLE decision_log ADD COLUMN error TEXT;
ALTER TABLE decision_log ADD COLUMN duration_ms INTEGER;
ALTER TABLE decision_log ADD COLUMN no_signal_reason TEXT;
ALTER TABLE decision_log ADD COLUMN risk_gate_result TEXT;
ALTER TABLE decision_log ADD COLUMN risk_gate_values TEXT;
ALTER TABLE decision_log ADD COLUMN sizing_result TEXT;
ALTER TABLE decision_log ADD COLUMN order_ids TEXT;
ALTER TABLE decision_log ADD COLUMN chain_id TEXT;
ALTER TABLE decision_log ADD COLUMN input_summary TEXT;
ALTER TABLE decision_log ADD COLUMN rolled_up_at INTEGER;

CREATE INDEX IF NOT EXISTS idx_orders_broker_id ON orders(account_id, broker_order_id);
CREATE INDEX IF NOT EXISTS idx_orders_working ON orders(account_id, instance_id, con_id)
  WHERE status IN ('pending', 'submitted', 'presubmitted', 'chasing', 'unknown');
CREATE INDEX IF NOT EXISTS idx_decision_chain ON decision_log(chain_id);
CREATE INDEX IF NOT EXISTS idx_decision_outcome ON decision_log(outcome, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_decision_evaluation ON decision_log(evaluation_id);

-- DOWN

-- Columns are left in place on rollback (SQLite cannot drop columns used by
-- indexes without a rebuild, and they are all nullable). Only the indexes go.
DROP INDEX IF EXISTS idx_orders_broker_id;
DROP INDEX IF EXISTS idx_orders_working;
DROP INDEX IF EXISTS idx_decision_evaluation;
