'use strict';

/**
 * Order Pacer - Phase 8.5
 *
 * Rate-limits order submissions to the broker while ensuring:
 * - Exit orders JUMP the queue ahead of entries (Standing Constraint 18)
 * - Queue depth is bounded with alert on overflow
 * - Orders are re-validated before submission if state changed while queued
 *
 * Rate limiting prevents hitting IBKR's order rate limits and
 * gives time for each order to be properly journaled and tracked.
 *
 * CRITICAL: The MIDAS_NO_TRADE guard is applied at submission time.
 * When MIDAS_NO_TRADE=true, the guard THROWS before any order can
 * reach the IBKR socket.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const noTradeGuard = require('../broker/no-trade-guard');
const journal = require('./journal');
const exposureLedger = require('../risk/exposure-ledger');

// Default configuration
const DEFAULT_CONFIG = Object.freeze({
  // Orders per second
  rateLimit: 10,

  // Maximum queue depth before alerting
  maxQueueDepth: 100,

  // Minimum interval between submissions (ms)
  minIntervalMs: 100
});

// Order priorities (lower = higher priority)
const PRIORITIES = Object.freeze({
  EXIT: 0,      // Exit orders always first
  PROTECTIVE: 1, // Stop losses, profit targets
  ENTRY: 2      // New position entries
});

// Queue states
const QUEUE_STATE = Object.freeze({
  QUEUED: 'queued',
  PROCESSING: 'processing',
  SUBMITTED: 'submitted',
  CANCELLED: 'cancelled',
  FAILED: 'failed'
});

// In-memory queue (persists for session only - orders should be re-queued on restart)
let queue = [];
let lastSubmitTime = 0;
let config = { ...DEFAULT_CONFIG };
let submitCallback = null; // Function to call to actually submit
let validateCallback = null; // Function to validate order before submission

/**
 * Initialize the pacer with configuration.
 *
 * @param {Object} options - Pacer configuration
 * @param {number} [options.rateLimit] - Orders per second
 * @param {number} [options.maxQueueDepth] - Maximum queue depth
 * @param {Function} [options.onSubmit] - Callback to submit order
 * @param {Function} [options.onValidate] - Callback to validate order
 */
function init(options = {}) {
  if (options.rateLimit) {
    config.rateLimit = options.rateLimit;
    config.minIntervalMs = Math.floor(1000 / options.rateLimit);
  }

  if (options.maxQueueDepth) {
    config.maxQueueDepth = options.maxQueueDepth;
  }

  if (options.onSubmit) {
    submitCallback = options.onSubmit;
  }

  if (options.onValidate) {
    validateCallback = options.onValidate;
  }
}

/**
 * Reset the pacer (for testing).
 */
function reset() {
  stopDrain();
  sentTimes = [];
  queue = [];
  lastSubmitTime = 0;
  config = { ...DEFAULT_CONFIG };
  submitCallback = null;
  validateCallback = null;
}

/**
 * Determine the priority of an order.
 *
 * Exit orders get highest priority (Standing Constraint 18).
 *
 * @param {Object} order - Order to prioritize
 * @returns {number} Priority value (lower = higher priority)
 */
function getPriority(order) {
  // Exit orders (closing positions)
  if (order.isExit || order.type === 'exit' || order.intent === 'close') {
    return PRIORITIES.EXIT;
  }

  // Protective orders (stops, profit targets)
  if (order.isProtective || order.orderType === 'STP' || order.orderType === 'STP LMT') {
    return PRIORITIES.PROTECTIVE;
  }

  // Everything else is entry priority
  return PRIORITIES.ENTRY;
}

/**
 * Enqueue an order for submission.
 *
 * Exit orders are inserted at the front of their priority level.
 *
 * @param {Object} order - Order to enqueue
 * @param {string} order.clientOrderId - Unique order ID
 * @param {Object} order.intent - Order details
 * @param {boolean} [order.isExit] - Whether this is an exit order
 * @param {boolean} [order.isProtective] - Whether this is a protective order
 * @returns {Object} Enqueue result
 */
function enqueue(order) {
  if (!order.clientOrderId) {
    throw new Error('clientOrderId is required');
  }

  // Check if already queued
  const existing = queue.find(q => q.clientOrderId === order.clientOrderId);
  if (existing) {
    return {
      enqueued: false,
      reason: 'already_queued',
      position: queue.indexOf(existing)
    };
  }

  const priority = getPriority(order);
  const queuedAt = clock.now();

  const queueItem = {
    clientOrderId: order.clientOrderId,
    order,
    priority,
    queuedAt,
    state: QUEUE_STATE.QUEUED,
    stateVersion: order.stateVersion || 0, // For re-validation
    attempts: 0
  };

  // Insert based on priority (lower priority value = earlier position)
  let insertIndex = queue.length;
  for (let i = 0; i < queue.length; i++) {
    if (queue[i].priority > priority) {
      insertIndex = i;
      break;
    }
  }

  queue.splice(insertIndex, 0, queueItem);

  // Check queue depth
  if (queue.length > config.maxQueueDepth) {
    raiseQueueDepthAlert();
  }

  return {
    enqueued: true,
    position: insertIndex,
    queueDepth: queue.length,
    priority
  };
}

