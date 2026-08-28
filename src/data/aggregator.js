'use strict';

/**
 * Bar Aggregator - Phase 7.3
 *
 * Aggregates 1m bars into higher timeframes (5m, 15m, 30m, 1h).
 *
 * CRITICAL RULES:
 * - Volume is SUMMED, never averaged
 * - OHLC rules: first open, max high, min low, last close
 * - Anchoring: bars align to clock boundaries (5m aligns to :00, :05, :10...)
 * - Locally aggregated bars must match IBKR's own bars
 *
 * Anchoring Rule (documented):
 * - 5m bars anchor at minutes divisible by 5 (09:30, 09:35, ...)
 * - 15m bars anchor at minutes divisible by 15 (09:30, 09:45, ...)
 * - 30m bars anchor at minutes divisible by 30 (09:30, 10:00, ...)
 * - 1h bars anchor at the hour (09:00, 10:00, ...)
 *
 * Non-tiling-hour decision: Short final bar.
 * If market closes at 16:00 and the last 1h bar started at 15:00,
 * that bar contains 15:00-16:00 (60 minutes), which is a complete bar.
 * No special handling needed for regular trading hours.
 */

const barStore = require('./bar-store');
const clock = require('../core/clock');

// Aggregation targets
const AGGREGATION_TARGETS = Object.freeze({
  '5m': { sourceTimeframe: '1m', barsNeeded: 5 },
  '15m': { sourceTimeframe: '1m', barsNeeded: 15 },
  '30m': { sourceTimeframe: '1m', barsNeeded: 30 },
  '1h': { sourceTimeframe: '1m', barsNeeded: 60 }
});

/**
 * Aggregate 1m bars into a higher timeframe bar.
 *
 * @param {Object} params - Aggregation parameters
 * @param {string} params.symbol - Symbol
 * @param {number} params.conId - Contract ID
 * @param {string} params.targetTimeframe - Target timeframe (5m, 15m, 30m, 1h)
 * @param {number} params.targetOpenTime - Target bar's open time
 * @returns {Object|null} Aggregated bar or null if insufficient data
 */
function aggregate({ symbol, conId, targetTimeframe, targetOpenTime }) {
  const target = AGGREGATION_TARGETS[targetTimeframe];
  if (!target) {
    throw new Error(`Unsupported target timeframe: ${targetTimeframe}`);
  }

  // Get 1m bars needed for this aggregation
  const oneMinuteMs = 60 * 1000;
  const sourceBars = [];

  // Collect all 1m bars that fall within this target bar's period
  for (let i = 0; i < target.barsNeeded; i++) {
    const sourceOpenTime = targetOpenTime + (i * oneMinuteMs);

    // Use asOf that's after the source bar closes
    const asOf = sourceOpenTime + oneMinuteMs + 1;
    const bars = barStore.getClosedBarsAsOf({
      symbol,
      timeframe: '1m',
      asOf,
      count: 1
    });

    const bar = bars.find(b => b.openTime === sourceOpenTime);
    if (bar) {
      sourceBars.push(bar);
    }
  }

  // Require all bars for complete aggregation
  if (sourceBars.length !== target.barsNeeded) {
    return null;
  }

  // Sort by open time to ensure correct order
  sourceBars.sort((a, b) => a.openTime - b.openTime);

  // Aggregate: OHLC rules with SUMMED volume
  const aggregatedBar = {
    symbol,
    conId,
    timeframe: targetTimeframe,
    openTime: targetOpenTime,
    open: sourceBars[0].open,              // First open
    high: Math.max(...sourceBars.map(b => b.high)),  // Max high
    low: Math.min(...sourceBars.map(b => b.low)),    // Min low
    close: sourceBars[sourceBars.length - 1].close,  // Last close
    volume: sourceBars.reduce((sum, b) => sum + b.volume, 0), // SUMMED volume
    barCount: sourceBars.length,
    source: 'aggregated'
  };

  // VWAP: weighted average by volume
  const totalVwapVolume = sourceBars.reduce((sum, b) => {
    if (b.vwap !== null && b.vwap !== undefined) {
      return sum + (b.vwap * b.volume);
    }
    return sum;
  }, 0);

  if (aggregatedBar.volume > 0) {
    aggregatedBar.vwap = Math.round(totalVwapVolume / aggregatedBar.volume);
  }

  return aggregatedBar;
}

/**
 * Aggregate and store a bar.
 *
 * @param {Object} params - Same as aggregate()
 * @returns {Object} Result with stored bar or null
 */
function aggregateAndStore(params) {
  const aggregatedBar = aggregate(params);

  if (aggregatedBar) {
    barStore.storeBar(aggregatedBar);
    return { stored: true, bar: aggregatedBar };
  }

  return { stored: false, reason: 'insufficient_source_bars' };
}

