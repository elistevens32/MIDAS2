'use strict';

/**
 * Bracket Pricer - Phase 0.5.3
 *
 * Computes stop and target prices for bracket orders.
 *
 * CRITICAL:
 * - Stop: 2% below entry (wide, rarely fires)
 * - Target: 4% above entry (unlikely to hit in 30-60s)
 * - Offset percentages are configurable
 * - RECORDS SNAPSHOT AGE at computation time (per-cycle metric)
 *
 * This is where we capture the staleness of the quote used for stop/target.
 * Nobody thinks to measure this, but it becomes critical for diagnosing
 * problems where stops are computed from stale data.
 */

const clock = require('../core/clock');

// Default stop/target offsets
const DEFAULT_STOP_OFFSET_PERCENT = 0.02;  // 2%
const DEFAULT_TARGET_OFFSET_PERCENT = 0.04; // 4%

/**
 * Compute bracket prices (stop and target) from a price reference.
 *
 * @param {Object} options - Computation options
 * @param {number} options.entryPrice - Entry price in dollars
 * @param {string} options.direction - 'long' or 'short'
 * @param {Object} options.snapshot - Price snapshot from SnapshotQuoteManager
 * @param {number} [options.stopOffsetPercent] - Stop offset (default 2%)
 * @param {number} [options.targetOffsetPercent] - Target offset (default 4%)
 * @param {number} [options.tickSize] - Minimum tick size (default 0.01)
 * @returns {Object} Bracket prices with snapshot age
 */
function computeBracketPrices({
  entryPrice,
  direction,
  snapshot,
  stopOffsetPercent = DEFAULT_STOP_OFFSET_PERCENT,
  targetOffsetPercent = DEFAULT_TARGET_OFFSET_PERCENT,
  tickSize = 0.01
}) {
  const now = clock.now();

  // Validate inputs
  if (!entryPrice || entryPrice <= 0) {
    return {
      valid: false,
      error: `Invalid entry price: ${entryPrice}`
    };
  }

  if (direction !== 'long' && direction !== 'short') {
    return {
      valid: false,
      error: `Invalid direction: ${direction}`
    };
  }

  if (!snapshot) {
    return {
      valid: false,
      error: 'No price snapshot provided'
    };
  }

  // INDEPENDENT CHECK: Refuse incomplete snapshots
  // This is a second layer — do not rely on the caller checking.
  // bid AND ask are MANDATORY for bracket pricing (last is optional).
  // Decision recorded in MODULE_HOOKUP.md Phase 0.5.2
  if (!snapshot.hasPricingData) {
    const missing = snapshot.missingFields
      ? snapshot.missingFields.join(', ')
      : 'bid and/or ask';
    return {
      valid: false,
      error: `Incomplete snapshot: missing ${missing}`
    };
  }

  // Compute the snapshot age at this moment
  // This is the age of the price data used to compute the bracket
  const snapshotAgeMs = snapshot.snapshotAgeMs;

  // Compute stop and target based on direction
  let stopPrice, targetPrice;

  if (direction === 'long') {
    // Long: stop below entry, target above entry
    stopPrice = entryPrice * (1 - stopOffsetPercent);
    targetPrice = entryPrice * (1 + targetOffsetPercent);
  } else {
    // Short: stop above entry, target below entry
    stopPrice = entryPrice * (1 + stopOffsetPercent);
    targetPrice = entryPrice * (1 - targetOffsetPercent);
  }

  // Round to tick size
  stopPrice = roundToTick(stopPrice, tickSize);
  targetPrice = roundToTick(targetPrice, tickSize);

  return {
    valid: true,
    entryPrice,
    direction,
    stopPrice,
    targetPrice,
    stopOffsetPercent,
    targetOffsetPercent,
    tickSize,
    snapshot: {
      bid: snapshot.bid,
      ask: snapshot.ask,
      last: snapshot.last,
      snapshotAgeMs,
      capturedAt: snapshot.capturedAt
    },
    computedAt: now
  };
}

/**
 * Round a price to the nearest tick size.
 *
 * @param {number} price - Price to round
 * @param {number} tickSize - Tick size
 * @returns {number} Rounded price
 */
function roundToTick(price, tickSize) {
  return Math.round(price / tickSize) * tickSize;
}

/**
 * Compute entry price from snapshot.
 *
 * Uses different logic based on direction:
 * - Long: Use ask (where we'd buy)
 * - Short: Use bid (where we'd sell)
 *
 * INVARIANT: bid AND ask are MANDATORY (checked via hasPricingData).
 * If this function is called with a missing bid/ask, the caller has bypassed
 * validation and this is a bug. We throw rather than silently degrade.
 *
 * last is OPTIONAL — thin markets and after-hours quote without recent trades.
 * Decision recorded in MODULE_HOOKUP.md Phase 0.5.2
 *
 * @param {Object} snapshot - Price snapshot (must have hasPricingData === true)
 * @param {string} direction - 'long' or 'short'
 * @returns {Object} Entry price with source
 */
