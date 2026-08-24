/**
 * Phase 3.2: Gap Fixing Utility
 * 
 * Provides utilities for automatically fixing gaps in historical data.
 * Uses Phase 2 ingestion logic to refill missing data from Polygon API.
 * 
 * Features:
 * - Intelligent gap detection and prioritization
 * - Automatic refilling using Polygon API
 * - Progress tracking and reporting
 * - Comprehensive logging
 * 
 * Used by:
 * - scripts/check-data-availability.js (--fix-gaps flag)
 * - scripts/clean-data-snapshots.js (gap repair functionality)
 */

require('dotenv').config();
const moment = require('moment-timezone');
const { logger } = require('./logger');
const polygonDataIngestion = require('../services/polygonDataIngestion');
const dataCoverageAnalysis = require('./dataCoverageAnalysis');

/**
 * Fix gaps for a symbol/timeframe combination
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} polygonTicker - Polygon ticker (e.g., 'ES1:COM')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @param {moment.Moment} startDate - Start date for gap detection
 * @param {moment.Moment} endDate - End date for gap detection
 * @param {Object} options - Options
 * @param {number} options.minGapPercent - Minimum gap size as % of expected bars to fix (default: 1%)
 * @param {number} options.maxGapsToFix - Maximum number of gaps to fix per run (default: 50)
 * @param {number} options.criticalGapThreshold - Critical gap threshold in bars (default: 5)
 * @param {boolean} options.verbose - Verbose output (default: false)
 * @returns {Promise<Object>} Fix results
 */
async function fixGaps(symbol, polygonTicker, timeframe, startDate, endDate, options = {}) {
  const {
    minGapPercent = 1.0, // Fix gaps >1% of expected bars
    maxGapsToFix = 50,
    criticalGapThreshold = 5,
    verbose = false
  } = options;

  const fixResults = {
    symbol,
    timeframe,
    gapsAnalyzed: 0,
    gapsFixed: 0,
    barsInserted: 0,
    gapsSkipped: 0,
    errors: 0,
    fixDetails: []
  };

  try {
    // Detect gaps
    const gapAnalysis = await dataCoverageAnalysis.detectGaps(
      symbol,
      timeframe,
      startDate,
      endDate,
      criticalGapThreshold
    );

    if (!gapAnalysis.hasGaps || gapAnalysis.criticalGaps.length === 0) {
      if (verbose) {
        console.log(`   ✅ No gaps found for ${symbol}/${timeframe}`);
      }
      return fixResults;
    }

    fixResults.gapsAnalyzed = gapAnalysis.criticalGaps.length;

    // Calculate expected bar count for the date range
    const expectedBarCount = dataCoverageAnalysis.calculateExpectedBarCount(
      timeframe,
      startDate,
      endDate
    );

    // Filter gaps that meet the minimum threshold (>1% of expected bars)
    const gapsToFix = gapAnalysis.criticalGaps.filter(gap => {
      const gapPercent = (gap.size / expectedBarCount) * 100;
      return gapPercent >= minGapPercent;
    });

    if (gapsToFix.length === 0) {
      if (verbose) {
        console.log(`   ⏭️  No gaps meet minimum threshold (${minGapPercent}% of expected bars)`);
      }
      fixResults.gapsSkipped = gapAnalysis.criticalGaps.length;
      return fixResults;
    }

    // Limit number of gaps to fix
    const gapsToProcess = gapsToFix.slice(0, maxGapsToFix);
    fixResults.gapsSkipped = gapsToFix.length - gapsToProcess.length;

    if (verbose) {
      console.log(`\n🔧 Fixing ${gapsToProcess.length} gap(s) for ${symbol}/${timeframe}...`);
      console.log(`   Total critical gaps: ${gapAnalysis.criticalGaps.length}`);
      console.log(`   Gaps meeting threshold (>${minGapPercent}%): ${gapsToFix.length}`);
      console.log(`   Gaps to fix (limited to ${maxGapsToFix}): ${gapsToProcess.length}`);
    }

    // Fix each gap
    for (let i = 0; i < gapsToProcess.length; i++) {
      const gap = gapsToProcess[i];
      const gapStart = moment.tz(gap.start, 'America/New_York');
      const gapEnd = moment.tz(gap.end, 'America/New_York');
      const gapPercent = (gap.size / expectedBarCount) * 100;

      if (verbose) {
        console.log(`\n   [${i + 1}/${gapsToProcess.length}] Fixing gap:`);
        console.log(`      Date range: ${gapStart.format('YYYY-MM-DD HH:mm')} to ${gapEnd.format('YYYY-MM-DD HH:mm')}`);
        console.log(`      Size: ${gap.size} bars (${gapPercent.toFixed(2)}% of expected)`);
      }

      try {
        // Refill gap using Phase 2 ingestion logic
        const result = await polygonDataIngestion.fetchAndStoreBars(
          symbol,
          polygonTicker,
          timeframe,
          gapStart,
          gapEnd,
          {
            chunkDays: 60, // Use 60-day chunks for safety
            resume: false, // Don't resume, fill the entire gap
            skipIfExists: false // Force refill even if some data exists
          }
        );

        const fixDetail = {
          gapIndex: i + 1,
          startDate: gapStart.format('YYYY-MM-DD HH:mm'),
          endDate: gapEnd.format('YYYY-MM-DD HH:mm'),
          expectedBars: gap.size,
          inserted: result.totalInserted,
          skipped: result.totalSkipped,
          errors: result.totalErrors,
          success: result.totalErrors === 0
        };

        fixResults.fixDetails.push(fixDetail);
        fixResults.barsInserted += result.totalInserted;
        fixResults.gapsFixed += result.totalInserted > 0 ? 1 : 0;
        fixResults.errors += result.totalErrors;

        if (verbose) {
          if (result.totalInserted > 0) {
            console.log(`      ✅ Inserted ${result.totalInserted.toLocaleString()} bars`);
          } else {
            console.log(`      ⏭️  No bars inserted (may already exist)`);
          }
          if (result.totalSkipped > 0) {
            console.log(`      ⏭️  Skipped ${result.totalSkipped.toLocaleString()} bars (duplicates)`);
          }
          if (result.totalErrors > 0) {
            console.log(`      ❌ Errors: ${result.totalErrors}`);
          }
        }

        // Log fix
        logger.info(`Fixed gap for ${symbol}/${timeframe}: ${result.totalInserted} bars inserted`, {
          type: 'gap_fixed',
          symbol,
          timeframe,
          gapStart: gapStart.format('YYYY-MM-DD'),
          gapEnd: gapEnd.format('YYYY-MM-DD'),
          expectedBars: gap.size,
          inserted: result.totalInserted,
          skipped: result.totalSkipped,
          errors: result.totalErrors
        });

        // Small delay between gap fixes to avoid overwhelming API
        if (i < gapsToProcess.length - 1) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      } catch (error) {
        fixResults.errors++;
        fixResults.fixDetails.push({
          gapIndex: i + 1,
          startDate: gapStart.format('YYYY-MM-DD HH:mm'),
          endDate: gapEnd.format('YYYY-MM-DD HH:mm'),
          expectedBars: gap.size,
          inserted: 0,
          skipped: 0,
          errors: 1,
          success: false,
          error: error.message
        });

        logger.error(`Error fixing gap for ${symbol}/${timeframe}: ${error.message}`, {
          type: 'gap_fix_error',
          symbol,
          timeframe,
          gapStart: gapStart.format('YYYY-MM-DD'),
          gapEnd: gapEnd.format('YYYY-MM-DD'),
          error: error.message,
          stack: error.stack
        });

        if (verbose) {
          console.log(`      ❌ Error: ${error.message}`);
        }
      }
    }

    // Re-analyze after fixing to verify improvements
    if (fixResults.barsInserted > 0) {
      const reAnalysis = await dataCoverageAnalysis.detectGaps(
        symbol,
        timeframe,
        startDate,
        endDate,
        criticalGapThreshold
      );

      fixResults.remainingGaps = reAnalysis.criticalGaps.length;
      fixResults.improvement = gapAnalysis.criticalGaps.length - reAnalysis.criticalGaps.length;

      if (verbose) {
        console.log(`\n   📊 After fixing:`);
        console.log(`      Remaining critical gaps: ${reAnalysis.criticalGaps.length}`);
        console.log(`      Improvement: ${fixResults.improvement} gaps fixed`);
      }
    }

    return fixResults;
  } catch (error) {
    logger.error(`Fatal error fixing gaps for ${symbol}/${timeframe}: ${error.message}`, {
      type: 'gap_fix_fatal_error',
      symbol,
      timeframe,
      error: error.message,
      stack: error.stack
    });

    fixResults.errors++;
    return fixResults;
  }
}

