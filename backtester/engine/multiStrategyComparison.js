/**
 * Multi-Strategy Comparison Module
 * 
 * Phase 5 - Feature 5.14: Multi-Strategy Comparison (Advanced)
 * 
 * **Purpose:** Compare 2-3 strategies side-by-side to identify which performs best
 *              in different regimes or time periods
 * **Why It's Elite:** Enables deep analysis of strategy performance across different
 *                     market conditions and time periods
 * 
 * **Key Features:**
 * - Overlay multiple equity curves on same chart
 * - Color-code each strategy
 * - Side-by-side metrics comparison table
 * - Highlight periods where one strategy outperforms others
 * - Regime-specific performance comparison
 * - Time-period performance comparison
 * 
 * **Usage:**
 * - Select 2-3 strategies to compare
 * - Overlay equity curves with different colors
 * - Compare metrics side-by-side
 * - Identify outperformance periods
 * 
 * @module backtester/engine/multiStrategyComparison
 */

const { logger } = require('../../utils/logger');

/**
 * Color palette for strategy comparison
 * Provides distinct colors for up to 3 strategies
 */
const STRATEGY_COLORS = [
  '#1f77b4', // Blue
  '#ff7f0e', // Orange
  '#2ca02c'  // Green
];

/**
 * Compare multiple strategy backtest results
 * 
 * Compares 2-3 strategies side-by-side with:
 * - Overlaid equity curves
 * - Side-by-side metrics
 * - Outperformance periods
 * - Regime-specific breakdown
 * 
 * @param {Array<Object>} strategyResults - Array of strategy backtest results:
 *   - { strategyId, strategyName, equityCurve, trades, metrics }
 * @param {Object} options - Comparison options:
 *   - { normalizeToStart: boolean (default: true) - Normalize all curves to same starting equity }
 *   - { highlightOutperformance: boolean (default: true) - Highlight outperformance periods }
 * @returns {Object} Comparison result: { strategies, equityCurves, metrics, outperformance, regimeBreakdown }
 */
function compareStrategies(strategyResults, options = {}) {
  const {
    normalizeToStart = true,
    highlightOutperformance = true
  } = options;
  
  if (!strategyResults || strategyResults.length < 2) {
    throw new Error('Multi-strategy comparison requires at least 2 strategies');
  }
  
  if (strategyResults.length > 3) {
    logger.warn('Multi-strategy comparison with more than 3 strategies - consider limiting to 2-3 for clarity');
  }
  
  // Prepare strategy data with colors
  const strategies = strategyResults.map((result, index) => ({
    strategyId: result.strategyId,
    strategyName: result.strategyName,
    color: STRATEGY_COLORS[index % STRATEGY_COLORS.length],
    equityCurve: result.equityCurve || [],
    trades: result.trades || [],
    metrics: result.metrics || {}
  }));
  
  // Normalize equity curves to same starting point if requested
  let normalizedEquityCurves = strategies.map(s => s.equityCurve);
  
  if (normalizeToStart) {
    normalizedEquityCurves = normalizeEquityCurves(strategies.map(s => s.equityCurve));
  }
  
  // Create overlaid equity curves (aligned by timestamp)
  const overlaidCurves = createOverlaidEquityCurves(strategies, normalizedEquityCurves);
  
  // Calculate side-by-side metrics comparison
  const metricsComparison = calculateMetricsComparison(strategies);
  
  // Identify outperformance periods
  let outperformance = null;
  if (highlightOutperformance) {
    outperformance = identifyOutperformancePeriods(strategies, normalizedEquityCurves);
  }
  
  // Regime-specific performance breakdown
  const regimeBreakdown = calculateRegimeBreakdown(strategies);
  
  logger.info('Multi-strategy comparison completed', {
    numStrategies: strategies.length,
    strategies: strategies.map(s => s.strategyName)
  });
  
  return {
    strategies: strategies.map((s, i) => ({
      ...s,
      equityCurve: normalizedEquityCurves[i]
    })),
    overlaidCurves,
    metricsComparison,
    outperformance,
    regimeBreakdown
  };
}

