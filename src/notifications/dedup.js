'use strict';

/**
 * Deduplication - prevent alert storms.
 *
 * The failure this guards against: a disconnect fires twenty alerts in a minute,
 * and one such storm teaches the operator to ignore Telegram permanently.
 *
 * How it works:
 * - Each alert has an alert_key (e.g., 'connection.lost', 'reconciliation.break.SPY')
 * - Identical keys within the suppression window are counted, not sent
 * - When the window expires, ONE message is sent with the suppressed count
 * - Critical alerts use a shorter window but are still deduplicated
 *
 * The suppression counter is stored in notification_log, not in memory,
 * so it survives restart.
 */

const clock = require('../core/clock');

// Dependencies (injected)
let db = null;

// Configuration
let config = {
  defaultWindowSec: 300,
  windowsBySeverity: {
    info: 600,
    warning: 300,
    error: 120,
    critical: 60
  },
  maxSuppressedBeforeForce: 10
};

/**
 * Initialize deduplication.
 *
 * @param {object} options - Initialization options
 * @param {object} options.db - Database connection
 * @param {object} [options.config] - Dedup configuration
 */
function init(options) {
  if (!options.db) {
    throw new Error('Database connection required');
  }
  db = options.db;

  if (options.config) {
    config = { ...config, ...options.config };
  }
}

/**
 * Get suppression window for a severity level.
 *
 * @param {string} severity - info | warning | error | critical
 * @returns {number} Window in milliseconds
 */
function getWindowMs(severity) {
  const windowSec = config.windowsBySeverity[severity] || config.defaultWindowSec;
  return windowSec * 1000;
}

/**
 * Check if an alert should be suppressed or sent.
 *
 * @param {string} alertKey - Unique identifier for this alert type
 * @param {string} severity - info | warning | error | critical
 * @returns {{suppress: boolean, suppressedCount: number, lastAlertId: number|null}}
 */
function check(alertKey, severity) {
  if (!db) {
    throw new Error('Dedup not initialized');
  }

  const now = clock.now();
  const windowMs = getWindowMs(severity);
  const windowStart = now - windowMs;

  // Find the most recent unsent (suppressed) entry for this key within the window
  const recentEntry = db.prepare(`
    SELECT id, suppressed_count, created_at
    FROM notification_log
    WHERE alert_key = ?
      AND created_at >= ?
      AND sent_at IS NULL
    ORDER BY created_at DESC
    LIMIT 1
  `).get(alertKey, windowStart);

  if (recentEntry) {
    // Already suppressing - increment counter
    const newCount = recentEntry.suppressed_count + 1;

    // Check if we've hit the force-send threshold
    if (newCount >= config.maxSuppressedBeforeForce) {
      // Time to send - this will be picked up by the caller
      return {
        suppress: false,
        suppressedCount: newCount,
        lastAlertId: recentEntry.id
      };
    }

    // Continue suppressing
    db.prepare(`
      UPDATE notification_log
      SET suppressed_count = ?
      WHERE id = ?
    `).run(newCount, recentEntry.id);

    return {
      suppress: true,
      suppressedCount: newCount,
      lastAlertId: recentEntry.id
    };
  }

  // Check if there's a recent SENT alert for this key
  const recentSent = db.prepare(`
    SELECT id, sent_at
    FROM notification_log
    WHERE alert_key = ?
      AND sent_at IS NOT NULL
      AND sent_at >= ?
    ORDER BY sent_at DESC
    LIMIT 1
  `).get(alertKey, windowStart);

  if (recentSent) {
    // Recently sent - start new suppression window
    const newEntry = db.prepare(`
      INSERT INTO notification_log (alert_key, severity, channel, created_at, suppressed_count)
      VALUES (?, ?, 'pending', ?, 1)
    `).run(alertKey, severity, now);

    return {
      suppress: true,
      suppressedCount: 1,
      lastAlertId: newEntry.lastInsertRowid
    };
  }

  // No recent activity - allow send
  return {
    suppress: false,
    suppressedCount: 0,
    lastAlertId: null
  };
}

/**
 * Mark a suppression entry as sent.
 * Called after the actual send completes.
 *
 * @param {number} entryId - The notification_log entry ID
 * @param {number} timestamp - When it was sent
 */
function markSent(entryId, timestamp) {
  if (!db || !entryId) return;

  db.prepare(`
    UPDATE notification_log
    SET sent_at = ?, delivered_at = ?
    WHERE id = ?
  `).run(timestamp, timestamp, entryId);
}

/**
 * Record a new alert that will be sent immediately.
 * Creates the notification_log entry for tracking.
 *
 * @param {string} alertKey - Alert key
 * @param {string} severity - Severity
 * @param {string} channel - Channel name
 * @returns {number} Entry ID
 */
function recordAlert(alertKey, severity, channel) {
  if (!db) {
    throw new Error('Dedup not initialized');
  }

  const now = clock.now();
  const result = db.prepare(`
    INSERT INTO notification_log (alert_key, severity, channel, created_at, suppressed_count)
    VALUES (?, ?, ?, ?, 0)
  `).run(alertKey, severity, channel, now);

  return result.lastInsertRowid;
}

/**
 * Get suppression statistics for an alert key.
 *
 * @param {string} alertKey - Alert key
 * @param {number} [sincMs] - Look back this many milliseconds
 * @returns {{totalSent: number, totalSuppressed: number, lastSentAt: number|null}}
 */
function getStats(alertKey, sinceMs = 86400000) {
  if (!db) {
    throw new Error('Dedup not initialized');
  }

  const since = clock.now() - sinceMs;

  const row = db.prepare(`
    SELECT
      COUNT(CASE WHEN sent_at IS NOT NULL THEN 1 END) as total_sent,
      SUM(COALESCE(suppressed_count, 0)) as total_suppressed,
      MAX(sent_at) as last_sent_at
    FROM notification_log
    WHERE alert_key = ?
      AND created_at >= ?
  `).get(alertKey, since);

  return {
    totalSent: row.total_sent || 0,
    totalSuppressed: row.total_suppressed || 0,
    lastSentAt: row.last_sent_at
  };
}

/**
 * Clean up old notification_log entries.
 *
 * @param {number} retentionMs - Keep entries newer than this
 * @returns {number} Number of entries deleted
 */
function cleanup(retentionMs = 30 * 24 * 60 * 60 * 1000) {
  if (!db) return 0;

  const cutoff = clock.now() - retentionMs;
  const result = db.prepare(`
    DELETE FROM notification_log
    WHERE created_at < ?
  `).run(cutoff);

  return result.changes;
}

/**
 * Reset state (for testing).
 */
function reset() {
  db = null;
  config = {
    defaultWindowSec: 300,
    windowsBySeverity: {
      info: 600,
      warning: 300,
      error: 120,
      critical: 60
    },
    maxSuppressedBeforeForce: 10
  };
}

module.exports = {
  init,
  check,
  markSent,
  recordAlert,
  getStats,
  getWindowMs,
  cleanup,
  reset
};
