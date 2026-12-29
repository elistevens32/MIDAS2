-- Migration 381: register the level-bounce strategy on the paper account
--
-- SPY shares, long and short. Disabled until Eli turns it on.
-- riskDollars: dollars lost if the stop is hit; the target is twice that.
-- maxPositionPercent: a position may use up to 25% of account equity.
-- maxShares: hard cap, about $25,000 of SPY at the 2026-12-29 price.
-- lookbackBars: enough 1-minute bars for today and the previous session.
-- stop/targetOffsetPercent: used only if the strategy's own prices do not
-- reach the bracket held at IBKR.

-- UP
INSERT OR IGNORE INTO strategy_instances (
  id, strategy_name, version, category, account_id, symbols, timeframes, params,
  config_version_id, enabled, promotable, promoted_at, ramp_sessions_remaining,
  circuit_state, warmup_ready, created_at)
SELECT 'level-bounce-SPY', 'level-bounce', '1.0.0', 'dayTrade', id, '["SPY"]', '["1m","1d"]',
       json_object('riskDollars', 50, 'rewardRisk', 2, 'maxShares', 34, 'maxPositionPercent', 0.25,
                   'stopOffsetPercent', 0.015, 'targetOffsetPercent', 0.03, 'lookbackBars', 2000),
       NULL, 0, 0, NULL, NULL, 'closed', 1, strftime('%s', 'now') * 1000
FROM accounts WHERE id = 'DUR448597';

-- DOWN
DELETE FROM strategy_instances WHERE id = 'level-bounce-SPY';
