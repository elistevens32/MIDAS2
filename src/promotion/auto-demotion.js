'use strict';

/**
 * Auto-Demotion - Phase 9.5
 *
 * Automatically demotes promoted instances when failure triggers fire.
 *
 * Triggers (configurable per account):
 * - Consecutive losses
 * - Daily loss percentage
 * - Circuit trips in window
 *
 * CRITICAL: Auto-demotion is NOT reversible by the same automated path.
 * Re-promotion requires the full criteria again.
 *
 * Configuration (per-account):
 *   live:
 *     auto_demote:
 *       consecutive_losses: 5
 *       daily_loss_pct: 2
 *       circuit_trips_in_window: 2
 */

const db = require('../core/db');
const config = require('../core/config');
const logger = require('../core/logger');
const clock = require('../core/clock');
const promotionWorkflow = require('./promotion-workflow');

/**
 * Default auto-demotion triggers.
 */
const DEFAULT_TRIGGERS = {
  consecutiveLosses: 5,
  dailyLossPct: 2,
  circuitTripsInWindow: 2,
  windowHours: 24  // Window for circuit trips
};

/**
 * Error thrown when auto-demotion fails.
 */
class AutoDemotionError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = 'AutoDemotionError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Get auto-demotion triggers for an account.
 *
 * @param {string} accountId - Account ID
 * @returns {Object} Trigger configuration
 */
function getTriggers(accountId) {
  const accountConfig = config.get(`accounts.${accountId}.live.auto_demote`, {});

  return {
    consecutiveLosses: accountConfig.consecutive_losses ?? DEFAULT_TRIGGERS.consecutiveLosses,
    dailyLossPct: accountConfig.daily_loss_pct ?? DEFAULT_TRIGGERS.dailyLossPct,
    circuitTripsInWindow: accountConfig.circuit_trips_in_window ?? DEFAULT_TRIGGERS.circuitTripsInWindow,
    windowHours: accountConfig.window_hours ?? DEFAULT_TRIGGERS.windowHours
  };
}

/**
 * Check if any auto-demotion trigger has fired for an instance.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object} Trigger check result
 */
function checkTriggers(instanceId) {
  const database = db.getDb();

  const instance = database.prepare(`
    SELECT * FROM strategy_instances WHERE id = ?
  `).get(instanceId);

  if (!instance) {
    throw new AutoDemotionError(
      `Instance not found: ${instanceId}`,
      'INSTANCE_NOT_FOUND',
      { instanceId }
    );
  }

  // Only check promoted instances
  if (instance.promoted_at === null) {
    return {
      instanceId,
      isPromoted: false,
      shouldDemote: false,
      triggers: {}
    };
  }

  const triggers = getTriggers(instance.account_id);
  const triggerResults = {};
  let shouldDemote = false;
  let firedTrigger = null;

  // Check consecutive losses
  const consecutiveLossesResult = checkConsecutiveLosses(
    database,
    instanceId,
    instance.account_id,
    triggers.consecutiveLosses
  );
  triggerResults.consecutiveLosses = consecutiveLossesResult;
  if (consecutiveLossesResult.fired) {
    shouldDemote = true;
    firedTrigger = 'consecutiveLosses';
  }

  // Check daily loss percentage
  const dailyLossResult = checkDailyLoss(
    database,
    instanceId,
    instance.account_id,
    triggers.dailyLossPct
  );
  triggerResults.dailyLoss = dailyLossResult;
  if (dailyLossResult.fired) {
    shouldDemote = true;
    firedTrigger = firedTrigger || 'dailyLoss';
  }

  // Check circuit trips
  const circuitTripsResult = checkCircuitTrips(
    database,
    instanceId,
    triggers.circuitTripsInWindow,
    triggers.windowHours
  );
  triggerResults.circuitTrips = circuitTripsResult;
  if (circuitTripsResult.fired) {
    shouldDemote = true;
    firedTrigger = firedTrigger || 'circuitTrips';
  }

  return {
    instanceId,
    accountId: instance.account_id,
    isPromoted: true,
    shouldDemote,
    firedTrigger,
    triggers: triggerResults,
    triggerConfig: triggers
  };
}

/**
 * Check consecutive losses trigger.
 */
function checkConsecutiveLosses(database, instanceId, accountId, threshold) {
  // Get recent closed positions ordered by close time
  const positions = database.prepare(`
    SELECT
      id,
      realized_pnl_cents,
      accrued_costs_cents,
      COALESCE(
        (SELECT SUM(commission_cents) FROM fills
         WHERE fills.instance_id = ? AND fills.account_id = ?
           AND fills.symbol = positions.symbol
           AND fills.timestamp >= positions.opened_at
           AND fills.timestamp <= positions.closed_at),
        0
      ) as commission_cents
    FROM positions
    WHERE instance_id = ? AND account_id = ?
      AND closed_at IS NOT NULL
    ORDER BY closed_at DESC
    LIMIT ?
  `).all(instanceId, accountId, instanceId, accountId, threshold + 5);

  let consecutiveLosses = 0;
  for (const pos of positions) {
    const netPnl = pos.realized_pnl_cents - pos.commission_cents - pos.accrued_costs_cents;
    if (netPnl < 0) {
      consecutiveLosses++;
    } else {
      break; // Streak broken
    }
  }

  return {
    fired: consecutiveLosses >= threshold,
    actual: consecutiveLosses,
    threshold,
    message: `${consecutiveLosses} consecutive losses (threshold: ${threshold})`
  };
}

/**
 * Check daily loss percentage trigger.
 */
