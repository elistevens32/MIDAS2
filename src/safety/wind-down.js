'use strict';

/**
 * Wind-Down Manager - Phase 8.2
 *
 * Provides orderly position closure when operator wants to exit all positions
 * gracefully rather than using the kill switch.
 *
 * Behaviour:
 * - Blocks all opening (via reduce_only mode)
 * - Each position's tripwires remain armed and are honoured
 * - Each strategy is still evaluated and may exit on its own terms
 * - After grace period (default 30 min), remaining positions are flattened at market
 * - Progress reported to Telegram
 * - Cancelled by returning to normal, but only if no force-flatten has occurred
 *
 * Triggers: operator-initiated via Telegram or UI. No automated trigger in MVP.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const tradingModes = require('./trading-modes');

// Default grace period in milliseconds (30 minutes)
const DEFAULT_GRACE_PERIOD_MS = 30 * 60 * 1000;

// Wind-down state stored in system_state
const WIND_DOWN_STATE_KEY = 'wind_down_state';

/**
 * Wind-down state structure:
 * {
 *   active: boolean,
 *   initiatedAt: number (timestamp),
 *   initiatedBy: string,
 *   gracePeriodMs: number,
 *   expiresAt: number (timestamp),
 *   positionsAtStart: number,
 *   forceFlattened: boolean,
 *   forceFlattenedAt: number,
 *   forceFlattenedCount: number,
 *   cancelledAt: number,
 *   cancelledBy: string
 * }
 */

/**
 * Get the current wind-down state.
 *
 * @returns {Object|null} Wind-down state or null if not active
 */
function getState() {
  const row = db.queryOne(
    'SELECT value FROM system_state WHERE key = ?',
    [WIND_DOWN_STATE_KEY]
  );

  if (!row) {
    return null;
  }

  return JSON.parse(row.value);
}

/**
 * Save wind-down state.
 *
 * @param {Object} state - Wind-down state
 */
function saveState(state) {
  const now = clock.now();
  const value = JSON.stringify(state);

  const existing = db.queryOne(
    'SELECT 1 FROM system_state WHERE key = ?',
    [WIND_DOWN_STATE_KEY]
  );

  if (existing) {
    db.run(
      'UPDATE system_state SET value = ?, updated_at = ? WHERE key = ?',
      [value, now, WIND_DOWN_STATE_KEY]
    );
  } else {
    db.run(
      'INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, ?)',
      [WIND_DOWN_STATE_KEY, value, now]
    );
  }
}

/**
 * Clear wind-down state.
 */
function clearState() {
  db.run(
    'DELETE FROM system_state WHERE key = ?',
    [WIND_DOWN_STATE_KEY]
  );
}

/**
 * Check if wind-down is currently active.
 *
 * @returns {boolean} True if wind-down is active
 */
function isActive() {
  const state = getState();
  return state !== null && state.active;
}

/**
 * Initiate wind-down mode.
 *
 * @param {Object} params - Initiation parameters
 * @param {string} params.initiatedBy - Who initiated (e.g., 'operator:john', 'telegram:@user')
 * @param {number} [params.gracePeriodMs] - Grace period in ms (default: 30 minutes)
 * @returns {Object} Result with success flag and state
 */
function initiate({ initiatedBy, gracePeriodMs = DEFAULT_GRACE_PERIOD_MS }) {
  if (!initiatedBy || typeof initiatedBy !== 'string') {
    throw new Error('initiatedBy is required');
  }

  const existingState = getState();
  if (existingState && existingState.active) {
    return {
      success: false,
      reason: 'Wind-down already active',
      state: existingState
    };
  }

  const now = clock.now();
  const expiresAt = now + gracePeriodMs;

  // Count current open positions
  const positionsAtStart = countOpenPositions();

  // Raise wind_down mode cause
  tradingModes.raiseCause({
    causeKey: 'wind_down:active',
    mode: 'wind_down',
    sourceModule: 'wind-down',
    detail: `Wind-down initiated by ${initiatedBy}`,
    clearCondition: 'Wind-down cancelled or completed'
  });

  const state = {
    active: true,
    initiatedAt: now,
    initiatedBy,
    gracePeriodMs,
    expiresAt,
    positionsAtStart,
    forceFlattened: false,
    forceFlattenedAt: null,
    forceFlattenedCount: 0,
    cancelledAt: null,
    cancelledBy: null
  };

  saveState(state);

  // Log event
  logWindDownEvent({
    type: 'wind_down_initiated',
    initiatedBy,
    gracePeriodMs,
    expiresAt,
    positionsAtStart
  });

  return {
    success: true,
    state
  };
}

/**
 * Cancel wind-down mode.
 *
 * Can only be cancelled if no positions have been force-flattened.
 *
 * @param {Object} params - Cancel parameters
 * @param {string} params.cancelledBy - Who cancelled
 * @param {string} params.reason - Why cancelled
 * @returns {Object} Result with success flag
 */
function cancel({ cancelledBy, reason }) {
  if (!cancelledBy || typeof cancelledBy !== 'string') {
    throw new Error('cancelledBy is required');
  }

  if (!reason || typeof reason !== 'string') {
    throw new Error('reason is required');
  }

  const state = getState();

  if (!state || !state.active) {
    return {
      success: false,
      reason: 'Wind-down not active'
    };
  }

  if (state.forceFlattened) {
    return {
      success: false,
      reason: 'Cannot cancel: positions have already been force-flattened',
      forceFlattenedCount: state.forceFlattenedCount
    };
  }

  const now = clock.now();

  // Clear the wind_down cause
  tradingModes.clearCause({
    causeKey: 'wind_down:active',
    clearedBy: cancelledBy,
    reason
  });

  // Update state
  state.active = false;
  state.cancelledAt = now;
  state.cancelledBy = cancelledBy;
  saveState(state);

  // Log event
  logWindDownEvent({
    type: 'wind_down_cancelled',
    cancelledBy,
    reason
  });

  return {
    success: true,
    state
  };
}

