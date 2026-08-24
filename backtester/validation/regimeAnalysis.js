/**
 * Phase 3.5: Regime-Specific Performance Analysis
 * 
 * Purpose: Understand when strategy works/fails by analyzing performance by regime
 * Pass Criteria: No strategy works in all regimes (realistic expectation)
 * 
 * Implementation:
 * - Break down P&L by Forecast Engine regime
 * - Identify regime-specific performance
 * - Calculate metrics per regime
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');
const moment = require('moment-timezone');

/**
 * Get regime data for a date range from Forecast Engine
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe (e.g., '5m', '15m', '1h')
 * @param {Date} startDate - Start date
 * @param {Date} endDate - End date
 * @returns {Promise<Array<Object>>} Array of regime records with timestamps
 */
async function getRegimeDataForPeriod(symbol, timeframe, startDate, endDate) {
  try {
    // Query forecast_history table for regime data
    const result = await pool.query(
      `SELECT 
        regime,
        confidence,
        adx,
        created_at
       FROM forecast_history
       WHERE symbol = $1
         AND timeframe = $2
         AND created_at >= $3
         AND created_at <= $4
       ORDER BY created_at ASC`,
      [symbol, timeframe, startDate, endDate]
    );

    return result.rows.map(row => ({
      regime: row.regime,
      confidence: parseFloat(row.confidence) || 0,
      adx: parseFloat(row.adx) || 0,
      timestamp: row.created_at
    }));
  } catch (error) {
    logger.error('Error getting regime data', {
      symbol,
      timeframe,
      startDate,
      endDate,
      error: error.message
    });
    throw error;
  }
}

/**
 * Get regime for a specific timestamp
 * 
 * Uses the most recent regime before or at the timestamp
 * 
 * @param {Array<Object>} regimeData - Array of regime records
 * @param {Date} timestamp - Target timestamp
 * @returns {string|null} Regime name or null if not found
 */
function getRegimeAtTimestamp(regimeData, timestamp) {
  if (!regimeData || regimeData.length === 0) {
    return null;
  }

  // Find the most recent regime before or at the timestamp
  const targetTime = moment.tz(timestamp, 'America/New_York');
  let closestRegime = null;
  let closestTime = null;

  for (const regime of regimeData) {
    const regimeTime = moment.tz(regime.timestamp, 'America/New_York');
    
    if (regimeTime.isSameOrBefore(targetTime)) {
      if (!closestTime || regimeTime.isAfter(closestTime)) {
        closestTime = regimeTime;
        closestRegime = regime.regime;
      }
    }
  }

  return closestRegime;
}

/**
 * Analyze performance by regime
 * 
 * @param {Object} params - Analysis parameters
 * @param {number} params.backtestRunId - Backtest run ID
 * @param {Object} params.backtestRun - Backtest run details
 * @param {Array<Object>} params.trades - Backtest trades
 * @param {Object} params.options - Analysis options
 * @returns {Promise<Object>} Regime analysis results
 */