function checkDailyLoss(database, instanceId, accountId, thresholdPct) {
  const startOfDay = clock.toDate();
  startOfDay.setHours(0, 0, 0, 0);
  const startOfDayMs = startOfDay.getTime();

  // Get today's realized P&L
  const todayResult = database.prepare(`
    SELECT COALESCE(SUM(realized_pnl_cents), 0) as total_pnl
    FROM positions
    WHERE instance_id = ? AND account_id = ?
      AND closed_at >= ?
  `).get(instanceId, accountId, startOfDayMs);

  // Get account's starting equity for today (from snapshot or calculate)
  const snapshotResult = database.prepare(`
    SELECT net_liquidation_cents FROM account_snapshots
    WHERE account_id = ? AND created_at < ?
    ORDER BY created_at DESC
    LIMIT 1
  `).get(accountId, startOfDayMs);

  const startingEquityCents = snapshotResult?.net_liquidation_cents || 0;
  const todayPnlCents = todayResult.total_pnl;

  // Calculate loss percentage
  let lossPct = 0;
  if (startingEquityCents > 0 && todayPnlCents < 0) {
    lossPct = Math.abs(todayPnlCents / startingEquityCents) * 100;
  }

  return {
    fired: lossPct >= thresholdPct,
    actual: Math.round(lossPct * 100) / 100,
    threshold: thresholdPct,
    todayPnlCents,
    startingEquityCents,
    message: `Daily loss ${lossPct.toFixed(2)}% (threshold: ${thresholdPct}%)`
  };
}

/**
 * Check circuit trips trigger.
 */
function checkCircuitTrips(database, instanceId, threshold, windowHours) {
  const windowStart = clock.now() - (windowHours * 60 * 60 * 1000);

  // Count circuit trips in window (from instance_health or mode_causes)
  const result = database.prepare(`
    SELECT COUNT(*) as count FROM mode_causes
    WHERE cause_key LIKE ? || '%'
      AND raised_at >= ?
      AND mode IN ('halt', 'close_only')
  `).get(`circuit:${instanceId}`, windowStart);

  const tripCount = result.count;

  return {
    fired: tripCount >= threshold,
    actual: tripCount,
    threshold,
    windowHours,
    message: `${tripCount} circuit trips in ${windowHours}h window (threshold: ${threshold})`
  };
}

/**
 * Execute auto-demotion if triggers have fired.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} [options] - Options
 * @param {boolean} [options.dryRun=false] - If true, don't actually demote
 * @returns {Object} Auto-demotion result
 */
function executeIfTriggered(instanceId, options = {}) {
  const { dryRun = false } = options;

  const triggerCheck = checkTriggers(instanceId);

  if (!triggerCheck.shouldDemote) {
    return {
      instanceId,
      executed: false,
      reason: 'No triggers fired',
      triggerCheck
    };
  }

  if (dryRun) {
    logger.info('auto-demotion', {
      msg: 'Auto-demotion would fire (dry run)',
      instanceId,
      trigger: triggerCheck.firedTrigger,
      triggerDetails: triggerCheck.triggers[triggerCheck.firedTrigger]
    });

    return {
      instanceId,
      executed: false,
      dryRun: true,
      reason: 'Dry run mode',
      triggerCheck
    };
  }

  // Execute demotion
  const triggerDetail = triggerCheck.triggers[triggerCheck.firedTrigger];
  const reason = `Auto-demotion: ${triggerCheck.firedTrigger} - ${triggerDetail.message}`;

  const demotionResult = promotionWorkflow.demote(instanceId, {
    demotedBy: 'auto-demotion',
    reason,
    isAuto: true
  });

  logger.warn('auto-demotion', {
    msg: 'Auto-demotion executed',
    instanceId,
    accountId: triggerCheck.accountId,
    trigger: triggerCheck.firedTrigger,
    triggerDetails: triggerDetail
  });

  return {
    instanceId,
    accountId: triggerCheck.accountId,
    executed: true,
    trigger: triggerCheck.firedTrigger,
    triggerDetails: triggerDetail,
    demotionResult,
    triggerCheck
  };
}

/**
 * Check and execute auto-demotion for all promoted instances.
 *
 * Should be called periodically (e.g., after each trade, or on a schedule).
 *
 * @param {Object} [options] - Options
 * @param {boolean} [options.dryRun=false] - If true, don't actually demote
 * @returns {Object} Results for all checked instances
 */
function checkAllPromoted(options = {}) {
  const promoted = promotionWorkflow.getPromotedInstances();
  const results = [];

  for (const instance of promoted) {
    try {
      const result = executeIfTriggered(instance.instanceId, options);
      if (result.executed || result.dryRun) {
        results.push(result);
      }
    } catch (err) {
      logger.error('auto-demotion', {
        msg: 'Error checking instance',
        instanceId: instance.instanceId,
        error: err.message
      });
    }
  }

  return {
    checked: promoted.length,
    demoted: results.filter(r => r.executed).length,
    results
  };
}

/**
 * Handle a fill event - check if auto-demotion should fire.
 *
 * Called from the fill handler when a position closes.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object|null} Demotion result if triggered, null otherwise
 */
function onFill(instanceId) {
  const database = db.getDb();

  // Check if instance is promoted
  const instance = database.prepare(`
    SELECT promoted_at FROM strategy_instances WHERE id = ?
  `).get(instanceId);

  if (!instance || instance.promoted_at === null) {
    return null;
  }

  const result = executeIfTriggered(instanceId);

  if (result.executed) {
    return result;
  }

  return null;
}

/**
 * Handle a circuit breaker trip - check if auto-demotion should fire.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object|null} Demotion result if triggered, null otherwise
 */
function onCircuitTrip(instanceId) {
  return onFill(instanceId); // Same logic
}

module.exports = {
  AutoDemotionError,
  DEFAULT_TRIGGERS,
  getTriggers,
  checkTriggers,
  executeIfTriggered,
  checkAllPromoted,
  onFill,
  onCircuitTrip
};
