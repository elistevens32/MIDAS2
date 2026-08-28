'use strict';

/**
 * Staleness Detection - Phase 7.5
 *
 * Monitors bar freshness and detects data issues:
 * - Feed death: no bars arriving for any symbol
 * - Exchange halt: one symbol not updating (but feed is alive)
 * - Multi-symbol sync: all symbols must have bars at boundary
 *
 * CRITICAL DISTINCTIONS:
 * - Feed death → escalates to reduce_only
 * - Exchange halt → skips symbol only, continues trading others
 */

const db = require('../core/db');
const clock = require('../core/clock');
const barStore = require('./bar-store');

// Freshness thresholds per timeframe (ms)
const FRESHNESS_THRESHOLDS = Object.freeze({
  '1m': 2 * 60 * 1000,      // 2 minutes for 1m bars
  '5m': 7 * 60 * 1000,      // 7 minutes for 5m bars
  '15m': 18 * 60 * 1000,    // 18 minutes for 15m bars
  '30m': 33 * 60 * 1000,    // 33 minutes for 30m bars
  '1h': 65 * 60 * 1000,     // 65 minutes for 1h bars
  '1d': 25 * 60 * 60 * 1000 // 25 hours for daily bars
});

// Consecutive skip limit before alert
const DEFAULT_SKIP_LIMIT = 10;

// Module state
const symbolStatus = new Map();
let consecutiveSkips = 0;
let lastEvaluationTime = null;
let config = {
  skipLimit: DEFAULT_SKIP_LIMIT,
  raiseCause: null,
  sendAlert: null,
  declaredSymbols: []
};

/**
 * Initialize staleness detection.
 *
 * @param {Object} options - Options
 * @param {number} [options.skipLimit] - Consecutive skips before alert
 * @param {Function} [options.raiseCause] - Callback to raise trading mode cause
 * @param {Function} [options.sendAlert] - Callback to send alert
 * @param {Array<string>} [options.declaredSymbols] - Symbols that must have data
 */
function init(options = {}) {
  if (options.skipLimit) config.skipLimit = options.skipLimit;
  if (options.raiseCause) config.raiseCause = options.raiseCause;
  if (options.sendAlert) config.sendAlert = options.sendAlert;
  if (options.declaredSymbols) config.declaredSymbols = options.declaredSymbols;
}

/**
 * Reset staleness detection (for testing).
 */
function reset() {
  symbolStatus.clear();
  consecutiveSkips = 0;
  lastEvaluationTime = null;
  config = {
    skipLimit: DEFAULT_SKIP_LIMIT,
    raiseCause: null,
    sendAlert: null,
    declaredSymbols: []
  };
}

/**
 * Update symbol status when a bar is received.
 *
 * @param {string} symbol - Symbol
 * @param {number} barTime - Bar open time
 */
function recordBarReceived(symbol, barTime) {
  const now = clock.now();

  const status = symbolStatus.get(symbol) || {
    symbol,
    lastBarTime: 0,
    lastUpdateTime: 0,
    isHalted: false,
    haltedSince: null,
    haltedAt: null
  };

  status.lastBarTime = barTime;
  status.lastUpdateTime = now;

  // Clear halt if we receive a bar
  if (status.isHalted) {
    status.isHalted = false;
    status.haltedAt = null;

    logEvent({
      type: 'symbol_resumed',
      symbol,
      haltDurationMs: now - status.haltedSince
    });

    status.haltedSince = null;
  }

  symbolStatus.set(symbol, status);
}

/**
 * Check staleness for all tracked symbols.
 *
 * @returns {Object} Staleness check result
 */
function checkStaleness() {
  const now = clock.now();
  const staleSymbols = [];
  const haltedSymbols = [];
  let feedAlive = false;

  for (const [symbol, status] of symbolStatus) {
    const ageMs = now - status.lastUpdateTime;
    const threshold = FRESHNESS_THRESHOLDS['1m'];

    if (ageMs <= threshold) {
      feedAlive = true;
    } else {
      staleSymbols.push({
        symbol,
        ageMs,
        lastBarTime: status.lastBarTime,
        isHalted: status.isHalted
      });

      if (status.isHalted) {
        haltedSymbols.push(symbol);
      }
    }
  }

  // Determine feed status
  const isFeedDead = symbolStatus.size > 0 && !feedAlive;

  return {
    isFeedDead,
    staleSymbols,
    haltedSymbols,
    totalSymbols: symbolStatus.size,
    feedAlive
  };
}

