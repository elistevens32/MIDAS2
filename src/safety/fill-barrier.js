'use strict';

/**
 * Fill Barrier - Phase 4
 *
 * CRITICAL SAFETY COMPONENT
 *
 * Ensures that fill events from one account cannot affect another account's state.
 * This prevents a paper fill from releasing a live reservation or updating live positions.
 *
 * The barrier operates at the event dispatch level:
 * - Each fill is tagged with its source account
 * - The barrier validates the account before any state mutation
 * - Cross-account violations are logged and blocked
 *
 * Key invariants:
 * - A paper fill cannot release a live reservation
 * - A live fill cannot update paper position state
 * - All cross-account attempts are logged for audit
 * - The barrier NEVER silently accepts a mismatch
 */

const db = require('../core/db');
const clock = require('../core/clock');
const accountRegistry = require('../core/account-registry');

// Statistics for monitoring
const stats = {
  validatedFills: 0,
  blockedCrossAccount: 0,
  lastBlockedAt: null,
  lastBlockedDetail: null
};

/**
 * Validate that a fill belongs to the expected account.
 *
 * CRITICAL: This function MUST be called before any state mutation
 * that could be triggered by a fill event.
 *
 * @param {Object} fill - Fill event data
 * @param {string} fill.accountId - Account ID from the fill event
 * @param {string} expectedAccountId - Account ID that should own this fill
 * @returns {Object} Validation result
 * @throws {Error} If accountId is missing (programming error)
 */
function validateFillAccount(fill, expectedAccountId) {
  if (!fill || !fill.accountId) {
    throw new Error('Fill event must have accountId (barrier check)');
  }

  if (!expectedAccountId) {
    throw new Error('expectedAccountId is required for barrier check');
  }

  const isValid = fill.accountId === expectedAccountId;

  if (isValid) {
    stats.validatedFills++;
    return {
      valid: true,
      fillAccountId: fill.accountId,
      expectedAccountId
    };
  }

  // CRITICAL: Cross-account fill attempt detected
  stats.blockedCrossAccount++;
  stats.lastBlockedAt = clock.now();
  stats.lastBlockedDetail = {
    fillAccountId: fill.accountId,
    expectedAccountId,
    orderId: fill.orderId || fill.clientOrderId,
    symbol: fill.symbol
  };

  // Log the violation
  logBarrierViolation({
    type: 'cross_account_fill',
    fillAccountId: fill.accountId,
    expectedAccountId,
    orderId: fill.orderId || fill.clientOrderId,
    symbol: fill.symbol,
    quantity: fill.quantity,
    price: fill.price
  });

  return {
    valid: false,
    blocked: true,
    fillAccountId: fill.accountId,
    expectedAccountId,
    reason: `Fill from account ${fill.accountId} blocked - expected ${expectedAccountId}`
  };
}

/**
 * Validate that an order belongs to the expected account.
 *
 * Used for order status updates and cancellation confirmations.
 *
 * @param {Object} order - Order event data
 * @param {string} order.accountId - Account ID from the order event
 * @param {string} expectedAccountId - Account ID that should own this order
 * @returns {Object} Validation result
 */
function validateOrderAccount(order, expectedAccountId) {
  if (!order || !order.accountId) {
    throw new Error('Order event must have accountId (barrier check)');
  }

  if (!expectedAccountId) {
    throw new Error('expectedAccountId is required for barrier check');
  }

  const isValid = order.accountId === expectedAccountId;

  if (isValid) {
    return {
      valid: true,
      orderAccountId: order.accountId,
      expectedAccountId
    };
  }

  // Cross-account order event
  stats.blockedCrossAccount++;
  stats.lastBlockedAt = clock.now();

  logBarrierViolation({
    type: 'cross_account_order',
    orderAccountId: order.accountId,
    expectedAccountId,
    orderId: order.orderId || order.clientOrderId,
    status: order.status
  });

  return {
    valid: false,
    blocked: true,
    orderAccountId: order.accountId,
    expectedAccountId,
    reason: `Order event from account ${order.accountId} blocked - expected ${expectedAccountId}`
  };
}

/**
 * Validate that a position update belongs to the expected account.
 *
 * @param {Object} position - Position event data
 * @param {string} position.accountId - Account ID from the position event
 * @param {string} expectedAccountId - Account ID that should own this position
 * @returns {Object} Validation result
 */
