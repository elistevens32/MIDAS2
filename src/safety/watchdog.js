'use strict';

/**
 * Watchdog - Phase 8.8
 *
 * Monitors system health and raises alerts/causes when issues detected:
 * - Naked positions (position without protective orders)
 * - Stale market data (quotes not updating)
 * - Journal in-flight timeout (orders stuck in limbo)
 * - Connection health (broker connectivity)
 *
 * CRITICAL: Every alert states what happened AND what the human must do.
 *
 * The watchdog raises trading mode causes but does NOT halt the system.
 * Exits are NEVER blocked (Standing Constraint 18).
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Alert severities
const SEVERITY = Object.freeze({
  INFO: 'info',
  WARNING: 'warning',
  ERROR: 'error',
  CRITICAL: 'critical'
});

// Check types
const CHECK_TYPE = Object.freeze({
  NAKED_POSITION: 'naked_position',
  STALE_DATA: 'stale_data',
  INFLIGHT_TIMEOUT: 'inflight_timeout',
  CONNECTION: 'connection',
  RECONCILIATION: 'reconciliation'
});

// Default thresholds
const DEFAULT_THRESHOLDS = Object.freeze({
  // Market data staleness threshold (ms)
  staleDataMs: 30000,

  // In-flight order timeout (ms)
  inflightTimeoutMs: 120000,

  // Connection check interval (ms)
  connectionCheckMs: 5000,

  // Naked position grace period (ms) - time to wait for bracket orders
  nakedGracePeriodMs: 10000
});

// Module state
let thresholds = { ...DEFAULT_THRESHOLDS };
let lastCheckTime = null;
let checkResults = {};

// Callbacks
let getPositionsFn = null;
let getBracketOrdersFn = null;
let getMarketDataAgeFn = null;
let getInFlightOrdersFn = null;
let getConnectionStatusFn = null;
let raiseCauseFn = null;

/**
 * Initialize the watchdog with callbacks.
 *
 * @param {Object} options - Options
 */
function init(options = {}) {
  if (options.getPositions) getPositionsFn = options.getPositions;
  if (options.getBracketOrders) getBracketOrdersFn = options.getBracketOrders;
  if (options.getMarketDataAge) getMarketDataAgeFn = options.getMarketDataAge;
  if (options.getInFlightOrders) getInFlightOrdersFn = options.getInFlightOrders;
  if (options.getConnectionStatus) getConnectionStatusFn = options.getConnectionStatus;
  if (options.raiseCause) raiseCauseFn = options.raiseCause;

  if (options.staleDataMs) thresholds.staleDataMs = options.staleDataMs;
  if (options.inflightTimeoutMs) thresholds.inflightTimeoutMs = options.inflightTimeoutMs;
  if (options.connectionCheckMs) thresholds.connectionCheckMs = options.connectionCheckMs;
  if (options.nakedGracePeriodMs) thresholds.nakedGracePeriodMs = options.nakedGracePeriodMs;
}

/**
 * Reset watchdog (for testing).
 */
function reset() {
  thresholds = { ...DEFAULT_THRESHOLDS };
  lastCheckTime = null;
  checkResults = {};
  getPositionsFn = null;
  getBracketOrdersFn = null;
  getMarketDataAgeFn = null;
  getInFlightOrdersFn = null;
  getConnectionStatusFn = null;
  raiseCauseFn = null;
}

/**
 * Run all watchdog checks.
 *
 * @returns {Promise<Object>} Check results
 */
async function runChecks() {
  const now = clock.now();
  lastCheckTime = now;

  const results = {
    timestamp: now,
    checks: {},
    alertsRaised: 0,
    causesRaised: []
  };

  // Run each check
  const checks = [
    { type: CHECK_TYPE.NAKED_POSITION, fn: checkNakedPositions },
    { type: CHECK_TYPE.STALE_DATA, fn: checkStaleData },
    { type: CHECK_TYPE.INFLIGHT_TIMEOUT, fn: checkInflightTimeout },
    { type: CHECK_TYPE.CONNECTION, fn: checkConnection }
  ];

  for (const { type, fn } of checks) {
    try {
      const checkResult = await fn();
      results.checks[type] = checkResult;

      if (checkResult.alert) {
        raiseAlert(checkResult.alert);
        results.alertsRaised++;
      }

      if (checkResult.cause) {
        results.causesRaised.push(checkResult.cause);
        if (raiseCauseFn) {
          raiseCauseFn(checkResult.cause);
        }
      }
    } catch (err) {
      results.checks[type] = {
        ok: false,
        error: err.message
      };
    }
  }

  checkResults = results;

  // Log check event
  logEvent({
    type: 'watchdog_check',
    timestamp: now,
    alertsRaised: results.alertsRaised,
    causesRaised: results.causesRaised
  });

  return results;
}

/**
 * Check for naked positions.
 *
 * A naked position has no protective orders (stops/profit targets).
 * This is dangerous - a crash could leave an unmanaged position.
 *
 * @returns {Promise<Object>} Check result
 */
