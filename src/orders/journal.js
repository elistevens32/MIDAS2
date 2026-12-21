'use strict';

/**
 * Order Journal - Phase 8.3
 *
 * Written BEFORE every broker call (Standing Constraint 16).
 * The in_flight flag indicates the order is pending confirmation.
 *
 * Key properties:
 * - Journal entry created BEFORE broker submission
 * - in_flight=1 until broker confirms (fill, reject, or cancel)
 * - Replay is idempotent - running twice changes nothing
 * - Entries in non-terminal state are never purged regardless of age
 *
 * Used by crash recovery to detect:
 * - Orders that were submitted but never confirmed (ambiguous)
 * - Orders that need reconciliation with broker state
 */

const db = require('../core/db');
const clock = require('../core/clock');
const { accountForInstance, accountForOrder } = require('../core/account-resolver');

// Journal outcomes
const OUTCOMES = Object.freeze({
  SUBMITTED: 'submitted',       // Broker accepted
  FILLED: 'filled',            // Order filled
  REJECTED: 'rejected',        // Broker rejected
  CANCELLED: 'cancelled',      // Order cancelled
  EXPIRED: 'expired',          // Order expired (e.g., DAY order)
  UNKNOWN: 'unknown'           // Crash recovery - state unknown
});

// Terminal outcomes (entry is complete)
const TERMINAL_OUTCOMES = Object.freeze([
  OUTCOMES.FILLED,
  OUTCOMES.REJECTED,
  OUTCOMES.CANCELLED,
  OUTCOMES.EXPIRED
]);

// Default retention in days for completed entries
const DEFAULT_RETENTION_DAYS = 90;

/**
 * Create a journal entry BEFORE submitting to broker.
 *
 * @param {Object} params - Journal entry parameters
 * @param {string} params.clientOrderId - Unique client order ID
 * @param {Object} params.intent - Full order intent (action, quantity, type, etc.)
 * @returns {Object} Result with journal entry ID
 */
function journalBeforeSubmit({ clientOrderId, intent, accountId }) {
  if (!clientOrderId || typeof clientOrderId !== 'string') {
    throw new Error('clientOrderId is required');
  }

  if (!intent || typeof intent !== 'object') {
    throw new Error('intent is required and must be an object');
  }

  const now = clock.now();
  const intentJson = JSON.stringify(intent);

  // Check for existing entry with same clientOrderId
  const existing = db.queryOne(
    'SELECT id, in_flight, outcome FROM order_journal WHERE client_order_id = ?',
    [clientOrderId]
  );

  if (existing) {
    // Idempotent: if already journaled, return existing
    if (existing.in_flight === 1) {
      return {
        journalId: existing.id,
        alreadyJournaled: true,
        inFlight: true
      };
    }

    // Already completed - don't re-journal
    return {
      journalId: existing.id,
      alreadyJournaled: true,
      inFlight: false,
      outcome: existing.outcome
    };
  }

  const resolvedAccountId = accountId || intent.accountId || accountForInstance(intent.instanceId);
  if (!resolvedAccountId) {
    throw new Error(`journalBeforeSubmit: accountId is required (clientOrderId=${clientOrderId})`);
  }

  const result = db.run(`
    INSERT INTO order_journal (account_id, client_order_id, intent, in_flight, submitted_at)
    VALUES (?, ?, ?, 1, ?)
  `, [resolvedAccountId, clientOrderId, intentJson, now]);

  return {
    journalId: result.lastInsertRowid,
    alreadyJournaled: false,
    inFlight: true
  };
}

/**
 * Confirm journal entry after broker response.
 *
 * @param {Object} params - Confirmation parameters
 * @param {string} params.clientOrderId - Client order ID
 * @param {string} params.outcome - Outcome (submitted, filled, rejected, cancelled, expired)
 * @returns {Object} Result
 */
