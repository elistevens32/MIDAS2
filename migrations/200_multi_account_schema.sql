-- Phase 1: Multi-Account Schema
-- Migration 200
--
-- Creates the accounts table and seeds the MIGRATION_PLACEHOLDER row.
-- All existing trading data will be assigned to the placeholder until
-- Phase 1.8 reassigns them to the paper account.

-- UP

-- ============================================================================
-- ACCOUNTS TABLE
-- ============================================================================
-- Central registry of all IBKR accounts (paper and live).
-- The account ID is the IBKR account identifier (e.g., DU1234567 for paper).

CREATE TABLE accounts (
  id TEXT PRIMARY KEY,                  -- IBKR account ID: DU1234567 or U7654321
  type TEXT NOT NULL,                   -- paper | live | unassigned
  gateway_host TEXT,                    -- Gateway host for this account
  gateway_port INTEGER,                 -- 4002 paper, 4001 live
  client_id INTEGER,                    -- API client ID, unique per connection
  enabled INTEGER NOT NULL DEFAULT 0,   -- Whether this account is active
  display_name TEXT NOT NULL,           -- Human-readable name for UI
  accent_colour TEXT NOT NULL,          -- UI differentiation colour (hex)
  created_at INTEGER NOT NULL,          -- Unix timestamp in milliseconds
  CHECK (type IN ('paper', 'live', 'unassigned')),
  CHECK (enabled IN (0, 1))
);

-- Unique partial index on client_id to prevent collisions.
-- Only enforced when client_id is set (not NULL).
-- This is the collision guard, enforced by the database rather than
-- by a startup check that could be bypassed.
CREATE UNIQUE INDEX idx_accounts_client_id
  ON accounts(client_id)
  WHERE client_id IS NOT NULL;

-- Index for enabled accounts lookup
CREATE INDEX idx_accounts_enabled
  ON accounts(type, enabled)
  WHERE enabled = 1;

-- ============================================================================
-- MIGRATION PLACEHOLDER ACCOUNT
-- ============================================================================
-- All pre-existing trading rows will reference this placeholder account.
-- Phase 1.8 will reassign them to the real paper account and delete this row.

INSERT INTO accounts (
  id,
  type,
  enabled,
  display_name,
  accent_colour,
  created_at
) VALUES (
  'MIGRATION_PLACEHOLDER',
  'unassigned',
  0,                                    -- DISABLED - no adapter can be instantiated
  'Pre-migration data',
  '#888888',                            -- Grey - indicates unassigned
  strftime('%s', 'now') * 1000
);

-- ============================================================================
-- STRATEGY_INSTANCES EXTENSIONS
-- ============================================================================
-- Add columns for multi-account support and promotion workflow.
-- Using ALTER TABLE since these columns have defaults and allow NULL initially.

-- Account assignment (will be backfilled in 201_table_rebuilds.sql)
ALTER TABLE strategy_instances ADD COLUMN account_id TEXT DEFAULT 'MIGRATION_PLACEHOLDER';

-- Version for config tracking
ALTER TABLE strategy_instances ADD COLUMN version TEXT DEFAULT '1.0.0';

-- Promotion workflow columns
ALTER TABLE strategy_instances ADD COLUMN promotable INTEGER NOT NULL DEFAULT 0;
ALTER TABLE strategy_instances ADD COLUMN promoted_at INTEGER;
ALTER TABLE strategy_instances ADD COLUMN ramp_sessions_remaining INTEGER;

-- Circuit and warmup state (may already exist in instance_health, but needed here for seeding)
ALTER TABLE strategy_instances ADD COLUMN circuit_state TEXT DEFAULT 'closed';
ALTER TABLE strategy_instances ADD COLUMN warmup_ready INTEGER NOT NULL DEFAULT 0;

-- Note: Foreign key constraint on account_id will be added in 201_table_rebuilds.sql
-- when strategy_instances is rebuilt with NOT NULL and proper FK.


-- DOWN

-- Remove strategy_instances extensions
-- Note: SQLite doesn't support DROP COLUMN, so we'd need a full rebuild
-- For simplicity, the down migration just drops the accounts table
-- A full down migration would require the Phase 1 rebuild in reverse

DROP INDEX IF EXISTS idx_accounts_enabled;
DROP INDEX IF EXISTS idx_accounts_client_id;
DROP TABLE IF EXISTS accounts;

-- Note: strategy_instances columns cannot be dropped in SQLite without rebuild
-- This is acceptable as the down migration is primarily for development
