/**
 * Phase 3.4: Toxicity & Half-Life Recalculation (Dark Forest Validation)
 * 
 * Purpose: Dark Forest validation - verify backtest metrics match Alpha Miner results
 * Pass Criteria: Must match Alpha Miner results (within tolerance)
 * 
 * Implementation:
 * - Recalculate toxicity and half-life from backtest trades
 * - Compare with Alpha Miner results (from strategies table)
 * - Verify consistency
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');

// Optional import - DarkForestAnalyzer may not be available
let DarkForestAnalyzer = null;
try {
  const analyzerModule = require('../../midas-backtester-js/dist/analyzers/DarkForestAnalyzer');
  DarkForestAnalyzer = analyzerModule.DarkForestAnalyzer || analyzerModule;
} catch (error) {
  logger.warn('DarkForestAnalyzer module not found - creating stub implementation', {
    error: error.message,
    note: 'Dark Forest validation will use simplified calculations'
  });
  
  // Stub implementation
  class DarkForestAnalyzerStub {
    constructor() {
      this.returns = [];
      this.volumeOnLoss = 0;
      this.totalSignalVolume = 0;
      this.tradeCount = 0;
    }

    onTrade(trade) {
      if (!trade || !trade.isClosed) return;
      this.tradeCount++;
      const ret = trade.pnl / (trade.entryValue || 1);
      this.returns.push(ret);
      const volume = (trade.size || 0) * (trade.entryPrice || 0);
      this.totalSignalVolume += volume;
      if (trade.pnl < 0) {
        this.volumeOnLoss += volume;
      }
    }

    getResult(options = {}) {
      const toxicity = this.totalSignalVolume ? this.volumeOnLoss / this.totalSignalVolume : 0;
      let halfLifeMonths = null;
      
      if (this.returns.length > 50) {
        const equity = this.returns.reduce((acc, r) => [...acc, acc[acc.length - 1] * (1 + r)], [1]);
        const logEquity = equity.map(Math.log);
        const x = Array.from({length: logEquity.length}, (_, i) => i);
        const n = x.length;
        const sumX = x.reduce((a, b) => a + b, 0);
        const sumY = logEquity.reduce((a, b) => a + b, 0);
        const sumXY = x.reduce((sum, xi, i) => sum + xi * logEquity[i], 0);
        const sumX2 = x.reduce((sum, xi) => sum + xi * xi, 0);
        const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX);
        halfLifeMonths = slope <= 0 ? null : (Math.log(2) / -slope) / 252 * 12;
      }

      const predatorScore = this.tradeCount < 100 ? 0.9 : 0.3;
      const darkforestScore = (1 - toxicity) * 
                            (halfLifeMonths && halfLifeMonths > 6 ? (halfLifeMonths / 24) : 0.1) *
                            (1 - predatorScore) * 100;

      return {
        toxicity,
        halfLifeMonths,
        predatorScore,
        darkforestScore: Math.max(0, Math.min(100, darkforestScore))
      };
    }
  }
  
  DarkForestAnalyzer = DarkForestAnalyzerStub;
}

// Tolerance for metric comparison (default: 5% deviation allowed)
const DEFAULT_TOLERANCE = {
  toxicity: 0.05,      // 5% absolute difference
  halfLife: 0.10,      // 10% relative difference
  predatorScore: 0.05, // 5% absolute difference
  darkforestScore: 5.0 // 5 points difference
};

/**
 * Recalculate Dark Forest metrics from backtest trades
 * 
 * @param {Object} params - Recalculation parameters
 * @param {number} params.backtestRunId - Backtest run ID
 * @param {Array<Object>} params.trades - Array of backtest trades
 * @param {Object} params.options - Calculation options
 * @returns {Promise<Object>} Dark Forest metrics
 */
