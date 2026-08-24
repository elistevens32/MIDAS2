/**
 * Strategy Blending Module
 * 
 * Phase 4 - Feature 5.1: Strategy Blending
 * 
 * **Purpose:** Combine 3–5 uncorrelated strategies with Kelly/vol-weighted sizing
 * **Why:** Diversification across uncorrelated strategies reduces risk and improves risk-adjusted returns
 * 
 * **Key Features:**
 * - Correlation analysis between strategies
 * - Kelly sizing for blended portfolio
 * - Volatility-weighted sizing
 * - Position sizing based on correlation
 * - Combined metrics calculation
 * 
 * **Blending Methods:**
 * 1. **Kelly Sizing:** Optimal position sizing based on win rate and payoff ratio
 * 2. **Vol-Weighted:** Size positions based on strategy volatility
 * 3. **Equal Weight:** Simple equal weighting (baseline)
 * 4. **Correlation-Adjusted:** Adjust weights based on correlation matrix
 * 
 * @module backtester/engine/strategyBlending
 */

const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');

/**
 * Calculate correlation matrix between strategies
 * 
 * Calculates pairwise correlation coefficients between strategy equity curves.
 * Used to identify uncorrelated strategies for blending.
 * 
 * @param {Array<Object>} strategyResults - Array of strategy backtest results:
 *   - { strategyId, strategyName, equityCurve: [{ timestamp, equity }], trades: [...] }
 * @returns {Object} Correlation matrix: { [strategyId1]: { [strategyId2]: correlation } }
 */
function calculateCorrelationMatrix(strategyResults) {
  if (!strategyResults || strategyResults.length < 2) {
    return {};
  }
  
  const correlationMatrix = {};
  
  // Extract returns from equity curves
  const strategyReturns = {};
  
  for (const result of strategyResults) {
    const returns = [];
    const equityCurve = result.equityCurve || [];
    
    for (let i = 1; i < equityCurve.length; i++) {
      const prevEquity = equityCurve[i - 1].equity;
      const currEquity = equityCurve[i].equity;
      const returnPct = (currEquity - prevEquity) / prevEquity;
      returns.push(returnPct);
    }
    
    strategyReturns[result.strategyId] = returns;
  }
  
  // Calculate pairwise correlations
  for (let i = 0; i < strategyResults.length; i++) {
    const strategy1 = strategyResults[i];
    const strategyId1 = strategy1.strategyId;
    
    if (!correlationMatrix[strategyId1]) {
      correlationMatrix[strategyId1] = {};
    }
    
    // Correlation with itself is 1.0
    correlationMatrix[strategyId1][strategyId1] = 1.0;
    
    for (let j = i + 1; j < strategyResults.length; j++) {
      const strategy2 = strategyResults[j];
      const strategyId2 = strategy2.strategyId;
      
      if (!correlationMatrix[strategyId2]) {
        correlationMatrix[strategyId2] = {};
      }
      
      const returns1 = strategyReturns[strategyId1];
      const returns2 = strategyReturns[strategyId2];
      
      // Calculate correlation coefficient
      const correlation = calculateCorrelation(returns1, returns2);
      
      correlationMatrix[strategyId1][strategyId2] = correlation;
      correlationMatrix[strategyId2][strategyId1] = correlation; // Symmetric
    }
  }
  
  logger.debug('Correlation matrix calculated', {
    numStrategies: strategyResults.length,
    matrix: correlationMatrix
  });
  
  return correlationMatrix;
}

/**
 * Calculate correlation coefficient between two return series
 * 
 * @param {Array<number>} returns1 - First return series
 * @param {Array<number>} returns2 - Second return series
 * @returns {number} Correlation coefficient (-1 to 1)
 */
