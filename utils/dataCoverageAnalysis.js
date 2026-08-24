/**
 * Phase 2.5: Data Coverage Analysis & Smart Checks Utility
 * 
 * Provides utilities for analyzing data coverage and making smart decisions
 * about whether to download data for a symbol/timeframe combination.
 * 
 * Features:
 * - Coverage percentage calculation
 * - Recent data detection
 * - Gap detection
 * - Expected vs actual bar count analysis
 * - Summary report generation
 * 
 * Used by:
 * - scripts/fetch-data-snapshots-futures.js
 * - Phase 4 provider (futuresDataIngestion.js)
 */

require('dotenv').config();
const moment = require('moment-timezone');
const pool = require('../config/dbConfig');
const { logger } = require('./logger');

/**
 * Calculate expected bar count for a date range and timeframe
 * 
 * @param {string} timeframe - Timeframe ('1m', '5m', '15m', '1h', 'daily')
 * @param {moment.Moment} startDate - Start date (moment object in EST)
 * @param {moment.Moment} endDate - End date (moment object in EST)
 * @returns {number} Expected bar count
 */
function calculateExpectedBarCount(timeframe, startDate, endDate) {
  const daysDiff = endDate.diff(startDate, 'days');
  
  // Trading days per week: ~5 days
  // Trading hours per day: ~6.5 hours (9:30 AM - 4:00 PM EST)
  // Trading minutes per day: ~390 minutes
  
  const tradingDays = Math.floor(daysDiff * (5 / 7)); // Approximate trading days
  
  switch (timeframe) {
    case '1m':
      return tradingDays * 390; // ~390 trading minutes per day
    case '5m':
      return tradingDays * 78; // ~78 5-minute bars per day
    case '15m':
      return tradingDays * 26; // ~26 15-minute bars per day
    case '1h':
      return tradingDays * 6.5; // ~6.5 hours per trading day
    case 'hourly':
      return tradingDays * 6.5;
    case 'daily':
      return tradingDays;
    default:
      // Fallback: estimate based on 1-minute bars
      return tradingDays * 390;
  }
}

/**
 * Get actual bar count from data_snapshots table
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @param {moment.Moment} startDate - Start date (moment object in EST)
 * @param {moment.Moment} endDate - End date (moment object in EST)
 * @returns {Promise<number>} Actual bar count
 */
async function getActualBarCount(symbol, timeframe, startDate, endDate) {
  try {
    const result = await pool.query(
      `SELECT COUNT(*) as count
       FROM data_snapshots
       WHERE symbol = $1 AND timeframe = $2
         AND timestamp >= $3 AND timestamp <= $4`,
      [symbol, timeframe, startDate.toDate(), endDate.toDate()]
    );

    return parseInt(result.rows[0].count, 10);
  } catch (error) {
    logger.error(`Error getting actual bar count for ${symbol}/${timeframe}:`, {
      type: 'bar_count_error',
      symbol,
      timeframe,
      error: error.message
    });
    return 0;
  }
}

/**
 * Get latest timestamp for a symbol/timeframe
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @returns {Promise<moment.Moment|null>} Latest timestamp or null
 */
async function getLatestTimestamp(symbol, timeframe) {
  try {
    const result = await pool.query(
      `SELECT MAX(timestamp) as latest_timestamp
       FROM data_snapshots
       WHERE symbol = $1 AND timeframe = $2`,
      [symbol, timeframe]
    );

    if (result.rows.length === 0 || !result.rows[0].latest_timestamp) {
      return null;
    }

    return moment.tz(result.rows[0].latest_timestamp, 'America/New_York');
  } catch (error) {
    logger.error(`Error getting latest timestamp for ${symbol}/${timeframe}:`, {
      type: 'latest_timestamp_error',
      symbol,
      timeframe,
      error: error.message
    });
    return null;
  }
}

/**
 * Calculate coverage percentage for a symbol/timeframe/date range
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @param {moment.Moment} startDate - Start date (moment object in EST)
 * @param {moment.Moment} endDate - End date (moment object in EST)
 * @returns {Promise<Object>} Coverage analysis object
 */
async function calculateCoverage(symbol, timeframe, startDate, endDate) {
  const expectedCount = calculateExpectedBarCount(timeframe, startDate, endDate);
  const actualCount = await getActualBarCount(symbol, timeframe, startDate, endDate);
  const coverage = expectedCount > 0 ? (actualCount / expectedCount) * 100 : 0;
  const missingBars = Math.max(0, expectedCount - actualCount);
  
  return {
    symbol,
    timeframe,
    startDate: startDate.format('YYYY-MM-DD'),
    endDate: endDate.format('YYYY-MM-DD'),
    expectedCount,
    actualCount,
    missingBars,
    coverage: Math.min(100, coverage), // Cap at 100%
    isComplete: coverage >= 99.5 // Consider complete if ≥99.5%
  };
}

