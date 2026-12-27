'use strict';

/**
 * Router - severity routing, quiet hours, and escalation.
 *
 * Routing rules:
 * - Each severity maps to one or more channels
 * - Quiet hours suppress info and warning
 * - Critical ALWAYS sends - no exceptions
 *
 * Escalation:
 * - Unacknowledged critical alerts re-send after a configurable interval
 * - Maximum escalation attempts prevents infinite loops
 */

const clock = require('../core/clock');
const dedup = require('./dedup');
const outbox = require('./outbox');

// Dependencies (injected)
let db = null;

// Configuration
let config = {
  routing: {
    info: { channels: ['telegram'], respectQuietHours: true },
    warning: { channels: ['telegram'], respectQuietHours: true },
    error: { channels: ['telegram'], respectQuietHours: false },
    critical: { channels: ['telegram'], respectQuietHours: false, bypassDedup: false }
  },
  quietHours: {
    enabled: true,
    start: '04:00',  // UTC
    end: '12:00',    // UTC
    daysOfWeek: [0, 1, 2, 3, 4, 5, 6]
  },
  escalation: {
    intervalSec: 300,
    maxAttempts: 3,
    prefix: '[ESCALATION]'
  }
};

// Escalation tracking (in-memory, rebuilt from DB on startup)
const escalationTracking = new Map();

/**
 * Initialize the router.
 *
 * @param {object} options - Initialization options
 * @param {object} options.db - Database connection
 * @param {object} [options.config] - Router configuration
 */
function init(options) {
  if (!options.db) {
    throw new Error('Database connection required');
  }
  db = options.db;

  if (options.config) {
    config = mergeConfig(config, options.config);
  }
}

/**
 * Deep merge configuration objects.
 *
 * @param {object} base - Base config
 * @param {object} override - Override values
 * @returns {object} Merged config
 */
function mergeConfig(base, override) {
  const result = { ...base };

  for (const key of Object.keys(override)) {
    if (override[key] && typeof override[key] === 'object' && !Array.isArray(override[key])) {
      result[key] = mergeConfig(base[key] || {}, override[key]);
    } else {
      result[key] = override[key];
    }
  }

  return result;
}

/**
 * Check if current time is within quiet hours.
 *
 * @returns {boolean}
 */
function isQuietHours() {
  if (!config.quietHours.enabled) {
    return false;
  }

  // Wall clock: UTC by default; quietHours.timeZone ('local' = this machine's
  // zone, or an IANA name) makes quiet hours follow local time and DST (H4.2).
  const { dayOfWeek, currentMinutes } = wallClock(clock.now(), config.quietHours.timeZone);

  // Check if today is a quiet day
  if (!config.quietHours.daysOfWeek.includes(dayOfWeek)) {
    return false;
  }

  // Parse start and end times
  const [startHour, startMin] = config.quietHours.start.split(':').map(Number);
  const [endHour, endMin] = config.quietHours.end.split(':').map(Number);

  const startMinutes = startHour * 60 + startMin;
  const endMinutes = endHour * 60 + endMin;

  // Handle overnight quiet hours (e.g., 22:00 to 06:00)
  if (startMinutes > endMinutes) {
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  }

  return currentMinutes >= startMinutes && currentMinutes < endMinutes;
}

