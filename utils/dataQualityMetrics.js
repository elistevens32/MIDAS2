/**
 * Phase 3.4: Data Quality Metrics Utility
 * 
 * Calculates and reports comprehensive data quality metrics for Alpha Miner historical data:
 * - Coverage percentage per symbol/timeframe
 * - Gap count and sizes
 * - Duplicate count
 * - Invalid bar count (high < low, etc.)
 * 
 * Used by:
 * - scripts/check-data-availability.js (verification)
 * - scripts/clean-data-snapshots.js (cleaning)
 * - Standalone reporting scripts
 */

require('dotenv').config();
const moment = require('moment-timezone');
const pool = require('../config/dbConfig');
const { logger } = require('./logger');
const dataCoverageAnalysis = require('./dataCoverageAnalysis');

/**
 * Calculate comprehensive data quality metrics for a symbol/timeframe
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @param {moment.Moment} startDate - Start date for analysis
 * @param {moment.Moment} endDate - End date for analysis
 * @param {Object} options - Options
 * @param {number} options.criticalGapThreshold - Critical gap threshold in bars (default: 5)
 * @returns {Promise<Object>} Quality metrics object
 */
async function calculateQualityMetrics(symbol, timeframe, startDate, endDate, options = {}) {
  const {
    criticalGapThreshold = 5
  } = options;

  const metrics = {
    symbol,
    timeframe,
    startDate: startDate.format('YYYY-MM-DD'),
    endDate: endDate.format('YYYY-MM-DD'),
    timestamp: moment.tz('America/New_York').toISOString()
  };

  try {
    // Check if table has been migrated
    let tableMigrated = false;
    try {
      const columnCheck = await pool.query(`
        SELECT EXISTS (
          SELECT 1 FROM information_schema.columns 
          WHERE table_name = 'data_snapshots' 
          AND column_name = 'timestamp'
        )
      `);
      tableMigrated = columnCheck.rows[0].exists;
    } catch (error) {
      // Ignore error
    }

    if (!tableMigrated) {
      metrics.status = 'SKIPPED';
      metrics.reason = 'Table not migrated (Phase 0 required)';
      return metrics;
    }

    // 1. Coverage percentage
    const coverage = await dataCoverageAnalysis.calculateCoverage(
      symbol,
      timeframe,
      startDate,
      endDate
    );
    metrics.coverage = {
      percentage: coverage.coverage,
      expectedBars: coverage.expectedCount,
      actualBars: coverage.actualCount,
      missingBars: coverage.missingBars,
      isComplete: coverage.isComplete
    };

    // 2. Gap count and sizes
    const gapAnalysis = await dataCoverageAnalysis.detectGaps(
      symbol,
      timeframe,
      startDate,
      endDate,
      criticalGapThreshold
    );
    metrics.gaps = {
      hasGaps: gapAnalysis.hasGaps,
      totalGaps: gapAnalysis.gapCount,
      criticalGaps: gapAnalysis.criticalGaps.length,
      maxGapSize: gapAnalysis.maxGapSize,
      criticalGapDetails: gapAnalysis.criticalGaps.map(gap => ({
        start: gap.start.format('YYYY-MM-DD HH:mm'),
        end: gap.end.format('YYYY-MM-DD HH:mm'),
        size: gap.size,
        startFormatted: gap.startFormatted,
        endFormatted: gap.endFormatted
      }))
    };

    // 3. Duplicate count
    const duplicateQuery = `
      SELECT 
        COUNT(*) - COUNT(DISTINCT timestamp) as duplicate_count,
        COUNT(*) as total_rows,
        COUNT(DISTINCT timestamp) as unique_timestamps
      FROM data_snapshots
      WHERE symbol = $1 AND timeframe = $2
        AND timestamp >= $3 AND timestamp <= $4
    `;
    const duplicateResult = await pool.query(duplicateQuery, [
      symbol,
      timeframe,
      startDate.toDate(),
      endDate.toDate()
    ]);
    const dupData = duplicateResult.rows[0];
    metrics.duplicates = {
      count: parseInt(dupData.duplicate_count, 10) || 0,
      totalRows: parseInt(dupData.total_rows, 10) || 0,
      uniqueTimestamps: parseInt(dupData.unique_timestamps, 10) || 0,
      duplicatePercentage: dupData.total_rows > 0
        ? ((parseInt(dupData.duplicate_count, 10) / parseInt(dupData.total_rows, 10)) * 100).toFixed(4)
        : 0
    };

    // 4. Invalid bar count (high < low, close outside range, etc.)
    const invalidQuery = `
      SELECT 
        COUNT(*) as invalid_count,
        COUNT(*) FILTER (WHERE high < low) as high_low_invalid,
        COUNT(*) FILTER (WHERE close > high) as close_above_high,
        COUNT(*) FILTER (WHERE close < low) as close_below_low,
        COUNT(*) FILTER (WHERE open > high) as open_above_high,
        COUNT(*) FILTER (WHERE open < low) as open_below_low,
        COUNT(*) FILTER (WHERE volume < 0) as negative_volume
      FROM data_snapshots
      WHERE symbol = $1 AND timeframe = $2
        AND timestamp >= $3 AND timestamp <= $4
        AND (
          high < low OR
          close > high OR
          close < low OR
          open > high OR
          open < low OR
          volume < 0
        )
    `;
    const invalidResult = await pool.query(invalidQuery, [
      symbol,
      timeframe,
      startDate.toDate(),
      endDate.toDate()
    ]);
    const invalidData = invalidResult.rows[0];
    metrics.invalidBars = {
      total: parseInt(invalidData.invalid_count, 10) || 0,
      highLowInvalid: parseInt(invalidData.high_low_invalid, 10) || 0,
      closeAboveHigh: parseInt(invalidData.close_above_high, 10) || 0,
      closeBelowLow: parseInt(invalidData.close_below_low, 10) || 0,
      openAboveHigh: parseInt(invalidData.open_above_high, 10) || 0,
      openBelowLow: parseInt(invalidData.open_below_low, 10) || 0,
      negativeVolume: parseInt(invalidData.negative_volume, 10) || 0,
      invalidPercentage: metrics.coverage.actualBars > 0
        ? ((parseInt(invalidData.invalid_count, 10) / metrics.coverage.actualBars) * 100).toFixed(4)
        : 0
    };

    // 5. Latest bar timestamp
    const latestBar = await dataCoverageAnalysis.getLatestTimestamp(symbol, timeframe);
    metrics.latestBar = {
      timestamp: latestBar ? latestBar.toISOString() : null,
      formatted: latestBar ? latestBar.format('YYYY-MM-DD HH:mm:ss') : null,
      daysOld: latestBar ? moment.tz('America/New_York').diff(latestBar, 'days') : null
    };

    // 6. Overall quality score (0-100)
    let qualityScore = 100;
    
    // Deduct for low coverage
    if (metrics.coverage.percentage < 99) {
      qualityScore -= (99 - metrics.coverage.percentage) * 2; // -2 points per % below 99%
    }
    
    // Deduct for critical gaps
    qualityScore -= metrics.gaps.criticalGaps * 5; // -5 points per critical gap
    
    // Deduct for duplicates
    qualityScore -= Math.min(metrics.duplicates.count * 0.1, 10); // -0.1 points per duplicate, max -10
    
    // Deduct for invalid bars
    qualityScore -= Math.min(metrics.invalidBars.total * 0.5, 15); // -0.5 points per invalid bar, max -15
    
    // Deduct for stale data (>7 days old)
    if (metrics.latestBar.daysOld && metrics.latestBar.daysOld > 7) {
      qualityScore -= Math.min((metrics.latestBar.daysOld - 7) * 2, 20); // -2 points per day over 7, max -20
    }
    
    qualityScore = Math.max(0, Math.min(100, qualityScore)); // Clamp to 0-100
    
    metrics.qualityScore = {
      score: Math.round(qualityScore * 100) / 100,
      grade: qualityScore >= 95 ? 'A' : qualityScore >= 85 ? 'B' : qualityScore >= 75 ? 'C' : qualityScore >= 65 ? 'D' : 'F',
      status: qualityScore >= 95 ? 'EXCELLENT' : qualityScore >= 85 ? 'GOOD' : qualityScore >= 75 ? 'FAIR' : qualityScore >= 65 ? 'POOR' : 'CRITICAL'
    };

    metrics.status = 'COMPLETE';
    return metrics;
  } catch (error) {
    logger.error(`Error calculating quality metrics for ${symbol}/${timeframe}: ${error.message}`, {
      type: 'quality_metrics_error',
      symbol,
      timeframe,
      error: error.message,
      stack: error.stack
    });

    metrics.status = 'ERROR';
    metrics.error = error.message;
    return metrics;
  }
}

