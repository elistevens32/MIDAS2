'use strict';

/**
 * Reconciler - Phase 6.1 / Phase 4 Multi-Account
 *
 * Detects when local state and broker state disagree.
 * Four independent checks: position, order, cash, P&L.
 *
 * CRITICAL INVARIANT:
 * - READ-ONLY. Local state is NEVER modified by reconciliation.
 * - The broker is truth. This module detects, never fixes.
 * - Mismatches escalate; they are never silently corrected.
 *
 * Phase 4 Multi-Account Enhancement:
 * - All reconciliation is scoped to a specific account
 * - A break on account A does not affect account B
 * - Each account has its own reconciliation history
 *
 * Uses reqAllOpenOrders (NOT reqOpenOrders) to see all orders
 * including those placed manually in TWS.
 *
 * Standing Constraints applied:
 * - #13: The broker is truth. Local state is never auto-corrected.
 * - #7: All times UTC via clock.js
 */

const db = require('../core/db');
const clock = require('../core/clock');
const accountRegistry = require('../core/account-registry');

// Reconciliation types
const CHECK_TYPES = {
  POSITION: 'position',
  ORDER: 'order',
  CASH: 'cash',
  PNL: 'pnl'
};

// Break severities
const SEVERITY = {
  TIMING: 'timing',       // May resolve on its own
  EXPECTED: 'expected',   // Matches a registered expectation
  GENUINE: 'genuine'      // Real mismatch - escalate
};

/**
 * Run a position reconciliation check.
 *
 * Compares local position quantities with broker-reported positions.
 *
 * @param {Object} params - Check parameters
 * @param {Array<Object>} params.brokerPositions - Positions from IBKR
 * @param {Array<Object>} params.localPositions - Local position records
 * @param {Object} params.workingOrders - Working orders for envelope calculation
 * @returns {Object} Check result with any breaks found
 */
function checkPositions({ brokerPositions, localPositions, workingOrders = {} }) {
  const now = clock.now();
  const breaks = [];
  const checked = new Set();

  // Build broker position map by conId
  const brokerMap = new Map();
  for (const pos of brokerPositions) {
    brokerMap.set(pos.conId, pos.quantity);
  }

  // Check each local position against broker
  for (const local of localPositions) {
    const conId = local.con_id;
    const localQty = local.quantity;
    const brokerQty = brokerMap.get(conId) ?? 0;
    checked.add(conId);

    // Calculate envelope from working orders
    const working = workingOrders[conId] || { buyQty: 0, sellQty: 0 };
    const envelope = calculateEnvelope(localQty, working.buyQty, working.sellQty);

    // Check if broker quantity is within envelope
    if (brokerQty < envelope.min || brokerQty > envelope.max) {
      breaks.push({
        type: CHECK_TYPES.POSITION,
        symbol: local.symbol,
        conId,
        localValue: localQty,
        brokerValue: brokerQty,
        envelopeMin: envelope.min,
        envelopeMax: envelope.max,
        workingBuy: working.buyQty,
        workingSell: working.sellQty,
        detectedAt: now
      });
    }
  }

  // Check broker positions not in local
  for (const [conId, brokerQty] of brokerMap) {
    if (checked.has(conId)) continue;
    if (brokerQty === 0) continue; // Ignore zero positions

    // No local position but broker has one
    const working = workingOrders[conId] || { buyQty: 0, sellQty: 0 };
    const envelope = calculateEnvelope(0, working.buyQty, working.sellQty);

    if (brokerQty < envelope.min || brokerQty > envelope.max) {
      breaks.push({
        type: CHECK_TYPES.POSITION,
        symbol: null, // Unknown symbol
        conId,
        localValue: 0,
        brokerValue: brokerQty,
        envelopeMin: envelope.min,
        envelopeMax: envelope.max,
        workingBuy: working.buyQty,
        workingSell: working.sellQty,
        detectedAt: now
      });
    }
  }

  return {
    type: CHECK_TYPES.POSITION,
    checkedAt: now,
    breaksFound: breaks.length,
    breaks
  };
}

/**
 * Calculate position envelope from working orders.
 *
 * Envelope: localQty + negativeWorking to localQty + positiveWorking
 *
 * Example: local 0, buy +100, sell -50 gives envelope -50 to +100
 *
 * @param {number} localQty - Local position quantity
 * @param {number} buyQty - Total working buy quantity (positive)
 * @param {number} sellQty - Total working sell quantity (positive, but represents potential decrease)
 * @returns {Object} { min, max }
 */
function calculateEnvelope(localQty, buyQty, sellQty) {
  // Buys increase position (positive working)
  // Sells decrease position (negative working)
  const positiveWorking = buyQty;
  const negativeWorking = -sellQty;

  return {
    min: localQty + negativeWorking,
    max: localQty + positiveWorking
  };
}

/**
 * Run an order reconciliation check.
 *
 * Uses reqAllOpenOrders to see ALL orders including manual TWS orders.
 *
 * @param {Object} params - Check parameters
 * @param {Array<Object>} params.brokerOrders - Orders from reqAllOpenOrders
 * @param {Array<Object>} params.localOrders - Local order records
 * @returns {Object} Check result with any breaks found
 */
