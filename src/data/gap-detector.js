'use strict';

/**
 * Gap Detector - Phase 7.5
 *
 * Detects gaps in bar data and coordinates repairs.
 * A gap is missing bars between two existing bars.
 *
 * Used during:
 * - Backfill to identify what needs fetching
 * - Runtime to detect data issues
 */

const db = require('../core/db');
const clock = require('../core/clock');
const barStore = require('./bar-store');

// Gap detection configuration
const DEFAULT_CONFIG = Object.freeze({
  // Maximum gap size before alerting (in bars)
  maxGapBars: 30,

  // Alert callback
  sendAlert: null
});

let config = { ...DEFAULT_CONFIG };

/**
 * Initialize the gap detector.
 *
 * @param {Object} options - Options
 */
function init(options = {}) {
  if (options.maxGapBars) config.maxGapBars = options.maxGapBars;
  if (options.sendAlert) config.sendAlert = options.sendAlert;
}

/**
 * Reset gap detector (for testing).
 */
function reset() {
  config = { ...DEFAULT_CONFIG };
}

/**
 * Detect gaps in bar data for a symbol/timeframe.
 *
 * @param {Object} params - Parameters
 * @param {string} params.symbol - Symbol
 * @param {string} params.timeframe - Timeframe
 * @param {number} params.startTime - Start of range to check
 * @param {number} params.endTime - End of range to check
 * @returns {Object} Gap detection result
 */
function detectGaps({ symbol, timeframe, startTime, endTime }) {
  const tfMs = barStore.getTimeframeMs(timeframe);

  // Get all bars in the range from database
  const bars = db.query(`
    SELECT open_time FROM bars
    WHERE symbol = ? AND timeframe = ? AND open_time >= ? AND open_time <= ?
    ORDER BY open_time ASC
  `, [symbol, timeframe, startTime, endTime]);

  const existingTimes = new Set(bars.map(b => b.open_time));

  // Calculate expected bars
  const gaps = [];
  let currentTime = alignToTimeframe(startTime, tfMs);
  let lastBarTime = null;

  while (currentTime <= endTime) {
    if (existingTimes.has(currentTime)) {
      // Bar exists, check if there was a gap before it
      if (lastBarTime !== null) {
        const expectedNextTime = lastBarTime + tfMs;
        if (expectedNextTime < currentTime) {
          // There's a gap
          const gapBars = (currentTime - expectedNextTime) / tfMs;
          gaps.push({
            startTime: expectedNextTime,
            endTime: currentTime - tfMs,
            missingBars: gapBars,
            afterBar: lastBarTime,
            beforeBar: currentTime
          });
        }
      }
      lastBarTime = currentTime;
    }
    currentTime += tfMs;
  }

  // Check for gap at the end
  if (lastBarTime !== null && lastBarTime + tfMs < endTime) {
    const gapBars = Math.floor((endTime - lastBarTime - tfMs) / tfMs);
    if (gapBars > 0) {
      gaps.push({
        startTime: lastBarTime + tfMs,
        endTime: alignToTimeframe(endTime, tfMs),
        missingBars: gapBars,
        afterBar: lastBarTime,
        beforeBar: null, // Gap at end
        isTrailingGap: true
      });
    }
  }

  return {
    symbol,
    timeframe,
    startTime,
    endTime,
    gaps,
    totalGaps: gaps.length,
    totalMissingBars: gaps.reduce((sum, g) => sum + g.missingBars, 0),
    existingBars: existingTimes.size
  };
}

/**
 * Align timestamp to timeframe boundary.
 */
function alignToTimeframe(timestamp, tfMs) {
  return Math.floor(timestamp / tfMs) * tfMs;
}

/**
 * Detect gaps that need repair (above threshold).
 *
 * @param {Object} params - Same as detectGaps
 * @returns {Object} Gaps that need repair
 */
function detectRepairableGaps(params) {
  const result = detectGaps(params);

  const repairableGaps = result.gaps.filter(gap =>
    gap.missingBars <= config.maxGapBars && !gap.isTrailingGap
  );

  const largeGaps = result.gaps.filter(gap =>
    gap.missingBars > config.maxGapBars
  );

  // Alert on large gaps
  if (largeGaps.length > 0 && config.sendAlert) {
    config.sendAlert({
      severity: 'warning',
      alertKey: `gap:large:${params.symbol}:${params.timeframe}`,
      message: formatLargeGapAlert(params.symbol, params.timeframe, largeGaps)
    });
  }

  return {
    ...result,
    repairableGaps,
    largeGaps,
    canAutoRepair: repairableGaps.length > 0 && largeGaps.length === 0
  };
}