/**
 * Fix gaps for multiple symbol/timeframe combinations
 * 
 * @param {Array} symbolTimeframes - Array of {symbol, polygonTicker, timeframe} objects
 * @param {moment.Moment} startDate - Start date
 * @param {moment.Moment} endDate - End date
 * @param {Object} options - Options (same as fixGaps)
 * @returns {Promise<Array>} Array of fix results
 */
async function fixGapsBatch(symbolTimeframes, startDate, endDate, options = {}) {
  const results = [];
  const total = symbolTimeframes.length;

  for (let i = 0; i < symbolTimeframes.length; i++) {
    const { symbol, polygonTicker, timeframe } = symbolTimeframes[i];
    
    if (options.verbose) {
      console.log(`\n[${i + 1}/${total}] Processing ${symbol}/${timeframe}...`);
    }

    const result = await fixGaps(
      symbol,
      polygonTicker,
      timeframe,
      startDate,
      endDate,
      options
    );

    results.push(result);

    // Small delay between symbols
    if (i < symbolTimeframes.length - 1) {
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }

  return results;
}

/**
 * Generate summary report for gap fixing results
 * 
 * @param {Array} results - Array of fix results
 * @returns {Object} Summary statistics
 */
function generateFixSummary(results) {
  const summary = {
    totalCombinations: results.length,
    totalGapsAnalyzed: 0,
    totalGapsFixed: 0,
    totalBarsInserted: 0,
    totalGapsSkipped: 0,
    totalErrors: 0,
    successfulFixes: 0,
    failedFixes: 0,
    averageBarsPerGap: 0,
    totalRemainingGaps: 0,
    totalImprovement: 0
  };

  results.forEach(result => {
    summary.totalGapsAnalyzed += result.gapsAnalyzed || 0;
    summary.totalGapsFixed += result.gapsFixed || 0;
    summary.totalBarsInserted += result.barsInserted || 0;
    summary.totalGapsSkipped += result.gapsSkipped || 0;
    summary.totalErrors += result.errors || 0;
    summary.totalRemainingGaps += result.remainingGaps || 0;
    summary.totalImprovement += result.improvement || 0;

    if (result.errors === 0 && result.barsInserted > 0) {
      summary.successfulFixes++;
    } else if (result.errors > 0) {
      summary.failedFixes++;
    }
  });

  summary.averageBarsPerGap = summary.totalGapsFixed > 0
    ? Math.round(summary.totalBarsInserted / summary.totalGapsFixed)
    : 0;

  return summary;
}

module.exports = {
  fixGaps,
  fixGapsBatch,
  generateFixSummary
};

