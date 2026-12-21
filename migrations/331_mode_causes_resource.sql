-- Migration 331: Add resource column to mode_causes
--
-- Phase 0.5 of TRIAGE_PLAN: Registry Enforcement
--
-- PROBLEM: The existing schema uses cause_key UNIQUE, but code raises parameterized
-- keys like 'circuit_breaker:inst-042'. Under the new enforcement, cause_key must
-- be static and match a registry entry. The specific instance/account/symbol/order
-- goes in the new 'resource' column.
--
-- CHANGE:
-- 1. Add 'resource' column to carry the specific resource identifier
-- 2. Drop the old UNIQUE constraint on cause_key (it's implicit from table creation)
-- 3. Create new partial unique index on (cause_key, resource) WHERE cleared_at IS NULL
--
-- This preserves cardinality: two instances circuit-breaking simultaneously create
-- two rows, and clearing one does not clear the other.

-- UP

-- Add resource column
ALTER TABLE mode_causes ADD COLUMN resource TEXT;

-- SQLite doesn't support DROP CONSTRAINT, and the UNIQUE is implicit from
-- 'cause_key TEXT NOT NULL UNIQUE' in the original DDL. We need to rebuild
-- the table to remove that constraint.

-- Create new table without the UNIQUE constraint on cause_key
CREATE TABLE mode_causes_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cause_key TEXT NOT NULL,
  resource TEXT,
  mode TEXT NOT NULL,
  scope TEXT DEFAULT 'global',
  account_id TEXT,
  source_module TEXT NOT NULL,
  detail TEXT,
  clear_condition TEXT NOT NULL,
  raised_at INTEGER NOT NULL,
  cleared_at INTEGER,
  cleared_by TEXT,
  clear_reason TEXT,
  CHECK (mode IN ('reduce_only','wind_down'))
);

-- Copy existing data
INSERT INTO mode_causes_new (
  id, cause_key, resource, mode, scope, account_id, source_module,
  detail, clear_condition, raised_at, cleared_at, cleared_by, clear_reason
)
SELECT
  id, cause_key, NULL, mode, scope, account_id, source_module,
  detail, clear_condition, raised_at, cleared_at, cleared_by, clear_reason
FROM mode_causes;

-- Drop old table
DROP TABLE mode_causes;

-- Rename new table
ALTER TABLE mode_causes_new RENAME TO mode_causes;

-- Create partial unique index: only one active cause per (cause_key, resource) pair
CREATE UNIQUE INDEX idx_mode_causes_active
  ON mode_causes(cause_key, resource)
  WHERE cleared_at IS NULL;

-- Recreate the other indexes
CREATE INDEX idx_mode_causes_raised ON mode_causes(raised_at) WHERE cleared_at IS NULL;
CREATE INDEX idx_mode_causes_account ON mode_causes(account_id) WHERE cleared_at IS NULL;