function calculateCorrelation(returns1, returns2) {
  if (!returns1 || !returns2 || returns1.length !== returns2.length || returns1.length === 0) {
    return 0;
  }
  
  // Calculate means
  const mean1 = returns1.reduce((sum, r) => sum + r, 0) / returns1.length;
  const mean2 = returns2.reduce((sum, r) => sum + r, 0) / returns2.length;
  
  // Calculate covariance and variances
  let covariance = 0;
  let variance1 = 0;
  let variance2 = 0;
  
  for (let i = 0; i < returns1.length; i++) {
    const diff1 = returns1[i] - mean1;
    const diff2 = returns2[i] - mean2;
    
    covariance += diff1 * diff2;
    variance1 += diff1 * diff1;
    variance2 += diff2 * diff2;
  }
  
  const stdDev1 = Math.sqrt(variance1 / returns1.length);
  const stdDev2 = Math.sqrt(variance2 / returns2.length);
  
  if (stdDev1 === 0 || stdDev2 === 0) {
    return 0;
  }
  
  const correlation = (covariance / returns1.length) / (stdDev1 * stdDev2);
  
  return Math.max(-1, Math.min(1, correlation)); // Clamp to [-1, 1]
}

/**
 * Calculate strategy performance metrics for Kelly sizing
 * 
 * @param {Object} strategyResult - Strategy backtest result:
 *   - { trades: [{ pnl, entryPrice, exitPrice, ... }], equityCurve: [...] }
 * @returns {Object} Performance metrics: { winRate, avgWin, avgLoss, payoffRatio, sharpeRatio, volatility }
 */
function calculateStrategyMetrics(strategyResult) {
  const trades = strategyResult.trades || [];
  const equityCurve = strategyResult.equityCurve || [];
  
  if (trades.length === 0) {
    return {
      winRate: 0,
      avgWin: 0,
      avgLoss: 0,
      payoffRatio: 0,
      sharpeRatio: 0,
      volatility: 0,
      totalTrades: 0
    };
  }
  
  // Calculate win rate and average win/loss
  const winningTrades = trades.filter(t => t.pnl > 0);
  const losingTrades = trades.filter(t => t.pnl < 0);
  
  const winRate = winningTrades.length / trades.length;
  const avgWin = winningTrades.length > 0
    ? winningTrades.reduce((sum, t) => sum + t.pnl, 0) / winningTrades.length
    : 0;
  const avgLoss = losingTrades.length > 0
    ? Math.abs(losingTrades.reduce((sum, t) => sum + t.pnl, 0) / losingTrades.length)
    : 0;
  
  const payoffRatio = avgLoss > 0 ? avgWin / avgLoss : 0;
  
  // Calculate Sharpe ratio from equity curve returns
  const returns = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prevEquity = equityCurve[i - 1].equity;
    const currEquity = equityCurve[i].equity;
    const returnPct = (currEquity - prevEquity) / prevEquity;
    returns.push(returnPct);
  }
  
  const meanReturn = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + Math.pow(r - meanReturn, 2), 0) / returns.length;
  const stdDev = Math.sqrt(variance);
  const sharpeRatio = stdDev > 0 ? meanReturn / stdDev : 0;
  
  // Annualized volatility (assuming daily returns)
  const volatility = stdDev * Math.sqrt(252); // Annualized
  
  return {
    winRate,
    avgWin,
    avgLoss,
    payoffRatio,
    sharpeRatio,
    volatility,
    totalTrades: trades.length
  };
}

/**
 * Calculate Kelly fraction for a strategy
 * 
 * Kelly formula: f = (p * b - (1 - p)) / b
 * where p = win rate, b = payoff ratio
 * 
 * @param {number} winRate - Win rate (0-1)
 * @param {number} payoffRatio - Payoff ratio (avgWin / avgLoss)
 * @param {Object} options - Options: { fractionalKelly: number (default 0.25) }
 * @returns {number} Kelly fraction (0-1)
 */
function calculateKellyFraction(winRate, payoffRatio, options = {}) {
  const fractionalKelly = options.fractionalKelly || 0.25; // Conservative fractional Kelly
  
  if (winRate <= 0 || payoffRatio <= 0) {
    return 0;
  }
  
  // Kelly formula
  const rawKelly = (winRate * payoffRatio - (1 - winRate)) / payoffRatio;
  
  // Apply fractional Kelly (conservative)
  const kellyFraction = Math.max(0, Math.min(1, rawKelly * fractionalKelly));
  
  return kellyFraction;
}

/**
 * Calculate volatility-weighted weights
 * 
 * Strategies with lower volatility get higher weights (inverse volatility weighting).
 * 
 * @param {Array<Object>} strategyMetrics - Array of { strategyId, volatility, ... }
 * @returns {Object} Weights: { [strategyId]: weight }
 */
