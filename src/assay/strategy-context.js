'use strict';

/**
 * Strategy Context Builder - Phase 10.1
 *
 * Builds the COMPLETE evaluation context for strategy functions.
 *
 * CRITICAL: The context contains NO CLOCK. Time comes from context.timestamp.
 * A strategy must be structurally unable to read wall time.
 *
 * Context Fields:
 * - timestamp: Bar timestamp (the ONLY time source)
 * - instanceId: Strategy instance identifier
 * - bars: Historical bar data by timeframe
 * - position: Current position state
 * - pendingQuantity: Quantity in pending orders
 * - state: Strategy's persisted state (mutable by strategy)
 * - params: Strategy parameters (frozen, immutable)
 * - instruments: Instrument metadata
 * - session: Session timing info
 * - today: Today's date info (from timestamp, NOT wall clock)
 * - events: Recent events relevant to this instance
 * - lastEvaluationAt: Timestamp of last evaluation
 */

const clock = require('../core/clock');
const barStore = require('../data/bar-store');

// Position tracker - loaded dynamically
let positionTracker = null;

// State manager - loaded dynamically
let stateManager = null;

// Instrument cache
let instrumentCache = null;

// Session calculator
let sessionCalculator = null;

// Default opening drive duration (minutes)
const OPENING_DRIVE_MINUTES = 120;

/**
 * Set the position tracker module.
 * @param {Object} tracker - Position tracker module
 */
function setPositionTracker(tracker) {
  positionTracker = tracker;
}

/**
 * Set the state manager module.
 * @param {Object} manager - State manager module
 */
function setStateManager(manager) {
  stateManager = manager;
}

/**
 * Set the instrument cache module.
 * @param {Object} cache - Instrument cache module
 */
function setInstrumentCache(cache) {
  instrumentCache = cache;
}

/**
 * Set the session calculator module.
 * @param {Object} calculator - Session calculator module
 */
function setSessionCalculator(calculator) {
  sessionCalculator = calculator;
}

/**
 * Build complete strategy evaluation context.
 *
 * @param {Object} params - Build parameters
 * @param {number} params.timestamp - Bar timestamp (the ONLY time source)
 * @param {string} params.instanceId - Strategy instance ID
 * @param {string} params.symbol - Symbol
 * @param {number} params.conId - Contract ID
 * @param {Object} params.instanceConfig - Instance configuration
 * @param {number} [params.lastEvaluationAt] - Previous evaluation timestamp
 * @returns {Object} Frozen strategy context
 */
function build({ timestamp, instanceId, symbol, conId, instanceConfig, lastEvaluationAt }) {
  // Get bars (immutable view)
  const bars = getBars(symbol, timestamp, instanceConfig.timeframes);

  // Get position state
  const position = getPosition(conId);

  // Get pending quantity (orders in flight)
  const pendingQuantity = getPendingQuantity(instanceId, conId);

  // Get strategy state (will be cloned for mutation)
  const state = getState(instanceId);

  // Get params (frozen, immutable)
  const params = Object.freeze({ ...instanceConfig.params });

  // Get instrument metadata
  const instruments = getInstruments(symbol, conId);

  // Build session info from timestamp (NOT wall clock)
  const session = buildSession(timestamp, instruments);

  // Build today info from timestamp (NOT wall clock)
  const today = buildToday(timestamp);

  // Get relevant events
  const events = getEvents(instanceId, timestamp);

  // Build and freeze the context
  const context = {
    // Time source - THE ONLY WAY strategy gets time
    timestamp,

    // Identity
    instanceId,

    // Market data (frozen)
    bars: freezeDeep(bars),

    // Position state (frozen)
    position: Object.freeze({
      quantity: position.quantity,
      avgCostCents: position.avgCostCents,
      unrealizedPnlCents: position.unrealizedPnlCents,
      side: position.quantity > 0 ? 'long' : position.quantity < 0 ? 'short' : 'flat'
    }),

    // Pending orders
    pendingQuantity,

    // Strategy state (mutable by strategy via return value)
    state: cloneState(state),

    // Parameters (immutable)
    params,

    // Instrument info (frozen)
    instruments: Object.freeze(instruments),

    // Session timing (frozen)
    session: Object.freeze(session),

    // Today info derived from timestamp (frozen)
    today: Object.freeze(today),

    // Recent events (frozen)
    events: Object.freeze(events),

    // Last evaluation
    lastEvaluationAt
  };

  // Freeze top level but allow state mutation via return
  return Object.freeze(context);
}

/**
 * Get bars for symbol across timeframes.
 */
function getBars(symbol, asOfTimestamp, timeframes) {
  const bars = {};

  for (const tf of timeframes) {
    try {
      bars[tf] = barStore.getClosedBarsAsOf({
        symbol,
        timeframe: tf,
        asOf: asOfTimestamp,
        limit: 500 // Generous lookback
      });
    } catch (err) {
      // Fail closed - empty bars
      bars[tf] = [];
    }
  }

  return bars;
}

