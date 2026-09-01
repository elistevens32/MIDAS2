'use strict';

/**
 * Adjustment Detector - Phase 7.6
 *
 * Compares refetched bars against stored bars.
 * Raises alert on divergence beyond threshold (e.g., stock split).
 *
 * KEY BEHAVIORS:
 * - Correction to bar NOT YET evaluated on → accept and log
 * - Correction to bar ALREADY evaluated on → raise alert
 * - Alert names the symbol, timestamp, both values, and remedy
 *
 * The threshold is a documented config value guarding against splits.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const barStore = require('./bar-store');

// Default configuration
const DEFAULT_CONFIG = Object.freeze({
  // Price divergence threshold ratio (2.0 = 100% difference, catches 2:1 split)
  divergenceThreshold: 0.05, // 5% difference

  // Volume divergence threshold (for detecting split effects)
  volumeDivergenceThreshold: 0.10, // 10% difference

  // Alert callback
  sendAlert: null
});

let config = { ...DEFAULT_CONFIG };

/**
 * Initialize adjustment detector.
 *
 * @param {Object} options - Options
 * @param {number} [options.divergenceThreshold] - Price divergence threshold
 * @param {number} [options.volumeDivergenceThreshold] - Volume divergence threshold
 * @param {Function} [options.sendAlert] - Alert callback
 */
function init(options = {}) {
  if (options.divergenceThreshold !== undefined) {
    config.divergenceThreshold = options.divergenceThreshold;
  }
  if (options.volumeDivergenceThreshold !== undefined) {
    config.volumeDivergenceThreshold = options.volumeDivergenceThreshold;
  }
  if (options.sendAlert) {
    config.sendAlert = options.sendAlert;
  }
}

/**
 * Reset adjustment detector (for testing).
 */
function reset() {
  config = { ...DEFAULT_CONFIG };
}

/**
 * Compare a refetched bar against stored bar.
 *
 * @param {Object} params - Parameters
 * @param {Object} params.storedBar - Bar from storage
 * @param {Object} params.refetchedBar - Newly fetched bar
 * @returns {Object} Comparison result
 */
function compareBar({ storedBar, refetchedBar }) {
  const divergences = [];

  // Compare OHLC prices
  const priceFields = ['open', 'high', 'low', 'close'];
  for (const field of priceFields) {
    const stored = storedBar[field];
    const refetched = refetchedBar[field];

    if (stored > 0) {
      const ratio = Math.abs(refetched - stored) / stored;
      if (ratio > config.divergenceThreshold) {
        divergences.push({
          field,
          storedValue: stored,
          refetchedValue: refetched,
          ratio,
          threshold: config.divergenceThreshold
        });
      }
    }
  }

  // Compare volume
  if (storedBar.volume > 0) {
    const volumeRatio = Math.abs(refetchedBar.volume - storedBar.volume) / storedBar.volume;
    if (volumeRatio > config.volumeDivergenceThreshold) {
      divergences.push({
        field: 'volume',
        storedValue: storedBar.volume,
        refetchedValue: refetchedBar.volume,
        ratio: volumeRatio,
        threshold: config.volumeDivergenceThreshold
      });
    }
  }

  const matches = divergences.length === 0;

  return {
    matches,
    divergences,
    symbol: storedBar.symbol,
    timeframe: storedBar.timeframe,
    openTime: storedBar.openTime,
    wasConsumed: barStore.isConsumed(storedBar.symbol, storedBar.timeframe, storedBar.openTime)
  };
}

/**
 * Handle a bar correction (refetched bar differs from stored).
 *
 * @param {Object} params - Parameters
 * @param {Object} params.storedBar - Original bar
 * @param {Object} params.refetchedBar - Corrected bar
 * @param {Object} params.comparison - Result from compareBar
 * @returns {Object} Handling result
 */
function handleCorrection({ storedBar, refetchedBar, comparison }) {
  const now = clock.now();

  if (comparison.wasConsumed) {
    // Bar was already evaluated on - ALERT
    logEvent({
      type: 'bar_correction_post_evaluation',
      symbol: storedBar.symbol,
      timeframe: storedBar.timeframe,
      openTime: storedBar.openTime,
      divergences: comparison.divergences
    });

    if (config.sendAlert) {
      config.sendAlert({
        severity: 'error',
        alertKey: `adjustment:post_eval:${storedBar.symbol}:${storedBar.openTime}`,
        message: formatPostEvalAlert(storedBar, refetchedBar, comparison)
      });
    }

    return {
      accepted: false,
      reason: 'already_evaluated',
      alertRaised: true
    };
  }

  // Bar not yet evaluated - accept correction
  barStore.storeBar({
    ...refetchedBar,
    source: 'backfill' // Mark as corrected via backfill
  });

  logEvent({
    type: 'bar_correction_accepted',
    symbol: storedBar.symbol,
    timeframe: storedBar.timeframe,
    openTime: storedBar.openTime,
    divergences: comparison.divergences
  });

  return {
    accepted: true,
    reason: 'not_yet_evaluated'
  };
}

/**
 * Format alert for post-evaluation correction.
 */