/**
 * Calculate quality metrics for multiple symbol/timeframe combinations
 * 
 * @param {Array} symbolTimeframes - Array of {symbol, timeframe} objects
 * @param {moment.Moment} startDate - Start date
 * @param {moment.Moment} endDate - End date
 * @param {Object} options - Options (same as calculateQualityMetrics)
 * @returns {Promise<Array>} Array of quality metrics
 */
async function calculateQualityMetricsBatch(symbolTimeframes, startDate, endDate, options = {}) {
  const results = [];
  const total = symbolTimeframes.length;

  for (let i = 0; i < symbolTimeframes.length; i++) {
    const { symbol, timeframe } = symbolTimeframes[i];
    
    if (options.verbose) {
      console.log(`[${i + 1}/${total}] Calculating metrics for ${symbol}/${timeframe}...`);
    }

    const metrics = await calculateQualityMetrics(
      symbol,
      timeframe,
      startDate,
      endDate,
      options
    );

    results.push(metrics);

    // Small delay between calculations
    if (i < symbolTimeframes.length - 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }

  return results;
}

/**
 * Generate summary statistics from quality metrics array
 * 
 * @param {Array} metrics - Array of quality metrics objects
 * @returns {Object} Summary statistics
 */
function generateSummaryStatistics(metrics) {
  const validMetrics = metrics.filter(m => m.status === 'COMPLETE');
  
  if (validMetrics.length === 0) {
    return {
      totalCombinations: metrics.length,
      validCombinations: 0,
      skippedCombinations: metrics.filter(m => m.status === 'SKIPPED').length,
      errorCombinations: metrics.filter(m => m.status === 'ERROR').length
    };
  }

  const summary = {
    totalCombinations: metrics.length,
    validCombinations: validMetrics.length,
    skippedCombinations: metrics.filter(m => m.status === 'SKIPPED').length,
    errorCombinations: metrics.filter(m => m.status === 'ERROR').length,
    
    // Coverage statistics
    coverage: {
      average: validMetrics.reduce((sum, m) => sum + (m.coverage?.percentage || 0), 0) / validMetrics.length,
      min: Math.min(...validMetrics.map(m => m.coverage?.percentage || 0)),
      max: Math.max(...validMetrics.map(m => m.coverage?.percentage || 0)),
      complete: validMetrics.filter(m => m.coverage?.isComplete).length
    },
    
    // Gap statistics
    gaps: {
      total: validMetrics.reduce((sum, m) => sum + (m.gaps?.totalGaps || 0), 0),
      critical: validMetrics.reduce((sum, m) => sum + (m.gaps?.criticalGaps || 0), 0),
      maxGapSize: Math.max(...validMetrics.map(m => m.gaps?.maxGapSize || 0)),
      combinationsWithGaps: validMetrics.filter(m => m.gaps?.hasGaps).length
    },
    
    // Duplicate statistics
    duplicates: {
      total: validMetrics.reduce((sum, m) => sum + (m.duplicates?.count || 0), 0),
      average: validMetrics.reduce((sum, m) => sum + (m.duplicates?.count || 0), 0) / validMetrics.length,
      combinationsWithDuplicates: validMetrics.filter(m => (m.duplicates?.count || 0) > 0).length
    },
    
    // Invalid bar statistics
    invalidBars: {
      total: validMetrics.reduce((sum, m) => sum + (m.invalidBars?.total || 0), 0),
      average: validMetrics.reduce((sum, m) => sum + (m.invalidBars?.total || 0), 0) / validMetrics.length,
      combinationsWithInvalidBars: validMetrics.filter(m => (m.invalidBars?.total || 0) > 0).length
    },
    
    // Quality score statistics
    qualityScore: {
      average: validMetrics.reduce((sum, m) => sum + (m.qualityScore?.score || 0), 0) / validMetrics.length,
      min: Math.min(...validMetrics.map(m => m.qualityScore?.score || 0)),
      max: Math.max(...validMetrics.map(m => m.qualityScore?.score || 0)),
      excellent: validMetrics.filter(m => m.qualityScore?.status === 'EXCELLENT').length,
      good: validMetrics.filter(m => m.qualityScore?.status === 'GOOD').length,
      fair: validMetrics.filter(m => m.qualityScore?.status === 'FAIR').length,
      poor: validMetrics.filter(m => m.qualityScore?.status === 'POOR').length,
      critical: validMetrics.filter(m => m.qualityScore?.status === 'CRITICAL').length
    }
  };

  return summary;
}

/**
 * Format quality metrics for display
 * 
 * @param {Object} metrics - Quality metrics object
 * @returns {string} Formatted string
 */
function formatQualityMetrics(metrics) {
  if (metrics.status !== 'COMPLETE') {
    return `${metrics.symbol}/${metrics.timeframe}: ${metrics.status}${metrics.reason ? ` (${metrics.reason})` : ''}`;
  }

  const lines = [
    `${metrics.symbol}/${metrics.timeframe}:`,
    `  Coverage: ${metrics.coverage.percentage.toFixed(2)}% (${metrics.coverage.actualBars.toLocaleString()}/${metrics.coverage.expectedBars.toLocaleString()} bars)`,
    `  Gaps: ${metrics.gaps.totalGaps} total, ${metrics.gaps.criticalGaps} critical`,
    `  Duplicates: ${metrics.duplicates.count}`,
    `  Invalid Bars: ${metrics.invalidBars.total}`,
    `  Latest Bar: ${metrics.latestBar.formatted || 'N/A'}${metrics.latestBar.daysOld ? ` (${metrics.latestBar.daysOld} days old)` : ''}`,
    `  Quality Score: ${metrics.qualityScore.score}/100 (${metrics.qualityScore.grade} - ${metrics.qualityScore.status})`
  ];

  return lines.join('\n');
}

module.exports = {
  calculateQualityMetrics,
  calculateQualityMetricsBatch,
  generateSummaryStatistics,
  formatQualityMetrics
};

