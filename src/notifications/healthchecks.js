'use strict';

/**
 * Healthchecks.io integration - six separate subsystem monitors.
 *
 * Exit criteria:
 * - All six Healthchecks endpoints ping successfully
 * - A suppressed maintenance window does not trigger a Healthchecks alert
 *
 * Six subsystems:
 * 1. process   - MIDAS process heartbeat (most frequent)
 * 2. broker    - IBKR connection status
 * 3. data      - Market data freshness
 * 4. scheduler - Scheduler tick health
 * 5. database  - Database health
 * 6. notifications - Notification delivery health
 *
 * Suppression windows:
 * - Daily Gateway restart (typically 23:45-00:15 ET)
 * - Weekly credential window (configurable, requires 2FA)
 */

const https = require('https');
const clock = require('../core/clock');

// Six subsystem endpoints
const SUBSYSTEMS = {
  process: {
    name: 'Process Heartbeat',
    description: 'MIDAS process is alive',
    intervalSec: 60,      // Ping every minute
    graceSec: 120         // Alert if missed for 2 minutes
  },
  broker: {
    name: 'Broker Connection',
    description: 'IBKR connection is active',
    intervalSec: 300,     // Ping every 5 minutes
    graceSec: 600         // Alert if missed for 10 minutes
  },
  data: {
    name: 'Market Data',
    description: 'Market data is fresh',
    intervalSec: 300,     // Ping every 5 minutes
    graceSec: 900         // Alert if missed for 15 minutes
  },
  scheduler: {
    name: 'Scheduler',
    description: 'Scheduler tick loop is running',
    intervalSec: 60,      // Ping every minute
    graceSec: 180         // Alert if missed for 3 minutes
  },
  database: {
    name: 'Database',
    description: 'Database is responsive',
    intervalSec: 300,     // Ping every 5 minutes
    graceSec: 600         // Alert if missed for 10 minutes
  },
  notifications: {
    name: 'Notifications',
    description: 'Notification delivery is working',
    intervalSec: 600,     // Ping every 10 minutes
    graceSec: 1200        // Alert if missed for 20 minutes
  }
};

// Configuration
let config = {
  baseUrl: 'https://hc-ping.com',
  urls: {
    process: null,
    broker: null,
    data: null,
    scheduler: null,
    database: null,
    notifications: null
  },
  timeout: 5000,
  // Daily Gateway restart window (UTC)
  gatewayRestartWindow: {
    enabled: true,
    startHour: 4,   // 04:00 UTC (~23:00-00:00 ET depending on DST)
    startMinute: 45,
    durationMinutes: 30
  },
  // Weekly credential window (UTC)
  credentialWindow: {
    enabled: true,
    dayOfWeek: 0,   // Sunday
    startHour: 5,   // 05:00 UTC
    startMinute: 0,
    durationMinutes: 120
  }
};

// Per-subsystem state
const state = new Map();

// Statistics
const stats = {
  pingsSent: 0,
  pingsSucceeded: 0,
  pingsFailed: 0,
  pingsSuppressed: 0,
  lastPingAt: null,
  lastError: null
};

/**
 * Initialize the Healthchecks module.
 *
 * @param {object} options - Configuration
 * @param {object} options.urls - Ping URLs for each subsystem
 * @param {string} [options.baseUrl] - Base URL override
 * @param {object} [options.gatewayRestartWindow] - Gateway restart window config
 * @param {object} [options.credentialWindow] - Credential window config
 */
function init(options) {
  if (!options.urls) {
    throw new Error('Healthcheck URLs required');
  }

  config = {
    ...config,
    ...options,
    urls: {
      ...config.urls,
      ...options.urls
    }
  };

  // Initialize state for each subsystem
  for (const [key, subsystem] of Object.entries(SUBSYSTEMS)) {
    state.set(key, {
      lastPingAt: null,
      lastSuccess: null,
      lastError: null,
      pingCount: 0,
      successCount: 0,
      failCount: 0,
      nextPingAt: clock.now() + (subsystem.intervalSec * 1000)
    });
  }
}

/**
 * Check if currently in the daily Gateway restart window.
 *
 * @param {number} [timestamp] - Time to check (defaults to now)
 * @returns {boolean}
 */
function isInGatewayRestartWindow(timestamp) {
  if (!config.gatewayRestartWindow.enabled) {
    return false;
  }

  const ts = timestamp ?? clock.now();
  const d = clock.toDate(ts);
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();

  const { startHour, startMinute, durationMinutes } = config.gatewayRestartWindow;

  // Convert to minutes since midnight for easier comparison
  const currentMinutes = hour * 60 + minute;
  const windowStart = startHour * 60 + startMinute;
  const windowEnd = windowStart + durationMinutes;

  // Handle window crossing midnight
  if (windowEnd > 24 * 60) {
    return currentMinutes >= windowStart || currentMinutes < (windowEnd % (24 * 60));
  }

  return currentMinutes >= windowStart && currentMinutes < windowEnd;
}

