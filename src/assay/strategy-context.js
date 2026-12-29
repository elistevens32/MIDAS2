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

// Position tracker: MIDAS's own positions from fills (injectable for tests)
let positionTracker = require('../positions/tracker');

// Pending quantity source (order manager); lazy to avoid a require cycle
let pendingSource = null;
function setPendingSource(source) {
  pendingSource = source;
}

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
  const bars = getBars(symbol, timestamp, instanceConfig.timeframes, lookbackBars(instanceConfig.params));

  // Get position state (this instance's)
  const position = getPosition(conId, instanceId);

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

// Closed bars per timeframe a strategy sees unless its params set lookbackBars
const DEFAULT_LOOKBACK_BARS = 500;

function lookbackBars(params) {
  const n = params && params.lookbackBars;
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_LOOKBACK_BARS;
}

/**
 * A year of closed daily bars, newest first. MIDAS does not store daily bars;
 * chart-history loads them from IBKR in the background, so this is empty for
 * the first seconds after a start.
 */
function getDailyBars(symbol, asOf) {
  const dayMs = 24 * 60 * 60 * 1000;
  return require('../data/chart-history').getBars({ symbol, timeframe: '1d', count: 260 }).bars
    .filter(b => b.openTime + dayMs <= asOf)
    .sort((a, b) => b.openTime - a.openTime);
}

/**
 * Get bars for symbol across timeframes (newest first, as the bar store returns them).
 */
function getBars(symbol, asOfTimestamp, timeframes, count = DEFAULT_LOOKBACK_BARS) {
  const bars = {};

  for (const tf of timeframes) {
    try {
      if (tf === '1d') {
        bars[tf] = getDailyBars(symbol, asOfTimestamp);
        continue;
      }
      bars[tf] = barStore.getClosedBarsAsOf({
        symbol,
        timeframe: tf,
        asOf: asOfTimestamp,
        count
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
function getPosition(conId, instanceId) {
  if (!positionTracker) {
    return { quantity: 0, avgCostCents: 0, unrealizedPnlCents: 0 };
  }

  try {
    const pos = positionTracker.getPosition(conId, instanceId);
    return pos || { quantity: 0, avgCostCents: 0, unrealizedPnlCents: 0 };
  } catch (err) {
    return { quantity: 0, avgCostCents: 0, unrealizedPnlCents: 0 };
  }
}

/**
 * Get pending quantity from orders in flight.
 */
function getPendingQuantity(instanceId, conId) {
  // Signed remaining quantity on working (non-protective) orders.
  // CONTROL_STRATEGY_GAPS Bug 3: an entry still working must not be read as
  // "stopped out". This used to return 0 unconditionally.
  try {
    const source = pendingSource || require('../orders/order-manager');
    return source.getPendingQuantity(instanceId, conId);
  } catch (err) {
    return 0;
  }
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

  // Default session calculation in New York time (handles daylight saving;
  // the old version assumed EST all year, so during EDT the session ran an
  // hour late). Weekends are 'closed'. Holidays and early closes are NOT
  // known here (needs the trading calendar).
  const et = toNewYorkParts(timestamp);
  const marketOpenMinutes = 9 * 60 + 30;
  const marketCloseMinutes = 16 * 60;
  const currentMinutes = et.hour * 60 + et.minute;

  const minutesFromOpen = Math.max(0, currentMinutes - marketOpenMinutes);
  const minutesToClose = Math.max(0, marketCloseMinutes - currentMinutes);

  // NOTE: 'regularHours' matches test-harness.js expectation
  let phase;
  if (et.weekday === 0 || et.weekday === 6) {
    phase = 'closed';
  } else if (currentMinutes < marketOpenMinutes) {
    phase = 'premarket';
  } else if (currentMinutes >= marketCloseMinutes) {
    phase = 'afterhours';
  } else {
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
const NY_FORMAT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hourCycle: 'h23',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit'
});
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/**
 * New York wall-clock parts for a UTC timestamp (pure: no clock access).
 */
function toNewYorkParts(timestamp) {
  const parts = {};
  for (const p of NY_FORMAT.formatToParts(new Date(timestamp))) parts[p.type] = p.value;
  return {
    weekday: WEEKDAYS[parts.weekday],
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute)
  };
}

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
  positionTracker = require('../positions/tracker');
  pendingSource = null;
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
  setPendingSource,
  toNewYorkParts,
  lookbackBars,
  reset,
  OPENING_DRIVE_MINUTES
};
