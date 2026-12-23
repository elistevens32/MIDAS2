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

const eventLog = require('../../core/event-log');

/**
 * Outbox Drain - backstop for the notification outbox (Hookup Plan H4.1).
 *
 * The outbox's own drain loop (notifications.start(), every second) delivers
 * messages. This task only makes sure nothing sits in the outbox if that loop
 * stopped: it drains up to 20 ready messages through the same code. There is
 * one outbox table (`outbox`) and one drain implementation; this used to read
 * a `notification_outbox` table that does not exist.
 */
async function outboxDrain(context) {
  const { timestamp } = context;
  const notifications = require('../../notifications');
  if (!notifications.isInitialized()) return;

  let processed = 0;
  let sent = 0;
  for (let i = 0; i < 20; i++) {
    const r = await notifications.drain();
    if (r.processed === 0) break;
    processed += r.processed;
    sent += r.succeeded;
  }
  if (processed > 0) {
    eventLog.logEvent('outbox_drain', 'scheduler', { timestamp, processed, sent, pending: notifications.outbox.getPendingCount() });
  }
}

/**
 * Escalation Check - re-send unacknowledged critical alerts (router escalation).
 *
 * The router tracks every critical alert it queued; an alert that is not
 * acknowledged (Telegram /ack, or cleared by recovery) is re-sent every
 * escalation.intervalSec, up to escalation.maxAttempts.
 */
async function escalationCheck(context) {
  const { timestamp } = context;
  const notifications = require('../../notifications');
  if (!notifications.isInitialized()) return;

  const { escalated, maxed } = notifications.processEscalations();
  if (escalated.length > 0) {
    eventLog.logEvent('escalation_check', 'scheduler', { timestamp, escalated, maxed });
    console.log(`[ESCALATION] Re-sent ${escalated.length} unacknowledged critical alert(s)`);
  }
}

module.exports = {
  outboxDrain,
  escalationCheck
};
