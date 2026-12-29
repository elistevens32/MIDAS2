'use strict';

/**
 * Subscription Manager - Phase 7.1
 *
 * ONE subscription per symbol using reqHistoricalData with keepUpToDate=true.
 * Backfill and live streaming share one code path - making divergence
 * structurally impossible.
 *
 * Key design:
 * - Reference-counted subscriptions across instances
 * - Timestamp normalization to UTC occurs HERE (single location)
 * - Rejects bars without unambiguous timestamps
 */

const db = require('../core/db');
const clock = require('../core/clock');
const barStore = require('./bar-store');
const aggregator = require('./aggregator');
const barEvents = require('./bar-events');

// Subscription states
const SUBSCRIPTION_STATE = Object.freeze({
  PENDING: 'pending',
  BACKFILLING: 'backfilling',
  STREAMING: 'streaming',
  ERROR: 'error',
  CANCELLED: 'cancelled'
});

// Active subscriptions: symbol -> subscription info
const subscriptions = new Map();

// Request ID counter
let nextRequestId = 1;

// Data quality (H5.3): looks at a backfill bar before it overwrites a stored
// one. Returns true when it has dealt with the bar itself.
let backfillReviewer = null;

// Configuration
let config = {
  // Broker callback (injected)
  requestHistoricalData: null,
  cancelHistoricalData: null,

  // Default lookback for backfill
  defaultLookbackDays: 5,

  // Bar settle wait (ms after bar close before processing)
  barSettleWaitMs: 2000
};

/**
 * Initialize the subscription manager.
 *
 * @param {Object} options - Options
 * @param {Function} options.requestHistoricalData - IBKR reqHistoricalData wrapper
 * @param {Function} options.cancelHistoricalData - IBKR cancelHistoricalData wrapper
 */
function init(options = {}) {
  if (options.requestHistoricalData) {
    config.requestHistoricalData = options.requestHistoricalData;
  }
  if (options.cancelHistoricalData) {
    config.cancelHistoricalData = options.cancelHistoricalData;
  }
  if (options.defaultLookbackDays) {
    config.defaultLookbackDays = options.defaultLookbackDays;
  }
  if (options.barSettleWaitMs !== undefined) {
    config.barSettleWaitMs = options.barSettleWaitMs;
  }
}

/**
 * Register the backfill reviewer (data-quality, H5.3); null removes it.
 *
 * @param {Function|null} fn - (barData) => boolean handled
 */
function setBackfillReviewer(fn) {
  backfillReviewer = typeof fn === 'function' ? fn : null;
}

/**
 * Reset the subscription manager (for testing).
 */
function reset() {
  subscriptions.clear();
  nextRequestId = 1;
  config = {
    requestHistoricalData: null,
    cancelHistoricalData: null,
    defaultLookbackDays: 5,
    barSettleWaitMs: 2000
  };
}

/**
 * Subscribe to a symbol's 1m bars.
 *
 * Uses keepUpToDate=true for continuous streaming after backfill.
 *
 * @param {Object} params - Subscription parameters
 * @param {string} params.symbol - Symbol
 * @param {number} params.conId - Contract ID
 * @param {string} params.instanceId - Requesting instance ID
 * @param {number} [params.lookbackDays] - Days to backfill
 * @returns {Object} Subscription result
 */
function subscribe({ symbol, conId, instanceId, lookbackDays }) {
  if (!symbol || !conId) {
    throw new Error('symbol and conId are required');
  }
  if (!instanceId) {
    throw new Error('instanceId is required');
  }

  const existing = subscriptions.get(symbol);

  if (existing) {
    // Add reference
    if (!existing.instances.has(instanceId)) {
      existing.instances.add(instanceId);
      existing.refCount++;
    }

    // Never started (no connection at the time) or died on an error: start it
    // again, so one bad session does not leave the symbol without bars forever.
    if (config.requestHistoricalData &&
        (existing.state === SUBSCRIPTION_STATE.PENDING || existing.state === SUBSCRIPTION_STATE.ERROR)) {
      existing.requestId = nextRequestId++;
      startSubscription(existing, lookbackDays || config.defaultLookbackDays);
    }

    return {
      subscribed: true,
      isNew: false,
      requestId: existing.requestId,
      state: existing.state
    };
  }

  // Create new subscription
  const requestId = nextRequestId++;
  const subscription = {
    symbol,
    conId,
    requestId,
    instances: new Set([instanceId]),
    refCount: 1,
    state: SUBSCRIPTION_STATE.PENDING,
    subscribedAt: clock.now(),
    lastBarTime: null,
    barsReceived: 0,
    errors: []
  };

  subscriptions.set(symbol, subscription);

  // Start the subscription if broker callback is available
  if (config.requestHistoricalData) {
    startSubscription(subscription, lookbackDays || config.defaultLookbackDays);
  }

  return {
    subscribed: true,
    isNew: true,
    requestId,
    state: subscription.state
  };
}

