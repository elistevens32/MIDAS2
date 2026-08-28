'use strict';

/**
 * Hardcoded Signal Source - Phase 9.1
 *
 * REAL, NOT STUB: This emits real normalized targets (-1.0 to +1.0).
 * It's "hardcoded" in that the signal logic is simple and predetermined,
 * not that it returns a canned value.
 *
 * This is replaced in Phase 10 by the full strategy engine.
 *
 * Signal behavior (for walking skeleton testing):
 * - If flat (position = 0), emit +1.0 (go full long)
 * - If long (position > 0), emit 0.0 (exit to flat)
 * - If short (position < 0), emit 0.0 (exit to flat)
 *
 * This allows testing the complete entry-to-exit cycle.
 */

const clock = require('../core/clock');

// Signal configuration (can be overridden for testing)
let config = {
  // Default: go long when flat, exit when holding
  defaultTarget: 1.0,
  exitTarget: 0.0
};

/**
 * Configure the signal source.
 *
 * @param {Object} newConfig - Configuration
 * @param {number} [newConfig.defaultTarget] - Target when flat
 * @param {number} [newConfig.exitTarget] - Target when holding
 */
function configure(newConfig) {
  if (newConfig.defaultTarget !== undefined) {
    validateTarget(newConfig.defaultTarget, 'defaultTarget');
    config.defaultTarget = newConfig.defaultTarget;
  }
  if (newConfig.exitTarget !== undefined) {
    validateTarget(newConfig.exitTarget, 'exitTarget');
    config.exitTarget = newConfig.exitTarget;
  }
}

/**
 * Validate a normalized target is in range.
 */
function validateTarget(target, name) {
  if (typeof target !== 'number' || target < -1.0 || target > 1.0) {
    throw new Error(`${name} must be a number between -1.0 and +1.0`);
  }
}

/**
 * Evaluate context and return normalized target.
 *
 * REAL LOGIC (not a stub):
 * - Looks at current position
 * - Returns different targets based on state
 *
 * @param {Object} context - Evaluation context
 * @returns {Object} Signal result with normalizedTarget
 */
function evaluate(context) {
  const now = clock.now();
  const position = context.position || { quantity: 0 };

  // Determine current state
  const isFlat = position.quantity === 0;
  const isLong = position.quantity > 0;
  const isShort = position.quantity < 0;

  let normalizedTarget;
  let reason;

  if (isFlat) {
    // No position - enter
    normalizedTarget = config.defaultTarget;
    reason = `Flat position, entering with target ${normalizedTarget}`;
  } else if (isLong) {
    // Long position - exit to flat
    normalizedTarget = config.exitTarget;
    reason = `Long ${position.quantity} shares, exiting to ${normalizedTarget}`;
  } else if (isShort) {
    // Short position - exit to flat
    normalizedTarget = config.exitTarget;
    reason = `Short ${Math.abs(position.quantity)} shares, exiting to ${normalizedTarget}`;
  }

  return {
    normalizedTarget,
    reason,
    evaluatedAt: now,
    positionQty: position.quantity,
    source: 'hardcoded-signal'
  };
}

/**
 * Reset to default configuration (for testing).
 */
function reset() {
  config = {
    defaultTarget: 1.0,
    exitTarget: 0.0
  };
}

/**
 * Get current configuration.
 */
function getConfig() {
  return { ...config };
}

module.exports = {
  evaluate,
  configure,
  reset,
  getConfig
};