/**
 * Normalize equity curves to same starting equity
 * 
 * @param {Array<Array<Object>>} equityCurves - Array of equity curves
 * @returns {Array<Array<Object>>} Normalized equity curves
 */
function normalizeEquityCurves(equityCurves) {
  if (!equityCurves || equityCurves.length === 0) {
    return [];
  }
  
  // Find minimum starting equity
  const startingEquities = equityCurves.map(curve => {
    if (!curve || curve.length === 0) return 100000;
    return curve[0].equity || 100000;
  });
  
  const minStartingEquity = Math.min(...startingEquities);
  
  // Normalize each curve
  return equityCurves.map(curve => {
    if (!curve || curve.length === 0) return [];
    
    const startingEquity = curve[0].equity || minStartingEquity;
    const normalizationFactor = minStartingEquity / startingEquity;
    
    return curve.map(point => ({
      ...point,
      equity: point.equity * normalizationFactor
    }));
  });
}

/**
 * Create overlaid equity curves aligned by timestamp
 * 
 * @param {Array<Object>} strategies - Strategy data with colors
 * @param {Array<Array<Object>>} normalizedCurves - Normalized equity curves
 * @returns {Array<Object>} Overlaid curves: [{ timestamp, [strategyId]: equity }]
 */
function createOverlaidEquityCurves(strategies, normalizedCurves) {
  // Collect all unique timestamps
  const allTimestamps = new Set();
  
  for (const curve of normalizedCurves) {
    for (const point of curve) {
      allTimestamps.add(point.timestamp);
    }
  }
  
  const sortedTimestamps = Array.from(allTimestamps).sort((a, b) => a - b);
  
  // Create overlaid structure
  const overlaid = [];
  
  for (const timestamp of sortedTimestamps) {
    const point = { timestamp };
    
    for (let i = 0; i < strategies.length; i++) {
      const strategy = strategies[i];
      const curve = normalizedCurves[i];
      
      // Find equity at this timestamp (or interpolate)
      const equityPoint = findEquityAtTimestamp(curve, timestamp);
      if (equityPoint !== null) {
        point[strategy.strategyId] = equityPoint.equity;
        point[`${strategy.strategyId}_color`] = strategy.color;
        point[`${strategy.strategyId}_name`] = strategy.strategyName;
      }
    }
    
    overlaid.push(point);
  }
  
  return overlaid;
}

/**
 * Find equity at specific timestamp (with interpolation if needed)
 * 
 * @param {Array<Object>} equityCurve - Equity curve
 * @param {number} timestamp - Target timestamp
 * @returns {Object|null} Equity point or null
 */
function findEquityAtTimestamp(equityCurve, timestamp) {
  if (!equityCurve || equityCurve.length === 0) {
    return null;
  }
  
  // Exact match
  const exactMatch = equityCurve.find(p => p.timestamp === timestamp);
  if (exactMatch) {
    return exactMatch;
  }
  
  // Find surrounding points for interpolation
  let before = null;
  let after = null;
  
  for (let i = 0; i < equityCurve.length; i++) {
    const point = equityCurve[i];
    if (point.timestamp < timestamp) {
      before = point;
    } else if (point.timestamp > timestamp && !after) {
      after = point;
      break;
    }
  }
  
  // If we have both before and after, interpolate
  if (before && after) {
    const timeDiff = after.timestamp - before.timestamp;
    const equityDiff = after.equity - before.equity;
    const timeRatio = (timestamp - before.timestamp) / timeDiff;
    
    return {
      timestamp,
      equity: before.equity + (equityDiff * timeRatio)
    };
  }
  
  // Return closest point
  return before || after;
}

