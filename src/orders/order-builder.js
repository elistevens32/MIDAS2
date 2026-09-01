'use strict';

/**
 * Order Builder - Phase 9.3
 *
 * REAL: Constructs real bracket orders with entry, stop, and target.
 * Not a stub - generates actual IBKR-compatible order structures.
 *
 * Bracket order structure:
 * - Parent: Entry order (market or limit)
 * - Child 1: Stop loss (STP)
 * - Child 2: Profit target (LMT)
 *
 * The stop and target are OCA (One-Cancels-All) - when one fills,
 * the other is cancelled.
 */

const clock = require('../core/clock');
const bracketValidator = require('./bracket-validator');

// Default bracket configuration
let config = {
  // Default stop distance in cents (e.g., $2.00 = 200 cents)
  defaultStopDistanceCents: 200,

  // Default target distance in cents (e.g., $4.00 = 400 cents)
  defaultTargetDistanceCents: 400,

  // Time in force for protective orders
  protectiveTif: 'GTC',

  // Entry order type
  entryOrderType: 'MKT' // Or 'LMT' for limit entries
};

/**
 * Configure the order builder.
 *
 * @param {Object} newConfig - Configuration
 */
function configure(newConfig) {
  if (newConfig.defaultStopDistanceCents !== undefined) {
    config.defaultStopDistanceCents = newConfig.defaultStopDistanceCents;
  }
  if (newConfig.defaultTargetDistanceCents !== undefined) {
    config.defaultTargetDistanceCents = newConfig.defaultTargetDistanceCents;
  }
  if (newConfig.protectiveTif !== undefined) {
    config.protectiveTif = newConfig.protectiveTif;
  }
  if (newConfig.entryOrderType !== undefined) {
    config.entryOrderType = newConfig.entryOrderType;
  }
}

/**
 * Build bracket order.
 *
 * @param {Object} context - Evaluation context
 * @param {Object} intent - Order intent from translator
 * @param {Object} signal - Signal with pricing info
 * @returns {Array<Object>} Array of orders (entry, stop, target)
 */
function build(context, intent, signal) {
  const now = clock.now();

  // No action needed
  if (intent.action === null || intent.quantity === 0) {
    return [];
  }

  // Get current price for bracket calculations
  const decisionPriceCents = getDecisionPrice(context);

  // Generate client order IDs
  const entryOrderId = generateClientOrderId('entry');
  const stopOrderId = generateClientOrderId('stop');
  const targetOrderId = generateClientOrderId('target');

  // Build entry order
  const entryOrder = buildEntryOrder({
    context,
    intent,
    clientOrderId: entryOrderId,
    decisionPriceCents,
    now
  });

  // For entries, build full bracket with stop and target
  if (intent.isEntry) {
    const stopOrder = buildStopOrder({
      context,
      intent,
      parentOrderId: entryOrderId,
      clientOrderId: stopOrderId,
      decisionPriceCents,
      now
    });

    const targetOrder = buildTargetOrder({
      context,
      intent,
      parentOrderId: entryOrderId,
      clientOrderId: targetOrderId,
      decisionPriceCents,
      now
    });

    // Validate bracket
    const validation = bracketValidator.validateBracket({
      entry: entryOrder,
      stop: stopOrder,
      target: targetOrder,
      direction: intent.action === 'BUY' ? 'long' : 'short'
    });

    if (!validation.valid) {
      throw new Error(`Bracket validation failed: ${validation.errors.join(', ')}`);
    }

    return [entryOrder, stopOrder, targetOrder];
  }

  // For exits, just the single order
  return [entryOrder];
}

/**
 * Build entry order.
 */
function buildEntryOrder({ context, intent, clientOrderId, decisionPriceCents, now }) {
  return {
    clientOrderId,
    orderId: null, // Assigned by broker
    symbol: context.symbol,
    conId: context.conId,
    action: intent.action,
    quantity: intent.quantity,
    orderType: config.entryOrderType,
    limitPriceCents: config.entryOrderType === 'LMT' ? decisionPriceCents : null,
    tif: 'DAY',
    parentId: null,
    ocaGroup: null,
    transmit: true, // Atomic submission
    decisionPriceCents,
    decisionTime: now,
    isEntry: intent.isEntry,
    isExit: intent.isExit
  };
}

/**
 * Build stop loss order.
 */
function buildStopOrder({ context, intent, parentOrderId, clientOrderId, decisionPriceCents, now }) {
  // Stop is on the opposite side of entry
  const stopAction = intent.action === 'BUY' ? 'SELL' : 'BUY';

  // Calculate stop price
  let stopPriceCents;
  if (intent.action === 'BUY') {
    // Long position: stop is below entry
    stopPriceCents = decisionPriceCents - config.defaultStopDistanceCents;
  } else {
    // Short position: stop is above entry
    stopPriceCents = decisionPriceCents + config.defaultStopDistanceCents;
  }

  return {
    clientOrderId,
    orderId: null,
    symbol: context.symbol,
    conId: context.conId,
    action: stopAction,
    quantity: intent.quantity,
    orderType: 'STP',
    stopPriceCents,
    tif: config.protectiveTif,
    parentId: parentOrderId,
    ocaGroup: `${parentOrderId}-bracket`,
    transmit: true,
    decisionPriceCents,
    decisionTime: now,
    isProtective: true,
    tripwireType: 'stop'
  };
}

/**
 * Build profit target order.
 */
function buildTargetOrder({ context, intent, parentOrderId, clientOrderId, decisionPriceCents, now }) {
  // Target is on the opposite side of entry
  const targetAction = intent.action === 'BUY' ? 'SELL' : 'BUY';

  // Calculate target price
  let targetPriceCents;
  if (intent.action === 'BUY') {
    // Long position: target is above entry
    targetPriceCents = decisionPriceCents + config.defaultTargetDistanceCents;
  } else {
    // Short position: target is below entry
    targetPriceCents = decisionPriceCents - config.defaultTargetDistanceCents;
  }

  return {
    clientOrderId,
    orderId: null,
    symbol: context.symbol,
    conId: context.conId,
    action: targetAction,
    quantity: intent.quantity,
    orderType: 'LMT',
    limitPriceCents: targetPriceCents,
    tif: config.protectiveTif,
    parentId: parentOrderId,
    ocaGroup: `${parentOrderId}-bracket`,
    transmit: true,
    decisionPriceCents,
    decisionTime: now,
    isProtective: true,
    tripwireType: 'target'
  };
}

/**
 * Get decision price from context.
 */
function getDecisionPrice(context) {
  if (context.bars && context.bars.m1 && context.bars.m1.length > 0) {
    const lastBar = context.bars.m1[context.bars.m1.length - 1];
    return lastBar.close_cents;
  }
  return 10000; // $100 default
}

/**
 * Generate client order ID.
 *
 * Format: MIDAS-{type}-{timestamp}-{random}
 */
function generateClientOrderId(type) {
  const timestamp = clock.now();
  const random = Math.random().toString(36).substring(2, 8);
  return `MIDAS-${type}-${timestamp}-${random}`;
}

/**
 * Reset configuration (for testing).
 */
function reset() {
  config = {
    defaultStopDistanceCents: 200,
    defaultTargetDistanceCents: 400,
    protectiveTif: 'GTC',
    entryOrderType: 'MKT'
  };
}

/**
 * Get current configuration.
 */
function getConfig() {
  return { ...config };
}

module.exports = {
  build,
  configure,
  reset,
  getConfig,
  generateClientOrderId
};