/**
 * Dequeue the next order ready for submission.
 *
 * Respects rate limiting.
 *
 * @param {Object} options - Dequeue options
 * @param {boolean} [options.skipRateLimit=false] - Skip rate limiting (for testing)
 * @returns {Object|null} Next order or null if rate limited
 */
function dequeue({ skipRateLimit = false } = {}) {
  if (queue.length === 0) {
    return null;
  }

  if (!skipRateLimit) {
    const now = clock.now(); // Use clock.now() for testability
    const timeSinceLastSubmit = now - lastSubmitTime;

    if (timeSinceLastSubmit < config.minIntervalMs) {
      return null; // Rate limited
    }

    lastSubmitTime = now;
  }

  // Find first queued item
  const index = queue.findIndex(q => q.state === QUEUE_STATE.QUEUED);
  if (index === -1) {
    return null;
  }

  const item = queue[index];
  item.state = QUEUE_STATE.PROCESSING;
  item.processedAt = clock.now();

  return item;
}

/**
 * Mark an order as submitted.
 *
 * @param {string} clientOrderId - Order ID
 */
function markSubmitted(clientOrderId) {
  const index = queue.findIndex(q => q.clientOrderId === clientOrderId);
  if (index !== -1) {
    queue[index].state = QUEUE_STATE.SUBMITTED;
    queue[index].submittedAt = clock.now();
  }
}

/**
 * Mark an order as failed.
 *
 * CRITICAL: Also cleans up journal and exposure reservation.
 * This is called on ANY submission failure:
 * - MIDAS_NO_TRADE rejection
 * - Validation failure
 * - Submit error
 * - Broker rejection
 *
 * Without cleanup:
 * - Journal entries stay in_flight=1 (orphaned)
 * - Exposure reservations stay active (blocking future entries)
 *
 * @param {string} clientOrderId - Order ID
 * @param {string} reason - Failure reason
 */
function markFailed(clientOrderId, reason) {
  const index = queue.findIndex(q => q.clientOrderId === clientOrderId);
  if (index !== -1) {
    queue[index].state = QUEUE_STATE.FAILED;
    queue[index].failedAt = clock.now();
    queue[index].failReason = reason;
  }

  // Clean up journal entry - mark as rejected so in_flight=0
  // This is idempotent - safe to call even if no journal entry exists
  try {
    journal.confirmOutcome({
      clientOrderId,
      outcome: journal.OUTCOMES.REJECTED
    });
  } catch (err) {
    // Log but don't throw - queue state update is primary
    console.error(`[Pacer] Failed to confirm journal rejection for ${clientOrderId}:`, err.message);
  }

  // Release exposure reservation if one exists
  // This is idempotent - safe to call even if no reservation exists
  try {
    exposureLedger.releaseByOrderId(clientOrderId, reason);
  } catch (err) {
    // Log but don't throw - queue state update is primary
    console.error(`[Pacer] Failed to release exposure for ${clientOrderId}:`, err.message);
  }
}

/**
 * Cancel a queued order.
 *
 * Also cleans up journal entry and exposure reservation.
 * The order was journaled before being queued, so cancellation
 * must mark the journal as cancelled and release any exposure.
 *
 * @param {string} clientOrderId - Order ID
 * @returns {boolean} True if cancelled
 */
function cancel(clientOrderId) {
  const index = queue.findIndex(q => q.clientOrderId === clientOrderId);
  if (index === -1) {
    return false;
  }

  if (queue[index].state !== QUEUE_STATE.QUEUED) {
    return false; // Can only cancel queued orders
  }

  queue[index].state = QUEUE_STATE.CANCELLED;
  queue[index].cancelledAt = clock.now();

  // Clean up journal entry - mark as cancelled
  try {
    journal.confirmOutcome({
      clientOrderId,
      outcome: journal.OUTCOMES.CANCELLED
    });
  } catch (err) {
    console.error(`[Pacer] Failed to confirm journal cancellation for ${clientOrderId}:`, err.message);
  }

  // Release exposure reservation if exists
  try {
    exposureLedger.releaseByOrderId(clientOrderId, 'cancelled_before_submit');
  } catch (err) {
    console.error(`[Pacer] Failed to release exposure for ${clientOrderId}:`, err.message);
  }

  return true;
}

