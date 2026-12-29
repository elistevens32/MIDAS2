-- Migration 380: two SPY day trading strategies (paper), 2026-12-29
--
-- value-edge-fade and thin-air-breakout, on the paper account harness-SPY
-- uses. Both start disabled: switch them on with Start on the Strategies page.
--
-- 30 shares of SPY is about $22,000, inside the $25,000 virtual capital per
-- strategy. lookbackBars covers three earlier sessions with extended hours.

-- UP
INSERT OR IGNORE INTO strategy_instances (
  id, strategy_name, version, category, account_id, symbols, timeframes, params,
  config_version_id, enabled, promotable, promoted_at, ramp_sessions_remaining,
  circuit_state, warmup_ready, created_at)
SELECT s.name, s.name, '1.0.0', 'dayTrade', h.account_id, '["SPY"]', '["1m"]',
       json_object('maxShares', 30, 'maxPositionPercent', 0.3, 'noAdds', json('true'), 'lookbackBars', 4500),
       NULL, 0, 0, NULL, NULL, 'closed', 1, strftime('%s', 'now') * 1000
FROM strategy_instances h
JOIN (SELECT 'value-edge-fade' AS name UNION ALL SELECT 'thin-air-breakout') s
WHERE h.id = 'harness-SPY';

-- DOWN
DELETE FROM strategy_state WHERE instance_id IN ('value-edge-fade', 'thin-air-breakout');
DELETE FROM strategy_instances WHERE id IN ('value-edge-fade', 'thin-air-breakout');
