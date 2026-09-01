'use strict';

/**
 * Criteria Checker - Phase 9.1
 *
 * Evaluates whether a strategy instance is eligible for promotion
 * from paper to live trading.
 *
 * Promotion Criteria (configurable defaults):
 * - Minimum paper trades: 100
 * - Minimum consecutive sessions: 10
 * - Zero unexplained halts in window: Required
 * - Positive expectancy over sample: Required
 * - Maximum drawdown within bound: 10%
 *
 * CRITICAL: All criteria must pass for promotion to be allowed.
 * The criteria are designed to be ASYMMETRICALLY STRICT - promotion
 * requires ceremony, demotion is instant.
 */

const db = require('../core/db');
const accountRegistry = require('../core/account-registry');
const config = require('../core/config');
const clock = require('../core/clock');

/**
 * Default promotion criteria.
 */
const DEFAULT_CRITERIA = {
  minPaperTrades: 100,
  minConsecutiveSessions: 10,
  requireZeroUnexplainedHalts: true,
  requirePositiveExpectancy: true,
  maxDrawdownPct: 10
};

/**
 * Error thrown when criteria check fails.
 */
class CriteriaError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'CriteriaError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Get promotion criteria from config or use defaults.
 *
 * @param {string} accountId - Account ID for account-specific overrides
 * @returns {Object} Promotion criteria
 */
function getCriteria(accountId) {
  const accountConfig = config.get(`accounts.${accountId}.promotion`, {});

  return {
    minPaperTrades: accountConfig.minPaperTrades ?? DEFAULT_CRITERIA.minPaperTrades,
    minConsecutiveSessions: accountConfig.minConsecutiveSessions ?? DEFAULT_CRITERIA.minConsecutiveSessions,
    requireZeroUnexplainedHalts: accountConfig.requireZeroUnexplainedHalts ?? DEFAULT_CRITERIA.requireZeroUnexplainedHalts,
    requirePositiveExpectancy: accountConfig.requirePositiveExpectancy ?? DEFAULT_CRITERIA.requirePositiveExpectancy,
    maxDrawdownPct: accountConfig.maxDrawdownPct ?? DEFAULT_CRITERIA.maxDrawdownPct
  };
}

/**
 * Check all promotion criteria for an instance.
 *
 * @param {string} instanceId - Strategy instance ID
 * @param {Object} [options] - Options
 * @param {number} [options.windowDays=30] - Lookback window in days
 * @returns {Object} Criteria check result
 */
function checkCriteria(instanceId, options = {}) {
  const { windowDays = 30 } = options;
  const database = db.getDb();

  // Get instance
  const instance = database.prepare(`
    SELECT * FROM strategy_instances WHERE id = ?
  `).get(instanceId);

  if (!instance) {
    throw new CriteriaError(
      `Instance not found: ${instanceId}`,
      'INSTANCE_NOT_FOUND',
      { instanceId }
    );
  }

  const accountId = instance.account_id;
  const criteria = getCriteria(accountId);

  // Calculate window timestamps
  const now = clock.now();
  const windowStart = now - (windowDays * 24 * 60 * 60 * 1000);

  // Check each criterion
  const checks = {
    promotable: checkPromotable(instance),
    paperTrades: checkPaperTrades(database, instanceId, accountId, windowStart, criteria.minPaperTrades),
    consecutiveSessions: checkConsecutiveSessions(database, instanceId, accountId, windowStart, criteria.minConsecutiveSessions),
    unexplainedHalts: checkUnexplainedHalts(database, instanceId, accountId, windowStart),
    expectancy: checkExpectancy(database, instanceId, accountId, windowStart),
    drawdown: checkDrawdown(database, instanceId, accountId, windowStart, criteria.maxDrawdownPct)
  };

  // Determine overall pass/fail
  const failures = [];
  for (const [name, result] of Object.entries(checks)) {
    if (!result.passed) {
      failures.push({
        criterion: name,
        required: result.required,
        actual: result.actual,
        message: result.message
      });
    }
  }

  return {
    instanceId,
    accountId,
    eligible: failures.length === 0,
    failures,
    checks,
    criteria,
    windowStart,
    windowEnd: now,
    checkedAt: now
  };
}

/**
 * Check if instance is marked as promotable.
 */
function checkPromotable(instance) {
  const promotable = instance.promotable === 1;
  return {
    passed: promotable,
    required: true,
    actual: promotable,
    message: promotable ? 'Instance is marked promotable' : 'Instance is not marked promotable (promotable = 0)'
  };
}

/**
 * Check minimum paper trades.
 */