/**
 * Check if symbol/timeframe has recent data
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @param {number} daysThreshold - Number of days (default: 7)
 * @returns {Promise<Object>} Recent data check result
 */
async function hasRecentData(symbol, timeframe, daysThreshold = 7) {
  const latestTimestamp = await getLatestTimestamp(symbol, timeframe);
  
  if (!latestTimestamp) {
    return {
      hasRecent: false,
      latestTimestamp: null,
      daysOld: null,
      shouldSkip: false
    };
  }

  const now = moment.tz('America/New_York');
  const daysOld = now.diff(latestTimestamp, 'days');
  const hasRecent = daysOld < daysThreshold;
  
  return {
    hasRecent,
    latestTimestamp: latestTimestamp.toDate(),
    latestTimestampFormatted: latestTimestamp.format('YYYY-MM-DD HH:mm:ss'),
    daysOld,
    shouldSkip: hasRecent
  };
}

/**
 * Detect gaps in data (consecutive missing bars)
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @param {moment.Moment} startDate - Start date (moment object in EST)
 * @param {moment.Moment} endDate - End date (moment object in EST)
 * @param {number} maxGapSize - Maximum acceptable gap size (default: 5)
 * @returns {Promise<Object>} Gap analysis result
 */
async function detectGaps(symbol, timeframe, startDate, endDate, maxGapSize = 5) {
  try {
    // Get all timestamps in the range
    const result = await pool.query(
      `SELECT timestamp
       FROM data_snapshots
       WHERE symbol = $1 AND timeframe = $2
         AND timestamp >= $3 AND timestamp <= $4
       ORDER BY timestamp ASC`,
      [symbol, timeframe, startDate.toDate(), endDate.toDate()]
    );

    if (result.rows.length === 0) {
      return {
        hasGaps: true,
        gapCount: 0,
        maxGapSize: 0,
        gaps: [],
        criticalGaps: []
      };
    }

    const timestamps = result.rows.map(r => moment.tz(r.timestamp, 'America/New_York'));
    const gaps = [];
    let maxGap = 0;

    // Calculate expected interval based on timeframe
    let expectedIntervalMinutes = 1;
    switch (timeframe) {
      case '1m':
        expectedIntervalMinutes = 1;
        break;
      case '5m':
        expectedIntervalMinutes = 5;
        break;
      case '15m':
        expectedIntervalMinutes = 15;
        break;
      case '1h':
      case 'hourly':
        expectedIntervalMinutes = 60;
        break;
      case 'daily':
        expectedIntervalMinutes = 1440; // 24 hours
        break;
    }

    // Check for gaps between consecutive timestamps
    for (let i = 0; i < timestamps.length - 1; i++) {
      const current = timestamps[i];
      const next = timestamps[i + 1];
      const diffMinutes = next.diff(current, 'minutes');
      
      // If gap is larger than expected interval, it's a gap
      if (diffMinutes > expectedIntervalMinutes * 1.5) {
        const gapSize = Math.floor(diffMinutes / expectedIntervalMinutes) - 1;
        if (gapSize > 0) {
          gaps.push({
            start: current.toDate(),
            end: next.toDate(),
            size: gapSize,
            startFormatted: current.format('YYYY-MM-DD HH:mm:ss'),
            endFormatted: next.format('YYYY-MM-DD HH:mm:ss')
          });
          maxGap = Math.max(maxGap, gapSize);
        }
      }
    }

    const criticalGaps = gaps.filter(g => g.size > maxGapSize);

    return {
      hasGaps: gaps.length > 0,
      gapCount: gaps.length,
      maxGapSize: maxGap,
      gaps,
      criticalGaps,
      hasCriticalGaps: criticalGaps.length > 0
    };
  } catch (error) {
    logger.error(`Error detecting gaps for ${symbol}/${timeframe}:`, {
      type: 'gap_detection_error',
      symbol,
      timeframe,
      error: error.message
    });
    return {
      hasGaps: false,
      gapCount: 0,
      maxGapSize: 0,
      gaps: [],
      criticalGaps: [],
      error: error.message
    };
  }
}

/**
 * Comprehensive data analysis for a symbol/timeframe
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @param {moment.Moment} startDate - Start date (moment object in EST)
 * @param {moment.Moment} endDate - End date (moment object in EST)
 * @param {Object} options - Options
 * @param {number} options.recentDaysThreshold - Days threshold for recent data check (default: 7)
 * @param {number} options.maxGapSize - Maximum acceptable gap size (default: 5)
 * @param {number} options.minCoveragePercent - Minimum coverage to skip download (default: 90)
 * @returns {Promise<Object>} Comprehensive analysis result
 */