function calculateVolWeightedWeights(strategyMetrics) {
  const weights = {};
  
  // Calculate inverse volatility
  const invVol = {};
  let totalInvVol = 0;
  
  for (const metrics of strategyMetrics) {
    const volatility = metrics.volatility || 1.0; // Default to 1.0 if missing
    const inv = volatility > 0 ? 1 / volatility : 0;
    invVol[metrics.strategyId] = inv;
    totalInvVol += inv;
  }
  
  // Normalize to sum to 1.0
  if (totalInvVol > 0) {
    for (const metrics of strategyMetrics) {
      weights[metrics.strategyId] = invVol[metrics.strategyId] / totalInvVol;
    }
  } else {
    // Equal weights if no volatility data
    const equalWeight = 1.0 / strategyMetrics.length;
    for (const metrics of strategyMetrics) {
      weights[metrics.strategyId] = equalWeight;
    }
  }
  
  return weights;
}

/**
 * Calculate correlation-adjusted weights
 * 
 * Adjusts weights based on correlation matrix to favor uncorrelated strategies.
 * 
 * @param {Array<Object>} strategyMetrics - Array of { strategyId, ... }
 * @param {Object} correlationMatrix - Correlation matrix from calculateCorrelationMatrix()
 * @param {Object} baseWeights - Base weights (from Kelly or vol-weighted)
 * @returns {Object} Adjusted weights: { [strategyId]: weight }
 */
function calculateCorrelationAdjustedWeights(strategyMetrics, correlationMatrix, baseWeights) {
  const adjustedWeights = {};
  
  // Calculate diversification benefit for each strategy
  const diversificationScores = {};
  
  for (const metrics of strategyMetrics) {
    const strategyId = metrics.strategyId;
    let diversificationScore = 1.0;
    
    // Lower correlation with other strategies = higher diversification score
    for (const otherMetrics of strategyMetrics) {
      const otherStrategyId = otherMetrics.strategyId;
      if (strategyId !== otherStrategyId) {
        const correlation = correlationMatrix[strategyId]?.[otherStrategyId] || 0;
        // Lower correlation = higher diversification benefit
        diversificationScore *= (1 - Math.abs(correlation));
      }
    }
    
    diversificationScores[strategyId] = diversificationScore;
  }
  
  // Apply diversification adjustment to base weights
  let totalAdjustedWeight = 0;
  for (const metrics of strategyMetrics) {
    const strategyId = metrics.strategyId;
    const baseWeight = baseWeights[strategyId] || 0;
    const diversificationScore = diversificationScores[strategyId] || 1.0;
    adjustedWeights[strategyId] = baseWeight * diversificationScore;
    totalAdjustedWeight += adjustedWeights[strategyId];
  }
  
  // Normalize to sum to 1.0
  if (totalAdjustedWeight > 0) {
    for (const strategyId in adjustedWeights) {
      adjustedWeights[strategyId] /= totalAdjustedWeight;
    }
  }
  
  return adjustedWeights;
}

/**
 * Blend multiple strategy backtest results
 * 
 * Combines 3–5 uncorrelated strategies with Kelly/vol-weighted sizing.
 * 
 * @param {Array<Object>} strategyResults - Array of strategy backtest results:
 *   - { strategyId, strategyName, equityCurve, trades, metrics }
 * @param {Object} options - Blending options:
 *   - { method: 'kelly' | 'vol-weighted' | 'equal' | 'correlation-adjusted' }
 *   - { fractionalKelly: number (default 0.25) }
 *   - { initialEquity: number (default 100000) }
 * @returns {Object} Blended result: { equityCurve, trades, metrics, weights, correlationMatrix }
 */