/**
 * Start the actual subscription with the broker.
 */
function startSubscription(subscription, lookbackDays) {
  subscription.state = SUBSCRIPTION_STATE.BACKFILLING;

  const durationStr = `${lookbackDays} D`;

  try {
    config.requestHistoricalData({
      reqId: subscription.requestId,
      contract: {
        conId: subscription.conId,
        symbol: subscription.symbol,
        secType: 'STK',
        exchange: 'SMART',
        currency: 'USD'
      },
      endDateTime: '', // Empty = now
      durationStr,
      barSizeSetting: '1 min',
      whatToShow: 'TRADES',
      useRTH: 0, // Include extended hours
      formatDate: 2, // Unix timestamp
      keepUpToDate: true // Continuous streaming
    });

    logEvent({
      type: 'subscription_started',
      symbol: subscription.symbol,
      requestId: subscription.requestId,
      lookbackDays
    });
  } catch (err) {
    subscription.state = SUBSCRIPTION_STATE.ERROR;
    subscription.errors.push({
      time: clock.now(),
      message: err.message
    });

    logEvent({
      type: 'subscription_error',
      symbol: subscription.symbol,
      requestId: subscription.requestId,
      error: err.message
    });
  }
}

/**
 * Unsubscribe an instance from a symbol.
 *
 * @param {Object} params - Parameters
 * @param {string} params.symbol - Symbol
 * @param {string} params.instanceId - Instance ID
 * @returns {Object} Result
 */
function unsubscribe({ symbol, instanceId }) {
  const subscription = subscriptions.get(symbol);

  if (!subscription) {
    return { unsubscribed: false, reason: 'not_found' };
  }

  subscription.instances.delete(instanceId);
  subscription.refCount--;

  if (subscription.refCount <= 0) {
    // No more references, cancel subscription
    if (config.cancelHistoricalData) {
      config.cancelHistoricalData(subscription.requestId);
    }

    subscription.state = SUBSCRIPTION_STATE.CANCELLED;
    subscriptions.delete(symbol);

    logEvent({
      type: 'subscription_cancelled',
      symbol,
      requestId: subscription.requestId
    });

    return { unsubscribed: true, cancelled: true };
  }

  return { unsubscribed: true, cancelled: false, remainingRefs: subscription.refCount };
}

/**
 * Handle incoming bar from broker.
 *
 * THIS IS THE SINGLE INGRESS POINT - timestamp normalization happens here.
 *
 * @param {Object} params - Bar data from broker
 * @param {number} params.reqId - Request ID
 * @param {Object} params.bar - IBKR bar object
 * @param {string} params.bar.time - Bar timestamp
 * @param {number} params.bar.open - Open price
 * @param {number} params.bar.high - High price
 * @param {number} params.bar.low - Low price
 * @param {number} params.bar.close - Close price
 * @param {number} params.bar.volume - Volume
 * @param {number} [params.bar.wap] - VWAP
 * @param {number} [params.bar.count] - Tick count
 * @returns {Object} Result
 */