/**
 * Check if a symbol is fresh (has recent data).
 *
 * @param {string} symbol - Symbol
 * @param {string} [timeframe='1m'] - Timeframe
 * @returns {boolean} True if fresh
 */
function isFresh(symbol, timeframe = '1m') {
  const status = symbolStatus.get(symbol);
  if (!status) return false;

  const now = clock.now();
  const threshold = FRESHNESS_THRESHOLDS[timeframe] || FRESHNESS_THRESHOLDS['1m'];

  return (now - status.lastUpdateTime) <= threshold;
}

/**
 * Mark a symbol as halted (exchange halt, not feed death).
 *
 * @param {string} symbol - Symbol
 * @param {string} reason - Halt reason
 */
function markHalted(symbol, reason) {
  const now = clock.now();

  const status = symbolStatus.get(symbol) || {
    symbol,
    lastBarTime: 0,
    lastUpdateTime: 0,
    isHalted: false,
    haltedSince: null,
    haltedAt: null
  };

  if (!status.isHalted) {
    status.isHalted = true;
    status.haltedSince = now;
    status.haltedAt = now;
    status.haltReason = reason;

    symbolStatus.set(symbol, status);

    logEvent({
      type: 'symbol_halted',
      symbol,
      reason
    });

    // Alert for halted symbol
    if (config.sendAlert) {
      config.sendAlert({
        severity: 'warning',
        alertKey: `staleness:halted:${symbol}`,
        message: formatHaltAlert(symbol, reason)
      });
    }
  }
}

/**
 * Format halt alert message.
 */
function formatHaltAlert(symbol, reason) {
  return [
    `SYMBOL HALTED: ${symbol}`,
    '',
    `Reason: ${reason}`,
    '',
    'WHAT HAPPENED:',
    `Trading in ${symbol} appears halted.`,
    'This may be due to an exchange halt, news pending, or circuit breaker.',
    '',
    'WHAT TO DO:',
    '1. Check exchange/news for halt announcements',
    `2. Symbol ${symbol} is excluded from evaluation`,
    '3. Other symbols continue trading normally',
    '4. Symbol will auto-resume when data arrives',
    '',
    'RUNBOOK: #symbol-halt'
  ].join('\n');
}

/**
 * Check multi-symbol synchronization at a bar boundary.
 *
 * CRITICAL: If ANY declared symbol lacks a closed bar at the boundary,
 * evaluation is skipped and logged.
 *
 * @param {Object} params - Parameters
 * @param {number} params.boundaryTime - Bar boundary timestamp
 * @param {string} params.timeframe - Timeframe to check
 * @param {Array<string>} [params.symbols] - Symbols to check (uses declared if not provided)
 * @returns {Object} Sync check result
 */
function checkMultiSymbolSync({ boundaryTime, timeframe, symbols }) {
  const symbolsToCheck = symbols || config.declaredSymbols;

  if (symbolsToCheck.length === 0) {
    return { synced: true, missingSymbols: [], reason: 'no_symbols_declared' };
  }

  const missingSymbols = [];
  const tfMs = barStore.getTimeframeMs(timeframe);
  const requiredBarTime = boundaryTime - tfMs; // The bar that should be closed

  for (const symbol of symbolsToCheck) {
    const status = symbolStatus.get(symbol);

    // Skip halted symbols
    if (status?.isHalted) {
      continue;
    }

    // Check if we have the required bar
    const hasBar = barStore.hasBar(symbol, timeframe, requiredBarTime);
    if (!hasBar) {
      missingSymbols.push({
        symbol,
        requiredBarTime,
        lastBarTime: status?.lastBarTime || null
      });
    }
  }

  const synced = missingSymbols.length === 0;

  if (!synced) {
    handleUnsyncedEvaluation(missingSymbols, boundaryTime);
  } else {
    consecutiveSkips = 0;
  }

  return {
    synced,
    missingSymbols,
    symbolsChecked: symbolsToCheck.length
  };
}

/**
 * Handle unsynced evaluation (missing symbols).
 */