/**
 * Calculate side-by-side metrics comparison
 * 
 * @param {Array<Object>} strategies - Strategy data
 * @returns {Object} Metrics comparison: { [strategyId]: { metrics }, best: { [metric]: strategyId } }
 */
function calculateMetricsComparison(strategies) {
  const comparison = {
    strategies: {},
    best: {}
  };
  
  // Extract metrics for each strategy
  for (const strategy of strategies) {
    const metrics = strategy.metrics || {};
    comparison.strategies[strategy.strategyId] = {
      strategyName: strategy.strategyName,
      color: strategy.color,
      cagr: metrics.cagr || 0,
      sharpeRatio: metrics.sharpeRatio || 0,
      maxDrawdown: metrics.maxDrawdown || 0,
      winRate: metrics.winRate || 0,
      totalTrades: metrics.totalTrades || 0,
      totalReturn: metrics.totalReturn || 0,
      finalEquity: metrics.finalEquity || 0
    };
  }
  
  // Find best strategy for each metric
  const metricNames = ['cagr', 'sharpeRatio', 'winRate', 'totalReturn'];
  
  for (const metric of metricNames) {
    let bestValue = null;
    let bestStrategyId = null;
    
    for (const strategyId in comparison.strategies) {
      const value = comparison.strategies[strategyId][metric];
      if (value !== null && value !== undefined) {
        if (bestValue === null || value > bestValue) {
          bestValue = value;
          bestStrategyId = strategyId;
        }
      }
    }
    
    if (bestStrategyId) {
      comparison.best[metric] = bestStrategyId;
    }
  }
  
  // For maxDrawdown, lower is better
  let bestDD = null;
  let bestDDStrategyId = null;
  for (const strategyId in comparison.strategies) {
    const dd = comparison.strategies[strategyId].maxDrawdown;
    if (dd !== null && dd !== undefined) {
      if (bestDD === null || dd < bestDD) {
        bestDD = dd;
        bestDDStrategyId = strategyId;
      }
    }
  }
  if (bestDDStrategyId) {
    comparison.best.maxDrawdown = bestDDStrategyId;
  }
  
  return comparison;
}

/**
 * Identify periods where one strategy outperforms others
 * 
 * @param {Array<Object>} strategies - Strategy data
 * @param {Array<Array<Object>>} normalizedCurves - Normalized equity curves
 * @returns {Array<Object>} Outperformance periods: [{ start, end, winner: strategyId, margin }]
 */
function identifyOutperformancePeriods(strategies, normalizedCurves) {
  if (strategies.length < 2 || normalizedCurves.length < 2) {
    return [];
  }
  
  // Align curves by timestamp
  const allTimestamps = new Set();
  for (const curve of normalizedCurves) {
    for (const point of curve) {
      allTimestamps.add(point.timestamp);
    }
  }
  
  const sortedTimestamps = Array.from(allTimestamps).sort((a, b) => a - b);
  
  const outperformancePeriods = [];
  let currentWinner = null;
  let periodStart = null;
  let minMargin = 0.05; // 5% margin to consider outperformance
  
  for (const timestamp of sortedTimestamps) {
    // Get equity for each strategy at this timestamp
    const equities = {};
    for (let i = 0; i < strategies.length; i++) {
      const equityPoint = findEquityAtTimestamp(normalizedCurves[i], timestamp);
      if (equityPoint) {
        equities[strategies[i].strategyId] = equityPoint.equity;
      }
    }
    
    // Find winner (highest equity)
    let winner = null;
    let maxEquity = -Infinity;
    
    for (const strategyId in equities) {
      if (equities[strategyId] > maxEquity) {
        maxEquity = equities[strategyId];
        winner = strategyId;
      }
    }
    
    // Check if winner is significantly ahead (outperformance)
    if (winner) {
      let isSignificantOutperformance = false;
      for (const strategyId in equities) {
        if (strategyId !== winner) {
          const margin = (equities[winner] - equities[strategyId]) / equities[strategyId];
          if (margin >= minMargin) {
            isSignificantOutperformance = true;
            break;
          }
        }
      }
      
      if (isSignificantOutperformance) {
        if (currentWinner !== winner) {
          // New winner - close previous period and start new one
          if (currentWinner && periodStart) {
            outperformancePeriods.push({
              start: periodStart,
              end: timestamp,
              winner: currentWinner,
              winnerName: strategies.find(s => s.strategyId === currentWinner)?.strategyName
            });
          }
          
          currentWinner = winner;
          periodStart = timestamp;
        }
      } else {
        // No significant outperformance - close period if exists
        if (currentWinner && periodStart) {
          outperformancePeriods.push({
            start: periodStart,
            end: timestamp,
            winner: currentWinner,
            winnerName: strategies.find(s => s.strategyId === currentWinner)?.strategyName
          });
          currentWinner = null;
          periodStart = null;
        }
      }
    }
  }
  
  // Close final period if exists
  if (currentWinner && periodStart) {
    const lastTimestamp = sortedTimestamps[sortedTimestamps.length - 1];
    outperformancePeriods.push({
      start: periodStart,
      end: lastTimestamp,
      winner: currentWinner,
      winnerName: strategies.find(s => s.strategyId === currentWinner)?.strategyName
    });
  }
  
  return outperformancePeriods;
}

