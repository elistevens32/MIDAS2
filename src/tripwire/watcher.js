'use strict';

/**
 * Tripwire Watcher - Phase 9.7
 *
 * Evaluates MIDAS-enforced tripwires continuously.
 * ONE LOOP over a FLAT LIST (not one monitor per position).
 *
 * Broker-enforced tripwires (stop, target) execute at the exchange.
 * MIDAS-enforced tripwires (elapsed_time) are evaluated here.
 *
 * When a tripwire fires, it produces a reduce-only intent that flows
 * through the full order path.
 */

const clock = require('../core/clock');
const registry = require('./registry');

// Type evaluators
const typeEvaluators = new Map();

// Callback for firing tripwires
let fireCallback = null;

/**
 * Register a type evaluator.
 *
 * @param {string} type - Tripwire type
 * @param {Function} evaluator - Function(tripwire, context) => { shouldFire, reason }
 */
function registerEvaluator(type, evaluator) {
  typeEvaluators.set(type, evaluator);
}

/**
 * Set the fire callback.
 *
 * Called when a tripwire fires. Should produce a reduce-only intent.
 *
 * @param {Function} callback - Function(tripwire, fireReason)
 */
function setFireCallback(callback) {
  fireCallback = callback;
}

/**
 * Evaluate all MIDAS-enforced tripwires.
 *
 * Called from the tick loop. One loop over a FLAT LIST.
 *
 * @param {Object} context - Current market context
 * @returns {Object} Evaluation result
 */
function evaluate(context) {
  const now = clock.now();

  // Get ALL MIDAS-enforced tripwires as a FLAT LIST
  const tripwires = registry.getMIDASEnforced();

  const results = {
    evaluated: 0,
    fired: 0,
    errors: 0,
    details: []
  };

  // ONE LOOP - not one monitor per position
  for (const tripwire of tripwires) {
    results.evaluated++;

    try {
      const evaluator = typeEvaluators.get(tripwire.type);
      if (!evaluator) {
        // Skip unknown types (should not happen if registered properly)
        continue;
      }

      // Evaluate
      const evalResult = evaluator(tripwire, {
        ...context,
        now
      });

      if (evalResult.shouldFire) {
        // Fire the tripwire
        registry.fire(tripwire.id, evalResult.reason);
        results.fired++;

        results.details.push({
          tripwireId: tripwire.id,
          type: tripwire.type,
          positionId: tripwire.positionId,
          fired: true,
          reason: evalResult.reason
        });

        // Invoke fire callback to produce reduce-only intent
        if (fireCallback) {
          fireCallback(tripwire, evalResult.reason);
        }
      }
    } catch (err) {
      results.errors++;
      results.details.push({
        tripwireId: tripwire.id,
        type: tripwire.type,
        error: err.message
      });
    }
  }

  return results;
}

/**
 * Evaluate elapsed_time tripwires.
 *
 * Default evaluator for elapsed_time type.
 */
function evaluateElapsedTime(tripwire, context) {
  const params = tripwire.params;
  const expiresAt = params.expiresAt;

  if (context.now >= expiresAt) {
    const holdDuration = context.now - tripwire.armed_at;
    const holdDays = (holdDuration / (24 * 60 * 60 * 1000)).toFixed(2);

    return {
      shouldFire: true,
      reason: `Position held for ${holdDays} days, max duration reached`
    };
  }

  return { shouldFire: false };
}

/**
 * Initialize watcher with default evaluators.
 */
function init() {
  // Register elapsed_time evaluator
  registerEvaluator('elapsed_time', evaluateElapsedTime);
}

/**
 * Reset watcher (for testing).
 */
function reset() {
  typeEvaluators.clear();
  fireCallback = null;
}

/**
 * Get watcher status.
 */
function getStatus() {
  const tripwires = registry.getMIDASEnforced();

  return {
    registeredEvaluators: Array.from(typeEvaluators.keys()),
    hasFireCallback: fireCallback !== null,
    activeTripwiresCount: tripwires.length
  };
}

module.exports = {
  init,
  reset,
  evaluate,
  registerEvaluator,
  setFireCallback,
  getStatus,

  // Default evaluators (exported for testing)
  evaluateElapsedTime
};
