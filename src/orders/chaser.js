'use strict';

/**
 * Order Chaser - Phase 13.2
 *
 * Timeout, reprice, slippage cap, abandon.
 *
 * Key behaviors:
 * - Unfilled limit order repriced after configured interval
 * - Repricing bounded by maximum acceptable slippage
 * - Cap exceeded means CANCEL AND ABANDON, not fill at any price
 * - Cancel/fill race: fill arriving during cancel reconciled first
 */

const db = require('../core/db');
const clock = require('../core/clock');
const stateMachine = require('./state-machine');

// Default configuration
const DEFAULT_CONFIG = {
  chaseIntervalMs: 5000,       // Reprice every 5 seconds
  maxChaseAttempts: 3,         // Max reprice attempts
  maxSlippageCents: 50,        // 50 cents max slippage ($0.50)
  maxSlippagePercent: 0.005    // 0.5% max slippage (alternative)
};

let config = { ...DEFAULT_CONFIG };

/**
 * Configure the chaser.
 *
 * @param {Object} newConfig - Configuration overrides
 */
function configure(newConfig) {
  config = { ...config, ...newConfig };
}

/**
 * Check if an order should start chasing.
 *
 * @param {string} clientOrderId - Client order ID
 * @returns {Object} Chase decision
 */
function shouldChase(clientOrderId) {
  const order = db.queryOne(`
    SELECT * FROM orders WHERE client_order_id = ?
  `, [clientOrderId]);

  if (!order) {
    return { shouldChase: false, reason: 'order_not_found' };
  }

  // Only chase working limit orders
  // Accept both 'working' and 'submitted' since schema CHECK constraint varies
  const CHASEABLE_STATES = [stateMachine.STATES.WORKING, stateMachine.STATES.SUBMITTED, 'submitted', 'working'];
  if (!CHASEABLE_STATES.includes(order.status)) {
    return { shouldChase: false, reason: 'not_chaseable' };
  }

  if (order.order_type !== 'LMT') {
    return { shouldChase: false, reason: 'not_limit_order' };
  }

  // Check time since last update
  const now = clock.now();
  const elapsed = now - order.last_updated;

  if (elapsed < config.chaseIntervalMs) {
    return {
      shouldChase: false,
      reason: 'not_due',
      nextChaseIn: config.chaseIntervalMs - elapsed
    };
  }

  // Check chase attempt count
  const chaseCount = order.chase_count || 0;
  if (chaseCount >= config.maxChaseAttempts) {
    return {
      shouldChase: false,
      reason: 'max_attempts_exceeded',
      chaseCount
    };
  }

  return {
    shouldChase: true,
    chaseCount,
    order
  };
}

/**
 * Calculate new chase price within slippage cap.
 *
 * @param {Object} order - Order to reprice
 * @param {number} currentMarketPrice - Current market price in cents
 * @returns {Object} Reprice result
 */
function calculateChasePrice(order, currentMarketPrice) {
  const originalPrice = order.decision_price_cents || order.limit_price_cents;
  const currentLimit = order.limit_price_cents;

  // Calculate max allowed price based on slippage limits
  const maxSlippageCents = Math.max(
    config.maxSlippageCents,
    Math.round(originalPrice * config.maxSlippagePercent)
  );

  // Determine direction based on action
  const isBuy = order.action === 'BUY';
  const maxPrice = isBuy
    ? originalPrice + maxSlippageCents
    : originalPrice - maxSlippageCents;

  // Check if market has moved beyond slippage cap - ABANDON
  const marketSlippage = Math.abs(currentMarketPrice - originalPrice);
  if (marketSlippage > maxSlippageCents) {
    return {
      canReprice: false,
      reason: 'slippage_cap_exceeded',
      originalPrice,
      proposedPrice: currentMarketPrice,
      slippage: marketSlippage,
      maxSlippage: maxSlippageCents,
      action: 'abandon'
    };
  }

  // Propose new price (move toward market)
  let newPrice = currentMarketPrice;

  // Cap at max allowed (though we already checked above)
  if (isBuy) {
    newPrice = Math.min(newPrice, maxPrice);
    // Must be better than current limit
    if (newPrice <= currentLimit) {
      return {
        canReprice: false,
        reason: 'already_at_best_price',
        currentLimit,
        maxPrice
      };
    }
  } else {
    newPrice = Math.max(newPrice, maxPrice);
    // Must be better than current limit
    if (newPrice >= currentLimit) {
      return {
        canReprice: false,
        reason: 'already_at_best_price',
        currentLimit,
        maxPrice
      };
    }
  }

  const slippage = Math.abs(newPrice - originalPrice);

  return {
    canReprice: true,
    newPrice,
    originalPrice,
    currentLimit,
    slippage,
    maxSlippage: maxSlippageCents
  };
}

/**
 * Initiate chase on an order.
 *
 * Transitions to CHASING state and prepares reprice.
 *
 * @param {string} clientOrderId - Client order ID
 * @param {number} currentMarketPrice - Current market price
 * @returns {Object} Chase result
 */
