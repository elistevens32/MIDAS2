'use strict';

/**
 * Overnight Exposure - Phase 12.4
 *
 * Limits exposure when positions would be held through the close.
 *
 * Gap Risk: A stop does not protect against a gap through it.
 * Example: Long SPY at $450 with stop at $445. SPY gaps down to $440
 * on bad news. Stop fills at $440, not $445. Loss is 2.2% instead of
 * expected 1.1%.
 *
 * Mitigation: Limit overnight exposure as a percentage of equity.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const limits = require('./limits');

// How close to market close to consider "near close"
const NEAR_CLOSE_MINUTES = 30;

/**
 * Check if overnight exposure limit would be breached.
 *
 * @param {Object} newPosition - Proposed new position
 * @param {number} accountEquityCents - Account equity
 * @param {number} sessionEndMs - Session end time (ms)
 * @returns {Object} Check result
 */
function check(newPosition, accountEquityCents, sessionEndMs) {
  const now = clock.now();

  // Check if we're near market close
  const minutesToClose = (sessionEndMs - now) / 60000;
  if (minutesToClose > NEAR_CLOSE_MINUTES) {
    // Not near close - overnight check doesn't apply
    return { allowed: true, reason: 'not_near_close' };
  }

  // Get limits
  const globalLimits = limits.getGlobalLimits();
  const maxOvernightPercent = globalLimits.overnightExposureLimitPercent;

  // Calculate current overnight exposure
  const currentExposure = getCurrentOvernightExposure();

  // Calculate new total exposure
  const newExposureCents = Math.abs(newPosition.quantity * newPosition.priceCents);
  const totalExposureCents = currentExposure + newExposureCents;

  // Calculate as percentage of equity
  const exposurePercent = totalExposureCents / accountEquityCents;

  if (exposurePercent > maxOvernightPercent) {
    return {
      allowed: false,
      reason: 'overnight_exposure_limit',
      currentExposureCents: currentExposure,
      newExposureCents,
      totalExposureCents,
      exposurePercent,
      limitPercent: maxOvernightPercent,
      accountEquityCents
    };
  }

  return {
    allowed: true,
    exposurePercent,
    remainingCapacityCents: (maxOvernightPercent * accountEquityCents) - totalExposureCents
  };
}

/**
 * Get current overnight exposure.
 *
 * All positions held into close are overnight exposure.
 *
 * @returns {number} Exposure in cents
 */
function getCurrentOvernightExposure() {
  const result = db.queryOne(`
    SELECT SUM(ABS(quantity * avg_entry_cents)) as total
    FROM positions
    WHERE quantity != 0
  `);

  return result ? (result.total || 0) : 0;
}

/**
 * Get overnight positions.
 *
 * @returns {Array} Positions that would be held overnight
 */
function getOvernightPositions() {
  return db.query(`
    SELECT p.*, si.category
    FROM positions p
    JOIN strategy_instances si ON p.instance_id = si.id
    WHERE p.quantity != 0
  `);
}

/**
 * Check if an instance category allows overnight holds.
 *
 * @param {string} category - Strategy category
 * @returns {boolean} True if overnight allowed
 */
function categoryAllowsOvernight(category) {
  // dayTrade strategies should NOT hold overnight
  // swing and wheel strategies CAN hold overnight
  return category !== 'dayTrade';
}

/**
 * Get overnight exposure summary.
 *
 * @param {number} accountEquityCents - Account equity
 * @returns {Object} Summary
 */
function getSummary(accountEquityCents) {
  const positions = getOvernightPositions();
  const globalLimits = limits.getGlobalLimits();

  let totalExposureCents = 0;
  let dayTradeExposureCents = 0;
  const bySymbol = {};

  for (const pos of positions) {
    const exposure = Math.abs(pos.quantity * pos.avg_entry_cents);
    totalExposureCents += exposure;
    bySymbol[pos.symbol] = exposure;

    if (pos.category === 'dayTrade') {
      dayTradeExposureCents += exposure;
    }
  }

  const exposurePercent = accountEquityCents > 0
    ? totalExposureCents / accountEquityCents
    : 0;

  return {
    positionCount: positions.length,
    totalExposureCents,
    exposurePercent,
    limitPercent: globalLimits.overnightExposureLimitPercent,
    withinLimit: exposurePercent <= globalLimits.overnightExposureLimitPercent,
    bySymbol,
    dayTradeExposureCents,
    hasDayTradeOvernight: dayTradeExposureCents > 0
  };
}

/**
 * Check for dayTrade positions that would be held overnight.
 *
 * This is a warning condition - dayTrade should not hold overnight.
 *
 * @returns {Array} DayTrade positions that would be overnight
 */
function getDayTradeOvernightPositions() {
  return db.query(`
    SELECT p.*, si.strategy_name
    FROM positions p
    JOIN strategy_instances si ON p.instance_id = si.id
    WHERE p.quantity != 0 AND si.category = 'dayTrade'
  `);
}

/**
 * Reset module state (for testing).
 */
function reset() {
  // No persistent state to reset
}

module.exports = {
  check,
  getCurrentOvernightExposure,
  getOvernightPositions,
  categoryAllowsOvernight,
  getSummary,
  getDayTradeOvernightPositions,
  reset,
  NEAR_CLOSE_MINUTES
};