/**
 * Get current position.
 */
function getPosition(conId) {
  if (!positionTracker) {
    return { quantity: 0, avgCostCents: 0, unrealizedPnlCents: 0 };
  }

  try {
    const pos = positionTracker.getPosition(conId);
    return pos || { quantity: 0, avgCostCents: 0, unrealizedPnlCents: 0 };
  } catch (err) {
    return { quantity: 0, avgCostCents: 0, unrealizedPnlCents: 0 };
  }
}

/**
 * Get pending quantity from orders in flight.
 */
function getPendingQuantity(instanceId, conId) {
  // Will be implemented when order manager exposes this
  // For now, return 0
  return 0;
}

/**
 * Get strategy state.
 */
function getState(instanceId) {
  if (!stateManager) {
    return {};
  }

  try {
    return stateManager.getState(instanceId) || {};
  } catch (err) {
    return {};
  }
}

/**
 * Clone state for safe mutation by strategy.
 */
function cloneState(state) {
  if (!state || typeof state !== 'object') {
    return {};
  }
  return JSON.parse(JSON.stringify(state));
}

/**
 * Get instrument metadata.
 */
function getInstruments(symbol, conId) {
  if (!instrumentCache) {
    return {
      symbol,
      conId,
      tickSizeCents: 1,
      multiplier: 1
    };
  }

  try {
    const instrument = instrumentCache.get(conId);
    return instrument || {
      symbol,
      conId,
      tickSizeCents: 1,
      multiplier: 1
    };
  } catch (err) {
    return {
      symbol,
      conId,
      tickSizeCents: 1,
      multiplier: 1
    };
  }
}

/**
 * Build session info from timestamp.
 *
 * CRITICAL: Uses timestamp, NOT wall clock.
 */
function buildSession(timestamp, instruments) {
  if (sessionCalculator) {
    try {
      return sessionCalculator.getSession(timestamp);
    } catch (err) {
      // Fall through to default
    }
  }

  // Default session calculation
  const date = clock.toDate(timestamp);
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();

  // NYSE regular session: 9:30 AM - 4:00 PM ET
  // In UTC (during EST): 14:30 - 21:00
  const marketOpenMinutes = 14 * 60 + 30; // 14:30 UTC
  const marketCloseMinutes = 21 * 60; // 21:00 UTC
  const currentMinutes = hours * 60 + minutes;

  const minutesFromOpen = Math.max(0, currentMinutes - marketOpenMinutes);
  const minutesToClose = Math.max(0, marketCloseMinutes - currentMinutes);

  // Determine session phase
  // NOTE: 'regularHours' matches test-harness.js expectation
  let phase;
  if (currentMinutes < marketOpenMinutes) {
    phase = 'premarket';
  } else if (currentMinutes >= marketCloseMinutes) {
    phase = 'afterhours';
  } else {
    // Any time during market hours is 'regularHours'
    // (strategies can check minutesFromOpen/minutesToClose for finer control)
    phase = 'regularHours';
  }

  // Calculate bars remaining (assuming 1-minute bars)
  const barsRemainingInSession = Math.max(0, minutesToClose);

  return {
    phase,
    minutesFromOpen,
    minutesToClose,
    isHalfDay: false, // Would need calendar lookup
    barsRemainingInSession,
    openingDriveMinutes: OPENING_DRIVE_MINUTES
  };
}

/**
 * Build today info from timestamp.
 *
 * CRITICAL: Derived from timestamp, NOT wall clock.
 */
function buildToday(timestamp) {
  const date = clock.toDate(timestamp);

  return {
    date: date.toISOString().split('T')[0], // YYYY-MM-DD
    dayOfWeek: date.getUTCDay(), // 0=Sunday
    isWeekend: date.getUTCDay() === 0 || date.getUTCDay() === 6,
    timestamp // The source timestamp
  };
}

/**
 * Get relevant events for this instance.
 */
function getEvents(instanceId, timestamp) {
  // Will be populated with fills, state changes, etc.
  return [];
}

/**
 * Deep freeze an object.
 */
function freezeDeep(obj) {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }

  if (Array.isArray(obj)) {
    obj.forEach(freezeDeep);
    return Object.freeze(obj);
  }

  Object.keys(obj).forEach(key => {
    freezeDeep(obj[key]);
  });

  return Object.freeze(obj);
}

/**
 * Reset module state (for testing).
 */
function reset() {
  positionTracker = null;
  stateManager = null;
  instrumentCache = null;
  sessionCalculator = null;
}

module.exports = {
  build,
  setPositionTracker,
  setStateManager,
  setInstrumentCache,
  setSessionCalculator,
  reset,
  OPENING_DRIVE_MINUTES
};
