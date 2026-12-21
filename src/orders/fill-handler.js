'use strict';

/**
 * Fill Handler - Phase 13.3
 *
 * Partial fills tracked; position correct mid-fill.
 * Protective stop quantity adjusted as partials arrive.
 * Execution deduplication by execution ID, not order ID.
 * P&L provisional until commissionReport lands.
 *
 * Key invariants:
 * - Duplicate orderStatus produces no additional state change
 * - execDetails deduplicated by execution ID
 * - Partial fills convert reservations proportionally
 * - Stop quantity adjusted on partials (single permitted tripwire mutation)
 */

const db = require('../core/db');
const clock = require('../core/clock');
const stateMachine = require('./state-machine');
const exposureLedger = require('../risk/exposure-ledger');

/**
 * Handle an execution report from the broker.
 *
 * @param {Object} execution - Execution details
 * @returns {Object} Handle result
 */
function handleExecution(execution) {
  const now = clock.now();

  // Deduplicate by execution ID
  const existing = db.queryOne(`
    SELECT * FROM fills WHERE execution_id = ?
  `, [execution.execId]);

  if (existing) {
    return {
      success: true,
      duplicate: true,
      executionId: execution.execId,
      reason: 'execution_already_processed'
    };
  }

  // Get the order
  const order = db.queryOne(`
    SELECT * FROM orders WHERE client_order_id = ?
  `, [execution.clientOrderId]);

  if (!order) {
    // Log orphan execution
    logOrphanExecution(execution);
    return {
      success: false,
      reason: 'order_not_found',
      clientOrderId: execution.clientOrderId
    };
  }

  // Record the fill
  db.run(`
    INSERT INTO fills (
      account_id, order_id, execution_id, instance_id, symbol, con_id,
      quantity, price_cents, commission_cents,
      side, pnl_cents_provisional, filled_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    order.account_id,
    order.id,
    execution.execId,
    order.instance_id,
    order.symbol,
    order.con_id,
    execution.shares,
    Math.round(execution.price * 100),
    null, // Commission arrives later
    execution.side,
    null, // P&L provisional until commission
    now
  ]);

  // Update cumulative fill info
  const fillStats = calculateFillStats(order.id);

  db.run(`
    UPDATE orders
    SET filled_quantity = ?,
        avg_fill_price_cents = ?,
        last_fill_at = ?,
        last_updated = ?
    WHERE client_order_id = ?
  `, [
    fillStats.totalQuantity,
    fillStats.avgPriceCents,
    now,
    now,
    order.client_order_id
  ]);

  // Determine if fully or partially filled
  const isFullyFilled = fillStats.totalQuantity >= order.quantity;

  if (isFullyFilled) {
    // Transition to FILLED
    stateMachine.transition(
      order.client_order_id,
      stateMachine.STATES.FILLED,
      { trigger: 'full_fill' }
    );

    // Handle reservation release
    handleFullFillReservation(order);
  } else {
    // Transition to PARTIALLY_FILLED
    stateMachine.transition(
      order.client_order_id,
      stateMachine.STATES.PARTIALLY_FILLED,
      { trigger: 'partial_fill' }
    );

    // Handle partial fill reservation conversion
    handlePartialFillReservation(order, execution.shares, fillStats.totalQuantity);

    // Adjust protective stop quantity
    adjustProtectiveStop(order, fillStats.totalQuantity);
  }

  // Log fill event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    isFullyFilled ? 'order_filled' : 'order_partial_fill',
    'fill-handler',
    JSON.stringify({
      clientOrderId: order.client_order_id,
      executionId: execution.execId,
      shares: execution.shares,
      priceCents: Math.round(execution.price * 100),
      totalFilled: fillStats.totalQuantity,
      orderQuantity: order.quantity
    }),
    now
  ]);

  return {
    success: true,
    duplicate: false,
    executionId: execution.execId,
    clientOrderId: order.client_order_id,
    shares: execution.shares,
    totalFilled: fillStats.totalQuantity,
    isFullyFilled,
    avgPriceCents: fillStats.avgPriceCents
  };
}

/**
 * Calculate cumulative fill statistics.
 *
 * @param {string} clientOrderId - Client order ID
 * @returns {Object} Fill stats
 */
function calculateFillStats(clientOrderId) {
  const result = db.queryOne(`
    SELECT
      SUM(quantity) as total_quantity,
      SUM(quantity * price_cents) as total_value
    FROM fills
    WHERE order_id = ?
  `, [clientOrderId]);

  if (!result || !result.total_quantity) {
    return { totalQuantity: 0, avgPriceCents: 0 };
  }

  return {
    totalQuantity: result.total_quantity,
    avgPriceCents: Math.round(result.total_value / result.total_quantity)
  };
}

/**
 * Handle reservation release on full fill.
 *
 * @param {Object} order - The filled order
 */
function handleFullFillReservation(order) {
  // Find reservation by client order ID
  const reservation = exposureLedger.getReservationByOrderId(order.client_order_id);

  if (reservation && !reservation.released_at) {
    exposureLedger.release(reservation.id, 'filled');
  }
}

/**
 * Handle partial fill reservation conversion.
 *
 * @param {Object} order - The order
 * @param {number} thisSharesFilled - Shares filled in this execution
 * @param {number} totalFilled - Total shares filled so far
 */
function handlePartialFillReservation(order, thisSharesFilled, totalFilled) {
  // Find reservation
  const reservation = exposureLedger.getReservationByOrderId(order.client_order_id);

  if (reservation && !reservation.released_at) {
    // Proportionally reduce reservation
    exposureLedger.partialFill(reservation.id, thisSharesFilled);
  }
}

/**
 * Adjust protective stop quantity for partial fill.
 *
 * This is the SINGLE permitted mutation of an armed tripwire.
 * Stop quantity can never fall below cumQty.
 *
 * @param {Object} order - The parent entry order
 * @param {number} cumQty - Cumulative filled quantity
 */
function adjustProtectiveStop(order, cumQty) {
  const now = clock.now();

  // Find the protective stop for this entry
  const protectiveStop = db.queryOne(`
    SELECT * FROM orders
    WHERE parent_id = ? AND order_type = 'STP' AND status NOT IN ('filled', 'cancelled', 'rejected')
  `, [order.client_order_id]);

  if (!protectiveStop) {
    // No protective stop to adjust (might not be attached yet)
    return;
  }

  // Also check tripwires
  const tripwire = db.queryOne(`
    SELECT * FROM tripwires
    WHERE position_id IN (
      SELECT id FROM positions WHERE instance_id = ? AND symbol = ? AND quantity != 0
    )
    AND type = 'price_stop'
    AND fired_at IS NULL AND disarmed_at IS NULL
  `, [order.instance_id, order.symbol]);

  // Calculate new stop quantity - floor at cumQty
  let newStopQty = cumQty;

  // If stop quantity would be less than cumQty, floor it
  // This is FIX's D10-D12 rule
  if (newStopQty < cumQty) {
    newStopQty = cumQty;

    // Log this clamping
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'stop_quantity_clamped',
      'fill-handler',
      JSON.stringify({
        clientOrderId: order.client_order_id,
        stopOrderId: protectiveStop?.client_order_id,
        cumQty,
        clampedTo: newStopQty
      }),
      now
    ]);
  }

  // Update protective stop order quantity
  if (protectiveStop && protectiveStop.quantity !== newStopQty) {
    db.run(`
      UPDATE orders
      SET quantity = ?, last_updated = ?
      WHERE client_order_id = ?
    `, [newStopQty, now, protectiveStop.client_order_id]);

    // Log adjustment
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'protective_stop_adjusted',
      'fill-handler',
      JSON.stringify({
        entryOrderId: order.client_order_id,
        stopOrderId: protectiveStop.client_order_id,
        previousQuantity: protectiveStop.quantity,
        newQuantity: newStopQty,
        cumQty
      }),
      now
    ]);
  }

  // Update tripwire if exists
  if (tripwire && tripwire.quantity !== newStopQty) {
    db.run(`
      UPDATE tripwires
      SET quantity = ?, updated_at = ?
      WHERE id = ?
    `, [newStopQty, now, tripwire.id]);

    // Log tripwire adjustment (single permitted mutation)
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'tripwire_quantity_adjusted',
      'fill-handler',
      JSON.stringify({
        tripwireId: tripwire.id,
        previousQuantity: tripwire.quantity,
        newQuantity: newStopQty,
        reason: 'partial_fill_adjustment'
      }),
      now
    ]);
  }
}

/**
 * Log an orphan execution (no matching order).
 *
 * @param {Object} execution - Execution details
 */
function logOrphanExecution(execution) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'orphan_execution',
    'fill-handler',
    JSON.stringify(execution),
    now
  ]);

  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, filled_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'warning',
    `Orphan execution: ${execution.execId} for unknown order ${execution.clientOrderId}`,
    `orphan_execution:${execution.execId}`,
    now
  ]);
}

/**
 * Handle order status update (idempotent).
 *
 * @param {Object} status - Order status from broker
 * @returns {Object} Handle result
 */
function handleOrderStatus(status) {
  const order = db.queryOne(`
    SELECT * FROM orders WHERE client_order_id = ?
  `, [status.clientOrderId]);

  if (!order) {
    return {
      success: false,
      reason: 'order_not_found'
    };
  }

  // Map IBKR status to our states
  const newState = mapBrokerStatus(status.status, status.remaining);

  // Transition (handles idempotency and terminal states)
  const transitionResult = stateMachine.transition(
    status.clientOrderId,
    newState,
    {
      trigger: 'order_status',
      whyHeld: status.whyHeld
    }
  );

  // Update order with broker info
  if (transitionResult.success) {
    const now = clock.now();

    db.run(`
      UPDATE orders
      SET filled_quantity = COALESCE(?, filled_quantity),
          avg_fill_price_cents = COALESCE(?, avg_fill_price_cents),
          why_held = COALESCE(?, why_held),
          last_updated = ?
      WHERE client_order_id = ?
    `, [
      status.filled || null,
      status.avgFillPrice ? Math.round(status.avgFillPrice * 100) : null,
      status.whyHeld || null,
      now,
      status.clientOrderId
    ]);
  }

  return {
    success: transitionResult.success,
    previousState: transitionResult.previousState,
    newState: transitionResult.state,
    idempotent: transitionResult.idempotent
  };
}

/**
 * Map IBKR status string to internal state.
 *
 * @param {string} brokerStatus - IBKR status string
 * @param {number} remaining - Remaining quantity
 * @returns {string} Internal state
 */
function mapBrokerStatus(brokerStatus, remaining) {
  switch (brokerStatus) {
    case 'Submitted':
    case 'PreSubmitted':
      return stateMachine.STATES.WORKING;

    case 'Filled':
      return stateMachine.STATES.FILLED;

    case 'Cancelled':
      return stateMachine.STATES.CANCELLED;

    case 'ApiCancelled':
      return stateMachine.STATES.API_CANCELLED;

    case 'Inactive':
      return stateMachine.STATES.INACTIVE;

    case 'PendingSubmit':
      return stateMachine.STATES.SUBMITTED;

    case 'PendingCancel':
      return stateMachine.STATES.PENDING_CANCEL;

    default:
      // If partially filled based on remaining
      if (remaining > 0 && remaining < 100) { // This needs order qty
        return stateMachine.STATES.PARTIALLY_FILLED;
      }
      return stateMachine.STATES.WORKING;
  }
}

/**
 * Get fill history for an order.
 *
 * @param {string} clientOrderId - Client order ID
 * @returns {Array} Fill records
 */
function getFillHistory(clientOrderId) {
  return db.query(`
    SELECT * FROM fills
    WHERE order_id = ?
    ORDER BY filled_at ASC
  `, [clientOrderId]);
}

/**
 * Reset module state (for testing).
 */
function reset() {
  // No module state to reset
}

module.exports = {
  // Execution handling
  handleExecution,
  handleOrderStatus,

  // Fill queries
  calculateFillStats,
  getFillHistory,

  // Stop adjustment
  adjustProtectiveStop,

  // Testing
  reset
};