function confirmOutcome({ clientOrderId, outcome }) {
  if (!clientOrderId || typeof clientOrderId !== 'string') {
    throw new Error('clientOrderId is required');
  }

  if (!Object.values(OUTCOMES).includes(outcome)) {
    throw new Error(`Invalid outcome: ${outcome}. Must be one of: ${Object.values(OUTCOMES).join(', ')}`);
  }

  const now = clock.now();
  const inFlight = TERMINAL_OUTCOMES.includes(outcome) ? 0 : 1;

  const existing = db.queryOne(
    'SELECT id FROM order_journal WHERE client_order_id = ?',
    [clientOrderId]
  );

  if (!existing) {
    // Create entry if missing (for orders not journaled - e.g., imported).
    // The account comes from the order row; without one we cannot write.
    const accountId = accountForOrder(clientOrderId);
    if (!accountId) {
      return { created: false, reason: 'unknown_account', inFlight: inFlight === 1 };
    }
    db.run(`
      INSERT INTO order_journal (account_id, client_order_id, intent, in_flight, submitted_at, confirmed_at, outcome)
      VALUES (?, ?, '{}', ?, ?, ?, ?)
    `, [accountId, clientOrderId, inFlight, now, now, outcome]);

    return {
      created: true,
      inFlight: inFlight === 1
    };
  }

  db.run(`
    UPDATE order_journal
    SET in_flight = ?,
        confirmed_at = ?,
        outcome = ?
    WHERE client_order_id = ?
  `, [inFlight, now, outcome, clientOrderId]);

  return {
    updated: true,
    inFlight: inFlight === 1
  };
}

/**
 * Get journal entry by client order ID.
 *
 * @param {string} clientOrderId - Client order ID
 * @returns {Object|null} Journal entry or null
 */
function getEntry(clientOrderId) {
  const row = db.queryOne(
    'SELECT * FROM order_journal WHERE client_order_id = ?',
    [clientOrderId]
  );

  if (!row) {
    return null;
  }

  return {
    ...row,
    intent: JSON.parse(row.intent),
    inFlight: row.in_flight === 1
  };
}

/**
 * Get all in-flight journal entries.
 *
 * @returns {Array<Object>} In-flight entries
 */
function getInFlight() {
  const rows = db.query(`
    SELECT *
    FROM order_journal
    WHERE in_flight = 1
    ORDER BY submitted_at ASC
  `);

  return rows.map(row => ({
    ...row,
    intent: JSON.parse(row.intent),
    inFlight: true
  }));
}

/**
 * Get in-flight count.
 *
 * @returns {number} Number of in-flight entries
 */
function getInFlightCount() {
  const row = db.queryOne(
    'SELECT COUNT(*) as count FROM order_journal WHERE in_flight = 1'
  );
  return row ? row.count : 0;
}

/**
 * Check if an order is in flight.
 *
 * @param {string} clientOrderId - Client order ID
 * @returns {boolean} True if in flight
 */
function isInFlight(clientOrderId) {
  const row = db.queryOne(
    'SELECT in_flight FROM order_journal WHERE client_order_id = ?',
    [clientOrderId]
  );
  return row !== null && row !== undefined && row.in_flight === 1;
}

/**
 * Get recent journal entries.
 *
 * @param {Object} options - Query options
 * @param {number} [options.limit=100] - Maximum entries
 * @param {boolean} [options.inFlightOnly=false] - Only in-flight
 * @returns {Array<Object>} Journal entries
 */
function getRecent({ limit = 100, inFlightOnly = false } = {}) {
  let sql = 'SELECT * FROM order_journal';

  if (inFlightOnly) {
    sql += ' WHERE in_flight = 1';
  }

  sql += ' ORDER BY submitted_at DESC LIMIT ?';

  const rows = db.query(sql, [limit]);

  return rows.map(row => ({
    ...row,
    intent: JSON.parse(row.intent),
    inFlight: row.in_flight === 1
  }));
}

/**
 * Purge old completed journal entries.
 *
 * CRITICAL: Entries with in_flight=1 are NEVER purged regardless of age.
 *
 * @param {Object} options - Purge options
 * @param {number} [options.retentionDays=90] - Days to retain
 * @returns {Object} Result with count purged
 */
function purgeOld({ retentionDays = DEFAULT_RETENTION_DAYS } = {}) {
  const cutoff = clock.now() - (retentionDays * 24 * 60 * 60 * 1000);

  // CRITICAL: Only purge entries where in_flight = 0
  const result = db.run(`
    DELETE FROM order_journal
    WHERE in_flight = 0
      AND confirmed_at IS NOT NULL
      AND confirmed_at < ?
  `, [cutoff]);

  return {
    purged: result.changes,
    cutoffDate: clock.toDate(cutoff).toISOString()
  };
}