function computeEntryPrice(snapshot, direction) {
  if (!snapshot) {
    return { valid: false, error: 'No snapshot provided' };
  }

  // INVARIANT CHECK: hasPricingData should have been verified by caller
  // If we reach here without bid/ask, someone bypassed validation
  if (!snapshot.hasPricingData) {
    const missing = snapshot.missingFields
      ? snapshot.missingFields.join(', ')
      : 'bid and/or ask';
    throw new Error(
      `Invariant violated in computeEntryPrice: snapshot missing ${missing}. ` +
      'Caller must verify hasPricingData before calling.'
    );
  }

  let price, source;

  if (direction === 'long') {
    // For long, we buy at the ask (MANDATORY)
    price = snapshot.ask;
    source = 'ask';
  } else if (direction === 'short') {
    // For short, we sell at the bid (MANDATORY)
    price = snapshot.bid;
    source = 'bid';
  } else {
    return { valid: false, error: `Invalid direction: ${direction}` };
  }

  // Final sanity check — should never fail if hasPricingData was true
  if (price === null || price <= 0) {
    throw new Error(
      `Invariant violated: hasPricingData was true but ${source} is ${price}`
    );
  }

  return {
    valid: true,
    price,
    source,
    snapshotAgeMs: snapshot.snapshotAgeMs
  };
}

/**
 * Bracket Pricer class for tracking computation history.
 */
class BracketPricer {
  constructor(options = {}) {
    this.stopOffsetPercent = options.stopOffsetPercent || DEFAULT_STOP_OFFSET_PERCENT;
    this.targetOffsetPercent = options.targetOffsetPercent || DEFAULT_TARGET_OFFSET_PERCENT;
    this.tickSize = options.tickSize || 0.01;

    // History of computations (for metrics)
    this.computations = [];
    this.maxHistorySize = options.maxHistorySize || 1000;
  }

  /**
   * Compute bracket prices and record in history.
   *
   * @param {Object} options - Computation options
   * @returns {Object} Bracket prices
   */
  compute(options) {
    const result = computeBracketPrices({
      ...options,
      stopOffsetPercent: options.stopOffsetPercent || this.stopOffsetPercent,
      targetOffsetPercent: options.targetOffsetPercent || this.targetOffsetPercent,
      tickSize: options.tickSize || this.tickSize
    });

    // Record in history
    this.computations.push({
      ...result,
      symbol: options.symbol,
      cycleNumber: options.cycleNumber
    });

    // Trim history
    while (this.computations.length > this.maxHistorySize) {
      this.computations.shift();
    }

    return result;
  }

  /**
   * Get snapshot age statistics from recent computations.
   *
   * @returns {Object} Statistics
   */
  getSnapshotAgeStats() {
    const validComputations = this.computations.filter(c => c.valid && c.snapshot?.snapshotAgeMs != null);

    if (validComputations.length === 0) {
      return {
        count: 0,
        minAgeMs: null,
        maxAgeMs: null,
        avgAgeMs: null,
        medianAgeMs: null
      };
    }

    const ages = validComputations.map(c => c.snapshot.snapshotAgeMs).sort((a, b) => a - b);
    const sum = ages.reduce((a, b) => a + b, 0);

    return {
      count: ages.length,
      minAgeMs: ages[0],
      maxAgeMs: ages[ages.length - 1],
      avgAgeMs: sum / ages.length,
      medianAgeMs: ages[Math.floor(ages.length / 2)]
    };
  }

  /**
   * Get recent computations.
   *
   * @param {number} n - Number of recent computations
   * @returns {Array} Recent computations
   */
  getRecentComputations(n = 10) {
    return this.computations.slice(-n);
  }

  /**
   * Clear computation history.
   */
  clearHistory() {
    this.computations = [];
  }

  /**
   * Get status for health endpoint.
   *
   * @returns {Object} Status
   */
  getStatus() {
    return {
      stopOffsetPercent: this.stopOffsetPercent,
      targetOffsetPercent: this.targetOffsetPercent,
      tickSize: this.tickSize,
      historySize: this.computations.length,
      snapshotAgeStats: this.getSnapshotAgeStats()
    };
  }
}

module.exports = {
  BracketPricer,
  computeBracketPrices,
  computeEntryPrice,
  roundToTick,
  DEFAULT_STOP_OFFSET_PERCENT,
  DEFAULT_TARGET_OFFSET_PERCENT
};
