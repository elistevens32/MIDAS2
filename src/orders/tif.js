'use strict';

/**
 * Time-in-Force Manager - Phase 13.7
 *
 * Every protective order is GTC, never DAY.
 * Verified at the broker, not just in the code.
 *
 * Key invariants:
 * - All protective orders (stops, brackets) use GTC
 * - Startup verifies protective orders still exist at broker
 * - Post-session-boundary recovery verifies orders
 * - Position held overnight has stop live next morning
 * - GTC restatement across sessions is expected, not an error
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Time-in-force values
const TIF = Object.freeze({
  DAY: 'DAY',
  GTC: 'GTC',
  IOC: 'IOC',
  GTD: 'GTD'
});

// Order types that MUST be GTC
const GTC_REQUIRED_ORDER_TYPES = Object.freeze([
  'STP',      // Stop orders
  'STP LMT',  // Stop-limit orders (IBKR spelling)
  'STP_LMT',  // Stop-limit orders (older spelling)
  'TRAIL'     // Trailing stop orders
]);

// Default TIF by order type
const DEFAULT_TIF = Object.freeze({
  'MKT': TIF.DAY,       // Market orders: DAY
  'LMT': TIF.DAY,       // Limit orders: DAY (unless bracket child)
  'STP': TIF.GTC,       // Stop orders: GTC
  'STP_LMT': TIF.GTC,   // Stop-limit: GTC
  'STP LMT': TIF.GTC,
  'TRAIL': TIF.GTC      // Trailing stop: GTC
});

/**
 * Determine the correct TIF for an order.
 *
 * @param {Object} order - Order details
 * @returns {string} Time-in-force value
 */
function determineTimeInForce(order) {
  // Protective orders MUST be GTC
  if (order.isProtective || order.parentId) {
    return TIF.GTC;
  }

  // Check order type
  if (GTC_REQUIRED_ORDER_TYPES.includes(order.orderType)) {
    return TIF.GTC;
  }

  // Use default for order type
  return DEFAULT_TIF[order.orderType] || TIF.DAY;
}

/**
 * Validate that an order has correct TIF.
 *
 * @param {Object} order - Order to validate
 * @returns {Object} Validation result
 */
function validateTimeInForce(order) {
  const expectedTif = determineTimeInForce(order);
  const actualTif = order.tif;

  if (actualTif !== expectedTif) {
    // TIF mismatch
    if (order.isProtective || order.parentId) {
      // Protective order MUST be GTC
      return {
        valid: false,
        reason: 'protective_order_not_gtc',
        expected: TIF.GTC,
        actual: actualTif,
        severity: 'error'
      };
    }

    return {
      valid: false,
      reason: 'tif_mismatch',
      expected: expectedTif,
      actual: actualTif,
      severity: 'warning'
    };
  }

  return { valid: true, tif: actualTif };
}

/**
 * Verify protective orders exist at broker.
 *
 * Called on startup and post-session-boundary.
 *
 * @param {Array} brokerOrders - Active orders at broker
 * @returns {Object} Verification result
 */
function verifyProtectiveOrders(brokerOrders, { accountId = null, conId = null, missing = 'alert' } = {}) {
  const now = clock.now();

  // Working protective stops of open positions (optionally one account /
  // contract). missing: 'ignore' skips orders IBKR has not reported yet
  // (Hookup H2.10 after a fill: the openOrder may still be on its way).
  const where = [
    "o.order_type IN ('STP', 'STP LMT', 'STP_LMT', 'TRAIL')",
    "o.status NOT IN ('filled', 'cancelled', 'rejected', 'inactive')",
    'p.quantity != 0',
    'p.closed_at IS NULL'
  ];
  const params = [];
  if (accountId) { where.push('o.account_id = ? AND p.account_id = ?'); params.push(accountId, accountId); }
  if (conId) { where.push('o.con_id = ?'); params.push(conId); }
  const protectiveOrders = db.query(`
    SELECT o.*, p.symbol, p.instance_id
    FROM orders o
    JOIN positions p ON o.instance_id = p.instance_id AND o.symbol = p.symbol
    WHERE ${where.join(' AND ')}
  `, params);

  const issues = [];
  const verified = [];

  for (const order of protectiveOrders) {
    // Find matching broker order
    const brokerOrder = brokerOrders.find(bo =>
      bo.clientOrderId === order.client_order_id ||
      bo.permId === order.perm_id
    );

    if (!brokerOrder && missing === 'ignore') continue;
    if (!brokerOrder) {
      // Protective order not found at broker!
      issues.push({
        issue: 'protective_missing',
        clientOrderId: order.client_order_id,
        symbol: order.symbol,
        instanceId: order.instance_id,
        severity: 'critical'
      });

      // Raise immediate alert
      raiseProtectiveMissingAlert(order);
    } else {
      // Verify TIF is GTC
      if (brokerOrder.tif !== TIF.GTC) {
        issues.push({
          issue: 'protective_not_gtc',
          clientOrderId: order.client_order_id,
          brokerTif: brokerOrder.tif,
          severity: 'error'
        });
      } else {
        verified.push({
          clientOrderId: order.client_order_id,
          symbol: order.symbol,
          tif: brokerOrder.tif
        });
      }
    }
  }

  // Log verification
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'protective_orders_verified',
    'tif',
    JSON.stringify({
      verifiedCount: verified.length,
      issueCount: issues.length,
      issues
    }),
    now
  ]);

  return {
    verified,
    issues,
    allVerified: issues.length === 0
  };
}

