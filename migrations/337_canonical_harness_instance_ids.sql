-- Migration 337: one name for the test-harness instances (Hookup Plan V2, H0.7)
--
-- Migration 304 creates 'test-harness-SPY-paper' (account 'paper'). The real
-- database had 304 applied by hand as harness-SPY, harness-QQQ, harness-IWM
-- and harness-TLT on DUR448597, and its orders / control_cycles history uses
-- those ids. Canonical names are therefore harness-<SYMBOL>.
--
-- On a database built from migrations: harness-SPY is created from the 304
-- row (same settings, enabled flag kept, account DUR448597 from migration
-- 335), rows that reference the old id are moved to it, and the old row is
-- deleted. harness-QQQ/IWM/TLT are added, disabled, if missing.
-- On the real database nothing changes: the old id does not exist and the
-- harness-* rows already do (INSERT OR IGNORE; enabled flags untouched).
-- UPDATE OR IGNORE: where harness-SPY already has its own row in a table keyed
-- by instance_id (the real DB's strategy_state), the old row is left alone.

-- UP
INSERT OR IGNORE INTO strategy_instances (
  id, strategy_name, version, category, account_id, symbols, timeframes, params,
  config_version_id, enabled, promotable, promoted_at, ramp_sessions_remaining,
  circuit_state, warmup_ready, created_at)
SELECT 'harness-SPY', strategy_name, version, category,
       CASE WHEN EXISTS (SELECT 1 FROM accounts WHERE id = 'DUR448597') THEN 'DUR448597' ELSE account_id END,
       '["SPY"]', timeframes, params, config_version_id, enabled, promotable, promoted_at,
       ramp_sessions_remaining, circuit_state, warmup_ready, created_at
FROM strategy_instances WHERE id = 'test-harness-SPY-paper';

UPDATE OR IGNORE strategy_state SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE instance_health SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE pipeline_metrics SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE rule_evaluations SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE attribution_rollup SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE instance_states SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE signals SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE fills SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE positions SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE exposure_reservations SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE tripwires SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE rule_blocks SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE promotion_events SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE control_cycles SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE decision_log SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');
UPDATE OR IGNORE orders SET instance_id = 'harness-SPY' WHERE instance_id = 'test-harness-SPY-paper' AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');

DELETE FROM strategy_instances
WHERE id = 'test-harness-SPY-paper'
  AND EXISTS (SELECT 1 FROM strategy_instances WHERE id = 'harness-SPY');

INSERT OR IGNORE INTO strategy_instances (
  id, strategy_name, version, category, account_id, symbols, timeframes, params,
  config_version_id, enabled, promotable, promoted_at, ramp_sessions_remaining,
  circuit_state, warmup_ready, created_at)
SELECT 'harness-' || s.symbol, h.strategy_name, h.version, h.category, h.account_id,
       '["' || s.symbol || '"]', h.timeframes, h.params, h.config_version_id,
       0, 0, NULL, NULL, 'closed', h.warmup_ready, h.created_at
FROM strategy_instances h
JOIN (SELECT 'QQQ' AS symbol UNION ALL SELECT 'IWM' UNION ALL SELECT 'TLT') s
WHERE h.id = 'harness-SPY';

-- DOWN
-- Only undoes the rename on a database built from migrations (where
-- test-harness-SPY-paper existed); the real database keeps its harness-* rows.
-- Not reversible in general: left as a no-op.
SELECT 1;