/**
 * Check if grace period has expired.
 *
 * @returns {boolean} True if expired
 */
function isGracePeriodExpired() {
  const state = getState();
  if (!state || !state.active) {
    return false;
  }

  return clock.now() >= state.expiresAt;
}

/**
 * Get time remaining in grace period.
 *
 * @returns {number} Milliseconds remaining, or 0 if expired
 */
function getTimeRemaining() {
  const state = getState();
  if (!state || !state.active) {
    return 0;
  }

  const remaining = state.expiresAt - clock.now();
  return Math.max(0, remaining);
}

/**
 * Get current wind-down status for display.
 *
 * @returns {Object} Status object
 */
function getStatus() {
  const state = getState();

  if (!state || !state.active) {
    return {
      active: false
    };
  }

  const now = clock.now();
  const currentPositions = countOpenPositions();
  const timeRemainingMs = Math.max(0, state.expiresAt - now);

  return {
    active: true,
    initiatedAt: state.initiatedAt,
    initiatedBy: state.initiatedBy,
    expiresAt: state.expiresAt,
    timeRemainingMs,
    timeRemainingMinutes: Math.ceil(timeRemainingMs / 60000),
    positionsAtStart: state.positionsAtStart,
    positionsNow: currentPositions,
    positionsClosed: state.positionsAtStart - currentPositions,
    forceFlattened: state.forceFlattened,
    forceFlattenedCount: state.forceFlattenedCount,
    isExpired: timeRemainingMs === 0
  };
}

/**
 * Record that positions were force-flattened.
 *
 * Called by the kill switch or force-flatten logic when grace period expires.
 *
 * @param {Object} params - Flatten parameters
 * @param {number} params.count - Number of positions force-flattened
 * @returns {Object} Updated state
 */
function recordForceFlattened({ count }) {
  const state = getState();

  if (!state || !state.active) {
    throw new Error('Wind-down not active');
  }

  if (state.forceFlattened) {
    // Already recorded - update count
    state.forceFlattenedCount += count;
  } else {
    state.forceFlattened = true;
    state.forceFlattenedAt = clock.now();
    state.forceFlattenedCount = count;
  }

  saveState(state);

  // Log event
  logWindDownEvent({
    type: 'wind_down_force_flattened',
    count,
    totalFlattened: state.forceFlattenedCount
  });

  return state;
}

/**
 * Complete wind-down (all positions closed).
 *
 * @param {Object} params - Completion parameters
 * @param {string} params.completedBy - What completed it
 * @returns {Object} Result
 */
function complete({ completedBy }) {
  const state = getState();

  if (!state || !state.active) {
    return {
      success: false,
      reason: 'Wind-down not active'
    };
  }

  const now = clock.now();

  // Clear the wind_down cause
  tradingModes.clearCause({
    causeKey: 'wind_down:active',
    clearedBy: completedBy,
    reason: 'All positions closed'
  });

  // Mark as completed
  state.active = false;
  state.completedAt = now;
  state.completedBy = completedBy;
  saveState(state);

  // Log event
  logWindDownEvent({
    type: 'wind_down_completed',
    completedBy,
    forceFlattenedCount: state.forceFlattenedCount,
    durationMs: now - state.initiatedAt
  });

  return {
    success: true,
    state
  };
}

/**
 * Count open positions.
 *
 * @returns {number} Number of open positions
 */
function countOpenPositions() {
  const row = db.queryOne(
    'SELECT COUNT(*) as count FROM positions WHERE closed_at IS NULL'
  );
  return row ? row.count : 0;
}

/**
 * Log a wind-down event.
 *
 * @param {Object} eventData - Event details
 */
function logWindDownEvent(eventData) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, ['wind_down', 'wind-down', JSON.stringify(eventData), now]);
}

/**
 * Get wind-down history.
 *
 * @param {Object} options - Query options
 * @param {number} [options.limit=20] - Maximum records
 * @returns {Array<Object>} Wind-down events
 */
function getHistory({ limit = 20 } = {}) {
  const rows = db.query(`
    SELECT *
    FROM events
    WHERE type = 'wind_down'
    ORDER BY created_at DESC
    LIMIT ?
  `, [limit]);

  return rows.map(row => ({
    ...row,
    detail: JSON.parse(row.detail)
  }));
}

/**
 * Generate a progress message for Telegram.
 *
 * @returns {string} Progress message
 */
function getProgressMessage() {
  const status = getStatus();

  if (!status.active) {
    return 'Wind-down is not active.';
  }

  const lines = [];
  lines.push('Wind-Down Progress:');
  lines.push(`  Positions: ${status.positionsNow} remaining (started with ${status.positionsAtStart})`);
  lines.push(`  Closed: ${status.positionsClosed}`);

  if (status.isExpired) {
    lines.push('  Grace period EXPIRED');
    if (status.forceFlattened) {
      lines.push(`  Force-flattened: ${status.forceFlattenedCount}`);
    }
  } else {
    lines.push(`  Time remaining: ${status.timeRemainingMinutes} minutes`);
  }

  return lines.join('\n');
}

module.exports = {
  // State queries
  getState,
  isActive,
  isGracePeriodExpired,
  getTimeRemaining,
  getStatus,
  getHistory,

  // Actions
  initiate,
  cancel,
  complete,
  recordForceFlattened,

  // Display
  getProgressMessage,

  // Constants
  DEFAULT_GRACE_PERIOD_MS
};
