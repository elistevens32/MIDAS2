'use strict';

/**
 * Market Data Type Verification - Phase 5.4
 *
 * Detects when IBKR silently degrades to delayed market data.
 *
 * Critical invariant:
 * - Market data type other than live escalates to reduce_only immediately
 * - IBKR degrades SILENTLY; we must actively detect this
 *
 * Market Data Types (from IBKR API):
 * - 1 = Live (streaming)
 * - 2 = Frozen (last trading day)
 * - 3 = Delayed (15-20 min delay)
 * - 4 = Delayed-Frozen (delayed + frozen)
 *
 * Standing Constraints applied:
 * - #7: All times UTC via clock.js
 */

const db = require('../core/db');
const clock = require('../core/clock');
const tradingModes = require('../safety/trading-modes');

const MARKET_DATA_TYPES = {
  LIVE: 1,
  FROZEN: 2,
  DELAYED: 3,
  DELAYED_FROZEN: 4
};

const MARKET_DATA_TYPE_NAMES = {
  1: 'live',
  2: 'frozen',
  3: 'delayed',
  4: 'delayed_frozen'
};

const DELAYED_DATA_CAUSE_KEY = 'market_data_delayed';

// Current state
let currentType = null;
let lastCheckedAt = null;
let expectedType = MARKET_DATA_TYPES.LIVE;

/**
 * Configure the expected market data type.
 *
 * @param {Object} config - Configuration
 * @param {number} config.expectedType - Expected market data type (default: 1=live)
 */
function configure(config = {}) {
  if (config.expectedType !== undefined) {
    expectedType = config.expectedType;
  }
}

/**
 * Get the current market data type.
 *
 * @returns {Object} { type, typeName, lastCheckedAt }
 */
function getStatus() {
  return {
    type: currentType,
    typeName: currentType !== null ? MARKET_DATA_TYPE_NAMES[currentType] : 'unknown',
    expectedType,
    expectedTypeName: MARKET_DATA_TYPE_NAMES[expectedType],
    isLive: currentType === MARKET_DATA_TYPES.LIVE,
    isExpected: currentType === expectedType,
    lastCheckedAt
  };
}

/**
 * Update the market data type from IBKR callback.
 *
 * Called when reqMarketDataType returns or when we receive
 * a market data type indication from the API.
 *
 * @param {number} dataType - Market data type from IBKR
 * @returns {Object} Result with escalated flag
 */
function updateType(dataType) {
  const now = clock.now();
  const previousType = currentType;

  currentType = dataType;
  lastCheckedAt = now;

  // Log the type change
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'market_data_type',
    'market-data-type',
    JSON.stringify({
      previousType,
      newType: dataType,
      typeName: MARKET_DATA_TYPE_NAMES[dataType],
      expectedType
    }),
    now
  ]);

  // Check if escalation needed
  if (dataType !== expectedType) {
    const reason = dataType === MARKET_DATA_TYPES.DELAYED
      ? 'Market data degraded to DELAYED (15-20 min delay)'
      : dataType === MARKET_DATA_TYPES.FROZEN
        ? 'Market data degraded to FROZEN (last trading day)'
        : dataType === MARKET_DATA_TYPES.DELAYED_FROZEN
          ? 'Market data degraded to DELAYED-FROZEN'
          : `Market data type ${dataType} is not expected type ${expectedType}`;

    // Escalate immediately
    tradingModes.raiseCause({
      causeKey: DELAYED_DATA_CAUSE_KEY,
      mode: 'reduce_only',
      sourceModule: 'market-data-type',
      detail: reason,
      clearCondition: `Market data type returns to ${MARKET_DATA_TYPE_NAMES[expectedType]}`
    });

    return {
      escalated: true,
      previousType,
      newType: dataType,
      reason
    };
  }

  // Clear escalation if type is now expected
  if (previousType !== null && previousType !== expectedType && dataType === expectedType) {
    tradingModes.clearCause({
      causeKey: DELAYED_DATA_CAUSE_KEY,
      clearedBy: 'system:market-data-type',
      reason: `Market data type returned to ${MARKET_DATA_TYPE_NAMES[expectedType]}`
    });

    return {
      escalated: false,
      cleared: true,
      previousType,
      newType: dataType
    };
  }

  return {
    escalated: false,
    previousType,
    newType: dataType
  };
}

/**
 * Check if market data is currently live.
 *
 * @returns {boolean} True if live
 */
function isLive() {
  return currentType === MARKET_DATA_TYPES.LIVE;
}

/**
 * Check if market data is currently acceptable (matches expected).
 *
 * @returns {Object} { acceptable, reason }
 */
function isAcceptable() {
  if (currentType === null) {
    return {
      acceptable: false,
      reason: 'Market data type unknown'
    };
  }

  if (currentType !== expectedType) {
    return {
      acceptable: false,
      reason: `Market data is ${MARKET_DATA_TYPE_NAMES[currentType]}, expected ${MARKET_DATA_TYPE_NAMES[expectedType]}`
    };
  }

  return {
    acceptable: true,
    reason: null
  };
}

/**
 * Reset state (for testing).
 */
function reset() {
  currentType = null;
  lastCheckedAt = null;
  expectedType = MARKET_DATA_TYPES.LIVE;
}

module.exports = {
  // Configuration
  configure,
  reset,

  // State
  getStatus,
  updateType,
  isLive,
  isAcceptable,

  // Constants
  MARKET_DATA_TYPES,
  MARKET_DATA_TYPE_NAMES,
  DELAYED_DATA_CAUSE_KEY
};
