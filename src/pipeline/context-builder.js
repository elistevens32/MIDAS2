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
const db = require('../core/db');
const barStore = require('../data/bar-store');

// Account state - loaded dynamically if available
let accountState = null;
try {
  accountState = require('../broker/account-state');
} catch (e) {
  // Account state module not available yet
}

// Position tracker: MIDAS's own positions (from fills). Injectable for tests.
let positionTracker = require('../positions/tracker');

// Pending quantity source (order manager). Lazy to avoid a require cycle.
let pendingSource = null;
function getPendingSource() {
  if (!pendingSource) pendingSource = require('../orders/order-manager');
  return pendingSource;
}
function setPendingSource(source) {
  pendingSource = source;
}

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
function build({ symbol, conId, barTimestamp, instanceId, bar }) {
  const now = clock.now();

  // Instance: account and params (sizing cap, bracket offsets)
  const instance = getInstance(instanceId);

  // Get closed bars (Phase 9: just 1m for simplicity)
  const bars = getClosedBars(symbol, barTimestamp);

  // Get current position (this instance's, not the account's)
  const position = getCurrentPosition(conId, instanceId);

  // Get account state
  const account = getAccountState();

  return {
    // Identity
    instanceId,
    accountId: instance.accountId,
    enabled: instance.enabled, // read fresh each time: Pause and Start act on the next bar
    symbol,
    conId,

    // Instance parameters and the hard share cap (params.quantity / maxShares)
    params: instance.params,
    maxShares: instance.maxShares,

    // The bar that triggered this evaluation (5-second real-time bar)
    lastBar: bar ? {
      timestampMs: barTimestamp,
      closeCents: Math.round(Number(bar.close) * 100)
    } : null,
    lastPriceCents: bar && Number(bar.close) > 0 ? Math.round(Number(bar.close) * 100) : null,

    // Orders still working for this instance in this contract (signed)
    pendingQuantity: getPendingQuantity(instanceId, conId),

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
function getInstance(instanceId) {
  try {
    const row = db.queryOne('SELECT account_id, params, enabled FROM strategy_instances WHERE id = ?', [instanceId]);
    if (!row) return { accountId: null, params: {}, maxShares: null };
    let params = {};
    try { params = JSON.parse(row.params || '{}'); } catch (e) { params = {}; }
    const cap = Number.isInteger(params.maxShares) ? params.maxShares
      : Number.isInteger(params.quantity) ? params.quantity : null;
    return { accountId: row.account_id, enabled: row.enabled === 1, params: Object.freeze(params), maxShares: cap };
  } catch (err) {
    return { accountId: null, params: {}, maxShares: null };
  }
}

function getPendingQuantity(instanceId, conId) {
  try {
    return getPendingSource().getPendingQuantity(instanceId, conId);
  } catch (err) {
    return 0;
  }
}

function getCurrentPosition(conId, instanceId) {
  if (!positionTracker) {
    // No tracker yet - return flat
    return {
      quantity: 0,
      avgCostCents: 0,
      unrealizedPnlCents: 0
    };
  }

  try {
    const pos = positionTracker.getPosition(conId, instanceId);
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
  positionTracker = require('../positions/tracker');
  pendingSource = null;
}

module.exports = {
  build,
  setPositionTracker,
  setAccountState,
  setPendingSource,
  reset
};