function blendStrategies(strategyResults, options = {}) {
  const {
    method = 'kelly',
    fractionalKelly = 0.25,
    initialEquity = 100000
  } = options;
  
  if (!strategyResults || strategyResults.length < 2) {
    throw new Error('Strategy blending requires at least 2 strategies');
  }
  
  if (strategyResults.length > 5) {
    logger.warn('Strategy blending with more than 5 strategies - consider limiting to 3-5 for optimal diversification');
  }
  
  // Calculate correlation matrix
  const correlationMatrix = calculateCorrelationMatrix(strategyResults);
  
  // Calculate metrics for each strategy
  const strategyMetrics = strategyResults.map(result => ({
    strategyId: result.strategyId,
    strategyName: result.strategyName,
    ...calculateStrategyMetrics(result)
  }));
  
  // Calculate base weights based on method
  let baseWeights = {};
  
  if (method === 'kelly') {
    // Kelly-based weights
    const kellyFractions = {};
    let totalKelly = 0;
    
    for (const metrics of strategyMetrics) {
      const kelly = calculateKellyFraction(metrics.winRate, metrics.payoffRatio, { fractionalKelly });
      kellyFractions[metrics.strategyId] = kelly;
      totalKelly += kelly;
    }
    
    // Normalize Kelly fractions to weights
    if (totalKelly > 0) {
      for (const metrics of strategyMetrics) {
        baseWeights[metrics.strategyId] = kellyFractions[metrics.strategyId] / totalKelly;
      }
    } else {
      // Equal weights if no Kelly data
      const equalWeight = 1.0 / strategyMetrics.length;
      for (const metrics of strategyMetrics) {
        baseWeights[metrics.strategyId] = equalWeight;
      }
    }
  } else if (method === 'vol-weighted') {
    // Volatility-weighted weights
    baseWeights = calculateVolWeightedWeights(strategyMetrics);
  } else if (method === 'equal') {
    // Equal weights
    const equalWeight = 1.0 / strategyMetrics.length;
    for (const metrics of strategyMetrics) {
      baseWeights[metrics.strategyId] = equalWeight;
    }
  } else {
    throw new Error(`Unknown blending method: ${method}`);
  }
  
  // Apply correlation adjustment if requested
  let finalWeights = baseWeights;
  if (method === 'correlation-adjusted' || options.applyCorrelationAdjustment) {
    finalWeights = calculateCorrelationAdjustedWeights(strategyMetrics, correlationMatrix, baseWeights);
  }
  
  // Blend equity curves
  const blendedEquityCurve = blendEquityCurves(strategyResults, finalWeights, initialEquity);
  
  // Blend trades (weighted by position size)
  const blendedTrades = blendTrades(strategyResults, finalWeights);
  
  // Calculate blended metrics
  const blendedMetrics = calculateBlendedMetrics(blendedEquityCurve, blendedTrades, strategyMetrics, finalWeights);
  
  logger.info('Strategies blended successfully', {
    numStrategies: strategyResults.length,
    method,
    weights: finalWeights,
    blendedSharpe: blendedMetrics.sharpeRatio,
    blendedCAGR: blendedMetrics.cagr
  });
  
  return {
    equityCurve: blendedEquityCurve,
    trades: blendedTrades,
    metrics: blendedMetrics,
    weights: finalWeights,
    correlationMatrix,
    strategyMetrics,
    method
  };
}

/**
 * Blend equity curves from multiple strategies
 * 
 * @param {Array<Object>} strategyResults - Strategy results
 * @param {Object} weights - Strategy weights
 * @param {number} initialEquity - Initial equity
 * @returns {Array<Object>} Blended equity curve: [{ timestamp, equity }]
 */
function blendEquityCurves(strategyResults, weights, initialEquity) {
  // Find common timestamps across all strategies
  const allTimestamps = new Set();
  
  for (const result of strategyResults) {
    const equityCurve = result.equityCurve || [];
    for (const point of equityCurve) {
      allTimestamps.add(point.timestamp);
    }
  }
  
  const sortedTimestamps = Array.from(allTimestamps).sort((a, b) => a - b);
  
  // Calculate blended equity at each timestamp
  const blendedCurve = [];
  let prevBlendedEquity = initialEquity;
  
  for (const timestamp of sortedTimestamps) {
    let blendedEquity = 0;
    let totalWeight = 0;
    
    for (const result of strategyResults) {
      const strategyId = result.strategyId;
      const weight = weights[strategyId] || 0;
      
      if (weight > 0) {
        // Find equity at this timestamp for this strategy
        const equityCurve = result.equityCurve || [];
        const point = equityCurve.find(p => p.timestamp === timestamp);
        
        if (point) {
          // Calculate return from initial equity
          const strategyInitialEquity = equityCurve[0]?.equity || initialEquity;
          const strategyReturn = (point.equity - strategyInitialEquity) / strategyInitialEquity;
          
          // Weighted contribution to blended equity
          blendedEquity += prevBlendedEquity * strategyReturn * weight;
          totalWeight += weight;
        }
      }
    }
    
    // Normalize by total weight
    if (totalWeight > 0) {
      blendedEquity = prevBlendedEquity + (blendedEquity / totalWeight);
    } else {
      blendedEquity = prevBlendedEquity;
    }
    
    blendedCurve.push({
      timestamp,
      equity: blendedEquity
    });
    
    prevBlendedEquity = blendedEquity;
  }
  
  return blendedCurve;
}

