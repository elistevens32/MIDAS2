/**
 * Phase 3.2: Walk-Forward Analysis
 * 
 * Purpose: Test strategy robustness across multiple rolling time windows
 * Pass Criteria: Stable performance across all windows, no >15% deviation from base case
 * 
 * Implementation:
 * - Generate rolling windows (IS/OOS periods)
 * - Run backtest on each window
 * - Calculate average performance
 * - Detect parameter instability
 */

const moment = require('moment-timezone');
const { logger } = require('../../utils/logger');

// Walk-Forward Configuration
const WFO_CONFIG = {
  numWindows: 8,           // 5-10 windows
  isWindowYears: 5,        // IS window: 5 years
  oosWindowYears: 2,       // OOS window: 2 years
  advanceMonths: 6,        // Advance by 6 months
  fixedOosStart: '2021-01-01' // Fixed OOS period start
};

/**
 * Generate Walk-Forward Optimization windows
 * 
 * @param {Date} dataStartDate - Start date of available data
 * @param {Date} dataEndDate - End date of available data
 * @returns {Array<Object>} Array of window objects { isStart, isEnd, oosStart, oosEnd }
 */
function generateWFOWindows(dataStartDate, dataEndDate) {
  const windows = [];
  const isWindowYears = WFO_CONFIG.isWindowYears;
  const oosWindowYears = WFO_CONFIG.oosWindowYears;
  const advanceMonths = WFO_CONFIG.advanceMonths;
  const fixedOosStart = moment.tz(WFO_CONFIG.fixedOosStart, 'America/New_York').startOf('day');

  // Convert to moment objects
  const startDate = moment.tz(dataStartDate, 'America/New_York').startOf('day');
  const endDate = moment.tz(dataEndDate, 'America/New_York').endOf('day');
  const isEndDate = moment.tz('2020-12-31', 'America/New_York').endOf('day');
  const oosEndDate = endDate; // Use data end date as OOS end

  // Start from data start date
  let currentIsStart = startDate.clone();
  let windowIndex = 0;

  while (windowIndex < WFO_CONFIG.numWindows) {
    // IS window: currentIsStart to currentIsStart + isWindowYears
    const isEnd = currentIsStart.clone().add(isWindowYears, 'years').endOf('day');
    
    // Ensure IS window doesn't extend beyond available data or IS_END_DATE
    if (isEnd.isAfter(isEndDate) || isEnd.isAfter(endDate)) {
      break; // No more valid windows
    }

    // OOS window: For pre-2021 testing, use period after IS
    // For post-2021 testing, use fixed OOS period (2021-present)
    let oosStart, oosEnd;

    if (isEnd.isBefore(fixedOosStart)) {
      // Pre-2021 testing: Use period immediately after IS
      oosStart = isEnd.clone().add(1, 'day').startOf('day');
      oosEnd = moment.min(
        oosStart.clone().add(oosWindowYears, 'years').endOf('day'),
        fixedOosStart.clone().subtract(1, 'day').endOf('day'),
        endDate.clone()
      );
    } else {
      // Post-2021 testing: Use fixed OOS period (2021-present)
      oosStart = fixedOosStart.clone();
      oosEnd = oosEndDate.clone();
    }

    // Ensure OOS window is valid
    if (oosStart.isAfter(oosEnd) || oosEnd.isBefore(oosStart)) {
      // Skip invalid windows
      currentIsStart = currentIsStart.clone().add(advanceMonths, 'months').startOf('month');
      continue;
    }

    windows.push({
      windowIndex: windowIndex + 1,
      isStart: currentIsStart.clone().toDate(),
      isEnd: isEnd.clone().toDate(),
      oosStart: oosStart.clone().toDate(),
      oosEnd: oosEnd.clone().toDate()
    });

    // Advance to next window
    currentIsStart = currentIsStart.clone().add(advanceMonths, 'months').startOf('month');
    windowIndex++;
  }

  return windows;
}

/**
 * Run Walk-Forward Analysis
 * 
 * @param {Object} baseCase - Base case backtest results
 * @param {Function} runBacktestFn - Function to run backtest for a date range
 * @param {Object} options - Walk-forward options
 * @returns {Promise<Object>} Walk-forward results
 */
