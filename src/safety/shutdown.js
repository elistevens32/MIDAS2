'use strict';

/**
 * Graceful Shutdown Handler - Phase 8.7
 *
 * Handles SIGTERM/SIGINT gracefully:
 * - Drains in-flight orders (waits for journal confirmation)
 * - Cancels pending pacer queue items
 * - Closes database connections cleanly
 * - Logs shutdown reason and timing
 *
 * CRITICAL: Exits NEVER blocked. If shutdown takes too long,
 * we force exit after timeout, accepting potential orphans.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const resourceRegistry = require('../core/resource-registry');

// Shutdown states
const SHUTDOWN_STATE = Object.freeze({
  RUNNING: 'running',
  DRAINING: 'draining',
  CLOSING: 'closing',
  COMPLETED: 'completed',
  FORCED: 'forced'
});

// Default configuration
const DEFAULT_CONFIG = Object.freeze({
  // Maximum time to wait for graceful drain (ms)
  drainTimeoutMs: 30000,

  // Maximum time for final cleanup (ms)
  cleanupTimeoutMs: 5000,

  // Polling interval for drain check (ms)
  pollIntervalMs: 100
});

// Module state
let state = SHUTDOWN_STATE.RUNNING;
let shutdownStartTime = null;
let shutdownReason = null;
let shutdownSignal = null;
let config = { ...DEFAULT_CONFIG };

// Callbacks
let getInFlightCountFn = null;
let cancelPendingFn = null;
let closeConnectionsFn = null;
let onShutdownCompleteFn = null;

// Signal handlers installed
let handlersInstalled = false;

/**
 * Initialize shutdown handler with callbacks.
 *
 * @param {Object} options - Options
 * @param {Function} [options.getInFlightCount] - Get number of in-flight orders
 * @param {Function} [options.cancelPending] - Cancel pending pacer items
 * @param {Function} [options.closeConnections] - Close broker/db connections
 * @param {Function} [options.onShutdownComplete] - Called when shutdown complete
 */
function init(options = {}) {
  if (options.getInFlightCount) getInFlightCountFn = options.getInFlightCount;
  if (options.cancelPending) cancelPendingFn = options.cancelPending;
  if (options.closeConnections) closeConnectionsFn = options.closeConnections;
  if (options.onShutdownComplete) onShutdownCompleteFn = options.onShutdownComplete;

  if (options.drainTimeoutMs) config.drainTimeoutMs = options.drainTimeoutMs;
  if (options.cleanupTimeoutMs) config.cleanupTimeoutMs = options.cleanupTimeoutMs;
  if (options.pollIntervalMs) config.pollIntervalMs = options.pollIntervalMs;
}

/**
 * Reset shutdown handler (for testing).
 */
function reset() {
  state = SHUTDOWN_STATE.RUNNING;
  shutdownStartTime = null;
  shutdownReason = null;
  shutdownSignal = null;
  config = { ...DEFAULT_CONFIG };
  getInFlightCountFn = null;
  cancelPendingFn = null;
  closeConnectionsFn = null;
  onShutdownCompleteFn = null;
}

/**
 * Install signal handlers for graceful shutdown.
 *
 * Call this once during startup.
 */
function installSignalHandlers() {
  if (handlersInstalled) {
    return { installed: false, reason: 'already_installed' };
  }

  process.on('SIGTERM', () => handleSignal('SIGTERM'));
  process.on('SIGINT', () => handleSignal('SIGINT'));

  handlersInstalled = true;

  return { installed: true };
}

/**
 * Handle incoming signal.
 *
 * @param {string} signal - Signal name
 */
function handleSignal(signal) {
  if (state !== SHUTDOWN_STATE.RUNNING) {
    // Already shutting down - force exit on second signal
    console.error(`[shutdown] Received ${signal} during shutdown - forcing exit`);
    forceExit('double_signal');
    return;
  }

  initiateShutdown({
    reason: `signal:${signal}`,
    signal
  });
}

/**
 * Initiate graceful shutdown.
 *
 * @param {Object} params - Shutdown parameters
 * @param {string} params.reason - Shutdown reason
 * @param {string} [params.signal] - Signal that triggered shutdown
 * @returns {Promise<Object>} Shutdown result
 */
async function initiateShutdown({ reason, signal = null }) {
  if (state !== SHUTDOWN_STATE.RUNNING) {
    return {
      initiated: false,
      reason: 'already_shutting_down',
      currentState: state
    };
  }

  const now = clock.now();
  state = SHUTDOWN_STATE.DRAINING;
  shutdownStartTime = now;
  shutdownReason = reason;
  shutdownSignal = signal;

  // Log shutdown initiation
  logEvent({
    type: 'shutdown_initiated',
    reason,
    signal,
    timestamp: now
  });

  console.log(`[shutdown] Initiating graceful shutdown: ${reason}`);

  try {
    // Step 1: Cancel pending pacer items (don't submit new orders)
    await cancelPendingOrders();

    // Step 2: Drain in-flight orders
    const drainResult = await drainInFlight();

    // Step 3: Close connections
    state = SHUTDOWN_STATE.CLOSING;
    await closeConnections();

    // Step 4: Complete
    state = SHUTDOWN_STATE.COMPLETED;

    const duration = clock.now() - shutdownStartTime;

    logEvent({
      type: 'shutdown_completed',
      reason,
      durationMs: duration,
      drainResult
    });

    console.log(`[shutdown] Graceful shutdown completed in ${duration}ms`);

    if (onShutdownCompleteFn) {
      await onShutdownCompleteFn({ success: true, duration });
    }

    return {
      success: true,
      state,
      durationMs: duration,
      drainResult
    };
  } catch (err) {
    logEvent({
      type: 'shutdown_error',
      reason,
      error: err.message
    });

    console.error(`[shutdown] Error during shutdown: ${err.message}`);

    // Force exit on error
    forceExit('shutdown_error');

    return {
      success: false,
      error: err.message
    };
  }
}

