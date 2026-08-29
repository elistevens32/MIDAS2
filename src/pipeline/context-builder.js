'use strict';

/**
 * Context Builder - Phase 9.1
 *
 * THIN: Minimal context for walking skeleton.
 * Phase 10 expands this to full context.
 *
 * Minimal context includes:
 * - Closed bars (via bar store)
 * - Current position (via position tracker)
 * - Account state (equity for sizing)
 *
 * Standing Constraints applied:
 * - #7: All times UTC via clock.js
 */

const clock = require('../core/clock');
const barStore = require('../data/bar-store');

// Account state - loaded dynamically if available
let accountState = null;
try {
  accountState = require('../broker/account-state');
} catch (e) {
  // Account state module not available yet
}

// Optional: position tracker injected later
let positionTracker = null;

/**
 * Set the position tracker.
 *
 * @param {Object} tracker - Position tracker module
 */
function setPositionTracker(tracker) {
  positionTracker = tracker;
}

/**
 * Build evaluation context.
 *
 * @param {Object} params - Build parameters
 * @param {string} params.symbol - Symbol
 * @param {number} params.conId - Contract ID
 * @param {number} params.barTimestamp - Closed bar timestamp
 * @param {string} params.instanceId - Strategy instance ID
 * @returns {Object} Evaluation context
 */
function build({ symbol, conId, barTimestamp, instanceId }) {
  const now = clock.now();

  // Get closed bars (Phase 9: just 1m for simplicity)
  const bars = getClosedBars(symbol, barTimestamp);

  // Get current position
  const position = getCurrentPosition(conId);

  // Get account state
  const account = getAccountState();

  return {
    // Identity
    instanceId,
    symbol,
    conId,

    // Timing
    now,
    barTimestamp,

    // Market data (minimal for Phase 9)
    bars: {
      m1: bars
    },

    // Current state
    position: {
      quantity: position.quantity,
      avgCostCents: position.avgCostCents,
      unrealizedPnlCents: position.unrealizedPnlCents
    },

    // Account (for sizing)
    account: {
      equityCents: account.equityCents,
      isValid: account.isValid
    },

    // Metadata
    contextBuiltAt: now
  };
}

/**
 * Get closed bars for symbol.
 */
function getClosedBars(symbol, asOfTimestamp) {
  try {
    // Use bar store's getClosedBarsAsOf - the only read path
    return barStore.getClosedBarsAsOf({
      symbol,
      timeframe: '1m',
      asOf: asOfTimestamp,
      count: 100 // Reasonable lookback for Phase 9
    });
  } catch (err) {
    // Fail closed - return empty if bar store fails
    return [];
  }
}

/**
 * Get current position for contract.
 */
function getCurrentPosition(conId) {
  if (!positionTracker) {
    // No tracker yet - return flat
    return {
      quantity: 0,
      avgCostCents: 0,
      unrealizedPnlCents: 0
    };
  }

  try {
    const pos = positionTracker.getPosition(conId);
    if (!pos) {
      return {
        quantity: 0,
        avgCostCents: 0,
        unrealizedPnlCents: 0
      };
    }
    return pos;
  } catch (err) {
    // Fail closed
    return {
      quantity: 0,
      avgCostCents: 0,
      unrealizedPnlCents: 0
    };
  }
}

/**
 * Get account state for sizing.
 */
function getAccountState() {
  if (!accountState) {
    // Account state module not available
    return {
      equityCents: null,
      isValid: false
    };
  }

  try {
    const equity = accountState.getEquityForSizing();
    return {
      equityCents: equity.equityCents,
      isValid: equity.isValid
    };
  } catch (err) {
    // Fail closed - invalid account blocks sizing
    return {
      equityCents: null,
      isValid: false
    };
  }
}

/**
 * Set account state module (for testing or late initialization).
 *
 * @param {Object} module - Account state module
 */
function setAccountState(module) {
  accountState = module;
}

/**
 * Reset (for testing).
 */
function reset() {
  positionTracker = null;
}

module.exports = {
  build,
  setPositionTracker,
  setAccountState,
  reset
};