function handleUnsyncedEvaluation(missingSymbols, boundaryTime) {
  consecutiveSkips++;

  logEvent({
    type: 'evaluation_skipped',
    reason: 'missing_symbols',
    missingSymbols: missingSymbols.map(s => s.symbol),
    boundaryTime,
    consecutiveSkips
  });

  // Check if we've hit the skip limit
  if (consecutiveSkips >= config.skipLimit) {
    if (config.sendAlert) {
      config.sendAlert({
        severity: 'error',
        alertKey: 'staleness:consecutive_skips',
        message: formatSkipLimitAlert(missingSymbols, consecutiveSkips)
      });
    }

    // Raise cause after hitting limit
    if (config.raiseCause) {
      config.raiseCause({
        causeId: 'consecutive_evaluation_skips',
        mode: 'reduce_only',
        detail: `${consecutiveSkips} consecutive skipped evaluations`
      });
    }
  }
}

/**
 * Format skip limit alert.
 */
function formatSkipLimitAlert(missingSymbols, skipCount) {
  const symbolList = missingSymbols.map(s => s.symbol).join(', ');

  return [
    'CONSECUTIVE EVALUATION SKIPS',
    '',
    `Skips: ${skipCount}`,
    `Missing: ${symbolList}`,
    '',
    'WHAT HAPPENED:',
    'Evaluations have been skipped repeatedly due to missing bar data.',
    'This may indicate a degraded feed that appears functional.',
    '',
    'WHAT TO DO:',
    '1. Check IBKR connection status',
    '2. Check if affected symbols are trading',
    '3. Verify data subscriptions are active',
    '',
    'RUNBOOK: #consecutive-skips'
  ].join('\n');
}

/**
 * Detect feed death and escalate.
 *
 * @returns {Object} Detection result
 */
function detectFeedDeath() {
  const result = checkStaleness();

  if (result.isFeedDead) {
    logEvent({
      type: 'feed_death_detected',
      staleSymbols: result.staleSymbols.map(s => s.symbol)
    });

    // Escalate to reduce_only
    if (config.raiseCause) {
      config.raiseCause({
        causeId: 'feed_death',
        mode: 'reduce_only',
        detail: 'All symbols stale - feed appears dead'
      });
    }

    if (config.sendAlert) {
      config.sendAlert({
        severity: 'critical',
        alertKey: 'staleness:feed_death',
        message: formatFeedDeathAlert(result.staleSymbols)
      });
    }

    return {
      feedDead: true,
      escalated: true,
      staleSymbols: result.staleSymbols
    };
  }

  return {
    feedDead: false,
    escalated: false
  };
}

/**
 * Format feed death alert.
 */
function formatFeedDeathAlert(staleSymbols) {
  const ages = staleSymbols.map(s =>
    `  ${s.symbol}: ${Math.round(s.ageMs / 1000)}s stale`
  ).join('\n');

  return [
    'FEED DEATH DETECTED',
    '',
    'All symbols are stale:',
    ages,
    '',
    'WHAT HAPPENED:',
    'No market data has been received for any symbol.',
    'The data feed appears to be dead.',
    '',
    'WHAT TO DO:',
    '1. Check IBKR TWS/Gateway connection',
    '2. Check network connectivity',
    '3. Verify market data subscriptions',
    '4. System has entered reduce_only mode',
    '',
    'RUNBOOK: #feed-death'
  ].join('\n');
}

/**
 * Get status for a specific symbol.
 *
 * @param {string} symbol - Symbol
 * @returns {Object|null} Status or null
 */
function getSymbolStatus(symbol) {
  return symbolStatus.get(symbol) || null;
}

/**
 * Get all symbol statuses.
 *
 * @returns {Array<Object>} All statuses
 */
function getAllStatuses() {
  return Array.from(symbolStatus.values());
}

/**
 * Get overall staleness status.
 *
 * @returns {Object} Status
 */
function getStatus() {
  const check = checkStaleness();

  return {
    ...check,
    consecutiveSkips,
    skipLimit: config.skipLimit,
    declaredSymbols: config.declaredSymbols.length
  };
}

/**
 * Log event.
 */
function logEvent(eventData) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, ['staleness', 'staleness', JSON.stringify(eventData), now]);
}

/**
 * Set declared symbols.
 *
 * @param {Array<string>} symbols - Symbols
 */
function setDeclaredSymbols(symbols) {
  config.declaredSymbols = symbols;
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // Recording
  recordBarReceived,
  markHalted,

  // Checking
  checkStaleness,
  isFresh,
  checkMultiSymbolSync,
  detectFeedDeath,

  // Status
  getSymbolStatus,
  getAllStatuses,
  getStatus,

  // Configuration
  setDeclaredSymbols,

  // Constants
  FRESHNESS_THRESHOLDS,
  DEFAULT_SKIP_LIMIT
};
