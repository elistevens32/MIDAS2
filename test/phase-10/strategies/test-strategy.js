'use strict';

/**
 * Test Strategy - For Phase 10 testing
 *
 * A simple pure function strategy for testing.
 */

/**
 * Pure function evaluate.
 * Returns +1.0 when flat, 0.0 when holding.
 *
 * @param {Object} context - Strategy context
 * @returns {Object} { targetPosition, nextState }
 */
function evaluate(context) {
  const currentPosition = context.position?.quantity || 0;
  const state = context.state || {};

  // Simple logic: go long when flat, exit when holding
  let targetPosition;
  if (currentPosition === 0) {
    targetPosition = 1.0;
  } else {
    targetPosition = 0.0;
  }

  // Track evaluation count in state
  const evalCount = (state.evalCount || 0) + 1;

  return {
    targetPosition,
    nextState: {
      evalCount,
      lastTimestamp: context.timestamp,
      lastPosition: currentPosition
    }
  };
}

module.exports = {
  evaluate
};
