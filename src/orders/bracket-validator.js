'use strict';

/**
 * Bracket Validator - Phase 9.3
 *
 * CRITICAL: Validates bracket orders before submission.
 * A wrong-side stop is caught here and ESCALATES rather than submitting.
 *
 * Validations:
 * - Stop is on the correct side for direction
 * - Target is on the correct side for direction
 * - Quantities match
 * - OCA group is consistent
 */

const db = require('../core/db');
const clock = require('../core/clock');

/**
 * Validate a bracket order set.
 *
 * @param {Object} bracket - Bracket orders
 * @param {Object} bracket.entry - Entry order
 * @param {Object} bracket.stop - Stop order
 * @param {Object} bracket.target - Target order
 * @param {string} bracket.direction - 'long' or 'short'
 * @returns {Object} Validation result
 */
function validateBracket({ entry, stop, target, direction }) {
  const errors = [];
  const warnings = [];

  // Validate stop side
  const stopValidation = validateStopSide(entry, stop, direction);
  if (!stopValidation.valid) {
    errors.push(stopValidation.error);

    // CRITICAL: Wrong-side stop must escalate
    raiseWrongSideAlert('stop', stopValidation.error, entry, stop);
  }

  // Validate target side
  const targetValidation = validateTargetSide(entry, target, direction);
  if (!targetValidation.valid) {
    errors.push(targetValidation.error);
  }

  // Validate quantities match
  if (entry.quantity !== stop.quantity) {
    errors.push(`Stop quantity ${stop.quantity} doesn't match entry ${entry.quantity}`);
  }
  if (entry.quantity !== target.quantity) {
    errors.push(`Target quantity ${target.quantity} doesn't match entry ${entry.quantity}`);
  }

  // Validate actions are opposite
  if (entry.action === stop.action) {
    errors.push(`Stop action ${stop.action} should be opposite of entry ${entry.action}`);
  }
  if (entry.action === target.action) {
    errors.push(`Target action ${target.action} should be opposite of entry ${entry.action}`);
  }

  // Validate OCA group consistency
  if (stop.ocaGroup !== target.ocaGroup) {
    warnings.push('Stop and target should have same OCA group');
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings
  };
}

/**
 * Validate stop is on correct side.
 *
 * For LONG: Stop must be BELOW entry price
 * For SHORT: Stop must be ABOVE entry price
 */
function validateStopSide(entry, stop, direction) {
  const entryPrice = entry.limitPriceCents || entry.decisionPriceCents;
  const stopPrice = stop.stopPriceCents;

  if (direction === 'long') {
    // Long: stop should be BELOW entry
    if (stopPrice >= entryPrice) {
      return {
        valid: false,
        error: `WRONG-SIDE STOP: Long position has stop at ${stopPrice} which is >= entry ${entryPrice}. Stop must be BELOW entry for long.`
      };
    }
  } else if (direction === 'short') {
    // Short: stop should be ABOVE entry
    if (stopPrice <= entryPrice) {
      return {
        valid: false,
        error: `WRONG-SIDE STOP: Short position has stop at ${stopPrice} which is <= entry ${entryPrice}. Stop must be ABOVE entry for short.`
      };
    }
  }

  return { valid: true };
}

/**
 * Validate target is on correct side.
 *
 * For LONG: Target must be ABOVE entry price
 * For SHORT: Target must be BELOW entry price
 */
function validateTargetSide(entry, target, direction) {
  const entryPrice = entry.limitPriceCents || entry.decisionPriceCents;
  const targetPrice = target.limitPriceCents;

  if (direction === 'long') {
    // Long: target should be ABOVE entry
    if (targetPrice <= entryPrice) {
      return {
        valid: false,
        error: `WRONG-SIDE TARGET: Long position has target at ${targetPrice} which is <= entry ${entryPrice}. Target must be ABOVE entry for long.`
      };
    }
  } else if (direction === 'short') {
    // Short: target should be BELOW entry
    if (targetPrice >= entryPrice) {
      return {
        valid: false,
        error: `WRONG-SIDE TARGET: Short position has target at ${targetPrice} which is >= entry ${entryPrice}. Target must be BELOW entry for short.`
      };
    }
  }

  return { valid: true };
}

/**
 * Raise alert for wrong-side protective order.
 *
 * CRITICAL: This escalates rather than submitting.
 */
function raiseWrongSideAlert(type, error, entry, protective) {
  const now = clock.now();

  // Log event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'wrong_side_protective',
    'bracket-validator',
    JSON.stringify({
      type,
      error,
      entryClientOrderId: entry.clientOrderId,
      protectiveClientOrderId: protective.clientOrderId,
      entryAction: entry.action,
      protectiveAction: protective.action
    }),
    now
  ]);

  // Send to outbox
  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'critical',
    formatWrongSideAlert(type, error, entry, protective),
    `wrong_side:${entry.clientOrderId}`,
    now
  ]);
}

/**
 * Format wrong-side alert message.
 */
function formatWrongSideAlert(type, error, entry, protective) {
  return [
    `CRITICAL: WRONG-SIDE ${type.toUpperCase()} DETECTED`,
    '',
    error,
    '',
    `Entry: ${entry.action} ${entry.quantity} @ ${entry.decisionPriceCents / 100}`,
    `${type}: ${protective.action} @ ${(protective.stopPriceCents || protective.limitPriceCents) / 100}`,
    '',
    'ORDER NOT SUBMITTED',
    'The bracket validator caught this before submission.',
    '',
    'RUNBOOK: #wrong-side-protective'
  ].join('\n');
}

/**
 * Validate a single stop order against a position.
 */
function validateStopForPosition(position, stopOrder) {
  const direction = position.quantity > 0 ? 'long' : 'short';
  const avgCost = position.avgCostCents;

  return validateStopSide(
    { decisionPriceCents: avgCost },
    stopOrder,
    direction
  );
}

module.exports = {
  validateBracket,
  validateStopSide,
  validateTargetSide,
  validateStopForPosition
};