/**
 * Cancel pending orders in pacer queue.
 */
async function cancelPendingOrders() {
  if (!cancelPendingFn) {
    return { cancelled: 0, reason: 'no_callback' };
  }

  try {
    const result = await cancelPendingFn();
    console.log(`[shutdown] Cancelled ${result.cancelled || 0} pending orders`);
    return result;
  } catch (err) {
    console.error(`[shutdown] Error cancelling pending: ${err.message}`);
    return { cancelled: 0, error: err.message };
  }
}

/**
 * Drain in-flight orders (wait for journal confirmation).
 *
 * @returns {Promise<Object>} Drain result
 */
async function drainInFlight() {
  if (!getInFlightCountFn) {
    return { drained: true, reason: 'no_callback' };
  }

  const drainStart = clock.now();
  let iterations = 0;
  const maxIterations = Math.ceil(config.drainTimeoutMs / config.pollIntervalMs);

  while (iterations < maxIterations) {
    iterations++;

    try {
      const inFlight = await getInFlightCountFn();

      if (inFlight === 0) {
        return {
          drained: true,
          iterations,
          durationMs: clock.now() - drainStart
        };
      }

      console.log(`[shutdown] Waiting for ${inFlight} in-flight orders...`);

      // Wait before next poll
      await sleep(config.pollIntervalMs);
    } catch (err) {
      console.error(`[shutdown] Error checking in-flight: ${err.message}`);
      // Continue trying
    }
  }

  // Timeout - proceed anyway (may leave orphans)
  const inFlight = await getInFlightCountFn().catch(() => -1);

  console.warn(`[shutdown] Drain timeout with ${inFlight} orders still in flight`);

  return {
    drained: false,
    timeout: true,
    remainingInFlight: inFlight,
    iterations,
    durationMs: clock.now() - drainStart
  };
}

/**
 * Close connections.
 */
async function closeConnections() {
  if (!closeConnectionsFn) {
    return { closed: true, reason: 'no_callback' };
  }

  try {
    await closeConnectionsFn();
    console.log('[shutdown] Connections closed');
    return { closed: true };
  } catch (err) {
    console.error(`[shutdown] Error closing connections: ${err.message}`);
    return { closed: false, error: err.message };
  }
}

/**
 * Force immediate exit.
 *
 * @param {string} reason - Force exit reason
 */
function forceExit(reason) {
  state = SHUTDOWN_STATE.FORCED;

  logEvent({
    type: 'shutdown_forced',
    reason,
    originalReason: shutdownReason,
    durationMs: shutdownStartTime ? clock.now() - shutdownStartTime : null
  });

  console.error(`[shutdown] Forcing exit: ${reason}`);

  // Give a moment for log to flush
  resourceRegistry.registerTimeout('shutdown-force', () => {
    process.exit(1);
  }, 100);
}

/**
 * Log event to database.
 */
function logEvent(eventData) {
  try {
    const now = clock.now();
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, ['shutdown', 'shutdown', JSON.stringify(eventData), now]);
  } catch (err) {
    // Database may already be closed
    console.error(`[shutdown] Could not log event: ${err.message}`);
  }
}

/**
 * Sleep helper.
 */
function sleep(ms) {
  return new Promise(resolve => resourceRegistry.registerTimeout('shutdown-sleep', resolve, ms));
}

/**
 * Get current shutdown status.
 *
 * @returns {Object} Status
 */
function getStatus() {
  return {
    state,
    isShuttingDown: state !== SHUTDOWN_STATE.RUNNING,
    shutdownStartTime,
    shutdownReason,
    shutdownSignal,
    durationMs: shutdownStartTime ? clock.now() - shutdownStartTime : null
  };
}

/**
 * Get current state.
 *
 * @returns {string} State
 */
function getState() {
  return state;
}

/**
 * Check if system is shutting down.
 *
 * @returns {boolean} True if shutting down
 */
function isShuttingDown() {
  return state !== SHUTDOWN_STATE.RUNNING;
}

/**
 * Request shutdown (for programmatic triggering).
 *
 * @param {string} reason - Shutdown reason
 * @returns {Promise<Object>} Shutdown result
 */
async function requestShutdown(reason) {
  return initiateShutdown({ reason });
}

/**
 * Get shutdown history.
 *
 * @param {Object} options - Query options
 * @param {number} [options.limit=10] - Maximum entries
 * @returns {Array<Object>} History entries
 */
function getHistory({ limit = 10 } = {}) {
  try {
    const rows = db.query(`
      SELECT *
      FROM events
      WHERE type = 'shutdown'
      ORDER BY created_at DESC
      LIMIT ?
    `, [limit]);

    return rows.map(row => ({
      ...row,
      detail: JSON.parse(row.detail)
    }));
  } catch (err) {
    return [];
  }
}

module.exports = {
  // Lifecycle
  init,
  reset,
  installSignalHandlers,

  // Shutdown operations
  initiateShutdown,
  requestShutdown,
  forceExit,

  // Status
  getStatus,
  getState,
  isShuttingDown,
  getHistory,

  // Constants
  SHUTDOWN_STATE
};