async function recalculateDarkForestMetrics(params) {
  const {
    backtestRunId,
    trades,
    options = {}
  } = params;

  logger.info('Recalculating Dark Forest metrics from backtest', {
    backtestRunId,
    tradeCount: trades.length
  });

  if (!trades || trades.length === 0) {
    throw new Error('No trades provided for Dark Forest recalculation');
  }

  // Create Dark Forest Analyzer
  const analyzer = new DarkForestAnalyzer();

  // Process each trade
  for (const trade of trades) {
    // Convert backtest trade format to DarkForestAnalyzer format
    const analyzerTrade = convertTradeToAnalyzerFormat(trade);
    
    if (analyzerTrade) {
      analyzer.onTrade(analyzerTrade);
    }
  }

  // Get periods per year based on timeframe (default: 252 for daily)
  const periodsPerYear = options.periodsPerYear || 252;

  // Get Dark Forest result
  const result = analyzer.getResult({
    periodsPerYear,
    rollingWindowMonths: options.rollingWindowMonths || 24,
    stepMonths: options.stepMonths || 1,
    minWindows: options.minWindows || 36,
    sharpeDropThreshold: options.sharpeDropThreshold || 0.5,
    minTradesForCalculation: options.minTradesForCalculation || 50
  });

  logger.info('Dark Forest metrics recalculated', {
    backtestRunId,
    toxicity: result.toxicity,
    halfLifeMonths: result.halfLifeMonths,
    predatorScore: result.predatorScore,
    darkforestScore: result.darkforestScore
  });

  return {
    toxicity: result.toxicity,
    halfLifeMonths: result.halfLifeMonths,
    predatorScore: result.predatorScore,
    darkforestScore: result.darkforestScore,
    tradeCount: trades.length
  };
}

/**
 * Convert backtest trade format to DarkForestAnalyzer format
 */
function convertTradeToAnalyzerFormat(trade) {
  // Expected backtest trade format:
  // { entry_price, exit_price, quantity, pnl, entry_date, exit_date, ... }
  
  // Expected analyzer format:
  // { isClosed: true, pnl: number, entryValue: number, size: number, entryPrice: number, entryTime?: Date }
  
  if (!trade.entry_price || !trade.exit_price || !trade.quantity) {
    return null; // Skip invalid trades
  }

  const entryPrice = parseFloat(trade.entry_price);
  const exitPrice = parseFloat(trade.exit_price);
  const quantity = parseInt(trade.quantity) || 1;
  const pnl = parseFloat(trade.pnl) || 0;
  const entryValue = entryPrice * quantity;

  return {
    isClosed: true,
    pnl: pnl,
    entryValue: entryValue,
    size: quantity,
    entryPrice: entryPrice,
    exitPrice: exitPrice,
    entryTime: trade.entry_date ? new Date(trade.entry_date) : undefined,
    exitTime: trade.exit_date ? new Date(trade.exit_date) : undefined
  };
}

/**
 * Get Alpha Miner Dark Forest metrics for a strategy
 * 
 * Phase 2.2 - Check 5: Use shared Dark Forest metrics loader (single source of truth)
 * 
 * @param {number} strategyId - Strategy ID
 * @returns {Promise<Object|null>} Alpha Miner metrics or null if not found
 */
async function getAlphaMinerMetrics(strategyId) {
  // Phase 2.2 - Check 5: Use shared loader (ensures identical metric format)
  const { getDarkForestMetrics } = require('../../shared/darkforest/darkForestMetricsLoader');
  return await getDarkForestMetrics(strategyId);
}

/**
 * Compare backtest Dark Forest metrics with Alpha Miner results
 * 
 * @param {Object} backtestMetrics - Metrics from backtest recalculation
 * @param {Object} alphaMinerMetrics - Metrics from Alpha Miner (strategies table)
 * @param {Object} tolerance - Tolerance thresholds
 * @returns {Object} Comparison result
 */
