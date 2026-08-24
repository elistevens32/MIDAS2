/**
 * Out-of-Sample Decay Detector Module
 * 
 * Phase 4 - Feature 5.3: Out-of-Sample Decay Detector
 * 
 * **Purpose:** Auto-flag if OOS performance drops >20% compared to IS performance
 * **Why:** Critical for detecting strategy decay and preventing deployment of dying strategies
 * 
 * **Key Features:**
 * - Splits backtest data into in-sample (IS) and out-of-sample (OOS) periods
 * - Calculates performance metrics for both periods
 * - Detects decay when OOS performance drops >20% vs IS
 * - Supports multiple decay thresholds (warning, critical)
 * - Provides detailed decay analysis
 * 
 * **Decay Detection:**
 * - Sharpe Ratio decay
 * - Win Rate decay
 * - Profit Factor decay
 * - R-Multiple decay
 * - Overall performance decay
 * 
 * **Alert Thresholds:**
 * - Warning: OOS performance < 80% of IS (20% decay)
 * - Critical: OOS performance < 60% of IS (40% decay)
 * 
 * @module backtester/engine/outOfSampleDecayDetector
 */

const { logger } = require('../../utils/logger');

/**
 * Default decay thresholds
 */
const DECAY_THRESHOLDS = {
  WARNING: 0.20, // 20% decay (OOS < 80% of IS)
  CRITICAL: 0.40, // 40% decay (OOS < 60% of IS)
  MIN_OOS_RATIO: 0.25 // Minimum 25% of data must be OOS
};

/**
 * Split backtest data into in-sample and out-of-sample periods
 * 
 * Uses a configurable split ratio (default: 70% IS, 30% OOS)
 * 
 * @param {Array} trades - Array of trade objects
 * @param {Object} options - Options:
 *   - { number } isRatio - In-sample ratio (default: 0.7)
 *   - { number } oosRatio - Out-of-sample ratio (default: 0.3)
 *   - { Date } splitDate - Explicit split date (optional)
 * @returns {Object} { isTrades, oosTrades, splitDate }
 */
function splitInSampleOutOfSample(trades, options = {}) {
  const {
    isRatio = 0.7,
    oosRatio = 0.3,
    splitDate = null
  } = options;
  
  if (!trades || trades.length === 0) {
    return {
      isTrades: [],
      oosTrades: [],
      splitDate: null,
      error: 'No trades provided'
    };
  }
  
  // Sort trades by entry time
  const sortedTrades = [...trades].sort((a, b) => {
    const aTime = a.entryTime || a.timestamp || 0;
    const bTime = b.entryTime || b.timestamp || 0;
    return aTime - bTime;
  });
  
  // Use explicit split date if provided
  if (splitDate) {
    const splitTimestamp = new Date(splitDate).getTime();
    return {
      isTrades: sortedTrades.filter(t => {
        const tradeTime = t.entryTime || t.timestamp || 0;
        return tradeTime < splitTimestamp;
      }),
      oosTrades: sortedTrades.filter(t => {
        const tradeTime = t.entryTime || t.timestamp || 0;
        return tradeTime >= splitTimestamp;
      }),
      splitDate: splitDate
    };
  }
  
  // Calculate split index based on ratio
  const splitIndex = Math.floor(sortedTrades.length * isRatio);
  
  // Ensure minimum OOS size
  const minOosSize = Math.max(1, Math.floor(sortedTrades.length * DECAY_THRESHOLDS.MIN_OOS_RATIO));
  const actualSplitIndex = Math.min(splitIndex, sortedTrades.length - minOosSize);
  
  const isTrades = sortedTrades.slice(0, actualSplitIndex);
  const oosTrades = sortedTrades.slice(actualSplitIndex);
  
  // Get split date (entry time of first OOS trade)
  const splitDateFromTrades = oosTrades.length > 0
    ? (oosTrades[0].entryTime || oosTrades[0].timestamp)
    : null;
  
  return {
    isTrades,
    oosTrades,
    splitDate: splitDateFromTrades ? new Date(splitDateFromTrades) : null
  };
}

/**
 * Calculate performance metrics for a set of trades
 * 
 * @param {Array} trades - Array of trade objects
 * @returns {Object} Performance metrics
 */
