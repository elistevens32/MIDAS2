'use strict';

/**
 * Intent Translator - Phase 9.3
 *
 * THIN: Handles flat→long only for walking skeleton.
 * Phase 13 expands to: flips through zero, fractional deltas, no-op.
 *
 * Translates position sizing delta into order intent.
 * Standing Constraint 9: Quantity is signed. Negative is short.
 */

const clock = require('../core/clock');

/**
 * Translate sizing delta into order intent.
 *
 * Phase 9 scope: flat→long only.
 *
 * @param {Object} context - Evaluation context
 * @param {Object} sizing - Sizing result from position sizer
 * @returns {Object} Order intent
 */
function translate(context, sizing) {
  const now = clock.now();

  // No delta = no action
  if (sizing.deltaShares === 0) {
    return {
      action: null,
      quantity: 0,
      reason: 'No position change required',
      translatedAt: now
    };
  }

  const currentQty = sizing.currentShares;
  const deltaQty = sizing.deltaShares;
  const targetQty = sizing.targetShares;

  // Determine action
  // Standing Constraint 9: Quantity is signed. Negative is short.
  let action;
  let quantity;
  let orderType;

  if (deltaQty > 0) {
    // Buying shares
    action = 'BUY';
    quantity = deltaQty;
    orderType = currentQty === 0 ? 'entry' : 'add';
  } else {
    // Selling shares
    action = 'SELL';
    quantity = Math.abs(deltaQty);
    orderType = targetQty === 0 ? 'exit' : 'reduce';
  }

  return {
    action,
    quantity,
    orderType,
    currentPosition: currentQty,
    targetPosition: targetQty,
    isEntry: currentQty === 0 && targetQty !== 0,
    isExit: currentQty !== 0 && targetQty === 0,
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

module.exports = {
  translate
};