function formatPostEvalAlert(storedBar, refetchedBar, comparison) {
  const divergenceList = comparison.divergences.map(d =>
    `  ${d.field}: ${d.storedValue} → ${d.refetchedValue} (${Math.round(d.ratio * 100)}% diff)`
  ).join('\n');

  return [
    `BAR CORRECTION AFTER EVALUATION: ${storedBar.symbol}`,
    '',
    `Timeframe: ${storedBar.timeframe}`,
    `Bar Time: ${clock.toDate(storedBar.openTime).toISOString()}`,
    '',
    'DIVERGENCES:',
    divergenceList,
    '',
    'WHAT HAPPENED:',
    'A bar that was already used in strategy evaluation has been corrected.',
    'Decisions made with the old data may have been different.',
    '',
    'WHAT TO DO:',
    '1. Check if a stock split or dividend occurred',
    '2. Review decisions made using the original bar',
    '3. Consider manual position adjustment if needed',
    '4. Run: /rebackfill --symbol ' + storedBar.symbol,
    '',
    'RUNBOOK: #bar-correction'
  ].join('\n');
}

/**
 * Detect potential split based on bar divergence.
 *
 * A split typically shows:
 * - Price divided by N (2:1 split = prices halved)
 * - Volume multiplied by N (2:1 split = volume doubled)
 *
 * @param {Object} comparison - Comparison result
 * @returns {Object} Split detection result
 */
function detectSplit(comparison) {
  const priceDivergences = comparison.divergences.filter(d =>
    ['open', 'high', 'low', 'close'].includes(d.field)
  );
  const volumeDivergence = comparison.divergences.find(d => d.field === 'volume');

  if (priceDivergences.length === 0) {
    return { isSplit: false };
  }

  // Calculate average price ratio
  const avgPriceRatio = priceDivergences.reduce((sum, d) => sum + d.ratio, 0) / priceDivergences.length;

  // Check for common split ratios (with tolerance)
  const commonRatios = [0.5, 0.333, 0.25, 0.2, 2, 3, 4, 5]; // 2:1, 3:1, 4:1, 5:1, reverse splits
  const tolerance = 0.05;

  let matchedRatio = null;
  for (const ratio of commonRatios) {
    const priceFactor = priceDivergences[0].refetchedValue / priceDivergences[0].storedValue;
    if (Math.abs(priceFactor - ratio) < tolerance || Math.abs(priceFactor - (1/ratio)) < tolerance) {
      matchedRatio = priceFactor < 1 ? `${Math.round(1/priceFactor)}:1` : `1:${Math.round(priceFactor)}`;
      break;
    }
  }

  return {
    isSplit: matchedRatio !== null,
    suspectedRatio: matchedRatio,
    priceDivergence: avgPriceRatio,
    volumeChanged: volumeDivergence !== undefined
  };
}

/**
 * Check a batch of refetched bars against storage.
 *
 * @param {Object} params - Parameters
 * @param {string} params.symbol - Symbol
 * @param {string} params.timeframe - Timeframe
 * @param {Array<Object>} params.refetchedBars - Refetched bars
 * @returns {Object} Batch check result
 */
function checkBatch({ symbol, timeframe, refetchedBars }) {
  const results = {
    checked: 0,
    matched: 0,
    diverged: 0,
    corrected: 0,
    alertsRaised: 0,
    possibleSplit: false,
    divergences: []
  };

  for (const refetchedBar of refetchedBars) {
    // Get stored bar for same time
    const asOf = refetchedBar.openTime + barStore.getTimeframeMs(timeframe) + 1;
    const storedBars = barStore.getClosedBarsAsOf({
      symbol,
      timeframe,
      asOf,
      count: 1
    });

    const storedBar = storedBars.find(b => b.openTime === refetchedBar.openTime);

    if (!storedBar) {
      // New bar, not a correction
      continue;
    }

    results.checked++;

    const comparison = compareBar({ storedBar, refetchedBar });

    if (comparison.matches) {
      results.matched++;
    } else {
      results.diverged++;
      results.divergences.push(comparison);

      // Check for split
      const splitCheck = detectSplit(comparison);
      if (splitCheck.isSplit) {
        results.possibleSplit = true;
        results.suspectedRatio = splitCheck.suspectedRatio;
      }

      // Handle the correction
      const handling = handleCorrection({
        storedBar,
        refetchedBar,
        comparison
      });

      if (handling.accepted) {
        results.corrected++;
      }
      if (handling.alertRaised) {
        results.alertsRaised++;
      }
    }
  }

  // Raise split alert if detected
  if (results.possibleSplit && config.sendAlert) {
    config.sendAlert({
      severity: 'critical',
      alertKey: `adjustment:split:${symbol}`,
      message: formatSplitAlert(symbol, results)
    });
  }

  return results;
}

/**
 * Format split alert.
 */
function formatSplitAlert(symbol, results) {
  return [
    `POSSIBLE STOCK SPLIT: ${symbol}`,
    '',
    `Suspected Ratio: ${results.suspectedRatio || 'Unknown'}`,
    `Divergent Bars: ${results.diverged}`,
    '',
    'WHAT HAPPENED:',
    'Bar prices have changed by a factor suggesting a stock split.',
    'Historical data needs adjustment.',
    '',
    'WHAT TO DO:',
    '1. Verify split via corporate actions calendar',
    '2. Run full rebackfill for the symbol',
    '3. Review and close any affected positions',
    '4. Clear trading mode cause after verification',
    '',
    'RUNBOOK: #stock-split'
  ].join('\n');
}

/**
 * Log event.
 */
function logEvent(eventData) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, ['adjustment', 'adjustment-detector', JSON.stringify(eventData), now]);
}

/**
 * Get current configuration.
 *
 * @returns {Object} Config
 */
function getConfig() {
  return {
    divergenceThreshold: config.divergenceThreshold,
    volumeDivergenceThreshold: config.volumeDivergenceThreshold
  };
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // Detection
  compareBar,
  detectSplit,
  checkBatch,

  // Handling
  handleCorrection,

  // Configuration
  getConfig,

  // Constants (for documentation/testing)
  DEFAULT_CONFIG
};