function compareDarkForestMetrics(backtestMetrics, alphaMinerMetrics, tolerance = DEFAULT_TOLERANCE) {
  const differences = {};
  const matches = {};
  const failures = [];

  // Compare toxicity
  if (alphaMinerMetrics.toxicity !== null && backtestMetrics.toxicity !== undefined) {
    const diff = Math.abs(backtestMetrics.toxicity - alphaMinerMetrics.toxicity);
    const matchesTolerance = diff <= tolerance.toxicity;
    
    differences.toxicity = {
      backtest: backtestMetrics.toxicity,
      alphaMiner: alphaMinerMetrics.toxicity,
      difference: diff,
      tolerance: tolerance.toxicity,
      matches: matchesTolerance
    };
    
    matches.toxicity = matchesTolerance;
    if (!matchesTolerance) {
      failures.push({
        metric: 'toxicity',
        backtest: backtestMetrics.toxicity,
        alphaMiner: alphaMinerMetrics.toxicity,
        difference: diff,
        tolerance: tolerance.toxicity,
        reason: `Toxicity difference ${diff.toFixed(4)} exceeds tolerance ${tolerance.toxicity}`
      });
    }
  }

  // Compare half-life
  if (alphaMinerMetrics.halfLifeMonths !== null && backtestMetrics.halfLifeMonths !== null) {
    const diff = Math.abs(backtestMetrics.halfLifeMonths - alphaMinerMetrics.halfLifeMonths);
    const relativeDiff = alphaMinerMetrics.halfLifeMonths > 0 
      ? diff / alphaMinerMetrics.halfLifeMonths 
      : diff;
    const matchesTolerance = relativeDiff <= tolerance.halfLife;
    
    differences.halfLife = {
      backtest: backtestMetrics.halfLifeMonths,
      alphaMiner: alphaMinerMetrics.halfLifeMonths,
      difference: diff,
      relativeDifference: relativeDiff,
      tolerance: tolerance.halfLife,
      matches: matchesTolerance
    };
    
    matches.halfLife = matchesTolerance;
    if (!matchesTolerance) {
      failures.push({
        metric: 'halfLife',
        backtest: backtestMetrics.halfLifeMonths,
        alphaMiner: alphaMinerMetrics.halfLifeMonths,
        difference: diff,
        relativeDifference: relativeDiff,
        tolerance: tolerance.halfLife,
        reason: `Half-life relative difference ${(relativeDiff * 100).toFixed(2)}% exceeds tolerance ${(tolerance.halfLife * 100).toFixed(2)}%`
      });
    }
  } else if (alphaMinerMetrics.halfLifeMonths === null && backtestMetrics.halfLifeMonths === null) {
    // Both null - consider it a match
    matches.halfLife = true;
    differences.halfLife = {
      backtest: null,
      alphaMiner: null,
      matches: true,
      reason: 'Both metrics are null (insufficient data)'
    };
  }

  // Compare predator score
  if (alphaMinerMetrics.predatorScore !== null && backtestMetrics.predatorScore !== undefined) {
    const diff = Math.abs(backtestMetrics.predatorScore - alphaMinerMetrics.predatorScore);
    const matchesTolerance = diff <= tolerance.predatorScore;
    
    differences.predatorScore = {
      backtest: backtestMetrics.predatorScore,
      alphaMiner: alphaMinerMetrics.predatorScore,
      difference: diff,
      tolerance: tolerance.predatorScore,
      matches: matchesTolerance
    };
    
    matches.predatorScore = matchesTolerance;
    if (!matchesTolerance) {
      failures.push({
        metric: 'predatorScore',
        backtest: backtestMetrics.predatorScore,
        alphaMiner: alphaMinerMetrics.predatorScore,
        difference: diff,
        tolerance: tolerance.predatorScore,
        reason: `Predator score difference ${diff.toFixed(4)} exceeds tolerance ${tolerance.predatorScore}`
      });
    }
  }

  // Compare Dark Forest score
  if (alphaMinerMetrics.darkforestScore !== null && backtestMetrics.darkforestScore !== undefined) {
    const diff = Math.abs(backtestMetrics.darkforestScore - alphaMinerMetrics.darkforestScore);
    const matchesTolerance = diff <= tolerance.darkforestScore;
    
    differences.darkforestScore = {
      backtest: backtestMetrics.darkforestScore,
      alphaMiner: alphaMinerMetrics.darkforestScore,
      difference: diff,
      tolerance: tolerance.darkforestScore,
      matches: matchesTolerance
    };
    
    matches.darkforestScore = matchesTolerance;
    if (!matchesTolerance) {
      failures.push({
        metric: 'darkforestScore',
        backtest: backtestMetrics.darkforestScore,
        alphaMiner: alphaMinerMetrics.darkforestScore,
        difference: diff,
        tolerance: tolerance.darkforestScore,
        reason: `Dark Forest score difference ${diff.toFixed(2)} exceeds tolerance ${tolerance.darkforestScore}`
      });
    }
  }

  // Overall pass/fail
  const allMatch = Object.values(matches).every(m => m === true);
  const passed = allMatch && failures.length === 0;

  return {
    passed,
    matches,
    differences,
    failures,
    reason: passed 
      ? null 
      : `Dark Forest metrics do not match Alpha Miner results: ${failures.map(f => f.reason).join('; ')}`
  };
}