function initiateChase(clientOrderId, currentMarketPrice) {
  const now = clock.now();

  const order = db.queryOne(`
    SELECT * FROM orders WHERE client_order_id = ?
  `, [clientOrderId]);

  if (!order) {
    return { success: false, reason: 'order_not_found' };
  }

  // Calculate new price
  const priceResult = calculateChasePrice(order, currentMarketPrice);

  if (!priceResult.canReprice) {
    if (priceResult.action === 'abandon') {
      // Slippage cap exceeded - cancel and abandon
      return abandonOrder(clientOrderId, priceResult.reason, priceResult);
    }

    // Already at best price or other issue
    return {
      success: false,
      reason: priceResult.reason,
      ...priceResult
    };
  }

  // Transition to CHASING
  const transitionResult = stateMachine.transition(
    clientOrderId,
    stateMachine.STATES.CHASING,
    { trigger: 'chase_initiated' }
  );

  if (!transitionResult.success) {
    return {
      success: false,
      reason: 'transition_failed',
      transitionResult
    };
  }

  // Update chase tracking
  const chaseCount = (order.chase_count || 0) + 1;

  db.run(`
    UPDATE orders
    SET chase_count = ?,
        chase_initiated_at = ?,
        chase_target_price_cents = ?,
        last_updated = ?
    WHERE client_order_id = ?
  `, [chaseCount, now, priceResult.newPrice, now, clientOrderId]);

  // Log chase event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'chase_initiated',
    'chaser',
    JSON.stringify({
      clientOrderId,
      chaseCount,
      originalPrice: order.decision_price_cents,
      currentLimit: order.limit_price_cents,
      newPrice: priceResult.newPrice,
      slippage: priceResult.slippage,
      maxSlippage: priceResult.maxSlippage
    }),
    now
  ]);

  return {
    success: true,
    action: 'reprice',
    clientOrderId,
    newPrice: priceResult.newPrice,
    chaseCount,
    slippage: priceResult.slippage
  };
}

/**
 * Abandon an order due to slippage cap exceeded.
 *
 * @param {string} clientOrderId - Client order ID
 * @param {string} reason - Abandonment reason
 * @param {Object} details - Additional details
 * @returns {Object} Abandon result
 */
function abandonOrder(clientOrderId, reason, details = {}) {
  const now = clock.now();

  // Transition to PENDING_CANCEL
  const transitionResult = stateMachine.transition(
    clientOrderId,
    stateMachine.STATES.PENDING_CANCEL,
    { trigger: 'slippage_cap_abandon' }
  );

  // Log abandon event
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'order_abandoned',
    'chaser',
    JSON.stringify({
      clientOrderId,
      reason,
      ...details
    }),
    now
  ]);

  // Raise alert
  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'warning',
    `Order abandoned: ${clientOrderId} - ${reason}`,
    `order_abandoned:${clientOrderId}`,
    now
  ]);

  return {
    success: true,
    action: 'abandon',
    clientOrderId,
    reason,
    ...details
  };
}

/**
 * Handle chase completion (fill or cancel arrived).
 *
 * @param {string} clientOrderId - Client order ID
 * @param {string} outcome - 'filled' or 'cancelled'
 */
function handleChaseComplete(clientOrderId, outcome) {
  const now = clock.now();

  // Clear chase tracking
  db.run(`
    UPDATE orders
    SET chase_initiated_at = NULL,
        chase_target_price_cents = NULL,
        last_updated = ?
    WHERE client_order_id = ?
  `, [now, clientOrderId]);

  // Log completion
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'chase_complete',
    'chaser',
    JSON.stringify({ clientOrderId, outcome }),
    now
  ]);
}

/**
 * Get orders currently chasing.
 *
 * @returns {Array} Orders in CHASING state
 */
function getChasingOrders() {
  return db.query(`
    SELECT * FROM orders WHERE status = ?
  `, [stateMachine.STATES.CHASING]);
}

/**
 * Get orders due for chase check.
 *
 * @returns {Array} Working orders that may need chasing
 */
function getOrdersDueForChase() {
  const now = clock.now();
  const cutoff = now - config.chaseIntervalMs;

  return db.query(`
    SELECT * FROM orders
    WHERE status IN ('working', 'submitted')
    AND order_type = 'LMT'
    AND (chase_count IS NULL OR chase_count < ?)
    AND last_updated < ?
    ORDER BY last_updated ASC
  `, [config.maxChaseAttempts, cutoff]);
}

/**
 * Reset module state (for testing).
 */
function reset() {
  config = { ...DEFAULT_CONFIG };
}

/**
 * Get current configuration.
 *
 * @returns {Object} Current config
 */
function getConfig() {
  return { ...config };
}

module.exports = {
  // Configuration
  configure,
  getConfig,
  reset,

  // Chase logic
  shouldChase,
  calculateChasePrice,
  initiateChase,
  abandonOrder,
  handleChaseComplete,

  // Queries
  getChasingOrders,
  getOrdersDueForChase
};