/**
 * Blend trades from multiple strategies
 * 
 * @param {Array<Object>} strategyResults - Strategy results
 * @param {Object} weights - Strategy weights
 * @returns {Array<Object>} Blended trades
 */
function blendTrades(strategyResults, weights) {
  const blendedTrades = [];
  
  // Collect all trades with weights
  const allTrades = [];
  
  for (const result of strategyResults) {
    const strategyId = result.strategyId;
    const weight = weights[strategyId] || 0;
    const trades = result.trades || [];
    
    for (const trade of trades) {
      allTrades.push({
        ...trade,
        strategyId,
        weight,
        weightedPnl: trade.pnl * weight
      });
    }
  }
  
  // Sort by timestamp
  allTrades.sort((a, b) => (a.entryTime || 0) - (b.entryTime || 0));
  
  // Aggregate trades by time period (simplified - could be more sophisticated)
  for (const trade of allTrades) {
    blendedTrades.push({
      entryPrice: trade.entryPrice,
      exitPrice: trade.exitPrice,
      entryTime: trade.entryTime,
      exitTime: trade.exitTime,
      direction: trade.direction,
      pnl: trade.weightedPnl,
      strategyId: trade.strategyId,
      weight: trade.weight
    });
  }
  
  return blendedTrades;
}

/**
 * Calculate blended metrics
 * 
 * @param {Array<Object>} equityCurve - Blended equity curve
 * @param {Array<Object>} trades - Blended trades
 * @param {Array<Object>} strategyMetrics - Individual strategy metrics
 * @param {Object} weights - Strategy weights
 * @returns {Object} Blended metrics
 */
function calculateBlendedMetrics(equityCurve, trades, strategyMetrics, weights) {
  if (!equityCurve || equityCurve.length === 0) {
    return {
      cagr: 0,
      sharpeRatio: 0,
      maxDrawdown: 0,
      winRate: 0,
      totalTrades: 0
    };
  }
  
  const initialEquity = equityCurve[0].equity;
  const finalEquity = equityCurve[equityCurve.length - 1].equity;
  const totalReturn = (finalEquity - initialEquity) / initialEquity;
  
  // Estimate time period (assuming daily bars)
  const timePeriodYears = equityCurve.length / 252;
  const cagr = timePeriodYears > 0 ? Math.pow(1 + totalReturn, 1 / timePeriodYears) - 1 : 0;
  
  // Calculate Sharpe ratio from returns
  const returns = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prevEquity = equityCurve[i - 1].equity;
    const currEquity = equityCurve[i].equity;
    const returnPct = (currEquity - prevEquity) / prevEquity;
    returns.push(returnPct);
  }
  
  const meanReturn = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + Math.pow(r - meanReturn, 2), 0) / returns.length;
  const stdDev = Math.sqrt(variance);
  const sharpeRatio = stdDev > 0 ? meanReturn / stdDev : 0;
  
  // Calculate max drawdown
  let peak = initialEquity;
  let maxDD = 0;
  for (const point of equityCurve) {
    if (point.equity > peak) peak = point.equity;
    const dd = (peak - point.equity) / peak;
    if (dd > maxDD) maxDD = dd;
  }
  
  // Calculate win rate
  const winningTrades = trades.filter(t => t.pnl > 0);
  const winRate = trades.length > 0 ? winningTrades.length / trades.length : 0;
  
  return {
    cagr,
    sharpeRatio,
    maxDrawdown: maxDD,
    winRate,
    totalTrades: trades.length,
    totalReturn,
    initialEquity,
    finalEquity
  };
}

module.exports = {
  blendStrategies,
  calculateCorrelationMatrix,
  calculateStrategyMetrics,
  calculateKellyFraction,
  calculateVolWeightedWeights,
  calculateCorrelationAdjustedWeights
};

