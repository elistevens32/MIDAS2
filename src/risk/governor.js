'use strict';

/**
 * Risk Governor - Phase 12.6
 *
 * Rolling-window rate limit on unsafe actions.
 * ALERTS on breach (not halt). Safe directions unrestricted.
 *
 * Key behaviors:
 * - A burst of entry signals exceeding the rate raises an alert
 * - Exits are NEVER governed - tested directly
 * - Cancelling a protective order is governed; placing one is not
 * - Rolling window persists across restart
 * - Governor evaluates BEFORE the pacer, not after
 * - Governor BLOCKS rather than queues on breach
 *
 * Governor versus Pacer:
 * - Pacer: manages throughput against IBKR API rate limits, QUEUES
 * - Governor: manages rate of unsafe action, BLOCKS and ALERTS
 */

const db = require('../core/db');
const clock = require('../core/clock');
const limits = require('./limits');

// Action types
const ACTION_TYPES = {
  ENTRY: 'entry',
  EXIT: 'exit',
  CANCEL_PROTECTIVE: 'cancel_protective',
  PLACE_PROTECTIVE: 'place_protective'
};

// State key for persistence
const STATE_KEY = 'governor_window';

// In-memory rolling window
let actionWindow = [];

/**
 * Check if an action is allowed by the governor.
 *
 * @param {string} actionType - Type of action
 * @param {string} instanceId - Instance ID
 * @returns {Object} Check result
 */
function check(actionType, instanceId) {
  // EXITS ARE NEVER GOVERNED
  if (actionType === ACTION_TYPES.EXIT) {
    return { allowed: true, reason: 'exits_never_governed' };
  }

  // Placing protective orders is not governed
  if (actionType === ACTION_TYPES.PLACE_PROTECTIVE) {
    return { allowed: true, reason: 'protective_placement_unrestricted' };
  }

  // Get limits
  const limitConfig = limits.getLimits(instanceId);
  const rateLimit = limitConfig.entryRateLimit;
  const windowMs = limitConfig.governorWindowMs;

  const now = clock.now();

  // Clean expired entries from window
  pruneWindow(now, windowMs);

  // Count entries in window
  const countInWindow = actionWindow.filter(a =>
    a.type === ACTION_TYPES.ENTRY ||
    a.type === ACTION_TYPES.CANCEL_PROTECTIVE
  ).length;

  // Check rate limit
  if (countInWindow >= rateLimit) {
    // BLOCKED - raise alert
    raiseAlert(actionType, instanceId, countInWindow, rateLimit);

    return {
      allowed: false,
      reason: 'rate_limit_exceeded',
      observedRate: countInWindow,
      limit: rateLimit,
      windowMs
    };
  }

  return { allowed: true, remainingCapacity: rateLimit - countInWindow };
}

/**
 * Record an action in the governor window.
 *
 * Call this AFTER the action is approved.
 *
 * @param {string} actionType - Type of action
 * @param {string} instanceId - Instance ID
 */
function recordAction(actionType, instanceId) {
  const now = clock.now();

  actionWindow.push({
    type: actionType,
    instanceId,
    timestamp: now
  });

  // Persist window
  persistWindow();
}

/**
 * Prune expired entries from the window.
 *
 * @param {number} now - Current timestamp
 * @param {number} windowMs - Window duration in ms
 */
function pruneWindow(now, windowMs) {
  const cutoff = now - windowMs;
  actionWindow = actionWindow.filter(a => a.timestamp > cutoff);
}

/**
 * Persist window to database.
 *
 * Ensures window survives restart.
 */
function persistWindow() {
  const now = clock.now();

  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [STATE_KEY, JSON.stringify(actionWindow), now]);
}

/**
 * Load window from database on startup.
 */
function loadWindow() {
  const row = db.queryOne(`
    SELECT value FROM system_state WHERE key = ?
  `, [STATE_KEY]);

  if (row) {
    try {
      actionWindow = JSON.parse(row.value);
    } catch (e) {
      actionWindow = [];
    }
  } else {
    actionWindow = [];
  }

  // Prune stale entries
  const limitConfig = limits.getDefaults();
  pruneWindow(clock.now(), limitConfig.governorWindowMs);
}

/**
 * Raise an alert for rate limit breach.
 *
 * @param {string} actionType - Action that was blocked
 * @param {string} instanceId - Instance ID
 * @param {number} observed - Observed rate
 * @param {number} limit - Rate limit
 */
function raiseAlert(actionType, instanceId, observed, limit) {
  const now = clock.now();

  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'warning',
    `Governor rate limit exceeded: ${actionType} blocked for ${instanceId}. ` +
    `Observed: ${observed}, Limit: ${limit}`,
    `governor_breach:${instanceId}`,
    now
  ]);

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'governor_breach',
    'governor',
    JSON.stringify({ actionType, instanceId, observed, limit }),
    now
  ]);
}

/**
 * Get current window status.
 *
 * @returns {Object} Status
 */
function getStatus() {
  const limitConfig = limits.getDefaults();
  const now = clock.now();

  pruneWindow(now, limitConfig.governorWindowMs);

  const entryCount = actionWindow.filter(a =>
    a.type === ACTION_TYPES.ENTRY
  ).length;

  const cancelCount = actionWindow.filter(a =>
    a.type === ACTION_TYPES.CANCEL_PROTECTIVE
  ).length;

  return {
    windowSize: actionWindow.length,
    entryCount,
    cancelCount,
    limit: limitConfig.entryRateLimit,
    windowMs: limitConfig.governorWindowMs,
    remainingCapacity: Math.max(0, limitConfig.entryRateLimit - entryCount - cancelCount)
  };
}

/**
 * Clear the window (for testing or emergency reset).
 */
function clearWindow() {
  actionWindow = [];
  persistWindow();
}

/**
 * Reset module state (for testing).
 */
function reset() {
  actionWindow = [];
}

module.exports = {
  check,
  recordAction,
  loadWindow,
  getStatus,
  clearWindow,
  reset,
  ACTION_TYPES
};
