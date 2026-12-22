'use strict';

/**
 * Expectations Registry - Phase 6.3
 *
 * Registry for expected position changes. Expectations are pre-registered
 * ahead of known events (fills, corporate actions).
 *
 * CRITICAL INVARIANTS:
 * - Near-miss does NOT match. 300 shares expected, 299 observed = escalate.
 * - No heuristic classification. Pattern matching is a bug, not a feature.
 * - Expired expectations escalate.
 * - Already-consumed expectations escalate.
 * - Pre-registration is NOT the only path to non-genuine classification.
 *
 * Standing Constraints applied:
 * - #7: All times UTC via clock.js
 */

const db = require('../core/db');
const clock = require('../core/clock');
const { accountForInstance } = require('../core/account-resolver');

/**
 * Register an expected position change.
 *
 * @param {Object} expectation - Expectation details
 * @param {string} expectation.symbol - Symbol
 * @param {number} expectation.conId - Contract ID
 * @param {string} expectation.source - Source of expectation (fill, split, dividend, etc.)
 * @param {number} expectation.expectedQuantityDelta - Expected quantity change
 * @param {number} [expectation.expectedCashDeltaCents] - Expected cash change
 * @param {number} expectation.expectedAt - When the change is expected
 * @param {number} expectation.validFrom - Validity window start
 * @param {number} expectation.validUntil - Validity window end
 * @returns {number} Expectation ID
 */
function register(expectation) {
  const now = clock.now();

  const accountId = expectation.accountId || accountForInstance(expectation.instanceId);
  if (!accountId) {
    throw new Error('expectations.register: accountId is required');
  }

  const result = db.run(`
    INSERT INTO expected_position_changes (
      account_id, symbol, con_id, source, expected_quantity_delta, expected_cash_delta_cents,
      expected_at, valid_from, valid_until, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    accountId,
    expectation.symbol,
    expectation.conId,
    expectation.source,
    expectation.expectedQuantityDelta,
    expectation.expectedCashDeltaCents || null,
    expectation.expectedAt,
    expectation.validFrom,
    expectation.validUntil,
    now
  ]);

  return result.lastInsertRowid;
}

/**
 * Find matching expectation for a position change.
 *
 * CRITICAL: Exact match required. Near-miss is NOT a match.
 *
 * @param {Object} change - Observed position change
 * @param {string} change.symbol - Symbol
 * @param {number} change.conId - Contract ID
 * @param {number} change.quantityDelta - Observed quantity change
 * @returns {Object|null} Matching expectation or null
 */
function findMatch(change) {
  const now = clock.now();

  // Get valid expectations for this symbol/conId
  // Account-scoped when the change names its account (Hookup H1.6): a fill
  // on one account never explains a break on another.
  const expectations = db.query(`
    SELECT *
    FROM expected_position_changes
    WHERE con_id = ?
      AND consumed_at IS NULL
      AND valid_from <= ?
      AND valid_until >= ?
      ${change.accountId ? 'AND account_id = ?' : ''}
    ORDER BY expected_at ASC
  `, change.accountId ? [change.conId, now, now, change.accountId] : [change.conId, now, now]);

  // Find exact match
  for (const exp of expectations) {
    // EXACT MATCH REQUIRED
    // 300 expected, 299 observed = NO MATCH (near-miss escalates)
    if (exp.expected_quantity_delta === change.quantityDelta) {
      return exp;
    }
  }

  return null;
}

/**
 * Consume an expectation (mark as used).
 *
 * @param {number} expectationId - Expectation ID
 * @param {number} reconciliationId - Reconciliation that consumed it
 */
function consume(expectationId, reconciliationId) {
  const now = clock.now();

  db.run(`
    UPDATE expected_position_changes
    SET consumed_at = ?, consumed_by_reconciliation_id = ?
    WHERE id = ?
  `, [now, reconciliationId, expectationId]);
}

/**
 * Check if an expectation has expired.
 *
 * @param {number} expectationId - Expectation ID
 * @returns {boolean} True if expired
 */
function isExpired(expectationId) {
  const now = clock.now();

  const exp = db.queryOne(
    'SELECT valid_until FROM expected_position_changes WHERE id = ?',
    [expectationId]
  );

  if (!exp) return true;
  return now > exp.valid_until;
}

/**
 * Check if an expectation is already consumed.
 *
 * @param {number} expectationId - Expectation ID
 * @returns {boolean} True if consumed
 */
function isConsumed(expectationId) {
  const exp = db.queryOne(
    'SELECT consumed_at FROM expected_position_changes WHERE id = ?',
    [expectationId]
  );

  if (!exp) return false;
  return exp.consumed_at !== null;
}

/**
 * Get active (unconsumed, non-expired) expectations.
 *
 * @param {number} [conId] - Optional filter by contract ID
 * @returns {Array<Object>} Active expectations
 */
function getActive(conId) {
  const now = clock.now();

  let sql = `
    SELECT *
    FROM expected_position_changes
    WHERE consumed_at IS NULL
      AND valid_until >= ?
  `;
  const params = [now];

  if (conId !== undefined) {
    sql += ' AND con_id = ?';
    params.push(conId);
  }

  sql += ' ORDER BY expected_at ASC';

  return db.query(sql, params);
}

/**
 * Get expired (unconsumed, past valid_until) expectations.
 *
 * @returns {Array<Object>} Expired expectations
 */
function getExpired() {
  const now = clock.now();

  return db.query(`
    SELECT *
    FROM expected_position_changes
    WHERE consumed_at IS NULL
      AND valid_until < ?
    ORDER BY valid_until ASC
  `, [now]);
}

/**
 * Get expectation by ID.
 *
 * @param {number} expectationId - Expectation ID
 * @returns {Object|null} Expectation or null
 */
function get(expectationId) {
  return db.queryOne(
    'SELECT * FROM expected_position_changes WHERE id = ?',
    [expectationId]
  );
}

/**
 * Clear all expectations (for testing).
 */
function clearAll() {
  db.run('DELETE FROM expected_position_changes');
}

/**
 * Register an expectation for a fill.
 *
 * @param {Object} fill - Fill details
 * @returns {number} Expectation ID
 */
function registerFillExpectation(fill) {
  const now = clock.now();

  // Fill should resolve within a few seconds
  const validWindow = 30000; // 30 seconds

  return register({
    accountId: fill.accountId,
    instanceId: fill.instanceId,
    symbol: fill.symbol,
    conId: fill.conId,
    source: 'fill',
    expectedQuantityDelta: fill.action === 'BUY' ? fill.quantity : -fill.quantity,
    expectedCashDeltaCents: fill.priceCents * fill.quantity * (fill.action === 'BUY' ? -1 : 1),
    expectedAt: now,
    validFrom: now,
    validUntil: now + validWindow
  });
}

module.exports = {
  register,
  findMatch,
  consume,
  isExpired,
  isConsumed,
  getActive,
  getExpired,
  get,
  clearAll,
  registerFillExpectation
};