/**
 * Mark an entry as having unknown outcome (crash recovery).
 *
 * @param {string} clientOrderId - Client order ID
 * @param {string} detail - Detail about why it's unknown
 * @returns {Object} Result
 */
function markUnknown({ clientOrderId, detail }) {
  const existing = db.queryOne(
    'SELECT id, in_flight FROM order_journal WHERE client_order_id = ?',
    [clientOrderId]
  );

  if (!existing) {
    return { found: false };
  }

  if (existing.in_flight !== 1) {
    return { found: true, alreadyResolved: true };
  }

  const now = clock.now();
  const intent = db.queryOne(
    'SELECT intent FROM order_journal WHERE client_order_id = ?',
    [clientOrderId]
  );

  // Update intent to include unknown marker
  let intentObj = JSON.parse(intent.intent);
  intentObj._recoveryDetail = detail;
  intentObj._markedUnknownAt = now;

  db.run(`
    UPDATE order_journal
    SET outcome = ?,
        intent = ?
    WHERE client_order_id = ?
  `, [OUTCOMES.UNKNOWN, JSON.stringify(intentObj), clientOrderId]);

  // Note: in_flight stays 1 for UNKNOWN - needs manual resolution

  return {
    found: true,
    markedUnknown: true
  };
}

/**
 * Resolve an unknown/ambiguous journal entry.
 *
 * @param {Object} params - Resolution parameters
 * @param {string} params.clientOrderId - Client order ID
 * @param {string} params.outcome - Final outcome
 * @param {string} params.resolvedBy - Who resolved it
 * @returns {Object} Result
 */
function resolveUnknown({ clientOrderId, outcome, resolvedBy }) {
  if (!TERMINAL_OUTCOMES.includes(outcome)) {
    throw new Error(`Resolution outcome must be terminal. Got: ${outcome}`);
  }

  const existing = db.queryOne(
    'SELECT id, outcome, intent FROM order_journal WHERE client_order_id = ?',
    [clientOrderId]
  );

  if (!existing) {
    return { found: false };
  }

  const now = clock.now();
  let intentObj = JSON.parse(existing.intent);
  intentObj._resolvedAt = now;
  intentObj._resolvedBy = resolvedBy;

  db.run(`
    UPDATE order_journal
    SET in_flight = 0,
        confirmed_at = ?,
        outcome = ?,
        intent = ?
    WHERE client_order_id = ?
  `, [now, outcome, JSON.stringify(intentObj), clientOrderId]);

  return {
    found: true,
    resolved: true
  };
}

/**
 * Get journal statistics.
 *
 * @returns {Object} Statistics
 */
function getStats() {
  const total = db.queryOne('SELECT COUNT(*) as count FROM order_journal');
  const inFlight = db.queryOne(
    'SELECT COUNT(*) as count FROM order_journal WHERE in_flight = 1'
  );
  const unknown = db.queryOne(
    'SELECT COUNT(*) as count FROM order_journal WHERE outcome = ?',
    [OUTCOMES.UNKNOWN]
  );

  const byOutcome = db.query(`
    SELECT outcome, COUNT(*) as count
    FROM order_journal
    WHERE outcome IS NOT NULL
    GROUP BY outcome
  `);

  return {
    total: total.count,
    inFlight: inFlight.count,
    unknown: unknown.count,
    byOutcome: byOutcome.reduce((acc, row) => {
      acc[row.outcome] = row.count;
      return acc;
    }, {})
  };
}

module.exports = {
  // Journal operations
  journalBeforeSubmit,
  confirmOutcome,
  getEntry,

  // In-flight queries
  getInFlight,
  getInFlightCount,
  isInFlight,

  // General queries
  getRecent,
  getStats,

  // Maintenance
  purgeOld,

  // Recovery
  markUnknown,
  resolveUnknown,

  // Constants
  OUTCOMES,
  TERMINAL_OUTCOMES,
  DEFAULT_RETENTION_DAYS
};
