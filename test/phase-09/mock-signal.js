'use strict';

/**
 * Mock Signal Source - For Phase 9 testing
 *
 * Replaces the removed hardcoded-signal.js for Phase 9 tests.
 * Provides the same interface as the original.
 */

let config = {
  defaultTarget: 1.0,
  exitTarget: 0.0
};

function configure(newConfig) {
  if (newConfig.defaultTarget !== undefined) {
    config.defaultTarget = newConfig.defaultTarget;
  }
  if (newConfig.exitTarget !== undefined) {
    config.exitTarget = newConfig.exitTarget;
  }
}

function evaluate(context) {
  const position = context.position || { quantity: 0 };
  const isFlat = position.quantity === 0;

  let normalizedTarget;
  let reason;

  if (isFlat) {
    normalizedTarget = config.defaultTarget;
    reason = `Flat position, entering with target ${normalizedTarget}`;
  } else {
    normalizedTarget = config.exitTarget;
    reason = position.quantity > 0
      ? `Long ${position.quantity} shares, exiting to ${normalizedTarget}`
      : `Short ${Math.abs(position.quantity)} shares, exiting to ${normalizedTarget}`;
  }

  return {
    normalizedTarget,
    reason,
    evaluatedAt: Date.now(),
    positionQty: position.quantity,
    source: 'hardcoded-signal'
  };
}

function reset() {
  config = {
    defaultTarget: 1.0,
    exitTarget: 0.0
  };
}

function getConfig() {
  return { ...config };
}

module.exports = {
  evaluate,
  configure,
  reset,
  getConfig
};