const WEEKDAY = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function wallClock(ts, timeZone) {
  if (!timeZone || timeZone === 'UTC') {
    const d = new Date(ts);
    return { dayOfWeek: d.getUTCDay(), currentMinutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
  const tz = timeZone === 'local' ? Intl.DateTimeFormat().resolvedOptions().timeZone : timeZone;
  const parts = {};
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  for (const p of fmt.formatToParts(new Date(ts))) parts[p.type] = p.value;
  return { dayOfWeek: WEEKDAY[parts.weekday], currentMinutes: (Number(parts.hour) % 24) * 60 + Number(parts.minute) };
}

/**
 * Route an alert through the notification system.
 *
 * This is the main entry point for sending notifications.
 * It handles deduplication, quiet hours, and routing.
 *
 * @param {object} alert - Alert to route
 * @param {string} alert.alertKey - Unique identifier for this alert type
 * @param {string} alert.text - Alert message text
 * @param {string} alert.severity - info | warning | error | critical
 * @returns {{queued: boolean, suppressed: boolean, reason: string}}
 */
function route(alert) {
  if (!db) {
    throw new Error('Router not initialized');
  }

  const { alertKey, text, severity } = alert;
  const routingConfig = config.routing[severity] || config.routing.info;
  // Telegram topic and pre-built HTML ride along to the channel unchanged.
  const extra = {};
  if (alert.topic) extra.topic = alert.topic;
  if (alert.html) extra.html = true;

  // Critical ALWAYS sends - no quiet hours. alert.ignoreQuietHours: trade log
  // and daily summary messages report what already happened, so they go out.
  if (severity !== 'critical' && !alert.ignoreQuietHours && routingConfig.respectQuietHours && isQuietHours()) {
    return {
      queued: false,
      suppressed: true,
      reason: 'quiet_hours'
    };
  }

  // Check deduplication (unless bypassed)
  if (!routingConfig.bypassDedup) {
    const dedupResult = dedup.check(alertKey, severity);

    if (dedupResult.suppress) {
      return {
        queued: false,
        suppressed: true,
        suppressedCount: dedupResult.suppressedCount,
        reason: 'dedup_window'
      };
    }

    // If we have a suppressed count, include it in the message
    if (dedupResult.suppressedCount > 0) {
      return queueToChannels(routingConfig.channels, {
        alertKey,
        text,
        severity,
        suppressedCount: dedupResult.suppressedCount,
        ...extra
      });
    }
  }

  // Normal send
  return queueToChannels(routingConfig.channels, { alertKey, text, severity, ...extra });
}

/**
 * Queue an alert to multiple channels.
 *
 * @param {string[]} channels - Channel names
 * @param {object} alert - Alert data
 * @returns {{queued: boolean, suppressed: boolean, reason: string}}
 */
function queueToChannels(channels, alert) {
  let queued = false;

  for (const channelName of channels) {
    try {
      outbox.queue({
        channel: channelName,
        text: alert.text,
        severity: alert.severity,
        alertKey: alert.alertKey,
        suppressedCount: alert.suppressedCount,
        topic: alert.topic,
        html: alert.html
      });
      queued = true;
    } catch (err) {
      // Log but continue to other channels
      console.error(`Failed to queue to ${channelName}: ${err.message}`);
    }
  }

  // Record the alert for dedup tracking
  if (queued && alert.alertKey) {
    for (const channelName of channels) {
      dedup.recordAlert(alert.alertKey, alert.severity, channelName);
    }
  }

  // Track critical for escalation
  if (alert.severity === 'critical' && queued) {
    trackForEscalation(alert.alertKey, alert.text);
  }

  return {
    queued,
    suppressed: false,
    reason: queued ? 'queued' : 'queue_failed'
  };
}

/**
 * Track a critical alert for escalation.
 *
 * @param {string} alertKey - Alert key
 */
function trackForEscalation(alertKey, text) {
  const now = clock.now();

  escalationTracking.set(alertKey, {
    text: text || '',
    firstSentAt: now,
    lastSentAt: now,
    attempts: 1,
    acknowledged: false
  });
}

/**
 * Acknowledge a critical alert (prevents escalation).
 *
 * @param {string} alertKey - Alert key to acknowledge
 * @returns {boolean} Whether the alert was found and acknowledged
 */
function acknowledge(alertKey) {
  const tracking = escalationTracking.get(alertKey);

  if (tracking) {
    tracking.acknowledged = true;
    return true;
  }

  return false;
}

/**
 * Acknowledge every tracked critical alert (Telegram /ack).
 *
 * @returns {number} how many were newly acknowledged
 */
function acknowledgeAll() {
  let n = 0;
  for (const tracking of escalationTracking.values()) {
    if (!tracking.acknowledged) {
      tracking.acknowledged = true;
      n++;
    }
  }
  return n;
}

/**
 * Check and process escalations.
 * Should be called periodically (e.g., every minute).
 *
 * @returns {{escalated: string[], maxed: string[]}}
 */
function processEscalations() {
  const now = clock.now();
  const intervalMs = config.escalation.intervalSec * 1000;
  const escalated = [];
  const maxed = [];

  for (const [alertKey, tracking] of escalationTracking) {
    if (tracking.acknowledged) {
      continue;
    }

    if (tracking.attempts >= config.escalation.maxAttempts) {
      maxed.push(alertKey);
      continue;
    }

    const timeSinceLastSend = now - tracking.lastSentAt;

    if (timeSinceLastSend >= intervalMs) {
      // Escalate
      tracking.attempts++;
      tracking.lastSentAt = now;

      // Queue escalation message
      // H4: repeat what the alert was about (it used to be only the prefix)
      const escalationText = `${config.escalation.prefix} (Attempt ${tracking.attempts}/${config.escalation.maxAttempts}) ${tracking.text || alertKey}. Reply /ack to stop.`;

      for (const channelName of config.routing.critical.channels) {
        outbox.queue({
          channel: channelName,
          text: escalationText,
          severity: 'critical',
          alertKey: `${alertKey}:escalation`
        });
      }

      escalated.push(alertKey);
    }
  }

  return { escalated, maxed };
}

/**
 * Get escalation status for an alert.
 *
 * @param {string} alertKey - Alert key
 * @returns {object|null} Escalation tracking data or null
 */
function getEscalationStatus(alertKey) {
  return escalationTracking.get(alertKey) || null;
}

/**
 * Clear escalation tracking for an alert.
 *
 * @param {string} alertKey - Alert key
 */
function clearEscalation(alertKey) {
  escalationTracking.delete(alertKey);
}

/**
 * Clear all escalation tracking (for testing or reset).
 */
function clearAllEscalations() {
  escalationTracking.clear();
}

/**
 * Get current configuration (for inspection).
 *
 * @returns {object}
 */
function getConfig() {
  return { ...config };
}

/**
 * Reset state (for testing).
 */
function reset() {
  db = null;
  escalationTracking.clear();
  config = {
    routing: {
      info: { channels: ['telegram'], respectQuietHours: true },
      warning: { channels: ['telegram'], respectQuietHours: true },
      error: { channels: ['telegram'], respectQuietHours: false },
      critical: { channels: ['telegram'], respectQuietHours: false, bypassDedup: false }
    },
    quietHours: {
      enabled: true,
      start: '04:00',
      end: '12:00',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6]
    },
    escalation: {
      intervalSec: 300,
      maxAttempts: 3,
      prefix: '[ESCALATION]'
    }
  };
}

module.exports = {
  init,
  route,
  isQuietHours,
  acknowledge,
  acknowledgeAll,
  processEscalations,
  getEscalationStatus,
  clearEscalation,
  clearAllEscalations,
  getConfig,
  reset
};
