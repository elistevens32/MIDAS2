-- Migration 304: Register Test Harness as Normal Strategy Instance
--
-- Phase 2.5.1: The Control Strategy must be a NORMAL instance that session-runner.js
-- picks up and evaluates on bar close like any other strategy.
--
-- NO SPECIAL-CASING. If you find yourself adding `if (instance.id === 'test-harness-...')`,
-- stop - that is the defect returning in a new form.
--
-- The test-harness strategy module (src/strategies/test-harness.js) already exports:
-- - evaluate(context) -> { targetPosition, nextState }
-- - Pure synchronous function verified at load time
-- This is exactly what strategy-loader.js expects.

-- UP

-- First ensure the paper account exists (FK requirement)
INSERT OR IGNORE INTO accounts (
  id,
  type,
  enabled,
  display_name,
  accent_colour,
  created_at
) VALUES (
  'paper',
  'paper',
  1,
  'Paper Trading',
  '#2196F3',
  strftime('%s', 'now') * 1000
);

-- Insert the test-harness instance for paper trading
-- Using 'test-harness' as the strategy_name so strategy-loader.js finds
-- src/strategies/test-harness.js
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
  'test-harness-SPY-paper',                -- Instance ID
  'test-harness',                          -- Strategy name (maps to src/strategies/test-harness.js)
  '1.0.0',                                 -- Version
  'dayTrade',                              -- Category
  'paper',                                 -- Paper account ONLY
  '["SPY"]',                               -- JSON array: single symbol
  '["5s"]',                                -- 5-second bars
  json_object(                             -- Default config (matches test-harness.js defaults)
    'cooldownMs', 15000,
    'flipEveryN', 5,
    'stateTimeoutMs', 300000,
    'noNewCyclesBeforeCloseMin', 15,
    'forceCloseBeforeCloseMin', 5,
    'stopOffsetPercent', 0.02,
    'targetOffsetPercent', 0.04,
    'quantity', 10                         -- 10 shares per Operator Decision
  ),
  NULL,                                    -- No config_version_id
  0,                                       -- DISABLED by default - must be explicitly enabled
  0,                                       -- Not promotable (paper only, permanently)
  NULL,                                    -- Never promoted
  NULL,                                    -- No ramp sessions
  'closed',                                -- Circuit breaker closed
  1,                                       -- Warmup ready (no warmup needed)
  strftime('%s', 'now') * 1000             -- Current timestamp in milliseconds
);


-- DOWN

DELETE FROM strategy_instances WHERE id = 'test-harness-SPY-paper';
-- Note: We don't delete the 'paper' account since other instances may use it
