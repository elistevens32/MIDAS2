'use strict';

/**
 * Backfill Manager - Phase 7.4
 *
 * Handles historical data backfill with:
 * - Pacing throttle: NEVER more than 60 requests in 10 minutes
 * - Gap deduplication: restart fetches only the gap, not full history
 * - Restart-loop guard: N restarts in M minutes escalates to alert
 * - Progress reporting for long operations
 *
 * CRITICAL: First-run stays within pacing limits by construction, not luck.
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Pacing limits (IBKR documented limits)
const PACING_LIMITS = Object.freeze({
  maxRequestsPer10Min: 60,
  windowMs: 10 * 60 * 1000, // 10 minutes
  minIntervalMs: 10 * 1000  // 10 seconds minimum between requests
});

// Restart-loop guard
const RESTART_GUARD = Object.freeze({
  maxRestartsInWindow: 5,
  windowMs: 30 * 60 * 1000 // 30 minutes
});

// Module state
let requestHistory = []; // Timestamps of recent requests
let restartHistory = []; // Timestamps of recent restarts
let config = {
  raiseCause: null, // Callback to raise trading mode cause
  sendAlert: null   // Callback to send alert
};

// Backfill state per symbol
const backfillState = new Map();

/**
 * Initialize the backfill manager.
 *
 * @param {Object} options - Options
 * @param {Function} [options.raiseCause] - Callback to raise trading mode cause
 * @param {Function} [options.sendAlert] - Callback to send alert
 */
function init(options = {}) {
  if (options.raiseCause) config.raiseCause = options.raiseCause;
  if (options.sendAlert) config.sendAlert = options.sendAlert;
}

/**
 * Reset the backfill manager (for testing).
 */
function reset() {
  requestHistory = [];
  restartHistory = [];
  backfillState.clear();
  config = { raiseCause: null, sendAlert: null };
}

/**
 * Check if a request can be made without violating pacing.
 *
 * @returns {Object} Result with canRequest and waitMs if needed
 */
function checkPacing() {
  const now = clock.now();

  // Clean old entries from history
  const windowStart = now - PACING_LIMITS.windowMs;
  requestHistory = requestHistory.filter(t => t > windowStart);

  // Check count limit
  if (requestHistory.length >= PACING_LIMITS.maxRequestsPer10Min) {
    const oldestInWindow = Math.min(...requestHistory);
    const waitMs = oldestInWindow + PACING_LIMITS.windowMs - now;
    return {
      canRequest: false,
      reason: 'rate_limit',
      waitMs,
      requestsInWindow: requestHistory.length
    };
  }

  // Check minimum interval
  if (requestHistory.length > 0) {
    const lastRequest = Math.max(...requestHistory);
    const timeSinceLastRequest = now - lastRequest;
    if (timeSinceLastRequest < PACING_LIMITS.minIntervalMs) {
      return {
        canRequest: false,
        reason: 'min_interval',
        waitMs: PACING_LIMITS.minIntervalMs - timeSinceLastRequest,
        requestsInWindow: requestHistory.length
      };
    }
  }

  return {
    canRequest: true,
    requestsInWindow: requestHistory.length,
    remainingRequests: PACING_LIMITS.maxRequestsPer10Min - requestHistory.length
  };
}

/**
 * Record a request for pacing tracking.
 */
function recordRequest() {
  requestHistory.push(clock.now());
}

/**
 * Record a restart for restart-loop detection.
 *
 * @returns {Object} Result with shouldEscalate flag
 */
function recordRestart() {
  const now = clock.now();

  // Clean old entries
  const windowStart = now - RESTART_GUARD.windowMs;
  restartHistory = restartHistory.filter(t => t > windowStart);

  restartHistory.push(now);

  const restartsInWindow = restartHistory.length;
  const shouldEscalate = restartsInWindow >= RESTART_GUARD.maxRestartsInWindow;

  if (shouldEscalate) {
    escalateRestartLoop(restartsInWindow);
  }

  return {
    restartsInWindow,
    shouldEscalate,
    maxAllowed: RESTART_GUARD.maxRestartsInWindow
  };
}

/**
 * Escalate restart loop detection.
 */
function escalateRestartLoop(count) {
  const now = clock.now();

  // Log event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'restart_loop_detected',
    'backfill',
    JSON.stringify({
      restartsInWindow: count,
      maxAllowed: RESTART_GUARD.maxRestartsInWindow,
      windowMs: RESTART_GUARD.windowMs
    }),
    now
  ]);

  // Raise cause if callback available
  if (config.raiseCause) {
    config.raiseCause({
      causeId: 'restart_loop',
      mode: 'reduce_only',
      detail: `${count} restarts in ${RESTART_GUARD.windowMs / 60000} minutes`
    });
  }

  // Send alert if callback available
  if (config.sendAlert) {
    config.sendAlert({
      severity: 'error',
      alertKey: 'backfill:restart_loop',
      message: formatRestartLoopAlert(count)
    });
  }
}

