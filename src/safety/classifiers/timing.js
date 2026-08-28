'use strict';

/**
 * Timing Classifier - Phase 6.2
 *
 * Classifies breaks that may be due to timing (in-flight transactions).
 *
 * A break is classified as TIMING if:
 * - The broker value is within the envelope (accounting for working orders)
 * - There are working orders that could explain the difference
 *
 * CRITICAL: With no working orders, the envelope collapses to exactly localQty.
 * Any mismatch in a quiet period is immediately non-timing.
 */

const { CLASSIFICATION } = require('../break-classifier');

const name = 'timing';

/**
 * Classify a break as timing or null.
 *
 * @param {Object} breakData - The break to classify
 * @returns {Object|null} Classification result or null if not timing
 */
function classify(breakData) {
  // Only applies to position breaks
  if (breakData.type !== 'position') {
    return null;
  }

  // Check if there are working orders
  const hasWorkingOrders = (breakData.workingBuy > 0) || (breakData.workingSell > 0);

  // CRITICAL: No working orders means no timing excuse
  // Envelope collapses to exactly localQty
  if (!hasWorkingOrders) {
    // Any mismatch in a quiet period is immediately non-timing
    return null;
  }

  // The break has already been detected by the reconciler.
  // Our job is to classify if working orders could explain the difference.
  const brokerValue = breakData.brokerValue;
  const localValue = breakData.localValue;
  const diff = brokerValue - localValue;

  // If we have buys working and broker shows more than local, could be timing
  if (breakData.workingBuy > 0 && diff > 0 && diff <= breakData.workingBuy) {
    return {
      classification: CLASSIFICATION.TIMING,
      reason: `Broker ahead by ${diff} shares, ${breakData.workingBuy} buy shares working`
    };
  }

  // If we have sells working and broker shows less than local, could be timing
  if (breakData.workingSell > 0 && diff < 0 && Math.abs(diff) <= breakData.workingSell) {
    return {
      classification: CLASSIFICATION.TIMING,
      reason: `Broker behind by ${Math.abs(diff)} shares, ${breakData.workingSell} sell shares working`
    };
  }

  // Doesn't match timing pattern
  return null;
}

module.exports = {
  name,
  classify
};
