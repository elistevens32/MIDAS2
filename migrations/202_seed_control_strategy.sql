-- Phase 1.7: Seed Control Strategy Instance
-- Migration 202
--
-- Creates a disabled control-random strategy instance assigned to the
-- MIGRATION_PLACEHOLDER account. This serves as:
-- 1. A control experiment for comparing against real strategies
-- 2. Infrastructure validation for multi-account trading
-- 3. A test subject for promotion workflow (Phase 1 → paper → live)
--
-- The instance will be reassigned from MIGRATION_PLACEHOLDER to the paper
-- account in Phase 1.8 along with all other pre-migration data.

-- UP

-- Insert the control strategy instance
-- NOTE: Using a fixed UUID for reproducibility in tests
INSERT INTO strategy_instances (
  id,
  strategy_name,
  version,
  category,
  account_id,
  symbols,
  timeframes,
  params,
  config_version_id,
  enabled,
  promotable,
  promoted_at,
  ramp_sessions_remaining,
  circuit_state,
  warmup_ready,
  created_at
) VALUES (
  'control-random-001',                      -- Fixed ID for test reproducibility
  'control-random',                          -- Strategy name (matches config file)
  '1.0.0',                                   -- Initial version
  'dayTrade',                                -- Category (required field)
  'MIGRATION_PLACEHOLDER',                   -- Will be reassigned in Phase 1.8
  '["SPY","QQQ","IWM"]',                     -- JSON array of symbols
  '["5m"]',                                  -- JSON array of timeframes
  '{}',                                      -- Empty params (uses config defaults)
  NULL,                                      -- No config_version_id yet
  0,                                         -- DISABLED - must be explicitly enabled
  0,                                         -- Not promotable initially
  NULL,                                      -- Not promoted
  NULL,                                      -- No ramp sessions
  'closed',                                  -- Circuit breaker closed
  0,                                         -- Not warmup ready
  strftime('%s', 'now') * 1000               -- Current timestamp in milliseconds
);

-- Create index for looking up instances by strategy name
CREATE INDEX IF NOT EXISTS idx_strategy_instances_name
  ON strategy_instances(strategy_name);

-- Create index for looking up instances by account
CREATE INDEX IF NOT EXISTS idx_strategy_instances_account
  ON strategy_instances(account_id);

-- Create composite index for finding enabled instances per account
CREATE INDEX IF NOT EXISTS idx_strategy_instances_enabled
  ON strategy_instances(account_id, enabled)
  WHERE enabled = 1;


-- DOWN

-- Remove the control strategy instance
DELETE FROM strategy_instances WHERE id = 'control-random-001';

-- Drop indexes (only if they were created by this migration)
DROP INDEX IF EXISTS idx_strategy_instances_name;
DROP INDEX IF EXISTS idx_strategy_instances_account;
DROP INDEX IF EXISTS idx_strategy_instances_enabled;