/**
 * Check if currently in the weekly credential window.
 *
 * @param {number} [timestamp] - Time to check (defaults to now)
 * @returns {boolean}
 */
function isInCredentialWindow(timestamp) {
  if (!config.credentialWindow.enabled) {
    return false;
  }

  const ts = timestamp ?? clock.now();
  const d = clock.toDate(ts);
  const dayOfWeek = d.getUTCDay();
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();

  const { dayOfWeek: windowDay, startHour, startMinute, durationMinutes } = config.credentialWindow;

  // Must be the right day
  if (dayOfWeek !== windowDay) {
    return false;
  }

  const currentMinutes = hour * 60 + minute;
  const windowStart = startHour * 60 + startMinute;
  const windowEnd = windowStart + durationMinutes;

  return currentMinutes >= windowStart && currentMinutes < windowEnd;
}

/**
 * Check if pings should be suppressed (in any maintenance window).
 *
 * @param {number} [timestamp] - Time to check
 * @returns {{suppressed: boolean, reason: string|null}}
 */
function isSuppressed(timestamp) {
  if (isInGatewayRestartWindow(timestamp)) {
    return { suppressed: true, reason: 'gateway_restart_window' };
  }

  if (isInCredentialWindow(timestamp)) {
    return { suppressed: true, reason: 'credential_window' };
  }

  return { suppressed: false, reason: null };
}

/**
 * Ping a subsystem endpoint.
 *
 * @param {string} subsystem - Subsystem key (process, broker, etc.)
 * @param {object} [options] - Ping options
 * @param {boolean} [options.forcePing] - Ignore suppression windows
 * @param {string} [options.status] - 'success' or 'fail'
 * @returns {Promise<{success: boolean, suppressed: boolean, reason?: string, error?: string}>}
 */
async function ping(subsystem, options = {}) {
  const { forcePing = false, status = 'success' } = options;

  // Validate subsystem
  if (!SUBSYSTEMS[subsystem]) {
    return {
      success: false,
      suppressed: false,
      error: `Unknown subsystem: ${subsystem}`
    };
  }

  // Check for configured URL
  const url = config.urls[subsystem];
  if (!url) {
    return {
      success: false,
      suppressed: false,
      error: `No URL configured for subsystem: ${subsystem}`
    };
  }

  // Check suppression unless forced
  if (!forcePing) {
    const suppression = isSuppressed();
    if (suppression.suppressed) {
      stats.pingsSuppressed++;
      return {
        success: true, // Not an error, just suppressed
        suppressed: true,
        reason: suppression.reason
      };
    }
  }

  // Get subsystem state
  const subState = state.get(subsystem);
  subState.pingCount++;
  subState.lastPingAt = clock.now();
  stats.pingsSent++;

  // Build ping URL with optional status
  let pingUrl = url;
  if (status === 'fail') {
    pingUrl = `${url}/fail`;
  }
  // Auto-create the check on first ping when pinging by project ping key (H4.4)
  if (config.autoCreate) {
    pingUrl += '?create=1';
  }

  // Injected transport (tests): (url) => Promise<{statusCode}>
  if (typeof config.request === 'function') {
    try {
      const res = await config.request(pingUrl);
      const ok = res && res.statusCode >= 200 && res.statusCode < 300;
      if (ok) { subState.successCount++; subState.lastSuccess = clock.now(); stats.pingsSucceeded++; stats.lastPingAt = clock.now(); }
      else { subState.failCount++; subState.lastError = `HTTP ${res && res.statusCode}`; stats.pingsFailed++; }
      return { success: ok, suppressed: false, statusCode: res && res.statusCode, status };
    } catch (err) {
      subState.failCount++; subState.lastError = err.message; stats.pingsFailed++;
      return { success: false, suppressed: false, error: err.message };
    }
  }

  return new Promise((resolve) => {
    const parsedUrl = new URL(pingUrl);

    const req = https.request({
      hostname: parsedUrl.hostname,
      port: 443,
      path: parsedUrl.pathname + parsedUrl.search,
      method: 'POST',
      timeout: config.timeout
    }, (res) => {
      // Read response (usually empty for healthchecks.io)
      res.on('data', () => {});
      res.on('end', () => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          subState.successCount++;
          subState.lastSuccess = clock.now();
          stats.pingsSucceeded++;
          stats.lastPingAt = clock.now();
          resolve({
            success: true,
            suppressed: false,
            statusCode: res.statusCode
          });
        } else {
          subState.failCount++;
          subState.lastError = `HTTP ${res.statusCode}`;
          stats.pingsFailed++;
          stats.lastError = `${subsystem}: HTTP ${res.statusCode}`;
          resolve({
            success: false,
            suppressed: false,
            error: `HTTP ${res.statusCode}`
          });
        }
      });
    });

    req.on('error', (err) => {
      subState.failCount++;
      subState.lastError = err.message;
      stats.pingsFailed++;
      stats.lastError = `${subsystem}: ${err.message}`;
      resolve({
        success: false,
        suppressed: false,
        error: err.message
      });
    });

    req.on('timeout', () => {
      req.destroy();
      subState.failCount++;
      subState.lastError = 'Timeout';
      stats.pingsFailed++;
      stats.lastError = `${subsystem}: Timeout`;
      resolve({
        success: false,
        suppressed: false,
        error: 'Timeout'
      });
    });

    req.end();
  });
}

