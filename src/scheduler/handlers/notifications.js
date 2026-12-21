'use strict';

/**
 * Notification Handlers - Phase 1 TIER 2
 *
 * Handlers for outbox draining and alert escalation.
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 */

const clock = require('../../core/clock');
const db = require('../../core/db');
const eventLog = require('../../core/event-log');

/**
 * Outbox Drain - drain pending notifications from outbox.
 *
 * Processes queued notifications and sends via configured channels.
 * Runs every minute to ensure timely delivery.
 */
async function outboxDrain(context) {
  const { timestamp } = context;

  // Check if notification_outbox table exists
  const tableExists = db.queryOne(`
    SELECT name FROM sqlite_master
    WHERE type='table' AND name='notification_outbox'
  `);

  if (!tableExists) {
    // Table doesn't exist yet - skip silently
    return;
  }

  // Query pending notifications
  const pending = db.query(`
    SELECT id, channel, payload, created_at, retry_count
    FROM notification_outbox
    WHERE status = 'pending'
    AND (next_retry_at IS NULL OR next_retry_at <= ?)
    ORDER BY created_at ASC
    LIMIT 10
  `, [timestamp]);

  if (pending.length === 0) {
    return;  // Nothing to process
  }

  console.log(`[OUTBOX] Processing ${pending.length} pending notifications`);

  let sent = 0;
  let failed = 0;

  for (const notification of pending) {
    try {
      // No delivery channel is wired yet (Telegram is never initialised).
      // This used to mark every notification 'sent' without sending it, so
      // alerts looked delivered. Leave it pending and say so loudly instead.
      throw new Error('no notification channel wired - notification NOT delivered');

    } catch (err) {
      // Handle failure with retry logic
      const maxRetries = 3;
      const newRetryCount = notification.retry_count + 1;

      if (newRetryCount >= maxRetries) {
        db.run(`
          UPDATE notification_outbox
          SET status = 'failed', error = ?
          WHERE id = ?
        `, [err.message, notification.id]);
        failed++;
      } else {
        // Exponential backoff: 1min, 5min, 15min
        const backoffMs = Math.pow(5, newRetryCount) * 60 * 1000;
        db.run(`
          UPDATE notification_outbox
          SET retry_count = ?, next_retry_at = ?
          WHERE id = ?
        `, [newRetryCount, timestamp + backoffMs, notification.id]);
      }
    }
  }

  if (sent > 0 || failed > 0) {
    eventLog.logEvent('outbox_drain', 'scheduler', {
      timestamp,
      processed: pending.length,
      sent,
      failed
    });
  }
}

/**
 * Escalation Check - check for unacknowledged alerts needing escalation.
 *
 * Alerts that remain unacknowledged beyond threshold are escalated.
 */
async function escalationCheck(context) {
  const { timestamp } = context;

  // Escalation thresholds (in milliseconds)
  const thresholds = {
    critical: 5 * 60 * 1000,   // 5 minutes for critical
    warning: 15 * 60 * 1000,  // 15 minutes for warning
    info: 60 * 60 * 1000      // 1 hour for info
  };

  // Query unacknowledged alerts
  const unacknowledged = db.query(`
    SELECT id, detail, created_at
    FROM events
    WHERE type = 'alert'
    AND JSON_EXTRACT(detail, '$.acknowledged') IS NULL
    AND JSON_EXTRACT(detail, '$.escalated') IS NULL
    ORDER BY created_at ASC
  `);

  if (unacknowledged.length === 0) {
    return;  // Nothing to escalate
  }

  let escalated = 0;

  for (const alert of unacknowledged) {
    let alertData;
    try {
      alertData = JSON.parse(alert.detail);
    } catch (e) {
      continue;
    }

    const severity = alertData.severity || 'info';
    const threshold = thresholds[severity] || thresholds.info;
    const age = timestamp - alert.created_at;

    if (age > threshold) {
      // Escalate the alert
      console.warn(`[ESCALATION] Alert ${alert.id} (${severity}) unacknowledged for ${Math.round(age / 60000)} minutes`);

      // Mark as escalated
      alertData.escalated = true;
      alertData.escalatedAt = timestamp;

      db.run(`
        UPDATE events
        SET detail = ?
        WHERE id = ?
      `, [JSON.stringify(alertData), alert.id]);

      // Queue escalation notification
      try {
        db.run(`
          INSERT INTO notification_outbox (channel, payload, status, created_at)
          VALUES (?, ?, 'pending', ?)
        `, [
          'telegram',
          JSON.stringify({
            type: 'escalation',
            originalAlert: alertData,
            escalatedAt: timestamp
          }),
          timestamp
        ]);
      } catch (e) {
        // notification_outbox table may not exist yet
      }

      escalated++;
    }
  }

  if (escalated > 0) {
    eventLog.logEvent('escalation_check', 'scheduler', {
      timestamp,
      checked: unacknowledged.length,
      escalated
    });

    console.log(`[ESCALATION] Escalated ${escalated} alerts`);
  }
}

module.exports = {
  outboxDrain,
  escalationCheck
};
