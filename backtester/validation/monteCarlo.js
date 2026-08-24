/**
 * Phase 3.2: Monte Carlo Simulation Engine
 * 
 * Purpose: Test strategy robustness by running 1000+ simulations with randomized trade sequences
 * Pass Criteria: >1000 runs, no >15% deviation from base case
 * 
 * Implementation:
 * - Run 1000+ Monte Carlo simulations
 * - Randomize trade order/sequence
 * - Calculate deviation from base case
 * - Detect parameter instability
 */

const { logger } = require('../../utils/logger');

/**
 * Run Monte Carlo simulation on backtest results
 * 
 * @param {Object} baseCase - Base case backtest results
 * @param {Object} options - Monte Carlo options
 * @param {number} options.numSimulations - Number of simulations (default: 1000)
 * @param {string} options.method - Randomization method: 'trade_order' | 'bootstrap' | 'random_walk'
 * @returns {Promise<Object>} Monte Carlo results
 */
async function runMonteCarlo(baseCase, options = {}) {
  const {
    numSimulations = 1000,
    method = 'trade_order' // Default: randomize trade order
  } = options;

  if (numSimulations < 1000) {
    throw new Error('Monte Carlo requires at least 1000 simulations');
  }

  logger.info('Starting Monte Carlo simulation', {
    numSimulations,
    method,
    baseCaseSharpe: baseCase.sharpeRatio,
    baseCasePnL: baseCase.totalPnL
  });

  const results = [];
  const baseCasePnL = baseCase.totalPnL || 0;
  const baseCaseSharpe = baseCase.sharpeRatio || 0;

  // Extract trades from base case (assume they're in chronological order)
  const trades = baseCase.trades || [];
  
  if (trades.length === 0) {
    throw new Error('Base case has no trades for Monte Carlo simulation');
  }

  // Run simulations
  for (let i = 0; i < numSimulations; i++) {
    try {
      const simulatedResult = runSingleSimulation(trades, method, baseCase);
      results.push(simulatedResult);
      
      // Log progress every 100 simulations
      if ((i + 1) % 100 === 0) {
        logger.debug(`Monte Carlo progress: ${i + 1}/${numSimulations}`, {
          completed: i + 1,
          total: numSimulations
        });
      }
    } catch (error) {
      logger.warn('Monte Carlo simulation failed', {
        simulation: i + 1,
        error: error.message
      });
      // Continue with next simulation
    }
  }

  // Calculate statistics
  const statistics = calculateMonteCarloStatistics(results, baseCase);

  logger.info('Monte Carlo simulation completed', {
    numSimulations: results.length,
    avgPnL: statistics.avgPnL,
    avgSharpe: statistics.avgSharpe,
    maxDeviation: statistics.maxDeviationPercent,
    passed: statistics.passed
  });

  return {
    numSimulations: results.length,
    method,
    baseCase: {
      totalPnL: baseCasePnL,
      sharpeRatio: baseCaseSharpe,
      totalTrades: trades.length
    },
    statistics,
    results: results.slice(0, 100), // Store first 100 for analysis (to avoid huge payloads)
    distribution: calculateDistribution(results)
  };
}

/**
 * Run a single Monte Carlo simulation
 * 
 * @param {Array} trades - Base case trades
 * @param {string} method - Randomization method
 * @param {Object} baseCase - Base case results
 * @returns {Object} Simulated result
 */
function runSingleSimulation(trades, method, baseCase) {
  let simulatedTrades;

  switch (method) {
    case 'trade_order':
      // Randomize trade order (maintains all trades, just reorders)
      simulatedTrades = shuffleArray([...trades]);
      break;
    
    case 'bootstrap':
      // Bootstrap resampling (sample with replacement)
      simulatedTrades = bootstrapSample(trades);
      break;
    
    case 'random_walk':
      // Random walk (add random noise to P&L)
      simulatedTrades = randomWalkTrades(trades);
      break;
    
    default:
      throw new Error(`Unknown Monte Carlo method: ${method}`);
  }

  // Calculate metrics from simulated trades
  const totalPnL = simulatedTrades.reduce((sum, trade) => sum + (trade.pnl || 0), 0);
  const returns = simulatedTrades.map(trade => {
    // Calculate return as percentage of initial equity
    const initialEquity = baseCase.initialEquity || 100000;
    return (trade.pnl || 0) / initialEquity;
  });
  
  // Calculate Sharpe ratio (simplified - assumes daily returns)
  const sharpeRatio = calculateSharpeFromReturns(returns, 252); // 252 trading days per year
  
  // Calculate win rate
  const winningTrades = simulatedTrades.filter(t => (t.pnl || 0) > 0).length;
  const winRate = simulatedTrades.length > 0 ? winningTrades / simulatedTrades.length : 0;

  return {
    totalPnL,
    sharpeRatio,
    winRate,
    totalTrades: simulatedTrades.length,
    returns: returns.slice(0, 100) // Store first 100 returns for analysis
  };
}

