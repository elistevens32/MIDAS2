'use strict';

/**
 * No-Trade Guard - Phase 0.2
 *
 * HARD BLOCK at the adapter boundary. When MIDAS_NO_TRADE=true,
 * no order can reach the IBKR socket under any circumstances.
 *
 * This is NOT a mode, NOT business logic, NOT something that can be
 * bypassed by strategy configuration. It is a kill switch that THROWS
 * before any order touches the network.
 *
 * CRITICAL INVARIANTS:
 * - Reads MIDAS_NO_TRADE from process.env at check time, not startup
 * - THROWS, never returns silently
 * - Blocks ALL orders: entry, exit, protective, manual, everything
 * - Cannot be overridden by any other configuration
 */

/**
 * Error thrown when order submission is blocked by MIDAS_NO_TRADE.
 */
class NoTradeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NoTradeError';
    this.code = 'MIDAS_NO_TRADE_ACTIVE';
  }
}

/**
 * Check if trading is blocked.
 *
 * Reads from environment at call time so changes take effect
 * without restart (for emergency activation).
 *
 * @returns {boolean} True if MIDAS_NO_TRADE is active
 */
function isNoTradeActive() {
  const value = process.env.MIDAS_NO_TRADE;
  // Only 'true' (case-insensitive) activates the guard
  return Boolean(value && value.toLowerCase() === 'true');
}

/**
 * Assert that trading is allowed. THROWS if not.
 *
 * Call this at the adapter boundary, immediately before any
 * order would be sent to IBKR.
 *
 * @param {Object} [context] - Optional context for error message
 * @param {string} [context.clientOrderId] - Order ID being blocked
 * @param {string} [context.symbol] - Symbol being traded
 * @param {string} [context.action] - BUY/SELL
 * @throws {NoTradeError} If MIDAS_NO_TRADE is active
 */
function assertTradingAllowed(context = {}) {
  if (isNoTradeActive()) {
    const details = [];
    if (context.clientOrderId) details.push(`orderId=${context.clientOrderId}`);
    if (context.symbol) details.push(`symbol=${context.symbol}`);
    if (context.action) details.push(`action=${context.action}`);

    const detailStr = details.length > 0 ? ` [${details.join(', ')}]` : '';
    throw new NoTradeError(
      `MIDAS_NO_TRADE is active. Order submission blocked at adapter boundary.${detailStr}`
    );
  }
}

/**
 * Wrap a submit function with the no-trade guard.
 *
 * Returns a new function that checks MIDAS_NO_TRADE before
 * calling the original submit function.
 *
 * @param {Function} submitFn - Original submit function
 * @returns {Function} Guarded submit function
 */
function wrapWithGuard(submitFn) {
  return async function guardedSubmit(order, ...args) {
    assertTradingAllowed({
      clientOrderId: order.clientOrderId,
      symbol: order.symbol,
      action: order.action
    });
    return submitFn(order, ...args);
  };
}

/**
 * Get the current guard status for display.
 *
 * @returns {Object} Guard status
 */
function getStatus() {
  return {
    active: isNoTradeActive(),
    envValue: process.env.MIDAS_NO_TRADE || null,
    message: isNoTradeActive()
      ? 'Trading blocked - MIDAS_NO_TRADE is active'
      : 'Trading allowed - MIDAS_NO_TRADE is not active'
  };
}

module.exports = {
  NoTradeError,
  isNoTradeActive,
  assertTradingAllowed,
  wrapWithGuard,
  getStatus
};