function checkOrders({ brokerOrders, localOrders }) {
  const now = clock.now();
  const breaks = [];

  // Build broker order map by client order ID
  const brokerMap = new Map();
  for (const order of brokerOrders) {
    if (order.clientOrderId) {
      brokerMap.set(order.clientOrderId, order);
    }
  }

  // Build local order map
  const localMap = new Map();
  for (const order of localOrders) {
    localMap.set(order.client_order_id, order);
  }

  // Check local orders against broker
  for (const local of localOrders) {
    const brokerOrder = brokerMap.get(local.client_order_id);

    if (!brokerOrder && !['filled', 'cancelled', 'rejected'].includes(local.status)) {
      // Local thinks order is active but broker doesn't have it
      breaks.push({
        type: CHECK_TYPES.ORDER,
        orderId: local.client_order_id,
        localValue: JSON.stringify({ status: local.status, quantity: local.quantity }),
        brokerValue: 'not_found',
        detectedAt: now
      });
    } else if (brokerOrder) {
      // Check status consistency
      const statusMismatch = normalizeOrderStatus(local.status) !== normalizeOrderStatus(brokerOrder.status);
      const qtyMismatch = local.filled_quantity !== brokerOrder.filledQuantity;

      if (statusMismatch || qtyMismatch) {
        breaks.push({
          type: CHECK_TYPES.ORDER,
          orderId: local.client_order_id,
          localValue: JSON.stringify({
            status: local.status,
            filledQty: local.filled_quantity
          }),
          brokerValue: JSON.stringify({
            status: brokerOrder.status,
            filledQty: brokerOrder.filledQuantity
          }),
          detectedAt: now
        });
      }
    }
  }

  // Check broker orders not in local (manual TWS orders)
  for (const [clientOrderId, brokerOrder] of brokerMap) {
    if (!localMap.has(clientOrderId) && !clientOrderId.startsWith('MIDAS')) {
      // This is a manual order from TWS - not necessarily a break
      // but we should log it
      breaks.push({
        type: CHECK_TYPES.ORDER,
        orderId: clientOrderId,
        localValue: 'not_found',
        brokerValue: JSON.stringify({
          status: brokerOrder.status,
          action: brokerOrder.action,
          quantity: brokerOrder.quantity
        }),
        isManual: true,
        detectedAt: now
      });
    }
  }

  return {
    type: CHECK_TYPES.ORDER,
    checkedAt: now,
    breaksFound: breaks.length,
    breaks
  };
}

/**
 * Normalize order status for comparison.
 *
 * @param {string} status - Order status
 * @returns {string} Normalized status
 */
function normalizeOrderStatus(status) {
  const statusLower = (status || '').toLowerCase();

  // Map IBKR statuses to our normalized statuses
  if (['submitted', 'presubmitted', 'pendingsubmit'].includes(statusLower)) {
    return 'submitted';
  }
  if (['filled', 'apifilled'].includes(statusLower)) {
    return 'filled';
  }
  if (['cancelled', 'apicancelled', 'canceled'].includes(statusLower)) {
    return 'cancelled';
  }
  if (['inactive', 'pendingcancel'].includes(statusLower)) {
    return 'inactive';
  }

  return statusLower;
}

/**
 * Run a cash reconciliation check.
 *
 * @param {Object} params - Check parameters
 * @param {number} params.brokerCashCents - Cash from broker
 * @param {number} params.localCashCents - Local cash estimate
 * @param {number} [params.toleranceCents=100] - Tolerance for rounding
 * @returns {Object} Check result with any breaks found
 */
function checkCash({ brokerCashCents, localCashCents, toleranceCents = 100 }) {
  const now = clock.now();
  const breaks = [];

  const diff = Math.abs(brokerCashCents - localCashCents);

  if (diff > toleranceCents) {
    breaks.push({
      type: CHECK_TYPES.CASH,
      localValue: localCashCents,
      brokerValue: brokerCashCents,
      differenceCents: diff,
      detectedAt: now
    });
  }

  return {
    type: CHECK_TYPES.CASH,
    checkedAt: now,
    breaksFound: breaks.length,
    breaks
  };
}

/**
 * Run a P&L reconciliation check.
 *
 * @param {Object} params - Check parameters
 * @param {number} params.brokerPnlCents - P&L from broker
 * @param {number} params.localPnlCents - Local P&L calculation
 * @param {number} [params.toleranceCents=100] - Tolerance for rounding
 * @returns {Object} Check result with any breaks found
 */
function checkPnl({ brokerPnlCents, localPnlCents, toleranceCents = 100 }) {
  const now = clock.now();
  const breaks = [];

  const diff = Math.abs(brokerPnlCents - localPnlCents);

  if (diff > toleranceCents) {
    breaks.push({
      type: CHECK_TYPES.PNL,
      localValue: localPnlCents,
      brokerValue: brokerPnlCents,
      differenceCents: diff,
      detectedAt: now
    });
  }

  return {
    type: CHECK_TYPES.PNL,
    checkedAt: now,
    breaksFound: breaks.length,
    breaks
  };
}