/**
 * Shuffle array (Fisher-Yates algorithm)
 */
function shuffleArray(array) {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

/**
 * Bootstrap resampling (sample with replacement)
 */
function bootstrapSample(trades) {
  const sample = [];
  for (let i = 0; i < trades.length; i++) {
    const randomIndex = Math.floor(Math.random() * trades.length);
    sample.push(trades[randomIndex]);
  }
  return sample;
}

/**
 * Random walk (add random noise to P&L)
 */
function randomWalkTrades(trades) {
  // Add small random noise to each trade's P&L (±5%)
  return trades.map(trade => ({
    ...trade,
    pnl: (trade.pnl || 0) * (1 + (Math.random() - 0.5) * 0.1) // ±5% noise
  }));
}

/**
 * Calculate Sharpe ratio from returns array
 */
function calculateSharpeFromReturns(returns, periodsPerYear) {
  if (returns.length === 0) return 0;
  
  const mean = returns.reduce((sum, r) => sum + r, 0) / returns.length;
  const variance = returns.reduce((sum, r) => sum + Math.pow(r - mean, 2), 0) / returns.length;
  const stdDev = Math.sqrt(variance);
  
  if (stdDev === 0) return 0;
  
  // Annualized Sharpe = (mean return / std dev) * sqrt(periods per year)
  return (mean / stdDev) * Math.sqrt(periodsPerYear);
}

/**
 * Calculate Monte Carlo statistics
 */
function calculateMonteCarloStatistics(results, baseCase) {
  if (results.length === 0) {
    return {
      passed: false,
      reason: 'No valid simulations'
    };
  }

  const baseCasePnL = baseCase.totalPnL || 0;
  const baseCaseSharpe = baseCase.sharpeRatio || 0;

  // Calculate averages
  const avgPnL = results.reduce((sum, r) => sum + r.totalPnL, 0) / results.length;
  const avgSharpe = results.reduce((sum, r) => sum + r.sharpeRatio, 0) / results.length;

  // Calculate deviations
  const pnlDeviation = avgPnL - baseCasePnL;
  const pnlDeviationPercent = baseCasePnL !== 0 
    ? Math.abs((pnlDeviation / Math.abs(baseCasePnL)) * 100)
    : avgPnL !== 0 ? 100 : 0;

  const sharpeDeviation = avgSharpe - baseCaseSharpe;
  const sharpeDeviationPercent = baseCaseSharpe !== 0
    ? Math.abs((sharpeDeviation / Math.abs(baseCaseSharpe)) * 100)
    : avgSharpe !== 0 ? 100 : 0;

  // Find max deviation
  const maxDeviationPercent = Math.max(pnlDeviationPercent, sharpeDeviationPercent);

  // Calculate percentiles
  const pnlValues = results.map(r => r.totalPnL).sort((a, b) => a - b);
  const sharpeValues = results.map(r => r.sharpeRatio).sort((a, b) => a - b);

  // Check pass criteria: no >15% deviation from base case
  const passed = maxDeviationPercent <= 15.0;

  return {
    avgPnL,
    avgSharpe,
    pnlDeviation,
    pnlDeviationPercent,
    sharpeDeviation,
    sharpeDeviationPercent,
    maxDeviationPercent,
    passed,
    reason: passed ? null : `Max deviation ${maxDeviationPercent.toFixed(2)}% exceeds 15% threshold`,
    percentiles: {
      pnl: {
        p5: pnlValues[Math.floor(pnlValues.length * 0.05)],
        p25: pnlValues[Math.floor(pnlValues.length * 0.25)],
        p50: pnlValues[Math.floor(pnlValues.length * 0.50)],
        p75: pnlValues[Math.floor(pnlValues.length * 0.75)],
        p95: pnlValues[Math.floor(pnlValues.length * 0.95)]
      },
      sharpe: {
        p5: sharpeValues[Math.floor(sharpeValues.length * 0.05)],
        p25: sharpeValues[Math.floor(sharpeValues.length * 0.25)],
        p50: sharpeValues[Math.floor(sharpeValues.length * 0.50)],
        p75: sharpeValues[Math.floor(sharpeValues.length * 0.75)],
        p95: sharpeValues[Math.floor(sharpeValues.length * 0.95)]
      }
    }
  };
}

/**
 * Calculate distribution statistics
 */
function calculateDistribution(results) {
  const pnlValues = results.map(r => r.totalPnL);
  const sharpeValues = results.map(r => r.sharpeRatio);

  return {
    pnl: {
      min: Math.min(...pnlValues),
      max: Math.max(...pnlValues),
      mean: pnlValues.reduce((sum, v) => sum + v, 0) / pnlValues.length,
      stdDev: calculateStdDev(pnlValues)
    },
    sharpe: {
      min: Math.min(...sharpeValues),
      max: Math.max(...sharpeValues),
      mean: sharpeValues.reduce((sum, v) => sum + v, 0) / sharpeValues.length,
      stdDev: calculateStdDev(sharpeValues)
    }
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
  runMonteCarlo
};