function checkPaperTrades(database, instanceId, accountId, windowStart, minTrades) {
  // Count closed positions (trades) in window
  const result = database.prepare(`
    SELECT COUNT(*) as count FROM positions
    WHERE instance_id = ? AND account_id = ?
      AND closed_at IS NOT NULL
      AND closed_at >= ?
  `).get(instanceId, accountId, windowStart);

  const count = result.count;
  const passed = count >= minTrades;

  return {
    passed,
    required: minTrades,
    actual: count,
    message: passed
      ? `Has ${count} closed trades (minimum: ${minTrades})`
      : `Only ${count} closed trades (minimum: ${minTrades})`
  };
}

/**
 * Check minimum consecutive sessions.
 *
 * A session is a trading day where the instance was active (had fills or signals).
 */
function checkConsecutiveSessions(database, instanceId, accountId, windowStart, minSessions) {
  // Get distinct dates of fills for this instance
  const fills = database.prepare(`
    SELECT DISTINCT date(timestamp / 1000, 'unixepoch') as session_date
    FROM fills
    WHERE instance_id = ? AND account_id = ?
      AND timestamp >= ?
    ORDER BY session_date DESC
  `).all(instanceId, accountId, windowStart);

  // Count consecutive sessions from most recent
  let consecutiveCount = 0;
  let lastDate = null;

  for (const row of fills) {
    const currentDate = row.session_date;

    if (lastDate === null) {
      consecutiveCount = 1;
      lastDate = currentDate;
      continue;
    }

    // Check if this is the previous trading day
    // Note: This simple check doesn't account for weekends/holidays
    // A more sophisticated check would use a trading calendar
    const current = clock.toDate(currentDate);
    const last = clock.toDate(lastDate);
    const daysDiff = Math.floor((last - current) / (24 * 60 * 60 * 1000));

    // Allow gaps of up to 3 days (weekends)
    if (daysDiff <= 3) {
      consecutiveCount++;
      lastDate = currentDate;
    } else {
      // Gap too large - stop counting
      break;
    }
  }

  const passed = consecutiveCount >= minSessions;

  return {
    passed,
    required: minSessions,
    actual: consecutiveCount,
    message: passed
      ? `Has ${consecutiveCount} consecutive sessions (minimum: ${minSessions})`
      : `Only ${consecutiveCount} consecutive sessions (minimum: ${minSessions})`
  };
}

/**
 * Check for unexplained halts.
 *
 * A halt is unexplained if clear_reason is NULL or empty.
 */
function checkUnexplainedHalts(database, instanceId, accountId, windowStart) {
  // Check mode_causes for this instance or global causes affecting the account
  const result = database.prepare(`
    SELECT * FROM mode_causes
    WHERE raised_at >= ?
      AND (account_id = ? OR account_id IS NULL)
      AND (clear_reason IS NULL OR clear_reason = '')
    ORDER BY raised_at DESC
  `).all(windowStart, accountId);

  // Filter to causes that would have affected this instance
  // Instance-level causes have the instance_id in the cause_key
  const unexplainedCauses = result.filter(cause => {
    // Global causes affect everyone
    if (cause.account_id === null) return true;
    // Account-level causes affect all instances in account
    if (!cause.cause_key.includes(':instance:')) return true;
    // Instance-level causes only affect the specific instance
    return cause.cause_key.includes(`:instance:${instanceId}`);
  });

  const count = unexplainedCauses.length;
  const passed = count === 0;

  return {
    passed,
    required: 0,
    actual: count,
    unexplainedCauses: unexplainedCauses.map(c => ({
      causeKey: c.cause_key,
      mode: c.mode,
      raisedAt: c.raised_at,
      detail: c.detail
    })),
    message: passed
      ? 'No unexplained halts in window'
      : `${count} unexplained halt(s) in window`
  };
}

/**
 * Check expectancy.
 *
 * expectancy = (winRate × avgWin) − (lossRate × avgLoss)
 *
 * Computed over closed trades, net of commission.
 */