/**
 * Calculate regime-specific performance breakdown for comparison
 * 
 * @param {Array<Object>} strategies - Strategy data with trades
 * @returns {Object} Regime breakdown: { [regime]: { [strategyId]: { pnl, trades, winRate } } }
 */
function calculateRegimeBreakdown(strategies) {
  const regimeBreakdown = {};
  
  for (const strategy of strategies) {
    const trades = strategy.trades || [];
    
    for (const trade of trades) {
      const regime = trade.regime || 'UNKNOWN';
      
      if (!regimeBreakdown[regime]) {
        regimeBreakdown[regime] = {};
      }
      
      if (!regimeBreakdown[regime][strategy.strategyId]) {
        regimeBreakdown[regime][strategy.strategyId] = {
          strategyName: strategy.strategyName,
          color: strategy.color,
          totalPnl: 0,
          tradeCount: 0,
          winningTrades: 0
        };
      }
      
      const regimeData = regimeBreakdown[regime][strategy.strategyId];
      regimeData.totalPnl += trade.pnl || 0;
      regimeData.tradeCount += 1;
      if (trade.pnl > 0) {
        regimeData.winningTrades += 1;
      }
    }
  }
  
  // Calculate win rates
  for (const regime in regimeBreakdown) {
    for (const strategyId in regimeBreakdown[regime]) {
      const data = regimeBreakdown[regime][strategyId];
      data.winRate = data.tradeCount > 0 ? data.winningTrades / data.tradeCount : 0;
      data.avgPnl = data.tradeCount > 0 ? data.totalPnl / data.tradeCount : 0;
    }
  }
  
  return regimeBreakdown;
}

/**
 * Format comparison data for API response
 * 
 * @param {Object} comparisonResult - Result from compareStrategies()
 * @returns {Object} Formatted comparison data
 */
function formatComparisonData(comparisonResult) {
  return {
    strategies: comparisonResult.strategies.map(s => ({
      strategyId: s.strategyId,
      strategyName: s.strategyName,
      color: s.color,
      metrics: s.metrics
    })),
    overlaidCurves: comparisonResult.overlaidCurves,
    metricsComparison: comparisonResult.metricsComparison,
    outperformance: comparisonResult.outperformance,
    regimeBreakdown: comparisonResult.regimeBreakdown
  };
}

module.exports = {
  compareStrategies,
  normalizeEquityCurves,
  createOverlaidEquityCurves,
  calculateMetricsComparison,
  identifyOutperformancePeriods,
  calculateRegimeBreakdown,
  formatComparisonData,
  STRATEGY_COLORS
};