/**
 * Aggregate all pending bars for a symbol up to a timestamp.
 *
 * Called after new 1m bars arrive to build higher timeframes.
 *
 * @param {Object} params - Parameters
 * @param {string} params.symbol - Symbol
 * @param {number} params.conId - Contract ID
 * @param {number} params.upToTime - Aggregate bars closed by this time
 * @returns {Object} Result with counts per timeframe
 */
function aggregateAllPending({ symbol, conId, upToTime }) {
  const results = {};

  for (const [targetTimeframe, target] of Object.entries(AGGREGATION_TARGETS)) {
    const tfMs = barStore.getTimeframeMs(targetTimeframe);
    results[targetTimeframe] = { created: 0, skipped: 0 };

    // Find bar boundaries that have closed
    const latestBar = barStore.getLatestClosedBar(symbol, targetTimeframe);
    const latestOpenTime = latestBar ? latestBar.openTime : 0;

    // Calculate next bar open time after the latest
    let nextOpenTime = latestOpenTime + tfMs;
    if (nextOpenTime === tfMs) {
      // No bars yet, calculate from upToTime
      nextOpenTime = getAnchoredOpenTime(upToTime - tfMs, targetTimeframe);
    }

    // Create bars up to the current closed bar
    const maxOpenTime = upToTime - tfMs; // Bar must be fully closed

    while (nextOpenTime <= maxOpenTime) {
      // Check if bar already exists
      if (!barStore.hasBar(symbol, targetTimeframe, nextOpenTime)) {
        const result = aggregateAndStore({
          symbol,
          conId,
          targetTimeframe,
          targetOpenTime: nextOpenTime
        });

        if (result.stored) {
          results[targetTimeframe].created++;
        } else {
          results[targetTimeframe].skipped++;
        }
      }

      nextOpenTime += tfMs;
    }
  }

  return results;
}

/**
 * Get anchored bar open time for a timeframe.
 *
 * @param {number} timestamp - Any timestamp within the bar period
 * @param {string} timeframe - Timeframe
 * @returns {number} Anchored open time
 */
function getAnchoredOpenTime(timestamp, timeframe) {
  const tfMs = barStore.getTimeframeMs(timeframe);
  return Math.floor(timestamp / tfMs) * tfMs;
}

/**
 * Check if a timestamp is at a bar boundary.
 *
 * @param {number} timestamp - Timestamp to check
 * @param {string} timeframe - Timeframe
 * @returns {boolean} True if at boundary
 */
function isAtBoundary(timestamp, timeframe) {
  const tfMs = barStore.getTimeframeMs(timeframe);
  return timestamp % tfMs === 0;
}

/**
 * Get the close time for a bar.
 *
 * @param {number} openTime - Bar open time
 * @param {string} timeframe - Timeframe
 * @returns {number} Bar close time
 */
function getBarCloseTime(openTime, timeframe) {
  return openTime + barStore.getTimeframeMs(timeframe);
}

/**
 * Verify aggregated bar matches IBKR bar.
 *
 * @param {Object} localBar - Locally aggregated bar
 * @param {Object} ibkrBar - IBKR's bar for same period
 * @returns {Object} Verification result
 */
function verifyAgainstIbkr(localBar, ibkrBar) {
  const discrepancies = [];

  if (localBar.open !== ibkrBar.open) {
    discrepancies.push({ field: 'open', local: localBar.open, ibkr: ibkrBar.open });
  }
  if (localBar.high !== ibkrBar.high) {
    discrepancies.push({ field: 'high', local: localBar.high, ibkr: ibkrBar.high });
  }
  if (localBar.low !== ibkrBar.low) {
    discrepancies.push({ field: 'low', local: localBar.low, ibkr: ibkrBar.low });
  }
  if (localBar.close !== ibkrBar.close) {
    discrepancies.push({ field: 'close', local: localBar.close, ibkr: ibkrBar.close });
  }
  if (localBar.volume !== ibkrBar.volume) {
    discrepancies.push({ field: 'volume', local: localBar.volume, ibkr: ibkrBar.volume });
  }

  return {
    matches: discrepancies.length === 0,
    discrepancies
  };
}

/**
 * Reset aggregator (for testing).
 * Aggregator is stateless, so this is a no-op.
 */
function reset() {
  // No-op - aggregator has no module-level state
}

module.exports = {
  // Lifecycle
  reset,

  // Aggregation
  aggregate,
  aggregateAndStore,
  aggregateAllPending,

  // Utilities
  getAnchoredOpenTime,
  isAtBoundary,
  getBarCloseTime,

  // Verification
  verifyAgainstIbkr,

  // Constants
  AGGREGATION_TARGETS
};
