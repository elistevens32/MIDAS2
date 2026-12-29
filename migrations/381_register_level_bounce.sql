-- Migration 381: register the level-bounce strategy on the paper account
--
-- SPY shares, long and short. Disabled until it is started from the Strategies page.
-- riskDollars: dollars lost if the stop is hit; the target is twice that
-- ($500 to make $1,000).
-- maxPositionPercent, maxShares: a position stays under 95% of equity and 130
-- shares (about $95,000), inside the $100,000 per-strategy limit in
-- risk/limits.js. A trade that would need more is made smaller and risks less.
-- noAdds: once in, the size stays put.
-- lookbackBars: enough 1-minute bars for today and the previous session.
-- stop/targetOffsetPercent: used only if the strategy's own prices do not
-- reach the bracket held at IBKR.

-- UP
INSERT OR IGNORE INTO strategy_instances (
  id, strategy_name, version, category, account_id, symbols, timeframes, params,
  config_version_id, enabled, promotable, promoted_at, ramp_sessions_remaining,
  circuit_state, warmup_ready, created_at)
SELECT 'level-bounce-SPY', 'level-bounce', '1.0.0', 'dayTrade', account_id, '["SPY"]', '["1m","1d"]',
       json_object('riskDollars', 500, 'rewardRisk', 2, 'maxShares', 130, 'maxPositionPercent', 0.95, 'noAdds', json('true'),
                   'stopOffsetPercent', 0.015, 'targetOffsetPercent', 0.03, 'lookbackBars', 2000),
       NULL, 0, 0, NULL, NULL, 'closed', 1, strftime('%s', 'now') * 1000
FROM strategy_instances WHERE id = 'harness-SPY';

-- DOWN
DELETE FROM strategy_state WHERE instance_id = 'level-bounce-SPY';
DELETE FROM strategy_instances WHERE id = 'level-bounce-SPY';