/**
 * Ping all subsystems that are due.
 *
 * @param {object} [options] - Ping options
 * @param {boolean} [options.forcePing] - Ignore suppression
 * @returns {Promise<object>} Results for each subsystem
 */
async function pingAll(options = {}) {
  const results = {};
  const now = clock.now();

  for (const subsystem of Object.keys(SUBSYSTEMS)) {
    const subState = state.get(subsystem);

    // Check if this subsystem is due for a ping
    if (subState && now >= subState.nextPingAt) {
      results[subsystem] = await ping(subsystem, options);

      // Schedule next ping
      subState.nextPingAt = now + (SUBSYSTEMS[subsystem].intervalSec * 1000);
    }
  }

  return results;
}

/**
 * Ping all subsystems immediately (bypass scheduling).
 *
 * @param {object} [options] - Ping options
 * @returns {Promise<object>} Results for each subsystem
 */
async function pingAllNow(options = {}) {
  const results = {};

  for (const subsystem of Object.keys(SUBSYSTEMS)) {
    results[subsystem] = await ping(subsystem, options);
  }

  return results;
}

/**
 * Report a subsystem failure.
 *
 * @param {string} subsystem - Subsystem key
 * @returns {Promise<object>} Ping result
 */
async function reportFailure(subsystem) {
  return ping(subsystem, { status: 'fail', forcePing: true });
}

/**
 * Get status of all subsystems.
 *
 * @returns {object}
 */
function getStatus() {
  const result = {};

  for (const [key, subsystem] of Object.entries(SUBSYSTEMS)) {
    const subState = state.get(key);
    result[key] = {
      ...subsystem,
      configured: !!config.urls[key],
      ...subState
    };
  }

  return result;
}

/**
 * Get subsystem definitions.
 *
 * @returns {object}
 */
function getSubsystems() {
  return { ...SUBSYSTEMS };
}

/**
 * Get statistics.
 *
 * @returns {object}
 */
function getStats() {
  return {
    ...stats,
    subsystems: getStatus(),
    currentSuppression: isSuppressed()
  };
}

/**
 * Get current maintenance window status.
 *
 * @returns {object}
 */
function getMaintenanceWindowStatus() {
  return {
    gatewayRestart: {
      active: isInGatewayRestartWindow(),
      config: config.gatewayRestartWindow
    },
    credential: {
      active: isInCredentialWindow(),
      config: config.credentialWindow
    },
    anySuppression: isSuppressed()
  };
}

/**
 * Reset state (for testing).
 */
function reset() {
  state.clear();
  delete config.request;
  delete config.autoCreate;
  stats.pingsSent = 0;
  stats.pingsSucceeded = 0;
  stats.pingsFailed = 0;
  stats.pingsSuppressed = 0;
  stats.lastPingAt = null;
  stats.lastError = null;

  config.urls = {
    process: null,
    broker: null,
    data: null,
    scheduler: null,
    database: null,
    notifications: null
  };
}

/**
 * Check if initialized.
 *
 * @returns {boolean}
 */
function isInitialized() {
  return Object.values(config.urls).some(url => url !== null);
}

/**
 * List configured subsystems.
 *
 * @returns {string[]}
 */
function listConfigured() {
  return Object.entries(config.urls)
    .filter(([, url]) => url !== null)
    .map(([key]) => key);
}

module.exports = {
  init,
  ping,
  pingAll,
  pingAllNow,
  reportFailure,
  getStatus,
  getSubsystems,
  getStats,
  getMaintenanceWindowStatus,
  isInGatewayRestartWindow,
  isInCredentialWindow,
  isSuppressed,
  reset,
  isInitialized,
  listConfigured,
  SUBSYSTEMS
};