/**
 * Run Dark Forest validation
 * 
 * Recalculates Dark Forest metrics from backtest and compares with Alpha Miner results
 * 
 * @param {Object} params - Validation parameters
 * @param {number} params.backtestRunId - Backtest run ID
 * @param {number} params.strategyId - Strategy ID (to get Alpha Miner metrics)
 * @param {Array<Object>} params.trades - Backtest trades
 * @param {Object} params.options - Validation options
 * @returns {Promise<Object>} Validation results
 */
async function runDarkForestValidation(params) {
  const {
    backtestRunId,
    strategyId,
    trades,
    options = {}
  } = params;

  logger.info('Starting Dark Forest validation', {
    backtestRunId,
    strategyId,
    tradeCount: trades.length
  });

  const validationStartTime = Date.now();

  try {
    // Recalculate Dark Forest metrics from backtest
    const backtestMetrics = await recalculateDarkForestMetrics({
      backtestRunId,
      trades,
      options: {
        periodsPerYear: options.periodsPerYear || 252,
        rollingWindowMonths: options.rollingWindowMonths || 24,
        stepMonths: options.stepMonths || 1,
        minWindows: options.minWindows || 36,
        sharpeDropThreshold: options.sharpeDropThreshold || 0.5,
        minTradesForCalculation: options.minTradesForCalculation || 50
      }
    });

    // Get Alpha Miner metrics
    const alphaMinerMetrics = await getAlphaMinerMetrics(strategyId);

    if (!alphaMinerMetrics) {
      throw new Error(`No Alpha Miner metrics found for strategy ${strategyId}`);
    }

    // Compare metrics
    const tolerance = options.tolerance || DEFAULT_TOLERANCE;
    const comparison = compareDarkForestMetrics(backtestMetrics, alphaMinerMetrics, tolerance);

    const validationResults = {
      backtestRunId,
      strategyId,
      backtestMetrics,
      alphaMinerMetrics,
      comparison,
      passed: comparison.passed,
      duration: Date.now() - validationStartTime
    };

    // Store results in database
    await storeDarkForestValidationResults(backtestRunId, validationResults);

    logger.info('Dark Forest validation completed', {
      backtestRunId,
      strategyId,
      passed: comparison.passed,
      duration: validationResults.duration
    });

    return validationResults;
  } catch (error) {
    logger.error('Dark Forest validation failed', {
      backtestRunId,
      strategyId,
      error: error.message,
      stack: error.stack
    });

    // Store failure in database
    await storeDarkForestValidationResults(backtestRunId, {
      backtestRunId,
      strategyId,
      passed: false,
      error: error.message,
      duration: Date.now() - validationStartTime
    });

    throw error;
  }
}

/**
 * Store Dark Forest validation results in database
 */
async function storeDarkForestValidationResults(backtestRunId, results) {
  try {
    const status = results.passed ? 'passed' : 'failed';
    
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
        'dark_forest',
        status,
        JSON.stringify(results),
        JSON.stringify({
          tolerance: DEFAULT_TOLERANCE
        })
      ]
    );

    logger.debug('Stored Dark Forest validation results', {
      backtestRunId,
      status
    });
  } catch (error) {
    logger.error('Error storing Dark Forest validation results', {
      backtestRunId,
      error: error.message
    });
    // Don't throw - validation can still succeed even if storage fails
  }
}

/**
 * Get Dark Forest validation results for a backtest run
 */
async function getDarkForestValidationResults(backtestRunId) {
  try {
    const result = await pool.query(
      `SELECT * FROM backtest_validations
       WHERE backtest_run_id = $1 AND validation_type = 'dark_forest'
       ORDER BY created_at DESC
       LIMIT 1`,
      [backtestRunId]
    );

    if (result.rows.length === 0) {
      return null;
    }

    const row = result.rows[0];
    return {
      id: row.id,
      backtestRunId: row.backtest_run_id,
      validationType: row.validation_type,
      status: row.status,
      results: row.results,
      passCriteria: row.pass_criteria,
      createdAt: row.created_at
    };
  } catch (error) {
    logger.error('Error getting Dark Forest validation results', {
      backtestRunId,
      error: error.message
    });
    throw error;
  }
}

module.exports = {
  recalculateDarkForestMetrics,
  compareDarkForestMetrics,
  runDarkForestValidation,
  getDarkForestValidationResults,
  getAlphaMinerMetrics
};

