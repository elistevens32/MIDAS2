'use strict';

/**
 * Expected Classifier - Phase 6.2
 *
 * Classifies breaks that match registered expectations.
 *
 * CRITICAL INVARIANTS:
 * - Exact match required. Near-miss is NOT a match.
 * - 300 shares expected, 299 observed = escalate, not match.
 * - Expired expectations escalate.
 * - Already-consumed expectations escalate.
 *
 * Pre-registration is NOT the only path to non-genuine classification.
 * The classifier chain does not consult expectations.js before dispatching.
 */

const { CLASSIFICATION } = require('../break-classifier');
const expectations = require('../expectations');

const name = 'expected';

/**
 * Classify a break as expected or null.
 *
 * @param {Object} breakData - The break to classify
 * @returns {Object|null} Classification result or null if not expected
 */
function classify(breakData) {
  // Only applies to position breaks
  if (breakData.type !== 'position') {
    return null;
  }

  // Calculate the actual quantity delta
  const quantityDelta = breakData.brokerValue - breakData.localValue;

  // Find matching expectation. Broker ahead of MIDAS by the expected change,
  // or (Hookup H1.6) MIDAS ahead of the broker by exactly a fill it applied in
  // the last 30 s: the order manager books a fill the moment IBKR reports it,
  // so a broker position snapshot taken a moment earlier lags by that fill.
  const change = { accountId: breakData.accountId, symbol: breakData.symbol, conId: breakData.conId };
  const match = expectations.findMatch({ ...change, quantityDelta })
    || (quantityDelta !== 0 ? expectations.findMatch({ ...change, quantityDelta: -quantityDelta }) : null);

  // No match = not expected
  // This includes near-misses (300 expected, 299 observed)
  if (!match) {
    return null;
  }

  // Check if expectation is already consumed
  if (expectations.isConsumed(match.id)) {
    // Already consumed - this is a NEW break, not the expected one
    // Do NOT classify as expected - let it fall through to genuine
    return null;
  }

  // Check if expectation has expired
  if (expectations.isExpired(match.id)) {
    // Expired - the change happened too late
    // Do NOT classify as expected - let it fall through to genuine
    return null;
  }

  // Mark the expectation as consumed
  // (consumer should pass reconciliation ID later, but mark consumed now)
  expectations.consume(match.id, null);

  return {
    classification: CLASSIFICATION.EXPECTED,
    reason: `Matches expectation ${match.id}: ${match.source} for ${match.expected_quantity_delta} shares`,
    expectationId: match.id
  };
}

module.exports = {
  name,
  classify
};