/**
 * Format large gap alert.
 */
function formatLargeGapAlert(symbol, timeframe, largeGaps) {
  const gapList = largeGaps.map(g =>
    `  ${clock.toDate(g.startTime).toISOString()} - ${g.missingBars} bars`
  ).join('\n');

  return [
    `LARGE GAP DETECTED: ${symbol} ${timeframe}`,
    '',
    'Gaps too large for auto-repair:',
    gapList,
    '',
    'WHAT HAPPENED:',
    'Significant data gaps detected that exceed auto-repair threshold.',
    '',
    'WHAT TO DO:',
    '1. Check if gaps are within trading hours',
    '2. If during trading hours, consider manual backfill',
    '3. Clear any affected strategy evaluations',
    '',
    'RUNBOOK: #large-gap'
  ].join('\n');
}

/**
 * Plan gap repair backfill requests.
 *
 * @param {Object} params - Parameters
 * @param {string} params.symbol - Symbol
 * @param {number} params.conId - Contract ID
 * @param {string} params.timeframe - Timeframe
 * @param {Array<Object>} params.gaps - Gaps to repair
 * @returns {Array<Object>} Backfill requests
 */
function planGapRepair({ symbol, conId, timeframe, gaps }) {
  // Group consecutive gaps to minimize requests
  const requests = [];

  for (const gap of gaps) {
    // Calculate duration needed for backfill
    const durationMs = gap.endTime - gap.startTime + barStore.getTimeframeMs(timeframe);
    const durationMins = Math.ceil(durationMs / (60 * 1000));

    requests.push({
      symbol,
      conId,
      endTime: gap.endTime + barStore.getTimeframeMs(timeframe),
      duration: `${Math.max(durationMins, 5)} mins`,
      expectedBars: gap.missingBars
    });
  }

  return requests;
}

/**
 * Verify gap was repaired.
 *
 * @param {Object} params - Parameters
 * @param {string} params.symbol - Symbol
 * @param {string} params.timeframe - Timeframe
 * @param {Object} params.originalGap - Original gap
 * @returns {Object} Verification result
 */
function verifyGapRepaired({ symbol, timeframe, originalGap }) {
  const result = detectGaps({
    symbol,
    timeframe,
    startTime: originalGap.startTime - barStore.getTimeframeMs(timeframe),
    endTime: originalGap.endTime + barStore.getTimeframeMs(timeframe)
  });

  // Check if the specific gap is gone
  const stillMissing = result.gaps.some(g =>
    g.startTime === originalGap.startTime || g.endTime === originalGap.endTime
  );

  return {
    repaired: !stillMissing,
    remainingGaps: result.gaps.length,
    barsNowPresent: result.existingBars
  };
}

/**
 * Log gap detection event.
 */
function logGapEvent(eventData) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, ['gap_detection', 'gap-detector', JSON.stringify(eventData), now]);
}

/**
 * Get gap statistics for a symbol.
 *
 * @param {Object} params - Parameters
 * @param {string} params.symbol - Symbol
 * @param {number} params.lookbackMs - Lookback period
 * @returns {Object} Gap statistics
 */
function getGapStats({ symbol, lookbackMs }) {
  const now = clock.now();
  const startTime = now - lookbackMs;

  const stats = {};

  for (const timeframe of Object.keys(barStore.TIMEFRAMES)) {
    const result = detectGaps({
      symbol,
      timeframe,
      startTime,
      endTime: now
    });

    stats[timeframe] = {
      totalGaps: result.totalGaps,
      totalMissingBars: result.totalMissingBars,
      existingBars: result.existingBars
    };
  }

  return stats;
}

module.exports = {
  // Lifecycle
  init,
  reset,

  // Detection
  detectGaps,
  detectRepairableGaps,

  // Repair planning
  planGapRepair,
  verifyGapRepaired,

  // Statistics
  getGapStats,

  // Logging
  logGapEvent
};
