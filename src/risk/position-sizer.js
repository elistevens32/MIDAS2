'use strict';

/**
 * Position Sizer - Phase 9.2
 *
 * THIN (NOT STUB): Real formula, uses actual account equity.
 * A stub would return 1; this uses a real sizing calculation.
 *
 * For Phase 9, equity input is from account state.
 * Phase 12 expands to full risk-based sizing.
 *
 * Formula (simplified for Phase 9):
 * targetShares = (equity * riskPercent / stopDistanceCents) * normalizedTarget
 *
 * For walking skeleton, we use a simpler formula:
 * maxShares = equity / pricePerShare
 * targetShares = maxShares * normalizedTarget
 */

const clock = require('../core/clock');

// Configuration (sensible defaults)
let config = {
  // Maximum position as fraction of equity (0.1 = 10%)
  maxPositionPercent: 0.10,

  // Minimum shares to trade (below this, no action)
  minShares: 1,

  // Default price per share in cents (for estimation when no price available)
  defaultPriceCents: 10000, // $100

  // Fixed equity override for testing (null = use account state)
  fixedEquityCents: null
};

/**
 * Configure the sizer.
 *
 * @param {Object} newConfig - Configuration
 */
function configure(newConfig) {
  if (newConfig.maxPositionPercent !== undefined) {
    if (newConfig.maxPositionPercent <= 0 || newConfig.maxPositionPercent > 1) {
      throw new Error('maxPositionPercent must be > 0 and <= 1');
    }
    config.maxPositionPercent = newConfig.maxPositionPercent;
  }

  if (newConfig.minShares !== undefined) {
    if (newConfig.minShares < 1) {
      throw new Error('minShares must be >= 1');
    }
    config.minShares = Math.floor(newConfig.minShares);
  }

  if (newConfig.defaultPriceCents !== undefined) {
    config.defaultPriceCents = newConfig.defaultPriceCents;
  }

  if (newConfig.fixedEquityCents !== undefined) {
    config.fixedEquityCents = newConfig.fixedEquityCents;
  }
}

/**
 * Calculate position size.
 *
 * REAL FORMULA (not a stub):
 * 1. Get equity from account state (or fixed value for testing)
 * 2. Calculate max position in shares
 * 3. Apply normalized target
 * 4. Round to whole shares
 * 5. Calculate delta from current position
 *
 * @param {Object} context - Evaluation context
 * @param {Object} signal - Signal with normalizedTarget
 * @returns {Object} Sizing result
 */
function calculate(context, signal) {
  const now = clock.now();

  // Get equity
  const equityCents = getEquity(context);
  if (equityCents === null) {
    return {
      valid: false,
      reason: 'No valid equity available',
      targetShares: 0,
      currentShares: context.position?.quantity || 0,
      deltaShares: 0
    };
  }

  // Get estimated price
  const priceCents = getEstimatedPrice(context);

  // Calculate max shares we could hold
  // maxValue = equity * maxPositionPercent
  // maxShares = maxValue / pricePerShare
  // params.maxPositionPercent overrides the global share of equity per position
  const params = context.params || {};
  const maxPositionPercent = params.maxPositionPercent > 0 && params.maxPositionPercent <= 1
    ? params.maxPositionPercent : config.maxPositionPercent;
  const maxValueCents = equityCents * maxPositionPercent;
  const maxShares = Math.floor(maxValueCents / priceCents);

  // Apply normalized target (-1.0 to +1.0)
  // normalizedTarget of 1.0 = full long position
  // normalizedTarget of -1.0 = full short position
  // normalizedTarget of 0.5 = half position
  const normalizedTarget = signal.normalizedTarget;
  const sizedTargetShares = Math.trunc(maxShares * normalizedTarget);

  // Hard cap (e.g. the Control instance's 10 shares). Applied AFTER the
  // sizer so the sizer is still exercised and logged; only the cap is traded.
  const cap = Number.isInteger(context.maxShares) && context.maxShares > 0 ? context.maxShares : null;
  let targetShares = cap !== null
    ? Math.sign(sizedTargetShares) * Math.min(Math.abs(sizedTargetShares), cap)
    : sizedTargetShares;

  // Get current position
  const currentShares = context.position?.quantity || 0;

  // A strategy that sizes its own trades (signal.shares, from the distance to
  // its stop) gets that many, never more than the limits above.
  if (Number.isInteger(signal.shares) && signal.shares > 0) {
    targetShares = Math.sign(targetShares) * Math.min(Math.abs(targetShares), signal.shares);
  }

  // params.noAdds: once in, keep the size. An add has no stop or target of its
  // own, and a half-filled stop would otherwise be bought back.
  if (params.noAdds === true && currentShares !== 0 && Math.sign(normalizedTarget) === Math.sign(currentShares)) {
    targetShares = currentShares;
  }

  // Calculate delta
  const deltaShares = targetShares - currentShares;

  // Check minimum threshold
  if (Math.abs(deltaShares) < config.minShares) {
    return {
      valid: true,
      targetShares,
      currentShares,
      deltaShares: 0, // Below minimum, no action
      reason: `Delta ${deltaShares} below minimum ${config.minShares}`,
      sizing: {
        equityCents,
        maxShares,
        normalizedTarget,
        priceCents,
        sizedTargetShares,
        capShares: cap
      }
    };
  }

  return {
    valid: true,
    targetShares,
    currentShares,
    deltaShares,
    sizing: {
      equityCents,
      maxShares,
      normalizedTarget,
      priceCents
    }
  };
}

/**
 * Get equity for sizing.
 *
 * Uses fixed equity if configured (for testing),
 * otherwise uses account state.
 *
 * @param {Object} context - Evaluation context
 * @returns {number|null} Equity in cents
 */
function getEquity(context) {
  // Use fixed equity if configured (for Phase 9 testing)
  if (config.fixedEquityCents !== null) {
    return config.fixedEquityCents;
  }

  // Use account state
  if (context.account && context.account.isValid) {
    return context.account.equityCents;
  }

  return null;
}

/**
 * Get estimated price for sizing.
 *
 * Uses last bar close if available, otherwise default.
 *
 * @param {Object} context - Evaluation context
 * @returns {number} Price in cents
 */
function getEstimatedPrice(context) {
  if (Number.isInteger(context.lastPriceCents) && context.lastPriceCents > 0) {
    return context.lastPriceCents;
  }
  // Try to get from bars
  if (context.bars && context.bars.m1 && context.bars.m1.length > 0) {
    const lastBar = require('../pipeline/bar-utils').latestM1(context);
    if (lastBar && lastBar.closeCents) {
      return lastBar.closeCents;
    }
  }

  return config.defaultPriceCents;
}

/**
 * Reset to default configuration (for testing).
 */
function reset() {
  config = {
    maxPositionPercent: 0.10,
    minShares: 1,
    defaultPriceCents: 10000,
    fixedEquityCents: null
  };
}

/**
 * Get current configuration.
 */
function getConfig() {
  return { ...config };
}

module.exports = {
  calculate,
  configure,
  reset,
  getConfig
};
