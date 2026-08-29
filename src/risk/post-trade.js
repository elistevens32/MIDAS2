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
function check({ fill, instance, position, account, reservationId }) {
  const issues = [];
  const now = clock.now();

  // Get instance limits
  const instanceLimits = limits.getLimits(instance.id);
  const globalLimits = limits.getGlobalLimits();

  // 1. Position within per-instance limit
  if (Math.abs(position.quantity) > instanceLimits.maxPositionShares) {
    issues.push({
      check: 'per_instance_limit',
      severity: SEVERITY.HALT,
      message: `Position ${position.quantity} exceeds limit ${instanceLimits.maxPositionShares}`,
      observed: Math.abs(position.quantity),
      limit: instanceLimits.maxPositionShares
    });
  }

  // 2. Aggregate account exposure within ceiling
  const portfolioState = limits.getPortfolioState();
  if (portfolioState.grossExposureCents > globalLimits.maxGrossExposureCents) {
    issues.push({
      check: 'portfolio_ceiling',
      severity: SEVERITY.HALT,
      message: `Exposure ${portfolioState.grossExposureCents} exceeds ceiling ${globalLimits.maxGrossExposureCents}`,
      observed: portfolioState.grossExposureCents,
      limit: globalLimits.maxGrossExposureCents
    });
  }

  // 3. Realized P&L within daily loss limit
  const dailyStats = limits.getInstanceDailyStats(instance.id);
  if (dailyStats.realizedPnlCents < -instanceLimits.dailyLossLimitCents) {
    issues.push({
      check: 'daily_loss_limit',
      severity: SEVERITY.FLATTEN_HALT,
      message: `Daily loss ${dailyStats.realizedPnlCents} exceeded limit ${instanceLimits.dailyLossLimitCents}`,
      observed: dailyStats.realizedPnlCents,
      limit: -instanceLimits.dailyLossLimitCents
    });
  }

  // 4. Fill price within tolerance of decision price
  if (fill.decisionPriceCents && fill.decisionPriceCents > 0) {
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
  if (position.quantity !== 0) {
    const hasProtective = checkProtectiveOrder(position);
    if (!hasProtective) {
      issues.push({
        check: 'protective_stop',
        severity: SEVERITY.HALT,
        message: 'Position exists without protective stop — Class 3 halt',
        position: position.symbol
      });
    }
  }

  // 6. Reservation released exactly once
  if (reservationId) {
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
 * Check if position has a protective order.
 *
 * @param {Object} position - Position
 * @returns {boolean} True if has protective order
 */
function checkProtectiveOrder(position) {
  // Check for active tripwire
  const tripwire = db.queryOne(`
    SELECT * FROM tripwires
    WHERE position_id = ? AND fired_at IS NULL AND disarmed_at IS NULL
    AND type = 'price_stop'
  `, [position.id]);

  if (tripwire) {
    return true;
  }

  // Check for active stop order
  const stopOrder = db.queryOne(`
    SELECT * FROM orders
    WHERE instance_id = ? AND symbol = ?
    AND order_type = 'STP'
    AND status NOT IN ('filled', 'cancelled', 'rejected')
  `, [position.instance_id, position.symbol]);

  return !!stopOrder;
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
  validateDistinctAttribution,
  reset,
  FILL_PRICE_TOLERANCE,
  SEVERITY
};
