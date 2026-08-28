'use strict';

/**
 * Order Manager - Phase 9.4
 *
 * REAL: Real journal, real client order ID, real submission.
 * Not a stub - actually submits to IBKR.
 *
 * Order flow:
 * 1. Journal BEFORE submission (Standing Constraint 16)
 * 2. Submit to broker via pacer
 * 3. Track order state
 * 4. Capture slippage on fill
 *
 * All six slippage fields captured:
 * - Decision price and time (from order builder)
 * - Submission price and time (at broker submit)
 * - Ack time (when broker acknowledges)
 * - Fill price and time (when fill received)
 */

const db = require('../core/db');
const clock = require('../core/clock');
const journal = require('./journal');
const pacer = require('./pacer');
const slippage = require('../analytics/slippage');

// IBKR client (injected)
let ibkrClient = null;

/**
 * Set the IBKR client.
 *
 * @param {Object} client - IBKR client module
 */
function setIBKRClient(client) {
  ibkrClient = client;
}

/**
 * Submit orders through the order manager.
 *
 * CRITICAL ORDER:
 * 1. Journal BEFORE submission (crash recovery)
 * 2. Record slippage timestamps
 * 3. Submit to broker
 *
 * @param {Array<Object>} orders - Orders to submit
 * @param {Object} context - Evaluation context
 * @returns {Object} Submission result
 */
function submit(orders, context) {
  if (!orders || orders.length === 0) {
    return { submitted: false, reason: 'no_orders' };
  }

  const now = clock.now();
  const results = [];
  let primaryOrderId = null;

  for (const order of orders) {
    // Step 1: Journal BEFORE submission (Standing Constraint 16)
    const journalResult = journal.journalBeforeSubmit({
      clientOrderId: order.clientOrderId,
      intent: {
        ...order,
        instanceId: context.instanceId,
        evaluatedAt: now
      }
    });

    // If already journaled and in flight, skip
    if (journalResult.alreadyJournaled && journalResult.inFlight) {
      results.push({
        clientOrderId: order.clientOrderId,
        status: 'already_in_flight'
      });
      continue;
    }

    // Step 2: Record submission timestamp
    const submissionTime = clock.now();
    const submissionPriceCents = getSubmissionPrice(order);

    // Initialize slippage tracking
    slippage.recordDecision({
      clientOrderId: order.clientOrderId,
      decisionPriceCents: order.decisionPriceCents,
      decisionTime: order.decisionTime
    });

    slippage.recordSubmission({
      clientOrderId: order.clientOrderId,
      submissionPriceCents,
      submissionTime
    });

    // Step 3: Persist order to database
    saveOrder(order, context);

    // Step 4: Enqueue for submission via pacer
    const enqueueResult = pacer.enqueue({
      clientOrderId: order.clientOrderId,
      order,
      isExit: order.isExit,
      isProtective: order.isProtective
    });

    results.push({
      clientOrderId: order.clientOrderId,
      status: 'enqueued',
      queuePosition: enqueueResult.position
    });

    // Track primary (entry) order ID
    if (!order.parentId) {
      primaryOrderId = order.clientOrderId;
    }
  }

  return {
    submitted: true,
    clientOrderId: primaryOrderId,
    orders: results,
    timestamp: now
  };
}

/**
 * Save order to database.
 */
