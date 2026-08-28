'use strict';

/**
 * Target Tripwire Type - Phase 9.7
 *
 * Broker-enforced profit target.
 * Delegates to the bracket order at IBKR.
 *
 * Executes at the exchange with microsecond precision,
 * and survives MIDAS being dead.
 */

/**
 * Validate target tripwire parameters.
 *
 * @param {Object} params - Tripwire parameters
 * @param {number} params.targetPriceCents - Target price in cents
 * @param {number} params.quantity - Order quantity
 * @returns {Object} Validation result
 */
function validate(params) {
  if (!params.targetPriceCents || typeof params.targetPriceCents !== 'number') {
    return { valid: false, error: 'targetPriceCents is required and must be a number' };
  }

  if (params.targetPriceCents <= 0) {
    return { valid: false, error: 'targetPriceCents must be positive' };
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
 * Get description of target tripwire.
 *
 * @param {Object} params - Tripwire parameters
 * @returns {string} Human-readable description
 */
function describe(params) {
  return `Target at $${(params.targetPriceCents / 100).toFixed(2)} for ${params.quantity} shares`;
}

module.exports = {
  type: 'target',
  enforcedBy: 'broker',
  validate,
  describe
};
