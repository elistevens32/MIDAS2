'use strict';

/**
 * Intent Translator - Phase 13.6
 *
 * Translates position sizing delta into order intent(s).
 *
 * Handles:
 * - Entry: flat → long or flat → short
 * - Exit: long → flat or short → flat
 * - Add: long → longer or short → shorter
 * - Reduce: long → less long or short → less short
 * - FLIP: long → short or short → long (TWO ORDERS)
 * - No-op: target equals current
 * - Fractional: proper rounding to whole shares
 *
 * Standing Constraint 9: Quantity is signed. Negative is short.
 */

const clock = require('../core/clock');

/**
 * Translate sizing delta into order intent(s).
 *
 * A position flip (long→short or short→long) produces TWO orders:
 * 1. Close current position
 * 2. Open reverse position
 *
 * @param {Object} context - Evaluation context
 * @param {Object} sizing - Sizing result from position sizer
 * @returns {Object} Order intent(s)
 */
function translate(context, sizing) {
  const now = clock.now();

  const currentQty = sizing.currentShares;
  const targetQty = sizing.targetShares;
  const deltaQty = sizing.deltaShares;

  // No-op: no change required
  if (deltaQty === 0 || currentQty === targetQty) {
    return {
      action: null,
      orders: [],
      quantity: 0,
      reason: 'No position change required',
      isNoOp: true,
      translatedAt: now
    };
  }

  // Check for flip through zero
  if (isFlipThroughZero(currentQty, targetQty)) {
    return translateFlip(context, currentQty, targetQty, now);
  }

  // Single order translation
  return translateSingle(context, currentQty, targetQty, deltaQty, now);
}

/**
 * Check if this is a flip through zero.
 *
 * Flip occurs when:
 * - Long to short (currentQty > 0, targetQty < 0)
 * - Short to long (currentQty < 0, targetQty > 0)
 *
 * @param {number} currentQty - Current position quantity
 * @param {number} targetQty - Target position quantity
 * @returns {boolean} True if flip
 */
function isFlipThroughZero(currentQty, targetQty) {
  return (currentQty > 0 && targetQty < 0) ||
         (currentQty < 0 && targetQty > 0);
}

/**
 * Translate a position flip (two orders).
 *
 * Order 1: Close current position
 * Order 2: Open reverse position
 *
 * These MUST be sequenced - order 2 depends on order 1 completion.
 *
 * @param {Object} context - Evaluation context
 * @param {number} currentQty - Current position
 * @param {number} targetQty - Target position
 * @param {number} now - Current timestamp
 * @returns {Object} Flip intent with two orders
 */
function translateFlip(context, currentQty, targetQty, now) {
  const orders = [];

  // Order 1: Close current position
  const closeOrder = {
    action: currentQty > 0 ? 'SELL' : 'BUY',
    quantity: Math.abs(currentQty),
    orderType: 'exit',
    isExit: true,
    isClose: true,
    sequence: 1,
    reason: `Close ${currentQty > 0 ? 'long' : 'short'} position of ${Math.abs(currentQty)} shares`
  };
  orders.push(closeOrder);

  // Order 2: Open reverse position
  const openOrder = {
    action: targetQty > 0 ? 'BUY' : 'SELL',
    quantity: Math.abs(targetQty),
    orderType: 'entry',
    isEntry: true,
    isReverse: true,
    sequence: 2,
    dependsOn: 1, // Must wait for close to fill
    reason: `Open ${targetQty > 0 ? 'long' : 'short'} position of ${Math.abs(targetQty)} shares`
  };
  orders.push(openOrder);

  return {
    action: 'FLIP',
    orders,
    isFlip: true,
    currentPosition: currentQty,
    targetPosition: targetQty,
    closeQuantity: Math.abs(currentQty),
    openQuantity: Math.abs(targetQty),
    reason: `Flip from ${currentQty} to ${targetQty} (${currentQty > 0 ? 'long→short' : 'short→long'})`,
    translatedAt: now
  };
}

/**
 * Translate a single order (not a flip).
 *
 * @param {Object} context - Evaluation context
 * @param {number} currentQty - Current position
 * @param {number} targetQty - Target position
 * @param {number} deltaQty - Change in position
 * @param {number} now - Current timestamp
 * @returns {Object} Single order intent
 */
function translateSingle(context, currentQty, targetQty, deltaQty, now) {
  let action;
  let quantity;
  let orderType;
  let isEntry = false;
  let isExit = false;

  // Determine action based on delta
  if (deltaQty > 0) {
    // Adding shares (buying for long, covering for short)
    action = 'BUY';
    quantity = deltaQty;
    isEntry = currentQty === 0;
    orderType = isEntry ? 'entry' : 'add';
  } else {
    // Reducing shares (selling for long, shorting for short)
    action = 'SELL';
    quantity = Math.abs(deltaQty);
    isExit = targetQty === 0;
    orderType = isExit ? 'exit' : 'reduce';
  }

  const singleOrder = {
    action,
    quantity,
    orderType,
    isEntry,
    isExit,
    sequence: 1
  };

  return {
    action,
    orders: [singleOrder],
    quantity,
    orderType,
    currentPosition: currentQty,
    targetPosition: targetQty,
    isEntry,
    isExit,
    isFlip: false,
    reason: formatReason(currentQty, targetQty, action, quantity),
    translatedAt: now
  };
}

/**
 * Format human-readable reason.
 */
function formatReason(currentQty, targetQty, action, quantity) {
  if (currentQty === 0 && targetQty > 0) {
    return `Entry: ${action} ${quantity} shares to open long position`;
  }
  if (currentQty === 0 && targetQty < 0) {
    return `Entry: ${action} ${quantity} shares to open short position`;
  }
  if (currentQty > 0 && targetQty === 0) {
    return `Exit: ${action} ${quantity} shares to close long position`;
  }
  if (currentQty < 0 && targetQty === 0) {
    return `Exit: ${action} ${quantity} shares to close short position`;
  }
  if (currentQty > 0 && targetQty > currentQty) {
    return `Add: ${action} ${quantity} shares to increase long position`;
  }
  if (currentQty > 0 && targetQty < currentQty) {
    return `Reduce: ${action} ${quantity} shares to reduce long position`;
  }
  return `${action} ${quantity} shares`;
}

/**
 * Reset module state (for testing).
 */
function reset() {
  // No module state to reset
}

module.exports = {
  translate,
  isFlipThroughZero,
  reset
};
