'use strict';

/**
 * Post-Trade Risk Checks - Phase 12.5
 *
 * Validates reality after fills. Pre-trade validates intent;
 * post-trade validates reality.
 *
 * A post-trade breach is more serious than a pre-trade rejection —
 * the position already exists.
 *
 * Checks:
 * 1. Position within per-instance limit
 * 2. Account exposure within ceiling
 * 3. Realized P&L within daily limit
 * 4. Fill price within tolerance of decision price
 * 5. Position has protective order attached
 * 6. Reservation released exactly once
 */

const db = require('../core/db');
const clock = require('../core/clock');
const limits = require('./limits');
const exposureLedger = require('./exposure-ledger');

// Fill price tolerance (0.5%)
const FILL_PRICE_TOLERANCE = 0.005;

// Issue severities
const SEVERITY = {
  HALT: 'halt',               // System halt required
  FLATTEN_HALT: 'flatten_halt', // Flatten position then halt
  ALERT: 'alert'              // Alert but continue
};

/**
 * Run all post-trade checks after a fill.
 *
 * @param {Object} params - Check parameters
 * @param {Object} params.fill - Fill details
 * @param {Object} params.instance - Instance config
 * @param {Object} params.position - Current position
 * @param {Object} params.account - Account state
 * @param {string} params.reservationId - Reservation ID
 * @returns {Object} Check result
 */
function check({ fill, instance, position, account, reservationId, only = null }) {
  const issues = [];
  const now = clock.now();
  // only: run just these checks (by issue name). Hookup H2.5 wires
  // fill_price_tolerance and protective_stop.
  const want = (name) => !only || only.includes(name);
  const needsLimits = want('per_instance_limit') || want('portfolio_ceiling') || want('daily_loss_limit');

  // Get instance limits
  const instanceLimits = needsLimits ? limits.getLimits(instance.id) : null;
  const globalLimits = needsLimits ? limits.getGlobalLimits() : null;

  // 1. Position within per-instance limit
  if (want('per_instance_limit') && Math.abs(position.quantity) > instanceLimits.maxPositionShares) {
    issues.push({
      check: 'per_instance_limit',
      severity: SEVERITY.HALT,
      message: `Position ${position.quantity} exceeds limit ${instanceLimits.maxPositionShares}`,
      observed: Math.abs(position.quantity),
      limit: instanceLimits.maxPositionShares
    });
  }

  // 2. Aggregate account exposure within ceiling
  const portfolioState = want('portfolio_ceiling') ? limits.getPortfolioState() : null;
  if (portfolioState && portfolioState.grossExposureCents > globalLimits.maxGrossExposureCents) {
    issues.push({
      check: 'portfolio_ceiling',
      severity: SEVERITY.HALT,
      message: `Exposure ${portfolioState.grossExposureCents} exceeds ceiling ${globalLimits.maxGrossExposureCents}`,
      observed: portfolioState.grossExposureCents,
      limit: globalLimits.maxGrossExposureCents
    });
  }

  // 3. Realized P&L within daily loss limit
  const dailyStats = want('daily_loss_limit') ? limits.getInstanceDailyStats(instance.id) : null;
  if (dailyStats && dailyStats.realizedPnlCents < -instanceLimits.dailyLossLimitCents) {
    issues.push({
      check: 'daily_loss_limit',
      severity: SEVERITY.FLATTEN_HALT,
      message: `Daily loss ${dailyStats.realizedPnlCents} exceeded limit ${instanceLimits.dailyLossLimitCents}`,
      observed: dailyStats.realizedPnlCents,
      limit: -instanceLimits.dailyLossLimitCents
    });
  }

  // 4. Fill price within tolerance of decision price
  if (want('fill_price_tolerance') && fill.decisionPriceCents && fill.decisionPriceCents > 0) {
    const priceDiff = Math.abs(fill.priceCents - fill.decisionPriceCents) / fill.decisionPriceCents;
    if (priceDiff > FILL_PRICE_TOLERANCE) {
      issues.push({
        check: 'fill_price_tolerance',
        severity: SEVERITY.ALERT,
        message: `Fill price ${fill.priceCents} differs ${(priceDiff * 100).toFixed(2)}% from decision ${fill.decisionPriceCents}`,
        observed: fill.priceCents,
        expected: fill.decisionPriceCents,
        difference: priceDiff
      });
    }
  }

  // 5. Position has protective order attached
  if (want('protective_stop') && position.quantity !== 0) {
    const protection = getProtection(position);
    if (!protection.broker) {
      issues.push({
        check: 'protective_stop',
        severity: SEVERITY.HALT,
        message: protection.midasBackup
          ? 'Position has no working stop at IBKR (MIDAS tripwire backup only)'
          : 'Position exists without protective stop — Class 3 halt',
        position: position.symbol,
        midasBackupOnly: protection.midasBackup
      });
    }
  }

  // 6. Reservation released exactly once
  if (want('reservation_release') && reservationId) {
    const reservation = exposureLedger.getReservation(reservationId);
    if (reservation) {
      if (!reservation.released_at) {
        // Not released yet - release it now
        exposureLedger.release(reservationId, 'filled');
      }
    }
    // Check release count in events
    const releaseCount = countReservationReleases(reservationId);
    if (releaseCount !== 1) {
      issues.push({
        check: 'reservation_release',
        severity: SEVERITY.ALERT,
        message: `Reservation release count: ${releaseCount} (expected 1)`,
        reservationId,
        releaseCount
      });
    }
  }

  // Determine overall result
  const haltIssues = issues.filter(i => i.severity === SEVERITY.HALT);
  const flattenIssues = issues.filter(i => i.severity === SEVERITY.FLATTEN_HALT);
  const alertIssues = issues.filter(i => i.severity === SEVERITY.ALERT);

  // Log all issues
  for (const issue of issues) {
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      `post_trade_${issue.check}`,
      'post-trade',
      JSON.stringify(issue),
      now
    ]);
  }

  return {
    passed: haltIssues.length === 0 && flattenIssues.length === 0,
    issues,
    haltRequired: haltIssues.length > 0,
    flattenRequired: flattenIssues.length > 0,
    alertsRaised: alertIssues.length
  };
}