/**
 * Format restart loop alert message.
 */
function formatRestartLoopAlert(count) {
  return [
    'RESTART LOOP DETECTED',
    '',
    `${count} restarts in ${RESTART_GUARD.windowMs / 60000} minutes`,
    '',
    'WHAT HAPPENED:',
    'System is restarting repeatedly.',
    'Backfill requests are being suppressed to avoid IBKR pacing violations.',
    '',
    'WHAT TO DO:',
    '1. Check application logs for crash cause',
    '2. Investigate and fix the underlying issue',
    '3. Clear the restart loop cause after fixing',
    '',
    'RUNBOOK: #restart-loop'
  ].join('\n');
}

/**
 * Compute lookback needed for a symbol.
 *
 * @param {Object} params - Parameters
 * @param {string} params.symbol - Symbol
 * @param {number} params.requiredBars - Number of bars needed
 * @param {number} params.marginBars - Extra margin bars
 * @returns {Object} Lookback computation
 */
function computeLookback({ symbol, requiredBars, marginBars = 50 }) {
  const totalBarsNeeded = requiredBars + marginBars;

  // Get the latest bar we have
  const latestBar = db.queryOne(`
    SELECT MAX(open_time) as latest FROM bars WHERE symbol = ? AND timeframe = '1m'
  `, [symbol]);

  const latestBarTime = latestBar?.latest || 0;
  const now = clock.now();

  // Calculate gap
  const oneMinuteMs = 60 * 1000;
  const gapMs = now - latestBarTime;
  const gapBars = Math.ceil(gapMs / oneMinuteMs);

  // If we have recent bars, only fetch the gap
  if (latestBarTime > 0 && gapBars < totalBarsNeeded) {
    return {
      symbol,
      totalBarsNeeded,
      existingBars: totalBarsNeeded - gapBars,
      gapBars,
      fetchBars: gapBars + marginBars,
      isGapOnly: true,
      latestBarTime
    };
  }

  // Need full backfill
  return {
    symbol,
    totalBarsNeeded,
    existingBars: 0,
    gapBars: totalBarsNeeded,
    fetchBars: totalBarsNeeded,
    isGapOnly: false,
    latestBarTime
  };
}

/**
 * Estimate backfill volume for first run.
 *
 * @param {Object} params - Parameters
 * @param {Array<string>} params.symbols - Symbols to backfill
 * @param {number} params.barsPerSymbol - Bars needed per symbol
 * @returns {Object} Estimate
 */
function estimateFirstRunVolume({ symbols, barsPerSymbol }) {
  const totalRequests = symbols.length; // One request per symbol with keepUpToDate
  const totalBars = symbols.length * barsPerSymbol;

  // Check if it fits within pacing limits
  const exceedsPacing = totalRequests > PACING_LIMITS.maxRequestsPer10Min;

  // Estimate time needed if pacing required
  let estimatedTimeMs = 0;
  if (exceedsPacing) {
    const batches = Math.ceil(totalRequests / PACING_LIMITS.maxRequestsPer10Min);
    estimatedTimeMs = (batches - 1) * PACING_LIMITS.windowMs;
  } else {
    estimatedTimeMs = totalRequests * PACING_LIMITS.minIntervalMs;
  }

  return {
    symbols: symbols.length,
    barsPerSymbol,
    totalBars,
    totalRequests,
    exceedsPacing,
    estimatedTimeMs,
    estimatedTimeMinutes: Math.ceil(estimatedTimeMs / 60000)
  };
}

/**
 * Plan backfill for multiple symbols respecting pacing.
 *
 * @param {Object} params - Parameters
 * @param {Array<Object>} params.symbols - Symbols with conId and requiredBars
 * @returns {Object} Backfill plan
 */
function planBackfill({ symbols }) {
  const plan = {
    batches: [],
    totalRequests: 0,
    estimatedTimeMs: 0,
    symbols: []
  };

  let currentBatch = [];
  let batchRequestCount = 0;

  for (const sym of symbols) {
    const lookback = computeLookback({
      symbol: sym.symbol,
      requiredBars: sym.requiredBars || 500
    });

    plan.symbols.push({
      ...sym,
      lookback
    });

    currentBatch.push({
      symbol: sym.symbol,
      conId: sym.conId,
      lookback
    });

    batchRequestCount++;
    plan.totalRequests++;

    // Start new batch if approaching limit
    if (batchRequestCount >= PACING_LIMITS.maxRequestsPer10Min) {
      plan.batches.push({
        requests: currentBatch,
        waitAfterMs: PACING_LIMITS.windowMs
      });
      currentBatch = [];
      batchRequestCount = 0;
    }
  }

  // Add remaining requests
  if (currentBatch.length > 0) {
    plan.batches.push({
      requests: currentBatch,
      waitAfterMs: 0 // No wait after last batch
    });
  }

  // Calculate estimated time
  if (plan.batches.length > 1) {
    plan.estimatedTimeMs = (plan.batches.length - 1) * PACING_LIMITS.windowMs;
  }

  return plan;
}

