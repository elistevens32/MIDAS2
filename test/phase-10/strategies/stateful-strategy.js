'use strict';

/**
 * Stateful Strategy - For Phase 10 testing
 *
 * A strategy that uses state to track bar count.
 */

/**
 * Pure function evaluate with state tracking.
 */
function evaluate(context) {
  const state = context.state || {};
  const barCount = (state.barCount || 0) + 1;
  const params = context.params || {};
  const entryThreshold = params.entryThreshold || 3;

  // Enter after N bars, exit after 2*N bars
  let targetPosition;
  if (barCount < entryThreshold) {
    targetPosition = 0.0;
  } else if (barCount < entryThreshold * 2) {
    targetPosition = 1.0;
  } else {
    targetPosition = 0.0;
  }

  return {
    targetPosition,
    nextState: {
      barCount,
      lastTimestamp: context.timestamp
    }
  };
}

module.exports = {
  evaluate
};
