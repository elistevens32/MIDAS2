'use strict';

/**
 * Clock Drift Detection - Phase 5.4
 *
 * Compares local time with IBKR server time via reqCurrentTime.
 * Detects and trends clock drift.
 *
 * Critical behavior:
 * - Soft threshold: log warning
 * - Hard threshold: raise alert and record event
 *
 * Standing Constraints applied:
 * - #7: All times UTC via clock.js
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Default thresholds
let warnThresholdMs = 1000;   // 1 second
let alertThresholdMs = 5000;  // 5 seconds

// Drift history for trending
const driftHistory = [];
const MAX_HISTORY = 100;

// Current state
let lastDriftMs = null;
let lastCheckedAt = null;
let alertRaised = false;

/**
 * Configure thresholds.
 *
 * @param {Object} config - Configuration
 * @param {number} config.warnThresholdMs - Warning threshold
 * @param {number} config.alertThresholdMs - Alert threshold
 */
function configure(config = {}) {
  if (config.warnThresholdMs !== undefined) {
    warnThresholdMs = config.warnThresholdMs;
  }
  if (config.alertThresholdMs !== undefined) {
    alertThresholdMs = config.alertThresholdMs;
  }
}

/**
 * Get current threshold configuration.
 *
 * @returns {Object} Thresholds
 */
function getThresholds() {
  return {
    warnThresholdMs,
    alertThresholdMs
  };
}

/**
 * Process IBKR server time from reqCurrentTime callback.
 *
 * @param {number} serverTimeSeconds - Server time in seconds (IBKR format)
 * @returns {Object} Drift analysis result
 */
function processServerTime(serverTimeSeconds) {
  const localTime = clock.now();
  const serverTime = serverTimeSeconds * 1000; // Convert to ms
  const driftMs = localTime - serverTime;
  const absDrift = Math.abs(driftMs);

  lastDriftMs = driftMs;
  lastCheckedAt = localTime;

  // Record in history
  driftHistory.push({
    timestamp: localTime,
    driftMs,
    serverTime,
    localTime
  });

  // Trim history
  while (driftHistory.length > MAX_HISTORY) {
    driftHistory.shift();
  }

  // Determine severity
  let severity = 'normal';
  let action = null;

  if (absDrift >= alertThresholdMs) {
    severity = 'alert';
    action = 'alert_raised';
    alertRaised = true;

    // Record event
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'clock_drift_alert',
      'clock-drift',
      JSON.stringify({
        driftMs,
        thresholdMs: alertThresholdMs,
        serverTime,
        localTime,
        direction: driftMs > 0 ? 'local_ahead' : 'local_behind'
      }),
      localTime
    ]);
  } else if (absDrift >= warnThresholdMs) {
    severity = 'warning';
    action = 'warning_logged';

    // Log warning event
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'clock_drift_warning',
      'clock-drift',
      JSON.stringify({
        driftMs,
        thresholdMs: warnThresholdMs,
        direction: driftMs > 0 ? 'local_ahead' : 'local_behind'
      }),
      localTime
    ]);
  } else if (alertRaised) {
    // Drift returned to normal
    action = 'alert_cleared';
    alertRaised = false;

    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'clock_drift_cleared',
      'clock-drift',
      JSON.stringify({ driftMs }),
      localTime
    ]);
  }

  return {
    driftMs,
    absDrift,
    severity,
    action,
    direction: driftMs > 0 ? 'local_ahead' : 'local_behind',
    withinWarn: absDrift < warnThresholdMs,
    withinAlert: absDrift < alertThresholdMs
  };
}

/**
 * Get current drift status.
 *
 * @returns {Object} Drift status
 */
function getStatus() {
  return {
    lastDriftMs,
    absDrift: lastDriftMs !== null ? Math.abs(lastDriftMs) : null,
    lastCheckedAt,
    alertRaised,
    direction: lastDriftMs !== null
      ? (lastDriftMs > 0 ? 'local_ahead' : 'local_behind')
      : null,
    withinWarn: lastDriftMs !== null && Math.abs(lastDriftMs) < warnThresholdMs,
    withinAlert: lastDriftMs !== null && Math.abs(lastDriftMs) < alertThresholdMs
  };
}

/**
 * Get drift trend (average and direction).
 *
 * @returns {Object} Drift trend analysis
 */
function getTrend() {
  if (driftHistory.length === 0) {
    return {
      samples: 0,
      avgDriftMs: null,
      minDriftMs: null,
      maxDriftMs: null,
      trending: null
    };
  }

  const drifts = driftHistory.map(h => h.driftMs);
  const avgDriftMs = drifts.reduce((a, b) => a + b, 0) / drifts.length;
  const minDriftMs = Math.min(...drifts);
  const maxDriftMs = Math.max(...drifts);

  // Calculate trend direction (increasing or decreasing drift)
  let trending = 'stable';
  if (driftHistory.length >= 3) {
    const recentAvg = drifts.slice(-3).reduce((a, b) => a + b, 0) / 3;
    const olderAvg = drifts.slice(0, 3).reduce((a, b) => a + b, 0) / 3;
    const diff = recentAvg - olderAvg;

    if (diff > 100) trending = 'increasing';
    else if (diff < -100) trending = 'decreasing';
  }

  return {
    samples: driftHistory.length,
    avgDriftMs: Math.round(avgDriftMs),
    minDriftMs,
    maxDriftMs,
    trending
  };
}

/**
 * Get drift history.
 *
 * @param {number} [limit] - Maximum entries
 * @returns {Array<Object>} Drift history
 */
function getHistory(limit = MAX_HISTORY) {
  return driftHistory.slice(-limit);
}

/**
 * Check if drift is acceptable for trading.
 *
 * @returns {Object} { acceptable, reason }
 */
function isAcceptable() {
  if (lastDriftMs === null) {
    return {
      acceptable: false,
      reason: 'Clock drift never checked'
    };
  }

  if (alertRaised) {
    return {
      acceptable: false,
      reason: `Clock drift alert: ${lastDriftMs}ms (threshold: ${alertThresholdMs}ms)`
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
  lastDriftMs = null;
  lastCheckedAt = null;
  alertRaised = false;
  driftHistory.length = 0;
}

module.exports = {
  // Configuration
  configure,
  getThresholds,
  reset,

  // Processing
  processServerTime,

  // Status
  getStatus,
  getTrend,
  getHistory,
  isAcceptable
};