/**
 * Verify overnight positions have stops.
 *
 * Called at startup after market close.
 *
 * @returns {Object} Verification result
 */
function verifyOvernightPositions() {
  const now = clock.now();

  // Get all open positions
  const positions = db.query(`
    SELECT * FROM positions WHERE quantity != 0
  `);

  const issues = [];
  const verified = [];

  for (const position of positions) {
    // Find protective stop for this position
    const stop = db.queryOne(`
      SELECT * FROM orders
      WHERE instance_id = ? AND symbol = ?
      AND order_type IN ('STP', 'STP_LMT', 'TRAIL')
      AND status NOT IN ('filled', 'cancelled', 'rejected')
    `, [position.instance_id, position.symbol]);

    if (!stop) {
      // Position without protective stop!
      issues.push({
        issue: 'position_no_stop',
        positionId: position.id,
        symbol: position.symbol,
        instanceId: position.instance_id,
        quantity: position.quantity,
        severity: 'critical'
      });

      // Raise alert
      raiseNakedPositionAlert(position);
    } else {
      verified.push({
        positionId: position.id,
        symbol: position.symbol,
        stopOrderId: stop.client_order_id
      });
    }
  }

  // Log verification
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'overnight_positions_verified',
    'tif',
    JSON.stringify({
      verifiedCount: verified.length,
      issueCount: issues.length,
      issues
    }),
    now
  ]);

  return {
    verified,
    issues,
    allVerified: issues.length === 0
  };
}

/**
 * Handle GTC restatement from broker.
 *
 * Restatement across sessions is expected traffic, not an error.
 *
 * @param {Object} status - Order status update
 * @returns {Object} Handle result
 */
function handleGtcRestatement(status) {
  const now = clock.now();

  // Check if this is a known GTC order
  const order = db.queryOne(`
    SELECT * FROM orders WHERE client_order_id = ?
  `, [status.clientOrderId]);

  if (!order) {
    return { handled: false, reason: 'order_not_found' };
  }

  // Check if TIF changed (corporate action, session boundary, etc)
  if (order.tif === TIF.GTC) {
    // Expected restatement
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'gtc_restatement',
      'tif',
      JSON.stringify({
        clientOrderId: status.clientOrderId,
        reason: 'session_boundary_or_corporate_action'
      }),
      now
    ]);

    return { handled: true, expected: true };
  }

  return { handled: false, reason: 'not_gtc_order' };
}

/**
 * Raise alert for missing protective order.
 */
function raiseProtectiveMissingAlert(order) {
  const now = clock.now();

  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'critical',
    `PROTECTIVE ORDER MISSING AT BROKER: ${order.client_order_id} ` +
    `for ${order.symbol} (${order.instance_id}). Position is NAKED!`,
    `protective_missing:${order.client_order_id}`,
    now
  ]);
}

/**
 * Raise alert for naked position (no protective stop).
 */
function raiseNakedPositionAlert(position) {
  const now = clock.now();

  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'critical',
    `NAKED POSITION: ${position.symbol} (${position.instance_id}) ` +
    `has ${position.quantity} shares with NO protective stop!`,
    `naked_position:${position.id}`,
    now
  ]);
}

/**
 * Get positions with stops for reporting.
 *
 * @returns {Array} Position with stop status
 */
function getPositionStopStatus() {
  return db.query(`
    SELECT
      p.id,
      p.symbol,
      p.instance_id,
      p.quantity,
      o.client_order_id as stop_order_id,
      o.stop_price_cents,
      o.tif as stop_tif,
      o.status as stop_status
    FROM positions p
    LEFT JOIN orders o ON p.instance_id = o.instance_id
      AND p.symbol = o.symbol
      AND o.order_type IN ('STP', 'STP_LMT', 'TRAIL')
      AND o.status NOT IN ('filled', 'cancelled', 'rejected')
    WHERE p.quantity != 0
    ORDER BY p.symbol
  `);
}

/**
 * Reset module state (for testing).
 */
function reset() {
  // No module state to reset
}

module.exports = {
  // Constants
  TIF,
  GTC_REQUIRED_ORDER_TYPES,
  DEFAULT_TIF,

  // TIF logic
  determineTimeInForce,
  validateTimeInForce,

  // Verification
  verifyProtectiveOrders,
  verifyOvernightPositions,
  handleGtcRestatement,

  // Queries
  getPositionStopStatus,

  // Testing
  reset
};