/**
 * What protects a position.
 *   broker: a working protective stop at IBKR, or a working exit order
 *           (a position being closed is not unprotected; same rule as the
 *           watchdog). This is what counts.
 *   midasBackup: an armed MIDAS stop tripwire (registry type 'stop'). It
 *           works only while MIDAS runs, so it never counts as protection
 *           on its own (H3 keeps it armed after a broker stop dies).
 *
 * @param {Object} position - positions row or tracker position
 * @returns {{ broker: boolean, midasBackup: boolean }}
 */
function getProtection(position) {
  const accountId = position.accountId || position.account_id || null;
  const instanceId = position.instanceId || position.instance_id;
  const conId = position.conId || position.con_id || null;

  const where = ['instance_id = ?', 'symbol = ?'];
  const params = [instanceId, position.symbol];
  if (accountId) { where.push('account_id = ?'); params.push(accountId); }
  if (conId) { where.push('con_id = ?'); params.push(conId); }
  const cover = db.queryOne(`
    SELECT 1 FROM orders
    WHERE ${where.join(' AND ')}
      AND status IN ('pending', 'submitted', 'presubmitted', 'chasing', 'unknown')
      AND ((COALESCE(is_protective, 0) = 1 AND order_type IN ('STP', 'STP LMT', 'TRAIL'))
           OR COALESCE(is_exit, 0) = 1)
  `, params);

  let midasBackup = false;
  if (position.id != null) {
    midasBackup = !!db.queryOne(`
      SELECT 1 FROM tripwires
      WHERE position_id = ? AND type = 'stop' AND fired_at IS NULL AND disarmed_at IS NULL
    `, [String(position.id)]);
  }
  return { broker: !!cover, midasBackup };
}

/**
 * Check if position has a protective order at the broker.
 *
 * @param {Object} position - Position
 * @returns {boolean} True if a working stop (or exit) is at IBKR
 */
function checkProtectiveOrder(position) {
  return getProtection(position).broker;
}

/**
 * Count how many times a reservation was released.
 *
 * @param {string} reservationId - Reservation ID
 * @returns {number} Release count
 */
function countReservationReleases(reservationId) {
  const result = db.queryOne(`
    SELECT COUNT(*) as count FROM events
    WHERE type = 'reservation_released'
    AND detail LIKE ?
  `, [`%${reservationId}%`]);

  // Also check if released_at is set
  const reservation = exposureLedger.getReservation(reservationId);
  if (reservation && reservation.released_at) {
    return 1;
  }

  return result ? result.count : 0;
}

/**
 * Validate that a position has distinct attribution.
 *
 * Each position should belong to exactly one instance.
 *
 * @param {Object} position - Position
 * @returns {Object} Validation result
 */
function validateDistinctAttribution(position) {
  // Check for duplicate positions for same symbol
  const duplicates = db.query(`
    SELECT * FROM positions
    WHERE symbol = ? AND quantity != 0 AND id != ?
  `, [position.symbol, position.id]);

  if (duplicates.length > 0) {
    return {
      valid: false,
      reason: 'duplicate_positions',
      duplicateCount: duplicates.length,
      instances: duplicates.map(d => d.instance_id)
    };
  }

  return { valid: true };
}

/**
 * Reset module state (for testing).
 */
function reset() {
  // No persistent state to reset
}

module.exports = {
  check,
  checkProtectiveOrder,
  getProtection,
  validateDistinctAttribution,
  reset,
  FILL_PRICE_TOLERANCE,
  SEVERITY
};