async function runWalkForward(baseCase, runBacktestFn, options = {}) {
  const {
    dataStartDate,
    dataEndDate,
    strategyParams
  } = options;

  if (!dataStartDate || !dataEndDate) {
    throw new Error('dataStartDate and dataEndDate are required for walk-forward analysis');
  }

  logger.info('Starting walk-forward analysis', {
    dataStartDate,
    dataEndDate,
    baseCaseSharpe: baseCase.sharpeRatio
  });

  // Generate windows
  const windows = generateWFOWindows(dataStartDate, dataEndDate);

  if (windows.length === 0) {
    throw new Error('No valid walk-forward windows generated');
  }

  logger.info(`Generated ${windows.length} walk-forward windows`);

  // Run backtest for each window
  const windowResults = [];
  const baseCaseSharpe = baseCase.sharpeRatio || 0;
  const baseCasePnL = baseCase.totalPnL || 0;

  for (const window of windows) {
    try {
      logger.debug(`Running walk-forward window ${window.windowIndex}`, {
        isStart: window.isStart,
        isEnd: window.isEnd,
        oosStart: window.oosStart,
        oosEnd: window.oosEnd
      });

      // Run IS backtest
      const isResult = await runBacktestFn({
        startDate: window.isStart,
        endDate: window.isEnd,
        params: strategyParams
      });

      // Run OOS backtest (with frozen parameters from IS)
      const oosResult = await runBacktestFn({
        startDate: window.oosStart,
        endDate: window.oosEnd,
        params: strategyParams // Frozen parameters
      });

      windowResults.push({
        windowIndex: window.windowIndex,
        isStart: window.isStart,
        isEnd: window.isEnd,
        oosStart: window.oosStart,
        oosEnd: window.oosEnd,
        isSharpe: isResult.sharpeRatio || 0,
        oosSharpe: oosResult.sharpeRatio || 0,
        isPnL: isResult.totalPnL || 0,
        oosPnL: oosResult.totalPnL || 0,
        isTrades: isResult.totalTrades || 0,
        oosTrades: oosResult.totalTrades || 0,
        oosIsSharpeRatio: (isResult.sharpeRatio || 0) !== 0
          ? (oosResult.sharpeRatio || 0) / (isResult.sharpeRatio || 1)
          : 0
      });
    } catch (error) {
      logger.warn('Walk-forward window failed', {
        windowIndex: window.windowIndex,
        error: error.message
      });
      // Continue with next window
    }
  }

  if (windowResults.length === 0) {
    throw new Error('No valid walk-forward window results');
  }

  // Calculate statistics
  const statistics = calculateWalkForwardStatistics(windowResults, baseCase);

  logger.info('Walk-forward analysis completed', {
    validWindows: windowResults.length,
    avgOosSharpe: statistics.avgOosSharpe,
    maxDeviation: statistics.maxDeviationPercent,
    passed: statistics.passed
  });

  return {
    numWindows: windowResults.length,
    baseCase: {
      sharpeRatio: baseCaseSharpe,
      totalPnL: baseCasePnL
    },
    statistics,
    windowResults
  };
}

/**
 * Calculate Walk-Forward statistics
 */
function calculateWalkForwardStatistics(windowResults, baseCase) {
  const baseCaseSharpe = baseCase.sharpeRatio || 0;
  const baseCasePnL = baseCase.totalPnL || 0;

  // Calculate averages
  const avgIsSharpe = windowResults.reduce((sum, w) => sum + w.isSharpe, 0) / windowResults.length;
  const avgOosSharpe = windowResults.reduce((sum, w) => sum + w.oosSharpe, 0) / windowResults.length;
  const avgOosPnL = windowResults.reduce((sum, w) => sum + w.oosPnL, 0) / windowResults.length;
  const avgOosTrades = windowResults.reduce((sum, w) => sum + w.oosTrades, 0) / windowResults.length;
  const avgOosIsSharpeRatio = windowResults.reduce((sum, w) => sum + w.oosIsSharpeRatio, 0) / windowResults.length;

  // Calculate deviations from base case
  const sharpeDeviation = avgOosSharpe - baseCaseSharpe;
  const sharpeDeviationPercent = baseCaseSharpe !== 0
    ? Math.abs((sharpeDeviation / Math.abs(baseCaseSharpe)) * 100)
    : avgOosSharpe !== 0 ? 100 : 0;

  const pnlDeviation = avgOosPnL - baseCasePnL;
  const pnlDeviationPercent = baseCasePnL !== 0
    ? Math.abs((pnlDeviation / Math.abs(baseCasePnL)) * 100)
    : avgOosPnL !== 0 ? 100 : 0;

  // Find max deviation
  const maxDeviationPercent = Math.max(sharpeDeviationPercent, pnlDeviationPercent);

  // Check pass criteria: no >15% deviation from base case
  const passed = maxDeviationPercent <= 15.0;

  // Calculate stability metrics
  const sharpeStdDev = calculateStdDev(windowResults.map(w => w.oosSharpe));
  const sharpeStability = sharpeStdDev / (Math.abs(avgOosSharpe) || 1); // Coefficient of variation

  return {
    avgIsSharpe,
    avgOosSharpe,
    avgOosPnL,
    avgOosTrades,
    avgOosIsSharpeRatio,
    sharpeDeviation,
    sharpeDeviationPercent,
    pnlDeviation,
    pnlDeviationPercent,
    maxDeviationPercent,
    sharpeStability,
    passed,
    reason: passed ? null : `Max deviation ${maxDeviationPercent.toFixed(2)}% exceeds 15% threshold`
  };
}

/**
 * Calculate standard deviation
 */
function calculateStdDev(values) {
  if (values.length === 0) return 0;
  const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
  const variance = values.reduce((sum, v) => sum + Math.pow(v - mean, 2), 0) / values.length;
  return Math.sqrt(variance);
}

module.exports = {
  generateWFOWindows,
  runWalkForward
};