async function checkNakedPositions() {
  if (!getPositionsFn || !getBracketOrdersFn) {
    return { ok: true, skipped: true, reason: 'no_callbacks' };
  }

  const positions = await getPositionsFn();
  const bracketOrders = await getBracketOrdersFn();

  const nakedPositions = [];
  const now = clock.now();

  for (const position of positions) {
    if (position.quantity === 0) continue;

    // Check if this position has bracket orders
    const hasBracket = bracketOrders.some(order =>
      order.symbol === position.symbol &&
      order.parentId === position.entryOrderId
    );

    if (!hasBracket) {
      // Check grace period (might be in process of placing brackets)
      const positionAge = now - (position.openedAt || 0);
      if (positionAge > thresholds.nakedGracePeriodMs) {
        nakedPositions.push({
          accountId: position.accountId || null,
          symbol: position.symbol,
          quantity: position.quantity,
          openedAt: position.openedAt,
          ageMs: positionAge
        });
      }
    }
  }

  if (nakedPositions.length > 0) {
    return {
      ok: false,
      nakedPositions,
      alert: {
        severity: SEVERITY.WARNING,
        alertKey: 'watchdog:naked_position',
        message: formatNakedPositionAlert(nakedPositions)
      },
      cause: {
        causeId: 'naked_position',
        mode: 'reduce_only',
        detail: `${nakedPositions.length} naked position(s) detected`,
        resources: [...new Set(nakedPositions.map(p => p.accountId).filter(Boolean))]
      }
    };
  }

  return { ok: true, positionsChecked: positions.length };
}

/**
 * Check for stale market data.
 *
 * @returns {Promise<Object>} Check result
 */
async function checkStaleData() {
  if (!getMarketDataAgeFn) {
    return { ok: true, skipped: true, reason: 'no_callback' };
  }

  const dataAge = await getMarketDataAgeFn();

  if (dataAge.maxAgeMs > thresholds.staleDataMs) {
    return {
      ok: false,
      staleSymbols: dataAge.staleSymbols || [],
      maxAgeMs: dataAge.maxAgeMs,
      alert: {
        severity: SEVERITY.WARNING,
        alertKey: 'watchdog:stale_data',
        message: formatStaleDataAlert(dataAge)
      },
      cause: {
        causeId: 'stale_market_data',
        mode: 'reduce_only',
        detail: `Market data stale by ${Math.round(dataAge.maxAgeMs / 1000)}s`
      }
    };
  }

  return { ok: true, maxAgeMs: dataAge.maxAgeMs };
}

/**
 * Check for in-flight order timeout.
 *
 * @returns {Promise<Object>} Check result
 */
async function checkInflightTimeout() {
  if (!getInFlightOrdersFn) {
    return { ok: true, skipped: true, reason: 'no_callback' };
  }

  const inFlight = await getInFlightOrdersFn();
  const now = clock.now();

  const timedOut = inFlight.filter(order => {
    const age = now - order.submittedAt;
    return age > thresholds.inflightTimeoutMs;
  });

  if (timedOut.length > 0) {
    return {
      ok: false,
      timedOutOrders: timedOut,
      alert: {
        severity: SEVERITY.ERROR,
        alertKey: 'watchdog:inflight_timeout',
        message: formatInflightTimeoutAlert(timedOut)
      }
    };
  }

  return { ok: true, inFlightCount: inFlight.length };
}

/**
 * Check connection status.
 *
 * @returns {Promise<Object>} Check result
 */
async function checkConnection() {
  if (!getConnectionStatusFn) {
    return { ok: true, skipped: true, reason: 'no_callback' };
  }

  const status = await getConnectionStatusFn();

  if (!status.connected) {
    return {
      ok: false,
      status,
      alert: {
        severity: SEVERITY.ERROR,
        alertKey: 'watchdog:connection_lost',
        message: formatConnectionAlert(status)
      },
      cause: {
        causeId: 'connection_lost',
        mode: 'wind_down',
        detail: `Broker connection lost: ${status.reason || 'unknown'}`
      }
    };
  }

  return { ok: true, status };
}

/**
 * Raise an alert.
 */
function raiseAlert({ severity, alertKey, message }) {
  const now = clock.now();

  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, ['telegram', severity, message, alertKey, now]);
}

/**
 * Log event.
 */
function logEvent(eventData) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, ['watchdog', 'watchdog', JSON.stringify(eventData), now]);
}

/**
 * Format naked position alert.
 *
 * @param {Array<Object>} nakedPositions - Naked positions
 * @returns {string} Alert message
 */
function formatNakedPositionAlert(nakedPositions) {
  const positionList = nakedPositions
    .map(p => `  ${p.symbol}: ${p.quantity} shares (open ${Math.round(p.ageMs / 1000)}s)`)
    .join('\n');

  return [
    'NAKED POSITION DETECTED',
    '',
    `${nakedPositions.length} position(s) without protective orders:`,
    positionList,
    '',
    'WHAT HAPPENED:',
    'Position exists without stop loss or profit target.',
    'This is dangerous - a crash would leave unmanaged risk.',
    '',
    'WHAT TO DO:',
    '1. Check IBKR Client Portal for bracket order status',
    '2. Manually place protective orders if missing',
    '3. If intentional, acknowledge via /ack-naked <symbol>',
    '',
    'RUNBOOK: #naked-position'
  ].join('\n');
}