function handleBar({ reqId, bar }) {
  // Find subscription by request ID
  let subscription = null;
  for (const sub of subscriptions.values()) {
    if (sub.requestId === reqId) {
      subscription = sub;
      break;
    }
  }

  if (!subscription) {
    return { handled: false, reason: 'unknown_request_id' };
  }

  // Parse and normalize timestamp to UTC
  const openTime = normalizeTimestamp(bar.time);
  if (openTime === null) {
    logEvent({
      type: 'bar_rejected',
      symbol: subscription.symbol,
      reason: 'invalid_timestamp',
      rawTime: bar.time
    });
    return { handled: false, reason: 'invalid_timestamp' };
  }

  // Convert prices to cents
  const barData = {
    symbol: subscription.symbol,
    conId: subscription.conId,
    timeframe: '1m',
    openTime,
    open: Math.round(bar.open * 100),
    high: Math.round(bar.high * 100),
    low: Math.round(bar.low * 100),
    close: Math.round(bar.close * 100),
    volume: bar.volume > 0 ? bar.volume : 0, // IBKR sends -1 (or nothing) for a minute without trades
    vwap: bar.wap ? Math.round(bar.wap * 100) : null,
    barCount: bar.count || null,
    source: subscription.state === SUBSCRIPTION_STATE.BACKFILLING ? 'backfill' : 'live'
  };

  // Store the bar (a re-fetched bar that differs from the stored one is
  // decided by the data-quality reviewer instead)
  const reviewed = barData.source === 'backfill' && backfillReviewer ? backfillReviewer(barData) : false;
  if (!reviewed) barStore.storeBar(barData);

  // Update subscription state
  subscription.lastBarTime = openTime;
  subscription.barsReceived++;

  // Data quality (H5): every stored bar counts as a sign of life
  barEvents.emitBar({ symbol: subscription.symbol, timeframe: '1m', openTime, source: barData.source });

  // If still backfilling and we receive current bars, transition to streaming
  const now = clock.now();
  const oneMinuteMs = 60 * 1000;
  if (subscription.state === SUBSCRIPTION_STATE.BACKFILLING) {
    // If bar is recent (within last few minutes), we're streaming
    if (openTime >= now - (3 * oneMinuteMs)) {
      subscription.state = SUBSCRIPTION_STATE.STREAMING;

      logEvent({
        type: 'backfill_complete',
        symbol: subscription.symbol,
        barsReceived: subscription.barsReceived
      });
    }
  }

  // Aggregate to higher timeframes if this completes any
  const aggregateResult = aggregator.aggregateAllPending({
    symbol: subscription.symbol,
    conId: subscription.conId,
    upToTime: openTime + oneMinuteMs
  });

  return {
    handled: true,
    symbol: subscription.symbol,
    openTime,
    aggregations: aggregateResult
  };
}

/**
 * Normalize timestamp to UTC epoch milliseconds.
 *
 * THIS IS THE SINGLE LOCATION FOR TIMESTAMP NORMALIZATION.
 *
 * @param {string|number} timestamp - Raw timestamp from broker
 * @returns {number|null} UTC epoch ms or null if invalid
 */
function normalizeTimestamp(timestamp) {
  // IBKR format with formatDate=2 is Unix timestamp in seconds
  if (typeof timestamp === 'number') {
    // Assume it's seconds if small enough
    if (timestamp < 10000000000) {
      return timestamp * 1000;
    }
    // Already in milliseconds
    return timestamp;
  }

  if (typeof timestamp === 'string') {
    // Try to parse as number (Unix timestamp)
    const parsed = parseInt(timestamp, 10);
    if (!isNaN(parsed)) {
      if (parsed < 10000000000) {
        return parsed * 1000;
      }
      return parsed;
    }

    // Try ISO format
    const date = clock.toDate(timestamp);
    if (!isNaN(date.getTime())) {
      return date.getTime();
    }
  }

  // Invalid timestamp
  return null;
}

/**
 * Handle historical data end signal from broker.
 *
 * @param {number} reqId - Request ID
 */
function handleHistoricalDataEnd(reqId) {
  for (const subscription of subscriptions.values()) {
    if (subscription.requestId === reqId) {
      if (subscription.state === SUBSCRIPTION_STATE.BACKFILLING) {
        subscription.state = SUBSCRIPTION_STATE.STREAMING;

        logEvent({
          type: 'backfill_complete',
          symbol: subscription.symbol,
          barsReceived: subscription.barsReceived
        });
      }
      break;
    }
  }
}

/**
 * Handle error from broker.
 *
 * @param {Object} params - Error info
 * @param {number} params.reqId - Request ID
 * @param {number} params.code - Error code
 * @param {string} params.message - Error message
 */