function calculatePerformanceMetrics(trades) {
  if (!trades || trades.length === 0) {
    return {
      totalTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      winRate: 0,
      totalPnL: 0,
      avgWin: 0,
      avgLoss: 0,
      profitFactor: 0,
      sharpeRatio: 0,
      avgRMultiple: 0,
      maxDrawdown: 0
    };
  }
  
  const winningTrades = trades.filter(t => (t.pnl || t.realizedPnl || 0) > 0);
  const losingTrades = trades.filter(t => (t.pnl || t.realizedPnl || 0) < 0);
  
  const totalPnL = trades.reduce((sum, t) => sum + (t.pnl || t.realizedPnl || 0), 0);
  const totalWins = winningTrades.reduce((sum, t) => sum + (t.pnl || t.realizedPnl || 0), 0);
  const totalLosses = Math.abs(losingTrades.reduce((sum, t) => sum + (t.pnl || t.realizedPnl || 0), 0));
  
  const winRate = trades.length > 0 ? winningTrades.length / trades.length : 0;
  const avgWin = winningTrades.length > 0 ? totalWins / winningTrades.length : 0;
  const avgLoss = losingTrades.length > 0 ? totalLosses / losingTrades.length : 0;
  const profitFactor = totalLosses > 0 ? totalWins / totalLosses : (totalWins > 0 ? Infinity : 0);
  
  // Calculate Sharpe Ratio (simplified - using returns)
  const returns = trades.map(t => {
    const pnl = t.pnl || t.realizedPnl || 0;
    const entryPrice = t.entryPrice || 1;
    return pnl / entryPrice; // Return as fraction
  });
  
  const avgReturn = returns.length > 0
    ? returns.reduce((sum, r) => sum + r, 0) / returns.length
    : 0;
  
  const variance = returns.length > 1
    ? returns.reduce((sum, r) => sum + Math.pow(r - avgReturn, 2), 0) / (returns.length - 1)
    : 0;
  
  const stdDev = Math.sqrt(variance);
  const sharpeRatio = stdDev > 0 ? avgReturn / stdDev : 0;
  
  // Calculate average R-Multiple (if available)
  const rMultiples = trades
    .map(t => t.rMultiple || t.r_multiple)
    .filter(r => r !== null && r !== undefined && !isNaN(r));
  
  const avgRMultiple = rMultiples.length > 0
    ? rMultiples.reduce((sum, r) => sum + r, 0) / rMultiples.length
    : 0;
  
  // Calculate max drawdown (simplified - using cumulative P&L)
  let cumulativePnL = 0;
  let peak = 0;
  let maxDrawdown = 0;
  
  for (const trade of trades) {
    cumulativePnL += (trade.pnl || trade.realizedPnl || 0);
    if (cumulativePnL > peak) {
      peak = cumulativePnL;
    }
    const drawdown = peak - cumulativePnL;
    if (drawdown > maxDrawdown) {
      maxDrawdown = drawdown;
    }
  }
  
  return {
    totalTrades: trades.length,
    winningTrades: winningTrades.length,
    losingTrades: losingTrades.length,
    winRate,
    totalPnL,
    avgWin,
    avgLoss,
    profitFactor,
    sharpeRatio,
    avgRMultiple,
    maxDrawdown
  };
}

/**
 * Calculate decay percentage between IS and OOS metrics
 * 
 * @param {number} isValue - In-sample value
 * @param {number} oosValue - Out-of-sample value
 * @returns {number} Decay percentage (0-1, where 0.2 = 20% decay)
 */
function calculateDecayPercentage(isValue, oosValue) {
  if (isValue === 0 || isValue === null || isValue === undefined) {
    return 0;
  }
  
  if (oosValue === null || oosValue === undefined || isNaN(oosValue)) {
    return 1.0; // 100% decay if OOS value is missing
  }
  
  // Decay = (IS - OOS) / IS
  const decay = (isValue - oosValue) / Math.abs(isValue);
  
  // Clamp to 0-1 range
  return Math.max(0, Math.min(1, decay));
}

/**
 * Detect out-of-sample decay
 * 
 * Compares OOS performance to IS performance and flags decay if >20%
 * 
 * @param {Object} backtestResult - Backtest result object with trades
 * @param {Object} options - Options:
 *   - { number } isRatio - In-sample ratio (default: 0.7)
 *   - { number } warningThreshold - Warning threshold (default: 0.20)
 *   - { number } criticalThreshold - Critical threshold (default: 0.40)
 *   - { Date } splitDate - Explicit split date (optional)
 * @returns {Object} Decay detection result
 */
