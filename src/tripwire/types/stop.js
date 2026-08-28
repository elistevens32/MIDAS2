'use strict';

/**
 * Stop Tripwire Type - Phase 9.7
 *
 * Broker-enforced stop loss.
 * Delegates to the bracket order at IBKR.
 *
 * Executes at the exchange with microsecond precision,
 * and survives MIDAS being dead.
 */

/**
 * Validate stop tripwire parameters.
 *
 * @param {Object} params - Tripwire parameters
 * @param {number} params.stopPriceCents - Stop price in cents
 * @param {number} params.quantity - Order quantity
 * @returns {Object} Validation result
 */
function validate(params) {
  if (!params.stopPriceCents || typeof params.stopPriceCents !== 'number') {
    return { valid: false, error: 'stopPriceCents is required and must be a number' };
  }

  if (params.stopPriceCents <= 0) {
    return { valid: false, error: 'stopPriceCents must be positive' };
  }

  if (!params.quantity || typeof params.quantity !== 'number') {
    return { valid: false, error: 'quantity is required and must be a number' };
  }

  if (params.quantity <= 0) {
    return { valid: false, error: 'quantity must be positive' };
  }

  return { valid: true };
}

/**
 * Get description of stop tripwire.
 *
 * @param {Object} params - Tripwire parameters
 * @returns {string} Human-readable description
 */
function describe(params) {
  return `Stop at $${(params.stopPriceCents / 100).toFixed(2)} for ${params.quantity} shares`;
}

module.exports = {
  type: 'stop',
  enforcedBy: 'broker',
  validate,
  describe
};