function checkExpectancy(database, instanceId, accountId, windowStart) {
  // Get closed positions with realized P&L
  const positions = database.prepare(`
    SELECT
      p.id,
      p.realized_pnl_cents,
      p.accrued_costs_cents,
      COALESCE(
        (SELECT SUM(commission_cents) FROM fills
         WHERE fills.instance_id = p.instance_id
           AND fills.account_id = p.account_id
           AND fills.symbol = p.symbol
           AND fills.timestamp >= p.opened_at
           AND fills.timestamp <= COALESCE(p.closed_at, 9999999999999)),
        0
      ) as total_commission_cents
    FROM positions p
    WHERE p.instance_id = ? AND p.account_id = ?
      AND p.closed_at IS NOT NULL
      AND p.closed_at >= ?
  `).all(instanceId, accountId, windowStart);

  if (positions.length === 0) {
    return {
      passed: false,
      required: 'positive',
      actual: null,
      trades: 0,
      message: 'No closed trades to calculate expectancy'
    };
  }

  let wins = 0;
  let losses = 0;
  let totalWinCents = 0;
  let totalLossCents = 0;

  for (const pos of positions) {
    // Net P&L = realized P&L - commission - accrued costs
    const netPnlCents = pos.realized_pnl_cents - pos.total_commission_cents - pos.accrued_costs_cents;

    if (netPnlCents > 0) {
      wins++;
      totalWinCents += netPnlCents;
    } else if (netPnlCents < 0) {
      losses++;
      totalLossCents += Math.abs(netPnlCents);
    }
    // netPnlCents === 0 is neither a win nor a loss
  }

  const totalTrades = wins + losses;
  if (totalTrades === 0) {
    return {
      passed: false,
      required: 'positive',
      actual: 0,
      trades: positions.length,
      message: 'No winning or losing trades (all breakeven)'
    };
  }

  const winRate = wins / totalTrades;
  const lossRate = losses / totalTrades;
  const avgWinCents = wins > 0 ? totalWinCents / wins : 0;
  const avgLossCents = losses > 0 ? totalLossCents / losses : 0;

  // Expectancy in cents per trade
  const expectancyCents = (winRate * avgWinCents) - (lossRate * avgLossCents);
  const passed = expectancyCents > 0;

  return {
    passed,
    required: 'positive',
    actual: expectancyCents,
    trades: totalTrades,
    wins,
    losses,
    winRate: Math.round(winRate * 10000) / 100, // percentage with 2 decimals
    avgWinCents: Math.round(avgWinCents),
    avgLossCents: Math.round(avgLossCents),
    expectancyCents: Math.round(expectancyCents),
    expectancyDollars: Math.round(expectancyCents) / 100,
    message: passed
      ? `Positive expectancy: $${(expectancyCents / 100).toFixed(2)} per trade`
      : `Negative expectancy: $${(expectancyCents / 100).toFixed(2)} per trade`
  };
}

/**
 * Check maximum drawdown.
 *
 * Drawdown is calculated as the max peak-to-trough decline in equity.
 */
function checkDrawdown(database, instanceId, accountId, windowStart, maxDrawdownPct) {
  // Get cumulative P&L over time from position_history
  const events = database.prepare(`
    SELECT
      ph.created_at,
      ph.realized_pnl_cents
    FROM position_history ph
    JOIN positions p ON ph.position_id = p.id
    WHERE p.instance_id = ? AND p.account_id = ?
      AND ph.created_at >= ?
      AND ph.realized_pnl_cents IS NOT NULL
    ORDER BY ph.created_at ASC
  `).all(instanceId, accountId, windowStart);

  if (events.length === 0) {
    return {
      passed: true,
      required: maxDrawdownPct,
      actual: 0,
      message: 'No P&L events to calculate drawdown'
    };
  }

  // Calculate running equity and drawdown
  let cumulative = 0;
  let peak = 0;
  let maxDrawdown = 0;

  for (const event of events) {
    cumulative += event.realized_pnl_cents;
    if (cumulative > peak) {
      peak = cumulative;
    }
    const drawdown = peak > 0 ? ((peak - cumulative) / peak) * 100 : 0;
    if (drawdown > maxDrawdown) {
      maxDrawdown = drawdown;
    }
  }

  const passed = maxDrawdown <= maxDrawdownPct;

  return {
    passed,
    required: maxDrawdownPct,
    actual: Math.round(maxDrawdown * 100) / 100,
    peakCents: peak,
    currentCents: cumulative,
    message: passed
      ? `Max drawdown ${maxDrawdown.toFixed(2)}% within limit (${maxDrawdownPct}%)`
      : `Max drawdown ${maxDrawdown.toFixed(2)}% exceeds limit (${maxDrawdownPct}%)`
  };
}

/**
 * Get a human-readable summary of the criteria check.
 *
 * @param {Object} result - Result from checkCriteria
 * @returns {string} Human-readable summary
 */
function formatSummary(result) {
  const lines = [
    `Promotion Criteria Check for ${result.instanceId}`,
    `Account: ${result.accountId}`,
    `Window: ${clock.toDate(result.windowStart).toISOString()} to ${clock.toDate(result.windowEnd).toISOString()}`,
    '',
    `ELIGIBLE: ${result.eligible ? 'YES' : 'NO'}`,
    ''
  ];

  for (const [name, check] of Object.entries(result.checks)) {
    const status = check.passed ? '✓' : '✗';
    lines.push(`${status} ${name}: ${check.message}`);
  }

  if (result.failures.length > 0) {
    lines.push('');
    lines.push('BLOCKING ISSUES:');
    for (const failure of result.failures) {
      lines.push(`  - ${failure.criterion}: ${failure.message}`);
    }
  }

  return lines.join('\n');
}

module.exports = {
  CriteriaError,
  DEFAULT_CRITERIA,
  getCriteria,
  checkCriteria,
  formatSummary
};