/**
 * Remove completed/failed/cancelled items from queue.
 */
function cleanup() {
  const terminalStates = [
    QUEUE_STATE.SUBMITTED,
    QUEUE_STATE.CANCELLED,
    QUEUE_STATE.FAILED
  ];

  queue = queue.filter(q => !terminalStates.includes(q.state));
}

/**
 * Process the queue (call from tick loop).
 *
 * @returns {Object} Process result
 */
async function process() {
  const item = dequeue();
  if (!item) {
    return { processed: false, reason: 'empty_or_rate_limited' };
  }

  // Re-validate if validation callback is set
  if (validateCallback) {
    try {
      const valid = await validateCallback(item.order);
      if (!valid) {
        markFailed(item.clientOrderId, 'validation_failed');
        return { processed: true, result: 'validation_failed', clientOrderId: item.clientOrderId };
      }
    } catch (err) {
      markFailed(item.clientOrderId, `validation_error: ${err.message}`);
      return { processed: true, result: 'validation_error', clientOrderId: item.clientOrderId };
    }
  }

  // MIDAS_NO_TRADE guard - HARD BLOCK at the adapter boundary (Phase 0.2)
  // This check happens right before any order would reach the broker socket.
  // When active, it THROWS - orders cannot reach IBKR under any circumstances.
  try {
    noTradeGuard.assertTradingAllowed({
      clientOrderId: item.clientOrderId,
      symbol: item.order.symbol,
      action: item.order.action
    });
  } catch (err) {
    markFailed(item.clientOrderId, err.message);
    return {
      processed: true,
      result: 'blocked_no_trade',
      clientOrderId: item.clientOrderId,
      error: err.message
    };
  }

  // Submit order
  if (submitCallback) {
    try {
      await submitCallback(item.order);
      markSubmitted(item.clientOrderId);
      return { processed: true, result: 'submitted', clientOrderId: item.clientOrderId };
    } catch (err) {
      item.attempts++;
      markFailed(item.clientOrderId, err.message);
      return { processed: true, result: 'submit_error', clientOrderId: item.clientOrderId, error: err.message };
    }
  }

  // No submit callback - just mark as submitted (for testing)
  markSubmitted(item.clientOrderId);
  return { processed: true, result: 'submitted', clientOrderId: item.clientOrderId };
}

/**
 * Get current queue depth.
 *
 * @returns {number} Number of items in queue
 */
function getQueueDepth() {
  return queue.filter(q => q.state === QUEUE_STATE.QUEUED).length;
}

/**
 * Get total queue size (including processing).
 *
 * @returns {number} Total items
 */
function getTotalSize() {
  return queue.length;
}

/**
 * Get queue status for monitoring.
 *
 * @returns {Object} Queue status
 */
function getStatus() {
  const counts = {
    [QUEUE_STATE.QUEUED]: 0,
    [QUEUE_STATE.PROCESSING]: 0,
    [QUEUE_STATE.SUBMITTED]: 0,
    [QUEUE_STATE.CANCELLED]: 0,
    [QUEUE_STATE.FAILED]: 0
  };

  for (const item of queue) {
    if (counts[item.state] !== undefined) {
      counts[item.state]++;
    }
  }

  return {
    depth: counts[QUEUE_STATE.QUEUED],
    queued: counts[QUEUE_STATE.QUEUED],
    processing: counts[QUEUE_STATE.PROCESSING],
    submitted: counts[QUEUE_STATE.SUBMITTED],
    cancelled: counts[QUEUE_STATE.CANCELLED],
    failed: counts[QUEUE_STATE.FAILED],
    total: queue.length,
    maxDepth: config.maxQueueDepth,
    rateLimit: config.rateLimit
  };
}

/**
 * Get queued orders for inspection.
 *
 * @returns {Array<Object>} Queued items
 */
function getQueued() {
  return queue
    .filter(q => q.state === QUEUE_STATE.QUEUED)
    .map(q => ({
      clientOrderId: q.clientOrderId,
      priority: q.priority,
      queuedAt: q.queuedAt,
      position: queue.indexOf(q)
    }));
}

/**
 * Raise alert for queue depth exceeded.
 */
function raiseQueueDepthAlert() {
  const now = clock.now();

  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'warning',
    formatQueueDepthAlert(),
    'pacer:queue_depth_exceeded',
    now
  ]);

  // Log event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'queue_depth_exceeded',
    'pacer',
    JSON.stringify({
      currentDepth: queue.length,
      maxDepth: config.maxQueueDepth
    }),
    now
  ]);
}

/**
 * Format queue depth alert message.
 *
 * @returns {string} Alert message
 */