/**
 * Run all reconciliation checks for an account.
 *
 * Phase 4: accountId is REQUIRED. Each reconciliation is scoped to one account.
 *
 * @param {Object} params - All check parameters
 * @param {string} params.accountId - Account ID (REQUIRED)
 * @returns {Object} Combined results
 */
function runAllChecks(params) {
  // Phase 4: Require accountId
  if (!params.accountId) {
    throw new Error('accountId is required for reconciliation');
  }

  // Validate account exists
  if (!accountRegistry.accountExists(params.accountId)) {
    throw new Error(`Account not found: ${params.accountId}`);
  }

  const now = clock.now();

  const positionResult = params.positions
    ? checkPositions(params.positions)
    : { type: CHECK_TYPES.POSITION, checkedAt: now, breaksFound: 0, breaks: [], skipped: true };

  const orderResult = params.orders
    ? checkOrders(params.orders)
    : { type: CHECK_TYPES.ORDER, checkedAt: now, breaksFound: 0, breaks: [], skipped: true };

  const cashResult = params.cash
    ? checkCash(params.cash)
    : { type: CHECK_TYPES.CASH, checkedAt: now, breaksFound: 0, breaks: [], skipped: true };

  const pnlResult = params.pnl
    ? checkPnl(params.pnl)
    : { type: CHECK_TYPES.PNL, checkedAt: now, breaksFound: 0, breaks: [], skipped: true };

  const allBreaks = [
    ...positionResult.breaks,
    ...orderResult.breaks,
    ...cashResult.breaks,
    ...pnlResult.breaks
  ];

  // Add accountId to each break for tracking
  for (const brk of allBreaks) {
    brk.accountId = params.accountId;
  }

  // Record reconciliation with accountId (Phase 4)
  const reconciliationId = recordReconciliation({
    accountId: params.accountId,
    positionsChecked: params.positions ? params.positions.localPositions.length : 0,
    ordersChecked: params.orders ? params.orders.localOrders.length : 0,
    breaksFound: allBreaks.length,
    startedAt: now
  });

  return {
    reconciliationId,
    accountId: params.accountId,
    startedAt: now,
    completedAt: clock.now(),
    results: {
      position: positionResult,
      order: orderResult,
      cash: cashResult,
      pnl: pnlResult
    },
    totalBreaks: allBreaks.length,
    allBreaks
  };
}

/**
 * Record a reconciliation run.
 *
 * Phase 4: accountId is required for per-account tracking.
 *
 * @param {Object} data - Reconciliation data
 * @param {string} data.accountId - Account ID (REQUIRED)
 * @returns {number} Reconciliation ID
 */
function recordReconciliation(data) {
  if (!data.accountId) {
    throw new Error('accountId is required for recordReconciliation');
  }

  const result = db.run(`
    INSERT INTO reconciliations (
      account_id, started_at, positions_checked, orders_checked, breaks_found, outcome
    ) VALUES (?, ?, ?, ?, ?, ?)
  `, [
    data.accountId,
    data.startedAt,
    data.positionsChecked || 0,
    data.ordersChecked || 0,
    data.breaksFound || 0,
    data.breaksFound === 0 ? 'clean' : 'breaks_found'
  ]);

  return result.lastInsertRowid;
}

/**
 * Complete a reconciliation run.
 *
 * @param {number} reconciliationId - Reconciliation ID
 * @param {Object} data - Completion data
 */
function completeReconciliation(reconciliationId, data) {
  db.run(`
    UPDATE reconciliations
    SET completed_at = ?, outcome = ?, detail = ?
    WHERE id = ?
  `, [
    data.completedAt || clock.now(),
    data.outcome || 'completed',
    data.detail ? JSON.stringify(data.detail) : null,
    reconciliationId
  ]);
}

/**
 * Get recent reconciliation runs, optionally filtered by account.
 *
 * Phase 4: When accountId is provided, returns only that account's reconciliations.
 *
 * @param {Object} [options] - Query options
 * @param {string} [options.accountId] - Account ID filter
 * @param {number} [options.limit=100] - Maximum entries
 * @returns {Array<Object>} Recent reconciliations
 */
function getReconciliations({ accountId, limit = 100 } = {}) {
  if (accountId) {
    return db.query(
      'SELECT * FROM reconciliations WHERE account_id = ? ORDER BY started_at DESC LIMIT ?',
      [accountId, limit]
    );
  }

  return db.query(
    'SELECT * FROM reconciliations ORDER BY started_at DESC LIMIT ?',
    [limit]
  );
}

module.exports = {
  // Individual checks
  checkPositions,
  checkOrders,
  checkCash,
  checkPnl,

  // Combined check
  runAllChecks,

  // Helpers
  calculateEnvelope,
  normalizeOrderStatus,

  // Recording
  recordReconciliation,
  completeReconciliation,
  getReconciliations,

  // Constants
  CHECK_TYPES,
  SEVERITY
};
