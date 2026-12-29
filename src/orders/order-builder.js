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
const bracketPricer = require('../trading/bracket-pricer');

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
      bracket: signal && signal.bracket,
      now
    });

    const targetOrder = buildTargetOrder({
      context,
      intent,
      parentOrderId: entryOrderId,
      clientOrderId: targetOrderId,
      decisionPriceCents,
      bracket: signal && signal.bracket,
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

    return applyTimeInForce([entryOrder, stopOrder, targetOrder]);
  }

  // For exits, just the single order
  return applyTimeInForce([entryOrder]);
}

/**
 * Time in force from orders/tif (Hookup H2.10): protective orders are GTC,
 * entries and exits DAY. Switch hookup.h2_tif off = the builder's own values.
 */
function applyTimeInForce(orders) {
  const hookup = require('../core/hookup');
  if (!(hookup.isEnabled('h2') && hookup.isEnabled('h2_tif'))) return orders;
  const tif = require('./tif');
  for (const o of orders) {
    o.tif = tif.determineTimeInForce(o);
    const v = tif.validateTimeInForce(o);
    if (!v.valid) throw new Error(`Time in force for ${o.clientOrderId}: ${v.reason} (${v.actual}, expected ${v.expected})`);
  }
  return orders;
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
    transmit: !intent.isEntry, // bracket: parent waits for the last child (set again at the gateway)
    decisionPriceCents,
    decisionTime: now,
    isEntry: intent.isEntry,
    isExit: intent.isExit
  };
}

/**
 * Build stop loss order.
 */
function buildStopOrder({ context, intent, parentOrderId, clientOrderId, decisionPriceCents, bracket, now }) {
  // Stop is on the opposite side of entry
  const stopAction = intent.action === 'BUY' ? 'SELL' : 'BUY';

  // Calculate stop price
  const { stopPriceCents } = getBracketPrices(context, intent, decisionPriceCents, bracket);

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
    transmit: false, // bracket child: not the last
    decisionPriceCents,
    decisionTime: now,
    isProtective: true,
    tripwireType: 'stop'
  };
}

/**
 * Build profit target order.
 */
function buildTargetOrder({ context, intent, parentOrderId, clientOrderId, decisionPriceCents, bracket, now }) {
  // Target is on the opposite side of entry
  const targetAction = intent.action === 'BUY' ? 'SELL' : 'BUY';

  // Calculate target price
  const { targetPriceCents } = getBracketPrices(context, intent, decisionPriceCents, bracket);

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
    transmit: true, // last bracket child: transmits the whole bracket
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
  // Latest price we actually observed: the bar that triggered this
  // evaluation (5-second real-time bar), else the last closed 1-minute bar.
  if (Number.isInteger(context.lastPriceCents) && context.lastPriceCents > 0) {
    return context.lastPriceCents;
  }
  if (context.bars && context.bars.m1 && context.bars.m1.length > 0) {
    const lastBar = require('../pipeline/bar-utils').latestM1(context);
    if (lastBar && lastBar.closeCents) {
      return lastBar.closeCents;
    }
  }
  // Fail closed. There used to be a $100 fallback here, which would have
  // priced stops and targets off a made-up number.
  throw new Error(`No price available for ${context.symbol} - refusing to build orders`);
}

/**
 * Stop and target prices in cents for a bracket.
 *
 * Prices the strategy set (signal.bracket) come first; the validator refuses
 * them if the market has already passed one. Then instance params stopOffsetPercent / targetOffsetPercent (e.g. 0.02 / 0.04,
 * as the Control instance has); otherwise the fixed cent
 * distances from builder config are used.
 */
function getBracketPrices(context, intent, decisionPriceCents, bracket) {
  if (bracket) {
    const { stopPriceCents, targetPriceCents } = bracket;
    if (!(Number.isInteger(stopPriceCents) && stopPriceCents > 0 && Number.isInteger(targetPriceCents) && targetPriceCents > 0)) {
      throw new Error(`Strategy bracket prices must be positive whole cents: ${JSON.stringify(bracket)}`);
    }
    return { stopPriceCents, targetPriceCents };
  }
  const params = context.params || {};
  const isLong = intent.action === 'BUY';
  if (params.stopOffsetPercent > 0 && params.targetOffsetPercent > 0) {
    const r = bracketPricer.roundToTick;
    const entry = decisionPriceCents / 100;
    const stop = isLong ? entry * (1 - params.stopOffsetPercent) : entry * (1 + params.stopOffsetPercent);
    const target = isLong ? entry * (1 + params.targetOffsetPercent) : entry * (1 - params.targetOffsetPercent);
    return {
      stopPriceCents: Math.round(r(stop, 0.01) * 100),
      targetPriceCents: Math.round(r(target, 0.01) * 100)
    };
  }
  return isLong
    ? { stopPriceCents: decisionPriceCents - config.defaultStopDistanceCents,
        targetPriceCents: decisionPriceCents + config.defaultTargetDistanceCents }
    : { stopPriceCents: decisionPriceCents + config.defaultStopDistanceCents,
        targetPriceCents: decisionPriceCents - config.defaultTargetDistanceCents };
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