/**
 * Execute backfill for a single symbol.
 *
 * @param {Object} params - Parameters
 * @param {string} params.symbol - Symbol
 * @param {number} params.conId - Contract ID
 * @param {Function} params.subscribeCallback - Callback to create subscription
 * @param {boolean} [params.countRestart=true] - Count this as a restart for the
 *   restart-loop guard. Gap repairs (several requests per run) pass false and
 *   count one restart per MIDAS start instead (data-quality, H5.2).
 * @returns {Promise<Object>} Result
 */
async function executeBackfill({ symbol, conId, subscribeCallback, countRestart = true }) {
  // Check restart loop
  const restartCheck = countRestart ? recordRestart() : { shouldEscalate: false };
  if (restartCheck.shouldEscalate) {
    return {
      symbol,
      success: false,
      reason: 'restart_loop_escalated',
      restartsInWindow: restartCheck.restartsInWindow
    };
  }

  // Check pacing
  const pacing = checkPacing();
  if (!pacing.canRequest) {
    return {
      symbol,
      success: false,
      reason: pacing.reason,
      waitMs: pacing.waitMs
    };
  }

  // Record request
  recordRequest();

  // Update state
  backfillState.set(symbol, {
    startedAt: clock.now(),
    status: 'in_progress'
  });

  try {
    // Execute via callback
    if (subscribeCallback) {
      await subscribeCallback({ symbol, conId });
    }

    backfillState.set(symbol, {
      startedAt: backfillState.get(symbol)?.startedAt,
      completedAt: clock.now(),
      status: 'completed'
    });

    return {
      symbol,
      success: true,
      requestsInWindow: pacing.requestsInWindow + 1
    };
  } catch (err) {
    backfillState.set(symbol, {
      startedAt: backfillState.get(symbol)?.startedAt,
      status: 'failed',
      error: err.message
    });

    return {
      symbol,
      success: false,
      reason: 'error',
      error: err.message
    };
  }
}

/**
 * Get backfill status for a symbol.
 *
 * @param {string} symbol - Symbol
 * @returns {Object|null} Status or null
 */
function getBackfillStatus(symbol) {
  return backfillState.get(symbol) || null;
}

/**
 * Get pacing status.
 *
 * @returns {Object} Pacing status
 */
function getPacingStatus() {
  const pacing = checkPacing();
  return {
    ...pacing,
    limits: PACING_LIMITS,
    requestHistorySize: requestHistory.length
  };
}

/**
 * Get restart guard status.
 *
 * @returns {Object} Restart guard status
 */
function getRestartGuardStatus() {
  const now = clock.now();
  const windowStart = now - RESTART_GUARD.windowMs;
  const recentRestarts = restartHistory.filter(t => t > windowStart);

  return {
    restartsInWindow: recentRestarts.length,
    maxAllowed: RESTART_GUARD.maxRestartsInWindow,
    windowMs: RESTART_GUARD.windowMs,
    wouldEscalate: recentRestarts.length >= RESTART_GUARD.maxRestartsInWindow
  };
}

/**
 * Report progress for long-running backfill.
 *
 * @param {Object} params - Parameters
 * @param {number} params.completed - Completed symbols
 * @param {number} params.total - Total symbols
 * @param {string} params.currentSymbol - Currently processing
 * @returns {Object} Progress info
 */
function reportProgress({ completed, total, currentSymbol }) {
  const percentComplete = Math.round((completed / total) * 100);

  // Log progress
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'backfill_progress',
    'backfill',
    JSON.stringify({ completed, total, percentComplete, currentSymbol }),
    clock.now()
  ]);

  return {
    completed,
    total,
    percentComplete,
    currentSymbol
  };
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // Pacing
  checkPacing,
  recordRequest,
  getPacingStatus,

  // Restart guard
  recordRestart,
  getRestartGuardStatus,

  // Planning
  computeLookback,
  estimateFirstRunVolume,
  planBackfill,

  // Execution
  executeBackfill,
  getBackfillStatus,

  // Progress
  reportProgress,

  // Constants
  PACING_LIMITS,
  RESTART_GUARD
};