function handleError({ reqId, code, message }) {
  for (const subscription of subscriptions.values()) {
    if (subscription.requestId === reqId) {
      subscription.errors.push({
        time: clock.now(),
        code,
        message
      });

      logEvent({
        type: 'subscription_error',
        symbol: subscription.symbol,
        requestId: reqId,
        code,
        message
      });

      // Certain errors mean subscription is dead
      if (code === 162 || code === 200) { // Historical data farm disconnected, security not found
        subscription.state = SUBSCRIPTION_STATE.ERROR;
      }

      break;
    }
  }
}

/**
 * Get subscription status for a symbol.
 *
 * @param {string} symbol - Symbol
 * @returns {Object|null} Subscription status or null
 */
function getSubscriptionStatus(symbol) {
  const subscription = subscriptions.get(symbol);
  if (!subscription) {
    return null;
  }

  return {
    symbol: subscription.symbol,
    conId: subscription.conId,
    requestId: subscription.requestId,
    state: subscription.state,
    refCount: subscription.refCount,
    instances: Array.from(subscription.instances),
    subscribedAt: subscription.subscribedAt,
    lastBarTime: subscription.lastBarTime,
    barsReceived: subscription.barsReceived,
    errorCount: subscription.errors.length
  };
}

/**
 * Get all active subscriptions.
 *
 * @returns {Array<Object>} All subscription statuses
 */
function getAllSubscriptions() {
  const result = [];
  for (const symbol of subscriptions.keys()) {
    result.push(getSubscriptionStatus(symbol));
  }
  return result;
}

/**
 * Check if a symbol is currently subscribed.
 *
 * @param {string} symbol - Symbol
 * @returns {boolean} True if subscribed
 */
function isSubscribed(symbol) {
  return subscriptions.has(symbol);
}

/**
 * Check if a symbol is streaming (backfill complete).
 *
 * @param {string} symbol - Symbol
 * @returns {boolean} True if streaming
 */
function isStreaming(symbol) {
  const subscription = subscriptions.get(symbol);
  return subscription !== null && subscription !== undefined &&
         subscription.state === SUBSCRIPTION_STATE.STREAMING;
}

/**
 * Re-establish all subscriptions after reconnect.
 *
 * @returns {Object} Result with counts
 */
function reestablishAll() {
  let reestablished = 0;
  let failed = 0;

  for (const subscription of subscriptions.values()) {
    if (subscription.state === SUBSCRIPTION_STATE.ERROR ||
        subscription.state === SUBSCRIPTION_STATE.CANCELLED) {
      // Skip dead subscriptions
      continue;
    }

    try {
      // Get new request ID
      subscription.requestId = nextRequestId++;
      subscription.state = SUBSCRIPTION_STATE.PENDING;
      subscription.barsReceived = 0;

      // Only backfill gap, not full history
      const gapDays = subscription.lastBarTime
        ? Math.ceil((clock.now() - subscription.lastBarTime) / (24 * 60 * 60 * 1000)) + 1
        : config.defaultLookbackDays;

      if (config.requestHistoricalData) {
        startSubscription(subscription, Math.min(gapDays, config.defaultLookbackDays));
      }

      reestablished++;
    } catch (err) {
      failed++;
      subscription.state = SUBSCRIPTION_STATE.ERROR;
      subscription.errors.push({
        time: clock.now(),
        message: `Reestablish failed: ${err.message}`
      });
    }
  }

  logEvent({
    type: 'subscriptions_reestablished',
    reestablished,
    failed
  });

  return { reestablished, failed };
}

/**
 * Log event to database.
 */
function logEvent(eventData) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, ['subscription', 'subscription-manager', JSON.stringify(eventData), now]);
}

module.exports = {
  // Lifecycle
  init,
  reset,
  setBackfillReviewer,

  // Subscription management
  subscribe,
  unsubscribe,

  // Event handlers
  handleBar,
  handleHistoricalDataEnd,
  handleError,

  // Status
  getSubscriptionStatus,
  getAllSubscriptions,
  isSubscribed,
  isStreaming,

  // Recovery
  reestablishAll,

  // Utilities
  normalizeTimestamp,

  // Constants
  SUBSCRIPTION_STATE
};
