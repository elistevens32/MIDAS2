'use strict';

/**
 * Restart Window - Phase 2.4
 *
 * Determines if a disconnect occurred during a scheduled Gateway restart window.
 *
 * BEHAVIOR:
 * - Disconnect DURING window = expected maintenance, not failure
 *   - Logged as expected, NOT as alert
 *   - Reconnect counter NOT incremented
 *   - Dashboard shows "Scheduled restart" or "Awaiting 2FA"
 *
 * - Disconnect OUTSIDE window = unexpected, alert normally
 *   - Reconnect counter increments
 *   - Dashboard shows "Disconnected"
 *
 * - Gateway not returned by window end = ALERT (missed recovery)
 *
 * CONFIGURATION:
 * All times are in UTC to match Standing Constraint #7.
 *
 * Daily restart (every day):
 *   GATEWAY_DAILY_RESTART_TIME (default: "23:45")
 *   GATEWAY_DAILY_WINDOW_MINUTES (default: 10)
 *
 * Sunday cold restart (weekly):
 *   GATEWAY_COLD_RESTART_TIME (default: "07:00")
 *   GATEWAY_COLD_WINDOW_MINUTES (default: 30)
 */

const clock = require('../core/clock');
const db = require('../core/db');
const eventLog = require('../core/event-log');

// Window types
const WINDOW_TYPE = Object.freeze({
  NONE: 'none',
  DAILY: 'daily',
  COLD: 'cold'
});

// Dashboard status values
const STATUS = Object.freeze({
  NORMAL: 'normal',
  SCHEDULED_RESTART: 'scheduled_restart',
  AWAITING_2FA: 'awaiting_2fa',
  MISSED_RECOVERY: 'missed_recovery'
});

// Configuration with defaults matching IBC settings
const config = {
  // Daily restart at 23:45 UTC (AutoRestartTime in IBC)
  dailyRestartHour: parseInt(process.env.GATEWAY_DAILY_RESTART_HOUR || '23', 10),
  dailyRestartMinute: parseInt(process.env.GATEWAY_DAILY_RESTART_MINUTE || '45', 10),
  dailyWindowMinutes: parseInt(process.env.GATEWAY_DAILY_WINDOW_MINUTES || '10', 10),

  // Sunday cold restart at 07:00 UTC (ColdRestartTime in IBC)
  coldRestartHour: parseInt(process.env.GATEWAY_COLD_RESTART_HOUR || '7', 10),
  coldRestartMinute: parseInt(process.env.GATEWAY_COLD_RESTART_MINUTE || '0', 10),
  coldWindowMinutes: parseInt(process.env.GATEWAY_COLD_WINDOW_MINUTES || '30', 10)
};

/**
 * Check if a timestamp is within a time window.
 *
 * @param {number} timestamp - UTC timestamp to check
 * @param {number} windowStartHour - Window start hour (UTC)
 * @param {number} windowStartMinute - Window start minute
 * @param {number} windowMinutes - Window duration in minutes
 * @returns {Object} { inWindow, windowStart, windowEnd }
 */
function isInTimeWindow(timestamp, windowStartHour, windowStartMinute, windowMinutes) {
  const date = new Date(timestamp);

  // Get window start time for today
  const windowStart = Date.UTC(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    windowStartHour,
    windowStartMinute,
    0,
    0
  );

  const windowEnd = windowStart + (windowMinutes * 60 * 1000);

  // Check if timestamp is within window
  const inWindow = timestamp >= windowStart && timestamp < windowEnd;

  return {
    inWindow,
    windowStart,
    windowEnd
  };
}

/**
 * Check if we're currently in a Gateway restart window.
 *
 * @param {number} [timestamp] - Timestamp to check (default: now)
 * @returns {Object} Window status
 */
function getWindowStatus(timestamp) {
  const now = timestamp || clock.now();
  const date = new Date(now);
  const dayOfWeek = date.getUTCDay(); // 0 = Sunday

  // Check Sunday cold restart window first (takes priority)
  if (dayOfWeek === 0) {
    const coldWindow = isInTimeWindow(
      now,
      config.coldRestartHour,
      config.coldRestartMinute,
      config.coldWindowMinutes
    );

    if (coldWindow.inWindow) {
      return {
        inWindow: true,
        type: WINDOW_TYPE.COLD,
        windowStart: coldWindow.windowStart,
        windowEnd: coldWindow.windowEnd,
        status: STATUS.AWAITING_2FA,
        message: 'Sunday cold restart - 2FA required'
      };
    }
  }

  // Check daily restart window
  const dailyWindow = isInTimeWindow(
    now,
    config.dailyRestartHour,
    config.dailyRestartMinute,
    config.dailyWindowMinutes
  );

  if (dailyWindow.inWindow) {
    return {
      inWindow: true,
      type: WINDOW_TYPE.DAILY,
      windowStart: dailyWindow.windowStart,
      windowEnd: dailyWindow.windowEnd,
      status: STATUS.SCHEDULED_RESTART,
      message: 'Daily scheduled restart'
    };
  }

  // Not in any window
  return {
    inWindow: false,
    type: WINDOW_TYPE.NONE,
    windowStart: null,
    windowEnd: null,
    status: STATUS.NORMAL,
    message: null
  };
}

