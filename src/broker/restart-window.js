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
 * CONFIGURATION (Hookup Plan H4.6):
 * IBC restarts Gateway at AutoRestartTime in the Mac's LOCAL time zone
 * (America/Denver here), not UTC. Windows are therefore local wall-clock
 * times in GATEWAY_RESTART_TZ (default: this machine's time zone), so they
 * follow daylight saving time. Timestamps in and out stay UTC milliseconds.
 *
 * Daily restart (every day):
 *   GATEWAY_DAILY_RESTART_TIME   (default "23:45", = IBC AutoRestartTime)
 *   GATEWAY_DAILY_WINDOW_MINUTES (default 15)
 *
 * Sunday cold restart (weekly, needs 2FA on the phone):
 *   GATEWAY_COLD_RESTART_TIME    (default "07:05", = IBC ColdRestartTime)
 *   GATEWAY_COLD_WINDOW_MINUTES  (default 30)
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

function parseHHMM(text, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text || '').trim());
  if (!m) return fallback;
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

function systemTimeZone() {
  // IBC restarts Gateway on the machine's wall clock. MIDAS itself runs with
  // TZ=America/New_York (.env), so the process zone is NOT the machine's:
  // read the machine's zone from /etc/localtime first (found 2026-12-23: the
  // 23:45 MST restart was classified as unexpected because 23:45 was read as
  // Eastern time).
  try {
    const link = require('fs').readlinkSync('/etc/localtime');
    const m = /zoneinfo\/(.+)$/.exec(link);
    if (m) return m[1];
  } catch (e) { /* no symlink (Linux container, Windows): fall back */ }
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (e) {
    return 'UTC';
  }
}

function defaultConfig() {
  const daily = parseHHMM(process.env.GATEWAY_DAILY_RESTART_TIME, { hour: 23, minute: 45 });
  const cold = parseHHMM(process.env.GATEWAY_COLD_RESTART_TIME, { hour: 7, minute: 5 });
  return {
    timeZone: process.env.GATEWAY_RESTART_TZ || systemTimeZone(),
    dailyRestartHour: daily.hour,
    dailyRestartMinute: daily.minute,
    dailyWindowMinutes: parseInt(process.env.GATEWAY_DAILY_WINDOW_MINUTES || '15', 10),
    coldRestartDay: 0, // Sunday
    coldRestartHour: cold.hour,
    coldRestartMinute: cold.minute,
    coldWindowMinutes: parseInt(process.env.GATEWAY_COLD_WINDOW_MINUTES || '30', 10)
  };
}

const config = defaultConfig();

/**
 * Override configuration (tests, or a caller with its own settings).
 * configure() with no argument restores the environment defaults.
 */
function configure(overrides) {
  Object.assign(config, overrides ? { ...config, ...overrides } : defaultConfig());
  return { ...config };
}

const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map();

/**
 * Wall-clock parts of a UTC timestamp in a time zone.
 * @returns {{dayOfWeek: number, hour: number, minute: number, second: number}}
 */
function localParts(timestamp, timeZone) {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone, weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    });
    formatters.set(timeZone, fmt);
  }
  const parts = {};
  for (const p of fmt.formatToParts(new Date(timestamp))) parts[p.type] = p.value;
  return {
    dayOfWeek: WEEKDAYS[parts.weekday],
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second)
  };
}

/**
 * Check if a timestamp is within a daily local-time window.
 *
 * @param {number} timestamp - UTC timestamp to check
 * @param {number} windowStartHour - Window start hour (local, config.timeZone)
 * @param {number} windowStartMinute - Window start minute
 * @param {number} windowMinutes - Window duration in minutes
 * @param {number} [dayOfWeek] - Only on this local weekday (0 = Sunday)
 * @returns {Object} { inWindow, windowStart, windowEnd } (UTC ms when inWindow)
 */
function isInTimeWindow(timestamp, windowStartHour, windowStartMinute, windowMinutes, dayOfWeek) {
  const local = localParts(timestamp, config.timeZone);
  const nowMin = local.hour * 60 + local.minute;
  const startMin = windowStartHour * 60 + windowStartMinute;
  const sinceStart = (nowMin - startMin + 1440) % 1440; // minutes since the most recent start
  // The window may cross local midnight; its weekday is the day it started.
  const startDay = nowMin >= startMin ? local.dayOfWeek : (local.dayOfWeek + 6) % 7;

  const inWindow = sinceStart < windowMinutes && (dayOfWeek === undefined || startDay === dayOfWeek);
  if (!inWindow) {
    return { inWindow: false, windowStart: null, windowEnd: null };
  }
  const windowStart = timestamp - (sinceStart * 60 + local.second) * 1000 - (timestamp % 1000);
  return {
    inWindow: true,
    windowStart,
    windowEnd: windowStart + windowMinutes * 60 * 1000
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

  // Check Sunday cold restart window first (takes priority)
  {
    const coldWindow = isInTimeWindow(
      now,
      config.coldRestartHour,
      config.coldRestartMinute,
      config.coldWindowMinutes,
      config.coldRestartDay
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
  getConfig,
  configure,
  localParts
};