function saveOrder(order, context) {
  const now = clock.now();

  db.run(`
    INSERT INTO orders (
      id, client_order_id, instance_id, symbol, con_id, action,
      quantity, order_type, limit_price_cents, stop_price_cents,
      tif, parent_id, status, last_updated
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    order.clientOrderId, // Use clientOrderId as id
    order.clientOrderId,
    context.instanceId,
    order.symbol,
    order.conId,
    order.action,
    order.quantity,
    order.orderType,
    order.limitPriceCents || null,
    order.stopPriceCents || null,
    order.tif,
    order.parentId || null,
    'pending',
    now
  ]);
}

/**
 * Get submission price (current market or limit price).
 */
function getSubmissionPrice(order) {
  // For limit orders, use the limit price
  if (order.orderType === 'LMT' && order.limitPriceCents) {
    return order.limitPriceCents;
  }
  // For stop orders, use the stop price
  if (order.orderType === 'STP' && order.stopPriceCents) {
    return order.stopPriceCents;
  }
  // For market orders, use decision price as estimate
  return order.decisionPriceCents;
}

/**
 * Handle order acknowledgment from broker.
 *
 * @param {string} clientOrderId - Client order ID
 * @param {number} brokerId - Broker-assigned order ID
 */
function handleAck(clientOrderId, brokerId) {
  const now = clock.now();

  // Update journal
  journal.confirmOutcome({ clientOrderId, outcome: 'submitted' });

  // Record ack time for slippage
  slippage.recordAck({
    clientOrderId,
    ackTime: now
  });

  // Update order status
  db.run(`
    UPDATE orders
    SET perm_id = ?, status = 'submitted', submitted_at = ?, last_updated = ?
    WHERE client_order_id = ?
  `, [brokerId, now, now, clientOrderId]);

  // Update pacer
  pacer.markSubmitted(clientOrderId);
}

/**
 * Handle fill from broker.
 *
 * @param {Object} fill - Fill details
 */
function handleFill(fill) {
  const now = clock.now();

  // Update journal
  journal.confirmOutcome({ clientOrderId: fill.clientOrderId, outcome: 'filled' });

  // Record fill for slippage
  slippage.recordFill({
    clientOrderId: fill.clientOrderId,
    fillPriceCents: fill.avgPriceCents,
    fillTime: now,
    quantity: fill.quantity
  });

  // Calculate and save slippage
  const slippageResult = slippage.calculateAndSave(fill.clientOrderId);

  // Save fill to database
  db.run(`
    INSERT INTO fills (
      order_id, execution_id, quantity, price_cents, commission_cents, created_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `, [
    fill.clientOrderId,
    fill.executionId,
    fill.quantity,
    fill.avgPriceCents,
    fill.commissionCents || null,
    now
  ]);

  // Update order status
  db.run(`
    UPDATE orders
    SET status = 'filled', filled_quantity = quantity, avg_fill_price_cents = ?, last_updated = ?
    WHERE client_order_id = ?
  `, [fill.avgPriceCents, now, fill.clientOrderId]);

  return slippageResult;
}

/**
 * Handle order rejection.
 *
 * @param {string} clientOrderId - Client order ID
 * @param {string} reason - Rejection reason
 */
function handleRejection(clientOrderId, reason) {
  const now = clock.now();

  // Update journal
  journal.confirmOutcome({ clientOrderId, outcome: 'rejected' });

  // Update order status
  db.run(`
    UPDATE orders
    SET status = 'rejected', last_updated = ?
    WHERE client_order_id = ?
  `, [now, clientOrderId]);

  // Update pacer
  pacer.markFailed(clientOrderId, reason);

  // Log event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'order_rejected',
    'order-manager',
    JSON.stringify({ clientOrderId, reason }),
    now
  ]);
}

/**
 * Handle order cancellation.
 *
 * @param {string} clientOrderId - Client order ID
 * @param {string} reason - Cancellation reason
 */
function handleCancellation(clientOrderId, reason) {
  const now = clock.now();

  // Update journal
  journal.confirmOutcome({ clientOrderId, outcome: 'cancelled' });

  // Update order status
  db.run(`
    UPDATE orders
    SET status = 'cancelled', last_updated = ?
    WHERE client_order_id = ?
  `, [now, clientOrderId]);

  // Log event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'order_cancelled',
    'order-manager',
    JSON.stringify({ clientOrderId, reason }),
    now
  ]);
}

/**
 * Get order by client order ID.
 */
function getOrder(clientOrderId) {
  return db.queryOne(
    'SELECT * FROM orders WHERE client_order_id = ?',
    [clientOrderId]
  );
}

/**
 * Get orders by status.
 */
function getOrdersByStatus(status) {
  return db.query(
    'SELECT * FROM orders WHERE status = ? ORDER BY last_updated DESC',
    [status]
  );
}

/**
 * Get open orders (not filled, cancelled, or rejected).
 */
function getOpenOrders() {
  return db.query(`
    SELECT * FROM orders
    WHERE status NOT IN ('filled', 'cancelled', 'rejected')
    ORDER BY last_updated DESC
  `);
}

/**
 * Reset (for testing).
 */
function reset() {
  ibkrClient = null;
}

module.exports = {
  // Configuration
  setIBKRClient,
  reset,

  // Submission
  submit,

  // Event handlers
  handleAck,
  handleFill,
  handleRejection,
  handleCancellation,

  // Queries
  getOrder,
  getOrdersByStatus,
  getOpenOrders
};