/**
 * Check if a disconnect should be treated as expected maintenance.
 *
 * @param {number} [timestamp] - Timestamp of disconnect (default: now)
 * @returns {Object} Disconnect classification
 */
function classifyDisconnect(timestamp) {
  const now = timestamp || clock.now();
  const window = getWindowStatus(now);

  if (window.inWindow) {
    return {
      expected: true,
      type: window.type,
      status: window.status,
      windowEnd: window.windowEnd,
      shouldAlert: false,
      shouldIncrementCounter: false,
      dashboardStatus: window.status,
      message: window.message
    };
  }

  return {
    expected: false,
    type: WINDOW_TYPE.NONE,
    status: STATUS.NORMAL,
    windowEnd: null,
    shouldAlert: true,
    shouldIncrementCounter: true,
    dashboardStatus: 'disconnected',
    message: 'Unexpected disconnect'
  };
}

/**
 * Check if a recovery was missed (Gateway didn't return by window end).
 *
 * Call this at the end of a restart window.
 *
 * @param {boolean} isConnected - Current connection status
 * @param {string} windowType - Type of window that just ended
 * @returns {Object} Missed recovery status
 */
function checkMissedRecovery(isConnected, windowType) {
  if (isConnected) {
    return {
      missed: false,
      shouldAlert: false
    };
  }

  // Not connected at end of window - this IS a problem
  return {
    missed: true,
    shouldAlert: true,
    status: STATUS.MISSED_RECOVERY,
    message: `Gateway did not return from ${windowType} restart`
  };
}

/**
 * Log a disconnect event with window awareness.
 *
 * @param {Object} info - Disconnect info
 * @param {string} info.accountId - Account ID
 * @param {number} [info.timestamp] - Disconnect timestamp
 */
function logDisconnect(info) {
  const timestamp = info.timestamp || clock.now();
  const classification = classifyDisconnect(timestamp);

  const eventData = {
    accountId: info.accountId,
    timestamp,
    ...classification
  };

  if (classification.expected) {
    console.log(`[RESTART] Expected disconnect during ${classification.type} window`);
    eventLog.logEvent('expected_disconnect', 'restart_window', eventData);
  } else {
    console.warn('[RESTART] Unexpected disconnect outside restart window');
    eventLog.logEvent('unexpected_disconnect', 'restart_window', eventData);
  }

  // Store status in system_state for dashboard
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'gateway_disconnect_status',
    JSON.stringify({
      status: classification.dashboardStatus,
      expected: classification.expected,
      windowType: classification.type,
      windowEnd: classification.windowEnd,
      timestamp
    }),
    timestamp
  ]);

  return classification;
}

/**
 * Log a reconnection event.
 *
 * @param {Object} info - Reconnect info
 * @param {string} info.accountId - Account ID
 * @param {number} [info.timestamp] - Reconnect timestamp
 */
function logReconnect(info) {
  const timestamp = info.timestamp || clock.now();

  eventLog.logEvent('gateway_reconnected', 'restart_window', {
    accountId: info.accountId,
    timestamp
  });

  // Clear disconnect status
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'gateway_disconnect_status',
    JSON.stringify({ status: 'connected', timestamp }),
    timestamp
  ]);
}

/**
 * Get the current gateway status for the dashboard.
 *
 * @returns {Object} Dashboard status
 */
function getDashboardStatus() {
  const row = db.queryOne(
    'SELECT value FROM system_state WHERE key = ?',
    ['gateway_disconnect_status']
  );

  if (!row) {
    return { status: 'unknown' };
  }

  try {
    return JSON.parse(row.value);
  } catch (e) {
    return { status: 'unknown' };
  }
}

/**
 * Get the configuration (for testing).
 */
function getConfig() {
  return { ...config };
}

module.exports = {
  WINDOW_TYPE,
  STATUS,
  getWindowStatus,
  classifyDisconnect,
  checkMissedRecovery,
  logDisconnect,
  logReconnect,
  getDashboardStatus,
  getConfig
};