async function analyzeDataCoverage(symbol, timeframe, startDate, endDate, options = {}) {
  const {
    recentDaysThreshold = 7,
    maxGapSize = 5,
    minCoveragePercent = 90
  } = options;

  // Calculate coverage
  const coverage = await calculateCoverage(symbol, timeframe, startDate, endDate);
  
  // Check for recent data
  const recentData = await hasRecentData(symbol, timeframe, recentDaysThreshold);
  
  // Detect gaps
  const gaps = await detectGaps(symbol, timeframe, startDate, endDate, maxGapSize);
  
  // Determine if download should be skipped
  const shouldSkip = 
    coverage.coverage >= minCoveragePercent || 
    recentData.shouldSkip ||
    (coverage.isComplete && !gaps.hasCriticalGaps);
  
  const skipReason = [];
  if (coverage.coverage >= minCoveragePercent) {
    skipReason.push(`high_coverage(${coverage.coverage.toFixed(1)}%)`);
  }
  if (recentData.shouldSkip) {
    skipReason.push(`recent_data(${recentData.daysOld} days old)`);
  }
  if (coverage.isComplete && !gaps.hasCriticalGaps) {
    skipReason.push('complete_data');
  }

  return {
    symbol,
    timeframe,
    coverage,
    recentData,
    gaps,
    shouldSkip,
    skipReason: skipReason.length > 0 ? skipReason.join(', ') : null,
    recommendation: shouldSkip ? 'skip' : 'download',
    priority: gaps.hasCriticalGaps ? 'high' : (coverage.coverage < 50 ? 'high' : 'normal')
  };
}

/**
 * Generate summary table for multiple symbol/timeframe combinations
 * 
 * @param {Array<Object>} analyses - Array of analysis results from analyzeDataCoverage
 * @returns {string} Formatted table string
 */
function generateSummaryTable(analyses) {
  if (analyses.length === 0) {
    return 'No data to display';
  }

  // Calculate totals
  const totals = {
    total: analyses.length,
    toDownload: analyses.filter(a => !a.shouldSkip).length,
    toSkip: analyses.filter(a => a.shouldSkip).length,
    totalExpected: analyses.reduce((sum, a) => sum + a.coverage.expectedCount, 0),
    totalActual: analyses.reduce((sum, a) => sum + a.coverage.actualCount, 0),
    totalMissing: analyses.reduce((sum, a) => sum + a.coverage.missingBars, 0),
    withCriticalGaps: analyses.filter(a => a.gaps.hasCriticalGaps).length
  };

  const avgCoverage = totals.totalActual > 0 
    ? (totals.totalActual / totals.totalExpected) * 100 
    : 0;

  // Build table
  let table = '\n' + '='.repeat(120) + '\n';
  table += '📊 Data Coverage Analysis Summary\n';
  table += '='.repeat(120) + '\n\n';
  
  // Header
  table += `${'Symbol'.padEnd(8)} ${'TF'.padEnd(6)} ${'Coverage'.padEnd(10)} ${'Expected'.padEnd(12)} ${'Actual'.padEnd(12)} ${'Missing'.padEnd(12)} ${'Latest'.padEnd(20)} ${'Status'.padEnd(15)}\n`;
  table += '-'.repeat(120) + '\n';

  // Rows
  analyses.forEach(analysis => {
    const { symbol, timeframe, coverage, recentData, shouldSkip, gaps } = analysis;
    const coverageStr = `${coverage.coverage.toFixed(1)}%`.padEnd(10);
    const expectedStr = coverage.expectedCount.toLocaleString().padEnd(12);
    const actualStr = coverage.actualCount.toLocaleString().padEnd(12);
    const missingStr = coverage.missingBars.toLocaleString().padEnd(12);
    const latestStr = recentData.latestTimestampFormatted || 'N/A';
    const statusStr = shouldSkip 
      ? '⏭️  SKIP'.padEnd(15)
      : gaps.hasCriticalGaps 
        ? '🔴 DOWNLOAD (gaps)'.padEnd(15)
        : '🟢 DOWNLOAD'.padEnd(15);
    
    table += `${symbol.padEnd(8)} ${timeframe.padEnd(6)} ${coverageStr} ${expectedStr} ${actualStr} ${missingStr} ${latestStr.padEnd(20)} ${statusStr}\n`;
  });

  // Footer with totals
  table += '-'.repeat(120) + '\n';
  table += `TOTALS: ${totals.total} combinations | `;
  table += `Download: ${totals.toDownload} | `;
  table += `Skip: ${totals.toSkip} | `;
  table += `Critical Gaps: ${totals.withCriticalGaps}\n`;
  table += `Average Coverage: ${avgCoverage.toFixed(1)}% | `;
  table += `Total Missing Bars: ${totals.totalMissing.toLocaleString()}\n`;
  table += '='.repeat(120) + '\n';

  return table;
}

module.exports = {
  calculateExpectedBarCount,
  getActualBarCount,
  getLatestTimestamp,
  calculateCoverage,
  hasRecentData,
  detectGaps,
  analyzeDataCoverage,
  generateSummaryTable
};