/**
 * Format stale data alert.
 *
 * @param {Object} dataAge - Data age info
 * @returns {string} Alert message
 */
function formatStaleDataAlert(dataAge) {
  const staleList = (dataAge.staleSymbols || [])
    .map(s => `  ${s.symbol}: ${Math.round(s.ageMs / 1000)}s old`)
    .join('\n');

  return [
    'STALE MARKET DATA',
    '',
    `Data age: ${Math.round(dataAge.maxAgeMs / 1000)} seconds`,
    staleList ? `\nStale symbols:\n${staleList}` : '',
    '',
    'WHAT HAPPENED:',
    'Market data has not updated within threshold.',
    'Trading decisions may be based on outdated prices.',
    '',
    'WHAT TO DO:',
    '1. Check market hours - is exchange open?',
    '2. Check IBKR TWS connection status',
    '3. Restart data subscription if needed',
    '4. New entries blocked until data refreshes',
    '',
    'RUNBOOK: #stale-data'
  ].join('\n');
}

/**
 * Format in-flight timeout alert.
 *
 * @param {Array<Object>} timedOut - Timed out orders
 * @returns {string} Alert message
 */
function formatInflightTimeoutAlert(timedOut) {
  const orderList = timedOut
    .map(o => `  ${o.clientOrderId}: submitted ${Math.round((clock.now() - o.submittedAt) / 1000)}s ago`)
    .join('\n');

  return [
    'IN-FLIGHT ORDER TIMEOUT',
    '',
    `${timedOut.length} order(s) stuck in flight:`,
    orderList,
    '',
    'WHAT HAPPENED:',
    'Orders were submitted but never confirmed by broker.',
    'Order state is AMBIGUOUS - may or may not be active.',
    '',
    'WHAT TO DO:',
    '1. Check IBKR Client Portal for order status',
    '2. If order exists, note its actual state',
    '3. Resolve via /resolve-orphan <order-id> <outcome>',
    '4. Outcomes: filled, cancelled, rejected',
    '',
    'RUNBOOK: #inflight-timeout'
  ].join('\n');
}

/**
 * Format connection alert.
 *
 * @param {Object} status - Connection status
 * @returns {string} Alert message
 */
function formatConnectionAlert(status) {
  return [
    'BROKER CONNECTION LOST',
    '',
    `Reason: ${status.reason || 'Unknown'}`,
    status.lastConnected ? `Last connected: ${clock.toDate(status.lastConnected).toISOString()}` : '',
    '',
    'WHAT HAPPENED:',
    'Connection to IBKR has been lost.',
    'Cannot submit or cancel orders.',
    '',
    'WHAT TO DO:',
    '1. Check IBKR TWS/Gateway is running',
    '2. Check network connectivity',
    '3. System will auto-reconnect when possible',
    '4. Wind-down mode activated until reconnected',
    '',
    'RUNBOOK: #connection-lost'
  ].join('\n');
}

/**
 * Get last check results.
 *
 * @returns {Object} Last check results
 */
function getLastCheckResults() {
  return checkResults;
}

/**
 * Get watchdog status.
 *
 * @returns {Object} Status
 */
function getStatus() {
  return {
    lastCheckTime,
    checkResults,
    thresholds: { ...thresholds }
  };
}

/**
 * Get watchdog history.
 *
 * @param {Object} options - Query options
 * @param {number} [options.limit=10] - Maximum entries
 * @returns {Array<Object>} History
 */
function getHistory({ limit = 10 } = {}) {
  const rows = db.query(`
    SELECT *
    FROM events
    WHERE type = 'watchdog'
    ORDER BY created_at DESC
    LIMIT ?
  `, [limit]);

  return rows.map(row => ({
    ...row,
    detail: JSON.parse(row.detail)
  }));
}

/**
 * Check a single check type.
 *
 * @param {string} checkType - Check type
 * @returns {Promise<Object>} Check result
 */
async function runSingleCheck(checkType) {
  const checkFns = {
    [CHECK_TYPE.NAKED_POSITION]: checkNakedPositions,
    [CHECK_TYPE.STALE_DATA]: checkStaleData,
    [CHECK_TYPE.INFLIGHT_TIMEOUT]: checkInflightTimeout,
    [CHECK_TYPE.CONNECTION]: checkConnection
  };

  const fn = checkFns[checkType];
  if (!fn) {
    throw new Error(`Unknown check type: ${checkType}`);
  }

  return fn();
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // Checks
  runChecks,
  runSingleCheck,

  // Status
  getLastCheckResults,
  getStatus,
  getHistory,

  // Constants
  CHECK_TYPE,
  SEVERITY,
  DEFAULT_THRESHOLDS
};
