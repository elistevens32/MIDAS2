'use strict';

/**
 * Async Strategy - For Phase 10 testing
 *
 * This strategy uses async/await and should be REJECTED at load time.
 */

/**
 * ASYNC evaluate - THIS SHOULD BE REJECTED
 */
async function evaluate(context) {
  await new Promise(resolve => setTimeout(resolve, 1));
  return {
    targetPosition: 0.0,
    nextState: {}
  };
}

module.exports = {
  evaluate
};