function formatQueueDepthAlert() {
  return [
    'PACER QUEUE DEPTH EXCEEDED',
    '',
    `Current: ${queue.length} orders`,
    `Maximum: ${config.maxQueueDepth}`,
    '',
    'WHAT HAPPENED:',
    'Order queue has exceeded maximum depth.',
    'Orders are backing up faster than they can be submitted.',
    '',
    'WHAT TO DO:',
    '1. Check broker connection status',
    '2. Check for strategies generating excessive orders',
    '3. Consider increasing rate limit if broker allows',
    '',
    'RUNBOOK: #queue-depth-exceeded'
  ].join('\n');
}

/**
 * Check if an exit order would jump ahead of entries.
 * Used for testing exit priority.
 *
 * @param {Object} exitOrder - Exit order to check
 * @returns {boolean} True if it would jump ahead
 */
function wouldJumpQueue(exitOrder) {
  const exitPriority = getPriority({ ...exitOrder, isExit: true });
  const firstEntryIndex = queue.findIndex(q =>
    q.state === QUEUE_STATE.QUEUED && q.priority > exitPriority
  );

  return firstEntryIndex > 0;
}

// ═══════════════════════════════════════════════════════════════════════════
// Hookup H2.2: windowed dispatch for the order manager.
// The order manager enqueues one item per order group (a bracket stays one
// item) with item.order.dispatch() doing the actual send. dispatchReady()
// sends queued items, highest priority first, while the last windowMs holds
// fewer than rateLimit messages. Cancels bypass the queue but are counted
// (noteMessages) so the total message rate stays inside IBKR's limit.
// ═══════════════════════════════════════════════════════════════════════════

const WINDOW_MS = 1000;
let sentTimes = [];
let drainTimer = null;

function pruneWindow(now) {
  // Clock moved backwards (test clocks, NTP step): the window means nothing.
  if (sentTimes.length && sentTimes[sentTimes.length - 1] > now) sentTimes = [];
  const cutoff = now - WINDOW_MS;
  while (sentTimes.length && sentTimes[0] <= cutoff) sentTimes.shift();
}

function noteMessages(count = 1) {
  const now = clock.now();
  for (let i = 0; i < count; i++) sentTimes.push(now);
}

/** Room for `size` more messages in the current window? A group larger than
 *  the whole limit may go when the window is empty. */
function hasRoom(size = 1) {
  pruneWindow(clock.now());
  if (sentTimes.length === 0) return true;
  return sentTimes.length + size <= config.rateLimit;
}

/** Send queued items while the window has room. Synchronous. */
function dispatchReady() {
  const sent = [];
  for (;;) {
    const item = queue.find(q => q.state === QUEUE_STATE.QUEUED);
    if (!item) break;
    const size = item.order.messageCount || 1;
    if (!hasRoom(size)) break;
    item.state = QUEUE_STATE.PROCESSING;
    item.processedAt = clock.now();
    noteMessages(size);
    try {
      if (typeof item.order.dispatch === 'function') item.order.dispatch();
      item.state = QUEUE_STATE.SUBMITTED;
      item.submittedAt = clock.now();
    } catch (err) {
      item.state = QUEUE_STATE.FAILED;
      item.failedAt = clock.now();
      item.failReason = err.message;
    }
    sent.push(item.clientOrderId);
  }
  cleanup();
  return sent;
}

/** Drop a queued item without touching journal or exposure (the order
 *  manager owns those for dispatch items). */
function withdraw(clientOrderId) {
  const item = queue.find(q => q.clientOrderId === clientOrderId && q.state === QUEUE_STATE.QUEUED);
  if (!item) return false;
  item.state = QUEUE_STATE.CANCELLED;
  item.cancelledAt = clock.now();
  cleanup();
  return true;
}

function startDrain(intervalMs = 50) {
  if (drainTimer) return;
  drainTimer = setInterval(() => {
    try { dispatchReady(); } catch (err) { console.error('[Pacer] drain failed:', err.message); }
  }, intervalMs);
  if (drainTimer.unref) drainTimer.unref();
}

function stopDrain() {
  if (drainTimer) clearInterval(drainTimer);
  drainTimer = null;
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // Queue operations
  enqueue,
  dequeue,
  cancel,
  process,
  cleanup,

  // Status queries
  getQueueDepth,
  getTotalSize,
  getStatus,
  getQueued,

  // H2.2 windowed dispatch
  dispatchReady,
  withdraw,
  hasRoom,
  noteMessages,
  startDrain,
  stopDrain,

  // Completion markers
  markSubmitted,
  markFailed,

  // Testing utilities
  getPriority,
  wouldJumpQueue,

  // Constants
  PRIORITIES,
  QUEUE_STATE,
  DEFAULT_CONFIG
};