function validatePositionAccount(position, expectedAccountId) {
  if (!position || !position.accountId) {
    throw new Error('Position event must have accountId (barrier check)');
  }

  if (!expectedAccountId) {
    throw new Error('expectedAccountId is required for barrier check');
  }

  const isValid = position.accountId === expectedAccountId;

  if (isValid) {
    return {
      valid: true,
      positionAccountId: position.accountId,
      expectedAccountId
    };
  }

  // Cross-account position event
  stats.blockedCrossAccount++;
  stats.lastBlockedAt = clock.now();

  logBarrierViolation({
    type: 'cross_account_position',
    positionAccountId: position.accountId,
    expectedAccountId,
    symbol: position.symbol,
    quantity: position.quantity
  });

  return {
    valid: false,
    blocked: true,
    positionAccountId: position.accountId,
    expectedAccountId,
    reason: `Position event from account ${position.accountId} blocked - expected ${expectedAccountId}`
  };
}

/**
 * Create a barrier-wrapped handler for fill events.
 *
 * Returns a function that validates the fill's account before calling the handler.
 * If validation fails, the handler is NOT called and the event is logged.
 *
 * @param {string} accountId - Account ID this handler should receive events for
 * @param {Function} handler - The actual fill handler
 * @returns {Function} Wrapped handler with barrier check
 */
function createFillBarrier(accountId, handler) {
  if (!accountId) {
    throw new Error('accountId is required to create fill barrier');
  }

  if (typeof handler !== 'function') {
    throw new Error('handler must be a function');
  }

  return function barrierWrappedHandler(fill) {
    const validation = validateFillAccount(fill, accountId);

    if (!validation.valid) {
      // Log but do not call handler
      console.error(
        `[FillBarrier] BLOCKED cross-account fill: ` +
        `fill.accountId=${fill.accountId}, expected=${accountId}`
      );
      return;
    }

    // Safe to process
    return handler(fill);
  };
}

/**
 * Create a barrier-wrapped handler for order events.
 *
 * @param {string} accountId - Account ID this handler should receive events for
 * @param {Function} handler - The actual order handler
 * @returns {Function} Wrapped handler with barrier check
 */
function createOrderBarrier(accountId, handler) {
  if (!accountId) {
    throw new Error('accountId is required to create order barrier');
  }

  if (typeof handler !== 'function') {
    throw new Error('handler must be a function');
  }

  return function barrierWrappedHandler(order) {
    const validation = validateOrderAccount(order, accountId);

    if (!validation.valid) {
      console.error(
        `[FillBarrier] BLOCKED cross-account order: ` +
        `order.accountId=${order.accountId}, expected=${accountId}`
      );
      return;
    }

    return handler(order);
  };
}

/**
 * Log a barrier violation for audit.
 *
 * @param {Object} detail - Violation details
 */
function logBarrierViolation(detail) {
  const now = clock.now();

  try {
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, ['barrier_violation', 'fill-barrier', JSON.stringify(detail), now]);
  } catch (err) {
    // Don't let logging failure prevent barrier operation
    console.error('[FillBarrier] Failed to log violation:', err.message);
  }

  // Also log to console for immediate visibility
  console.error(`[FillBarrier] VIOLATION: ${JSON.stringify(detail)}`);
}

/**
 * Get barrier statistics for monitoring.
 *
 * @returns {Object} Current statistics
 */
function getStats() {
  return { ...stats };
}

/**
 * Reset statistics (for testing).
 */
function resetStats() {
  stats.validatedFills = 0;
  stats.blockedCrossAccount = 0;
  stats.lastBlockedAt = null;
  stats.lastBlockedDetail = null;
}

/**
 * Check if any cross-account violations have occurred.
 *
 * @returns {boolean} True if violations have occurred
 */
function hasViolations() {
  return stats.blockedCrossAccount > 0;
}

module.exports = {
  // Validation functions
  validateFillAccount,
  validateOrderAccount,
  validatePositionAccount,

  // Barrier factories
  createFillBarrier,
  createOrderBarrier,

  // Monitoring
  getStats,
  resetStats,
  hasViolations
};
