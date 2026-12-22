'use strict';

/**
 * Crash Recovery - Phase 8.4
 *
 * Handles recovery after unexpected termination:
 * - Detects orphaned journal entries (in-flight at crash time)
 * - Raises alerts (not halts) on ambiguity
 * - Coordinates with broker state for reconciliation
 *
 * Called during startup sequence (Step 8 in Startup Sequence).
 */

const db = require('../core/db');
const clock = require('../core/clock');
const journal = require('../orders/journal');

// Recovery outcomes
const RECOVERY_OUTCOMES = Object.freeze({
  CLEAN: 'clean',              // No orphans found
  ORPHANS_FOUND: 'orphans_found',  // Orphans detected, alerts raised
  ERROR: 'error'               // Recovery failed
});

/**
 * Perform crash recovery check.
 *
 * Looks for journal entries that were in-flight when process terminated.
 * These represent orders that may or may not have been submitted to the broker.
 *
 * Without a resolver every in-flight entry is an orphan (marked unknown,
 * alert raised). With one (Hookup Plan H1.1, src/startup/account-readiness.js)
 * each entry is first checked against what IBKR reports; only entries the
 * resolver cannot explain become orphans.
 *
 * @param {Object} [options]
 * @param {string} [options.accountId] - Only this account's entries
 * @param {Function} [options.resolve] - entry -> { outcome, detail } | null.
 *   outcome is a journal outcome; 'submitted' means the order is alive at the
 *   broker (stays in flight, no longer unknown). null = cannot tell (orphan).
 * @returns {Object} Recovery result
 */
function performRecovery({ accountId = null, resolve = null } = {}) {
  const now = clock.now();
  let entries = journal.getInFlight();
  if (accountId) entries = entries.filter(e => e.account_id === accountId);

  const resolved = [];
  const orphans = [];
  for (const entry of entries) {
    let verdict = null;
    if (resolve) {
      try {
        verdict = resolve(entry);
      } catch (err) {
        verdict = null;
        console.error(`[crash-recovery] resolver failed for ${entry.client_order_id}: ${err.message}`);
      }
    }
    if (verdict && verdict.outcome) {
      journal.confirmOutcome({ clientOrderId: entry.client_order_id, outcome: verdict.outcome });
      resolved.push({ clientOrderId: entry.client_order_id, outcome: verdict.outcome, detail: verdict.detail || null });
    } else {
      orphans.push(entry);
    }
  }

  if (orphans.length === 0) {
    logRecoveryEvent({
      type: 'recovery_clean',
      timestamp: now,
      accountId,
      message: resolved.length > 0
        ? `${resolved.length} in-flight journal entr${resolved.length === 1 ? 'y' : 'ies'} resolved against the broker`
        : 'No orphaned journal entries found',
      resolved
    });

    return {
      outcome: RECOVERY_OUTCOMES.CLEAN,
      orphansFound: 0,
      orphans: [],
      resolved
    };
  }

  // Mark each orphan as having unknown state
  const processed = [];
  for (const orphan of orphans) {
    journal.markUnknown({
      clientOrderId: orphan.client_order_id,
      detail: `Orphaned at startup - process terminated with order in flight`
    });

    processed.push({
      clientOrderId: orphan.client_order_id,
      intent: orphan.intent,
      submittedAt: orphan.submitted_at,
      ageMs: now - orphan.submitted_at
    });
  }

  // Log recovery event
  logRecoveryEvent({
    type: 'recovery_orphans_found',
    timestamp: now,
    accountId,
    orphanCount: orphans.length,
    orphans: processed.map(o => ({
      clientOrderId: o.clientOrderId,
      ageMs: o.ageMs
    })),
    resolved
  });

  // Raise alert for each orphan
  for (const orphan of processed) {
    raiseOrphanAlert(orphan);
  }

  return {
    outcome: RECOVERY_OUTCOMES.ORPHANS_FOUND,
    orphansFound: orphans.length,
    orphans: processed,
    resolved
  };
}

/**
 * Raise an alert for an orphaned order.
 *
 * This is an ALERT, not a halt. The system continues to operate.
 *
 * @param {Object} orphan - Orphan details
 */
