'use strict';

/**
 * Commission Handler - Phase 13.5
 *
 * P&L provisional until commissionReport arrives.
 * Reconciliation tolerates provisional P&L.
 *
 * Key invariants:
 * - Fill P&L stays provisional until commission lands
 * - Commission arrives AFTER the fill
 * - Deduplication by execution ID
 * - Reconciliation doesn't flag provisional as mismatch
 */

const db = require('../core/db');
const clock = require('../core/clock');
const money = require('../core/money');

/**
 * Handle a commission report from the broker.
 *
 * @param {Object} report - Commission report
 * @returns {Object} Handle result
 */
/**
 * IBKR sends Double.MAX_VALUE (1.797e308) for "not set" in commission and
 * realizedPNL. Anything that is not a plausible amount is null.
 */
function ibAmountCents(value) {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) >= 1e9) return null;
  return money.toCents(n);
}

function handleCommissionReport(report) {
  const now = clock.now();

  // Find the fill by execution ID (and account, when the caller knows it)
  const fill = report.accountId
    ? db.queryOne('SELECT * FROM fills WHERE execution_id = ? AND account_id = ?', [report.execId, report.accountId])
    : db.queryOne('SELECT * FROM fills WHERE execution_id = ?', [report.execId]);

  if (!fill) {
    // Commission for unknown fill - log but don't fail
    logOrphanCommission(report);
    return {
      success: false,
      reason: 'fill_not_found',
      executionId: report.execId
    };
  }

  // Check for duplicate
  if (fill.commission_cents !== null) {
    // Already have commission - check if same value
    const existingCommission = fill.commission_cents;
    const reportedCommission = ibAmountCents(report.commission);

    if (reportedCommission !== null && existingCommission !== reportedCommission) {
      // Different commission - log discrepancy
      logCommissionDiscrepancy(fill, existingCommission, reportedCommission);
    }

    return {
      success: true,
      duplicate: true,
      executionId: report.execId
    };
  }

  // Update fill with commission. @stoqey/ib names it realizedPNL.
  const commissionCents = ibAmountCents(report.commission);
  const realizedPnLCents = ibAmountCents(
    report.realizedPNL !== undefined ? report.realizedPNL : report.realizedPnL);

  db.run(`
    UPDATE fills
    SET commission_cents = ?,
        commission_currency = ?,
        realized_pnl_cents = ?,
        pnl_cents_provisional = ?
    WHERE id = ?
  `, [
    commissionCents,
    report.currency || 'USD',
    realizedPnLCents,
    commissionCents === null ? 1 : 0, // no amount yet: P&L stays provisional
    fill.id
  ]);

  // Log commission received
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'commission_received',
    'commission',
    JSON.stringify({
      executionId: report.execId,
      orderId: fill.order_id,
      commissionCents,
      accountId: fill.account_id,
      realizedPnLCents
    }),
    now
  ]);

  return {
    success: true,
    duplicate: false,
    executionId: report.execId,
    orderId: fill.order_id,
    commissionCents
  };
}

/**
 * Get fills with provisional P&L (commission not yet received).
 *
 * @returns {Array} Fills with provisional P&L
 */
function getProvisionalFills() {
  return db.query(`
    SELECT f.*, o.symbol, o.instance_id
    FROM fills f
    JOIN orders o ON f.order_id = o.client_order_id
    WHERE f.commission_cents IS NULL
    ORDER BY f.filled_at DESC
  `);
}

/**
 * Get total provisional P&L.
 *
 * @returns {Object} Provisional P&L summary
 */
function getProvisionalSummary() {
  const fills = getProvisionalFills();

  let count = 0;
  let estimatedPnLCents = 0;

  for (const fill of fills) {
    count++;
    // Estimate P&L without commission
    if (fill.pnl_cents_provisional) {
      estimatedPnLCents += fill.pnl_cents_provisional;
    }
  }

  return {
    count,
    estimatedPnLCents,
    fills
  };
}

/**
 * Check if an execution has final (non-provisional) P&L.
 *
 * @param {string} execId - Execution ID
 * @returns {boolean} True if final
 */
function isFinalPnL(execId) {
  const fill = db.queryOne(`
    SELECT commission_cents FROM fills WHERE execution_id = ?
  `, [execId]);

  return fill && fill.commission_cents !== null;
}

/**
 * Calculate provisional P&L for a fill (before commission).
 *
 * @param {Object} fill - Fill details
 * @param {Object} position - Position before fill
 * @returns {Object} Provisional P&L
 */
function calculateProvisionalPnL(fill, position) {
  if (!position || position.quantity === 0) {
    // Entry fill - no P&L yet
    return { pnlCents: 0, isEntry: true };
  }

  // Exit or reduce - calculate P&L
  const entryPriceCents = position.avg_entry_cents;
  const fillPriceCents = fill.priceCents;
  const fillQty = fill.quantity;

  // P&L direction depends on position direction
  const isLong = position.quantity > 0;
  const pnlCents = isLong
    ? (fillPriceCents - entryPriceCents) * fillQty
    : (entryPriceCents - fillPriceCents) * fillQty;

  return {
    pnlCents,
    isEntry: false,
    isProvisional: true,
    entryPriceCents,
    fillPriceCents,
    fillQty
  };
}

/**
 * Log orphan commission (no matching fill).
 */
function logOrphanCommission(report) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'orphan_commission',
    'commission',
    JSON.stringify(report),
    now
  ]);
}

/**
 * Log commission discrepancy.
 */
function logCommissionDiscrepancy(fill, existing, reported) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'commission_discrepancy',
    'commission',
    JSON.stringify({
      executionId: fill.execution_id,
      orderId: fill.order_id,
      existingCents: existing,
      reportedCents: reported,
      differenceCents: reported - existing
    }),
    now
  ]);
}

/**
 * Get commission statistics for a date range.
 *
 * @param {number} since - Start timestamp
 * @param {number} until - End timestamp
 * @returns {Object} Commission stats
 */
function getCommissionStats(since, until) {
  const result = db.queryOne(`
    SELECT
      COUNT(*) as fill_count,
      SUM(commission_cents) as total_commission_cents,
      AVG(commission_cents) as avg_commission_cents,
      SUM(realized_pnl_cents) as total_pnl_cents
    FROM fills
    WHERE created_at >= ? AND created_at <= ?
    AND commission_cents IS NOT NULL
  `, [since, until]);

  return {
    fillCount: result.fill_count || 0,
    totalCommissionCents: result.total_commission_cents || 0,
    avgCommissionCents: result.avg_commission_cents || 0,
    totalPnLCents: result.total_pnl_cents || 0
  };
}

/**
 * Reset module state (for testing).
 */
function reset() {
  // No module state to reset
}

module.exports = {
  // Commission handling
  handleCommissionReport,

  // P&L queries
  getProvisionalFills,
  getProvisionalSummary,
  isFinalPnL,
  calculateProvisionalPnL,

  // Statistics
  getCommissionStats,

  // Testing
  reset
};
