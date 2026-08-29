'use strict';

/**
 * Durability module - Phase 1
 *
 * Flush triggers for write-behind batching:
 * - Batch size threshold
 * - Interval timer
 * - Before any write-through operation
 * - On graceful shutdown
 * - Before a mode change
 *
 * Write-through paths (synchronous):
 * - Order journal, mode/causes, exposure reservations
 * - Order state transitions, expected position changes
 * - System state, tripwires
 *
 * Write-behind paths (batched):
 * - Decision log, pipeline metrics, bars
 * - System health, IBKR messages, connection events
 */

const resourceRegistry = require('./resource-registry');

let config = {
  batchSize: 100,
  flushIntervalMs: 5000
};

// Batches for write-behind paths
const batches = {
  decisionLog: [],
  pipelineMetrics: [],
  bars: [],
  systemHealth: [],
  ibkrMessages: [],
  connectionEvents: []
};

// Flush handlers for each batch type
const flushHandlers = new Map();

// Flush lock to prevent concurrent flushes
let flushing = false;

// Callback for logging (set by init)
let logCallback = null;

/**
 * Initialize the durability module.
 *
 * @param {Object} [options] - Configuration options
 * @param {number} [options.batchSize=100] - Maximum items before flush
 * @param {number} [options.flushIntervalMs=5000] - Maximum time between flushes
 * @param {Function} [options.onLog] - Logging callback
 */
function init(options = {}) {
  config = {
    batchSize: options.batchSize || 100,
    flushIntervalMs: options.flushIntervalMs || 5000
  };
  logCallback = options.onLog || null;

  // Start the flush interval timer
  startFlushTimer();
}

/**
 * Start the periodic flush timer.
 */
function startFlushTimer() {
  resourceRegistry.registerInterval(
    'durability-flush-timer',
    () => {
      flushAll('interval');
    },
    config.flushIntervalMs
  );
}

/**
 * Stop the periodic flush timer.
 */
function stopFlushTimer() {
  resourceRegistry.clearInterval('durability-flush-timer');
}

/**
 * Register a flush handler for a batch type.
 *
 * @param {string} batchType - Batch type name
 * @param {Function} handler - Handler function that receives array of items
 */
function registerFlushHandler(batchType, handler) {
  if (typeof handler !== 'function') {
    throw new Error('Flush handler must be a function');
  }
  flushHandlers.set(batchType, handler);
}

/**
 * Queue an item for write-behind batching.
 *
 * @param {string} batchType - Batch type (e.g., 'decisionLog', 'bars')
 * @param {Object} item - Item to queue
 */
function queue(batchType, item) {
  if (!batches[batchType]) {
    throw new Error(`Unknown batch type: ${batchType}`);
  }

  batches[batchType].push(item);

  // Check if batch size threshold reached
  if (batches[batchType].length >= config.batchSize) {
    flushBatch(batchType, 'batch_size');
  }
}

/**
 * Flush a specific batch.
 *
 * @param {string} batchType - Batch type to flush
 * @param {string} [reason='manual'] - Reason for flush
 * @returns {number} Number of items flushed
 */
function flushBatch(batchType, reason = 'manual') {
  if (!batches[batchType]) {
    throw new Error(`Unknown batch type: ${batchType}`);
  }

  const items = batches[batchType];
  if (items.length === 0) {
    return 0;
  }

  // Get and clear the batch atomically
  const toFlush = items.splice(0, items.length);

  // Get the handler
  const handler = flushHandlers.get(batchType);
  if (handler) {
    try {
      handler(toFlush);
      log(`Flushed ${toFlush.length} items from ${batchType} (${reason})`);
    } catch (err) {
      // Re-queue items on failure
      batches[batchType].unshift(...toFlush);
      log(`Flush failed for ${batchType}: ${err.message}`, 'error');
      throw err;
    }
  } else {
    log(`No flush handler for ${batchType}, ${toFlush.length} items discarded`, 'warn');
  }

  return toFlush.length;
}

/**
 * Flush all batches.
 *
 * @param {string} [reason='manual'] - Reason for flush
 * @returns {Object} Counts of items flushed per batch type
 */
function flushAll(reason = 'manual') {
  if (flushing) {
    log('Flush already in progress, skipping', 'warn');
    return {};
  }

  flushing = true;
  const counts = {};

  try {
    for (const batchType of Object.keys(batches)) {
      try {
        counts[batchType] = flushBatch(batchType, reason);
      } catch (err) {
        counts[batchType] = 0;
        // Continue flushing other batches even if one fails
      }
    }
  } finally {
    flushing = false;
  }

  return counts;
}

/**
 * Flush before a write-through operation.
 * Called before any synchronous write to ensure consistency.
 */
function flushBeforeWriteThrough() {
  flushAll('before_write_through');
}

/**
 * Flush before a mode change.
 * Ensures all pending writes are persisted before mode transitions.
 */
function flushBeforeModeChange() {
  flushAll('before_mode_change');
}

/**
 * Flush on shutdown.
 * Called during graceful shutdown.
 *
 * @returns {Promise<Object>} Flush counts
 */
async function flushOnShutdown() {
  stopFlushTimer();
  return flushAll('shutdown');
}

/**
 * Get batch sizes.
 *
 * @returns {Object} Current batch sizes
 */
function getBatchSizes() {
  const sizes = {};
  for (const [type, items] of Object.entries(batches)) {
    sizes[type] = items.length;
  }
  return sizes;
}

/**
 * Get total pending items across all batches.
 *
 * @returns {number} Total pending items
 */
function getTotalPending() {
  let total = 0;
  for (const items of Object.values(batches)) {
    total += items.length;
  }
  return total;
}

/**
 * Get durability status.
 *
 * @returns {Object} Status object
 */
function getStatus() {
  return {
    config: { ...config },
    batchSizes: getBatchSizes(),
    totalPending: getTotalPending(),
    flushing,
    registeredHandlers: Array.from(flushHandlers.keys())
  };
}

/**
 * Clear all batches without flushing.
 * For testing only.
 */
function clearAll() {
  for (const batchType of Object.keys(batches)) {
    batches[batchType].length = 0;
  }
}

/**
 * Reset the module state.
 * For testing only.
 */
function reset() {
  stopFlushTimer();
  clearAll();
  flushHandlers.clear();
  flushing = false;
  logCallback = null;
}

/**
 * Internal logging helper.
 *
 * @param {string} message - Log message
 * @param {string} [level='info'] - Log level
 */
function log(message, level = 'info') {
  if (logCallback) {
    logCallback(message, level);
  } else if (process.env.NODE_ENV !== 'test') {
    console[level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'log'](
      `[DURABILITY] ${message}`
    );
  }
}

module.exports = {
  init,
  startFlushTimer,
  stopFlushTimer,
  registerFlushHandler,
  queue,
  flushBatch,
  flushAll,
  flushBeforeWriteThrough,
  flushBeforeModeChange,
  flushOnShutdown,
  getBatchSizes,
  getTotalPending,
  getStatus,
  clearAll,
  reset
};