function raiseOrphanAlert(orphan) {
  const now = clock.now();

  // Insert into outbox for notification
  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'warning',
    formatOrphanAlert(orphan),
    `orphan:${orphan.clientOrderId}`,
    now
  ]);
}

/**
 * Format orphan alert message.
 *
 * Must state what happened AND what the human must do.
 *
 * @param {Object} orphan - Orphan details
 * @returns {string} Alert message
 */
function formatOrphanAlert(orphan) {
  const ageMinutes = Math.round(orphan.ageMs / 60000);

  return [
    'ORPHANED ORDER DETECTED',
    '',
    `Order: ${orphan.clientOrderId}`,
    `Submitted: ${ageMinutes} minutes ago`,
    `Intent: ${JSON.stringify(orphan.intent)}`,
    '',
    'WHAT HAPPENED:',
    'Process terminated while this order was in-flight.',
    'Order may or may not have reached the broker.',
    '',
    'WHAT TO DO:',
    '1. Check IBKR Client Portal for order status',
    '2. If order exists at broker, verify it matches intent',
    '3. Resolve via /resolve-orphan <order-id> <outcome>',
    '4. Outcomes: filled, cancelled, rejected',
    '',
    'RUNBOOK: #orphan-order'
  ].join('\n');
}

/**
 * Log a recovery event.
 *
 * @param {Object} eventData - Event details
 */
function logRecoveryEvent(eventData) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, ['crash_recovery', 'crash-recovery', JSON.stringify(eventData), now]);
}

/**
 * Get the last recovery event.
 *
 * @returns {Object|null} Last recovery event or null
 */
function getLastRecovery() {
  const row = db.queryOne(`
    SELECT *
    FROM events
    WHERE type = 'crash_recovery'
    ORDER BY created_at DESC
    LIMIT 1
  `);

  if (!row) {
    return null;
  }

  return {
    ...row,
    detail: JSON.parse(row.detail)
  };
}

/**
 * Get recovery history.
 *
 * @param {Object} options - Query options
 * @param {number} [options.limit=10] - Maximum entries
 * @returns {Array<Object>} Recovery events
 */
function getRecoveryHistory({ limit = 10 } = {}) {
  const rows = db.query(`
    SELECT *
    FROM events
    WHERE type = 'crash_recovery'
    ORDER BY created_at DESC
    LIMIT ?
  `, [limit]);

  return rows.map(row => ({
    ...row,
    detail: JSON.parse(row.detail)
  }));
}

/**
 * Check if there are unresolved orphans.
 *
 * @returns {Object} Orphan status
 */
function getOrphanStatus({ accountId = null } = {}) {
  const orphans = journal.getInFlight()
    .filter(e => e.outcome === 'unknown' && (!accountId || e.account_id === accountId));

  return {
    hasUnresolved: orphans.length > 0,
    count: orphans.length,
    orphans: orphans.map(o => ({
      clientOrderId: o.client_order_id,
      intent: o.intent,
      submittedAt: o.submitted_at
    }))
  };
}

/**
 * Seed a test orphan for verification.
 *
 * Used during testing to verify orphan detection works.
 *
 * @param {Object} params - Seed parameters
 * @param {string} params.clientOrderId - Order ID
 * @param {Object} params.intent - Order intent
 * @returns {Object} Result
 */
function seedTestOrphan({ clientOrderId, intent, accountId = 'paper' }) {
  // Create an in-flight journal entry
  return journal.journalBeforeSubmit({
    accountId,
    clientOrderId,
    intent
  });
}

/**
 * Get recovery status for display.
 *
 * @returns {Object} Recovery status
 */
function getStatus() {
  const lastRecovery = getLastRecovery();
  const orphanStatus = getOrphanStatus();

  return {
    lastRecovery: lastRecovery ? {
      timestamp: lastRecovery.created_at,
      outcome: lastRecovery.detail.type,
      orphansFound: lastRecovery.detail.orphanCount || 0
    } : null,
    unresolvedOrphans: orphanStatus
  };
}

module.exports = {
  // Recovery operations
  performRecovery,

  // Status queries
  getLastRecovery,
  getRecoveryHistory,
  getOrphanStatus,
  getStatus,

  // Testing
  seedTestOrphan,

  // Constants
  RECOVERY_OUTCOMES
};
