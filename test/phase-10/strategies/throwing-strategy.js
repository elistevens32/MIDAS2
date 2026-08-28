'use strict';

/**
 * Throwing Strategy - For Phase 10 testing
 *
 * This strategy throws an error for circuit breaker testing.
 */

/**
 * Always throws an error.
 */
function evaluate(context) {
  throw new Error('Strategy failure for testing');
}

module.exports = {
  evaluate
};