function detectOutOfSampleDecay(backtestResult, options = {}) {
  const {
    isRatio = 0.7,
    warningThreshold = DECAY_THRESHOLDS.WARNING,
    criticalThreshold = DECAY_THRESHOLDS.CRITICAL,
    splitDate = null
  } = options;
  
  try {
    // Extract trades from backtest result
    const trades = backtestResult.trades || backtestResult.allTrades || [];
    
    if (trades.length === 0) {
      return {
        decayDetected: false,
        error: 'No trades in backtest result',
        isMetrics: null,
        oosMetrics: null,
        decayAnalysis: null
      };
    }
    
    // Split into IS and OOS
    const split = splitInSampleOutOfSample(trades, { isRatio, splitDate });
    
    if (split.error || split.isTrades.length === 0 || split.oosTrades.length === 0) {
      return {
        decayDetected: false,
        error: split.error || 'Insufficient data for IS/OOS split',
        isMetrics: null,
        oosMetrics: null,
        decayAnalysis: null
      };
    }
    
    // Calculate metrics for IS and OOS
    const isMetrics = calculatePerformanceMetrics(split.isTrades);
    const oosMetrics = calculatePerformanceMetrics(split.oosTrades);
    
    // Calculate decay percentages for key metrics
    const sharpeDecay = calculateDecayPercentage(isMetrics.sharpeRatio, oosMetrics.sharpeRatio);
    const winRateDecay = calculateDecayPercentage(isMetrics.winRate, oosMetrics.winRate);
    const profitFactorDecay = calculateDecayPercentage(isMetrics.profitFactor, oosMetrics.profitFactor);
    const rMultipleDecay = isMetrics.avgRMultiple > 0
      ? calculateDecayPercentage(isMetrics.avgRMultiple, oosMetrics.avgRMultiple)
      : 0;
    
    // Calculate overall performance decay (weighted average)
    const overallDecay = (
      sharpeDecay * 0.4 +
      winRateDecay * 0.3 +
      profitFactorDecay * 0.2 +
      rMultipleDecay * 0.1
    );
    
    // Determine severity
    let severity = 'none';
    if (overallDecay >= criticalThreshold) {
      severity = 'critical';
    } else if (overallDecay >= warningThreshold) {
      severity = 'warning';
    }
    
    const decayDetected = severity !== 'none';
    
    // Build decay analysis
    const decayAnalysis = {
      overallDecay,
      severity,
      thresholds: {
        warning: warningThreshold,
        critical: criticalThreshold
      },
      metrics: {
        sharpe: {
          is: isMetrics.sharpeRatio,
          oos: oosMetrics.sharpeRatio,
          decay: sharpeDecay
        },
        winRate: {
          is: isMetrics.winRate,
          oos: oosMetrics.winRate,
          decay: winRateDecay
        },
        profitFactor: {
          is: isMetrics.profitFactor,
          oos: oosMetrics.profitFactor,
          decay: profitFactorDecay
        },
        rMultiple: {
          is: isMetrics.avgRMultiple,
          oos: oosMetrics.avgRMultiple,
          decay: rMultipleDecay
        }
      },
      splitInfo: {
        isTrades: split.isTrades.length,
        oosTrades: split.oosTrades.length,
        splitDate: split.splitDate
      }
    };
    
    logger.debug('OOS decay detection complete', {
      decayDetected,
      severity,
      overallDecay: (overallDecay * 100).toFixed(2) + '%',
      isTrades: split.isTrades.length,
      oosTrades: split.oosTrades.length
    });
    
    return {
      decayDetected,
      severity,
      isMetrics,
      oosMetrics,
      decayAnalysis
    };
    
  } catch (error) {
    logger.error('Error detecting OOS decay', {
      error: error.message,
      stack: error.stack
    });
    
    return {
      decayDetected: false,
      error: error.message,
      isMetrics: null,
      oosMetrics: null,
      decayAnalysis: null
    };
  }
}

/**
 * Generate decay alert message
 * 
 * @param {Object} decayResult - Decay detection result
 * @param {string} strategyName - Strategy name
 * @returns {Object} Alert message
 */
function generateDecayAlert(decayResult, strategyName = 'Strategy') {
  if (!decayResult.decayDetected) {
    return null;
  }
  
  const { decayAnalysis, isMetrics, oosMetrics } = decayResult;
  const { overallDecay, severity, metrics } = decayAnalysis;
  
  const title = severity === 'critical'
    ? `🚨 CRITICAL: ${strategyName} OOS Decay Detected`
    : `⚠️ WARNING: ${strategyName} OOS Decay Detected`;
  
  const message = `${strategyName} shows ${(overallDecay * 100).toFixed(1)}% performance decay in out-of-sample period.\n\n` +
    `IS Performance:\n` +
    `  - Sharpe: ${isMetrics.sharpeRatio.toFixed(2)}\n` +
    `  - Win Rate: ${(isMetrics.winRate * 100).toFixed(1)}%\n` +
    `  - Profit Factor: ${isMetrics.profitFactor.toFixed(2)}\n` +
    `  - Avg R-Multiple: ${isMetrics.avgRMultiple.toFixed(2)}\n\n` +
    `OOS Performance:\n` +
    `  - Sharpe: ${oosMetrics.sharpeRatio.toFixed(2)} (${(metrics.sharpe.decay * 100).toFixed(1)}% decay)\n` +
    `  - Win Rate: ${(oosMetrics.winRate * 100).toFixed(1)}% (${(metrics.winRate.decay * 100).toFixed(1)}% decay)\n` +
    `  - Profit Factor: ${oosMetrics.profitFactor.toFixed(2)} (${(metrics.profitFactor.decay * 100).toFixed(1)}% decay)\n` +
    `  - Avg R-Multiple: ${oosMetrics.avgRMultiple.toFixed(2)} (${(metrics.rMultiple.decay * 100).toFixed(1)}% decay)\n\n` +
    `Split: ${decayAnalysis.splitInfo.isTrades} IS trades, ${decayAnalysis.splitInfo.oosTrades} OOS trades`;
  
  return {
    title,
    message,
    severity,
    overallDecay,
    strategyName,
    decayAnalysis
  };
}

module.exports = {
  splitInSampleOutOfSample,
  calculatePerformanceMetrics,
  calculateDecayPercentage,
  detectOutOfSampleDecay,
  generateDecayAlert,
  DECAY_THRESHOLDS
};