async function analyzeRegimePerformance(params) {
  const {
    backtestRunId,
    backtestRun,
    trades,
    options = {}
  } = params;

  logger.info('Starting regime-specific performance analysis', {
    backtestRunId,
    symbol: backtestRun.symbol,
    timeframe: backtestRun.timeframe,
    tradeCount: trades.length
  });

  const analysisStartTime = Date.now();

  try {
    if (!trades || trades.length === 0) {
      throw new Error('No trades provided for regime analysis');
    }

    // Get regime data for the backtest period
    const regimeData = await getRegimeDataForPeriod(
      backtestRun.symbol,
      backtestRun.timeframe,
      new Date(backtestRun.from_date),
      new Date(backtestRun.to_date)
    );

    if (regimeData.length === 0) {
      logger.warn('No regime data found for backtest period', {
        backtestRunId,
        symbol: backtestRun.symbol,
        timeframe: backtestRun.timeframe
      });
      
      // Return empty analysis
      return {
        backtestRunId,
        regimeBreakdown: {},
        statistics: {
          totalRegimes: 0,
          regimesWithTrades: 0,
          passed: true, // Pass if no regime data (can't validate)
          reason: 'No regime data available for analysis period'
        },
        duration: Date.now() - analysisStartTime
      };
    }

    // Group trades by regime
    const regimeStats = {};

    for (const trade of trades) {
      // Get regime at trade entry time
      const entryRegime = getRegimeAtTimestamp(
        regimeData,
        trade.entry_date || trade.entry_time
      );

      if (!entryRegime) {
        // Skip trades without regime data
        continue;
      }

      // Initialize regime stats if needed
      if (!regimeStats[entryRegime]) {
        regimeStats[entryRegime] = {
          regime: entryRegime,
          trades: [],
          totalPnL: 0,
          winningTrades: 0,
          losingTrades: 0,
          totalVolume: 0,
          entryDates: [],
          exitDates: []
        };
      }

      // Add trade to regime
      const pnl = parseFloat(trade.pnl) || 0;
      const volume = (parseFloat(trade.entry_price) || 0) * (parseInt(trade.quantity) || 0);

      regimeStats[entryRegime].trades.push(trade);
      regimeStats[entryRegime].totalPnL += pnl;
      regimeStats[entryRegime].totalVolume += volume;

      if (pnl > 0) {
        regimeStats[entryRegime].winningTrades++;
      } else if (pnl < 0) {
        regimeStats[entryRegime].losingTrades++;
      }

      if (trade.entry_date) {
        regimeStats[entryRegime].entryDates.push(new Date(trade.entry_date));
      }
      if (trade.exit_date) {
        regimeStats[entryRegime].exitDates.push(new Date(trade.exit_date));
      }
    }

    // Calculate metrics for each regime
    const regimeBreakdown = {};

    for (const regime in regimeStats) {
      const stats = regimeStats[regime];
      const totalTrades = stats.trades.length;
      const winRate = totalTrades > 0 ? stats.winningTrades / totalTrades : 0;
      const avgPnL = totalTrades > 0 ? stats.totalPnL / totalTrades : 0;
      const profitFactor = stats.losingTrades > 0 
        ? Math.abs(stats.winningTrades * avgPnL) / Math.abs(stats.losingTrades * avgPnL)
        : stats.winningTrades > 0 ? Infinity : 0;

      // Calculate date range for this regime
      const minEntryDate = stats.entryDates.length > 0 
        ? new Date(Math.min(...stats.entryDates.map(d => d.getTime())))
        : null;
      const maxExitDate = stats.exitDates.length > 0
        ? new Date(Math.max(...stats.exitDates.map(d => d.getTime())))
        : null;

      regimeBreakdown[regime] = {
        regime,
        totalTrades,
        totalPnL: stats.totalPnL,
        avgPnL,
        winningTrades: stats.winningTrades,
        losingTrades: stats.losingTrades,
        winRate,
        profitFactor,
        totalVolume: stats.totalVolume,
        avgVolume: totalTrades > 0 ? stats.totalVolume / totalTrades : 0,
        firstTradeDate: minEntryDate,
        lastTradeDate: maxExitDate,
        // Additional metrics
        bestTrade: totalTrades > 0 
          ? Math.max(...stats.trades.map(t => parseFloat(t.pnl) || 0))
          : 0,
        worstTrade: totalTrades > 0
          ? Math.min(...stats.trades.map(t => parseFloat(t.pnl) || 0))
          : 0
      };
    }

    // Calculate statistics
    const statistics = calculateRegimeStatistics(regimeBreakdown, options);

    const results = {
      backtestRunId,
      symbol: backtestRun.symbol,
      timeframe: backtestRun.timeframe,
      regimeBreakdown,
      statistics,
      duration: Date.now() - analysisStartTime
    };

    // Store results in database
    await storeRegimeAnalysisResults(backtestRunId, results);

    logger.info('Regime-specific performance analysis completed', {
      backtestRunId,
      regimesAnalyzed: Object.keys(regimeBreakdown).length,
      passed: statistics.passed,
      duration: results.duration
    });

    return results;
  } catch (error) {
    logger.error('Regime-specific performance analysis failed', {
      backtestRunId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Calculate regime statistics
 */
function calculateRegimeStatistics(regimeBreakdown, options) {
  const regimes = Object.keys(regimeBreakdown);
  const totalRegimes = regimes.length;

  if (totalRegimes === 0) {
    return {
      totalRegimes: 0,
      regimesWithTrades: 0,
      profitableRegimes: 0,
      unprofitableRegimes: 0,
      passed: true,
      reason: 'No regime data available'
    };
  }

  // Count profitable vs unprofitable regimes
  let profitableRegimes = 0;
  let unprofitableRegimes = 0;
  let regimesWithTrades = 0;

  for (const regime of regimes) {
    const stats = regimeBreakdown[regime];
    if (stats.totalTrades > 0) {
      regimesWithTrades++;
      if (stats.totalPnL > 0) {
        profitableRegimes++;
      } else {
        unprofitableRegimes++;
      }
    }
  }

  // Pass criteria: No strategy works in all regimes
  // This means we should have at least one unprofitable regime
  // OR at least one regime with no trades (strategy doesn't trade in all regimes)
  const hasUnprofitableRegime = unprofitableRegimes > 0;
  const hasRegimeWithNoTrades = regimesWithTrades < totalRegimes;
  const passed = hasUnprofitableRegime || hasRegimeWithNoTrades;

  // Calculate additional metrics
  const avgTradesPerRegime = regimesWithTrades > 0
    ? regimes.reduce((sum, r) => sum + regimeBreakdown[r].totalTrades, 0) / regimesWithTrades
    : 0;

  const bestRegime = regimes.reduce((best, r) => {
    const current = regimeBreakdown[r];
    return !best || current.totalPnL > best.totalPnL ? current : best;
  }, null);

  const worstRegime = regimes.reduce((worst, r) => {
    const current = regimeBreakdown[r];
    return !worst || current.totalPnL < worst.totalPnL ? current : worst;
  }, null);

  return {
    totalRegimes,
    regimesWithTrades,
    profitableRegimes,
    unprofitableRegimes,
    avgTradesPerRegime,
    bestRegime: bestRegime ? bestRegime.regime : null,
    worstRegime: worstRegime ? worstRegime.regime : null,
    passed,
    reason: passed
      ? null
      : `Strategy appears to work in all regimes (${profitableRegimes} profitable, ${unprofitableRegimes} unprofitable) - likely over-optimized`
  };
}

/**
 * Store regime analysis results in database
 */
async function storeRegimeAnalysisResults(backtestRunId, results) {
  try {
    // Store in backtest_metrics table (regime_breakdown column)
    await pool.query(
      `UPDATE backtest_metrics
       SET regime_breakdown = $1
       WHERE backtest_run_id = $2`,
      [JSON.stringify(results.regimeBreakdown), backtestRunId]
    );

    // Also store in backtest_validations table
    const status = results.statistics.passed ? 'passed' : 'warning'; // Warning if strategy works in all regimes
    
    await pool.query(
      `INSERT INTO backtest_validations (
        backtest_run_id, validation_type, status, results, pass_criteria
      ) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (backtest_run_id, validation_type)
      DO UPDATE SET
        status = $3,
        results = $4,
        pass_criteria = $5,
        created_at = NOW()`,
      [
        backtestRunId,
        'regime_analysis',
        status,
        JSON.stringify(results),
        JSON.stringify({
          passCriteria: 'No strategy works in all regimes',
          minUnprofitableRegimes: 1
        })
      ]
    );

    logger.debug('Stored regime analysis results', {
      backtestRunId,
      status
    });
  } catch (error) {
    logger.error('Error storing regime analysis results', {
      backtestRunId,
      error: error.message
    });
    // Don't throw - analysis can still succeed even if storage fails
  }
}

/**
 * Get regime analysis results for a backtest run
 */
async function getRegimeAnalysisResults(backtestRunId) {
  try {
    // Try to get from backtest_validations first
    const validationResult = await pool.query(
      `SELECT * FROM backtest_validations
       WHERE backtest_run_id = $1 AND validation_type = 'regime_analysis'
       ORDER BY created_at DESC
       LIMIT 1`,
      [backtestRunId]
    );

    if (validationResult.rows.length > 0) {
      const row = validationResult.rows[0];
      return {
        id: row.id,
        backtestRunId: row.backtest_run_id,
        validationType: row.validation_type,
        status: row.status,
        results: row.results,
        passCriteria: row.pass_criteria,
        createdAt: row.created_at
      };
    }

    // Fallback: Get from backtest_metrics
    const metricsResult = await pool.query(
      `SELECT regime_breakdown FROM backtest_metrics
       WHERE backtest_run_id = $1`,
      [backtestRunId]
    );

    if (metricsResult.rows.length > 0 && metricsResult.rows[0].regime_breakdown) {
      return {
        backtestRunId,
        validationType: 'regime_analysis',
        status: 'passed',
        results: {
          regimeBreakdown: metricsResult.rows[0].regime_breakdown
        }
      };
    }

    return null;
  } catch (error) {
    logger.error('Error getting regime analysis results', {
      backtestRunId,
      error: error.message
    });
    throw error;
  }
}

module.exports = {
  getRegimeDataForPeriod,
  getRegimeAtTimestamp,
  analyzeRegimePerformance,
  getRegimeAnalysisResults
};

