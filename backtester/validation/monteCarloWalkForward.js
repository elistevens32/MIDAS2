/**
 * Phase 3.2: Monte Carlo + Walk-Forward Validation Orchestrator
 * 
 * Combines Monte Carlo and Walk-Forward analysis to validate strategy robustness
 * Pass Criteria: >1000 Monte Carlo runs, no >15% deviation from base case
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');
const { runMonteCarlo } = require('./monteCarlo');
const { runWalkForward } = require('./walkForward');

/**
 * Run complete Monte Carlo + Walk-Forward validation
 * 
 * @param {Object} params - Validation parameters
 * @param {number} params.backtestRunId - Backtest run ID
 * @param {Object} params.baseCase - Base case backtest results
 * @param {Function} params.runBacktestFn - Function to run backtest for a date range
 * @param {Object} params.options - Validation options
 * @returns {Promise<Object>} Validation results
 */
async function runMonteCarloWalkForwardValidation(params) {
  const {
    backtestRunId,
    baseCase,
    runBacktestFn,
    options = {}
  } = params;

  logger.info('Starting Monte Carlo + Walk-Forward validation', {
    backtestRunId,
    baseCaseSharpe: baseCase.sharpeRatio,
    baseCasePnL: baseCase.totalPnL
  });

  const validationStartTime = Date.now();

  try {
    // Run Monte Carlo simulation
    const monteCarloOptions = {
      numSimulations: options.numSimulations || 1000,
      method: options.monteCarloMethod || 'trade_order'
    };

    logger.info('Running Monte Carlo simulation...');
    const monteCarloResults = await runMonteCarlo(baseCase, monteCarloOptions);

    // Run Walk-Forward analysis
    const walkForwardOptions = {
      dataStartDate: options.dataStartDate || baseCase.fromDate,
      dataEndDate: options.dataEndDate || baseCase.toDate,
      strategyParams: options.strategyParams || baseCase.parameters
    };

    logger.info('Running Walk-Forward analysis...');
    const walkForwardResults = await runWalkForward(
      baseCase,
      runBacktestFn,
      walkForwardOptions
    );

    // Combine results and determine overall pass/fail
    const overallPassed = monteCarloResults.statistics.passed && 
                         walkForwardResults.statistics.passed;

    const validationResults = {
      backtestRunId,
      monteCarlo: {
        passed: monteCarloResults.statistics.passed,
        numSimulations: monteCarloResults.numSimulations,
        maxDeviationPercent: monteCarloResults.statistics.maxDeviationPercent,
        avgPnL: monteCarloResults.statistics.avgPnL,
        avgSharpe: monteCarloResults.statistics.avgSharpe,
        reason: monteCarloResults.statistics.reason
      },
      walkForward: {
        passed: walkForwardResults.statistics.passed,
        numWindows: walkForwardResults.numWindows,
        maxDeviationPercent: walkForwardResults.statistics.maxDeviationPercent,
        avgOosSharpe: walkForwardResults.statistics.avgOosSharpe,
        avgOosIsSharpeRatio: walkForwardResults.statistics.avgOosIsSharpeRatio,
        sharpeStability: walkForwardResults.statistics.sharpeStability,
        reason: walkForwardResults.statistics.reason
      },
      overall: {
        passed: overallPassed,
        reason: overallPassed 
          ? null 
          : `Validation failed: ${!monteCarloResults.statistics.passed ? 'Monte Carlo' : ''} ${!walkForwardResults.statistics.passed ? 'Walk-Forward' : ''}`.trim()
      },
      duration: Date.now() - validationStartTime
    };

    // Store results in database
    await storeValidationResults(backtestRunId, 'monte_carlo_walk_forward', validationResults);

    logger.info('Monte Carlo + Walk-Forward validation completed', {
      backtestRunId,
      passed: overallPassed,
      duration: validationResults.duration
    });

    return validationResults;
  } catch (error) {
    logger.error('Monte Carlo + Walk-Forward validation failed', {
      backtestRunId,
      error: error.message,
      stack: error.stack
    });

    // Store failure in database
    await storeValidationResults(backtestRunId, 'monte_carlo_walk_forward', {
      overall: {
        passed: false,
        reason: error.message
      },
      error: error.message
    });

    throw error;
  }
}

/**
 * Store validation results in database
 */
async function storeValidationResults(backtestRunId, validationType, results) {
  try {
    const status = results.overall?.passed ? 'passed' : 'failed';
    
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
        validationType,
        status,
        JSON.stringify(results),
        JSON.stringify({
          monteCarlo: {
            minSimulations: 1000,
            maxDeviationPercent: 15.0
          },
          walkForward: {
            minWindows: 5,
            maxDeviationPercent: 15.0
          }
        })
      ]
    );

    logger.debug('Stored validation results', {
      backtestRunId,
      validationType,
      status
    });
  } catch (error) {
    logger.error('Error storing validation results', {
      backtestRunId,
      validationType,
      error: error.message
    });
    // Don't throw - validation can still succeed even if storage fails
  }
}

/**
 * Get validation results for a backtest run
 */
async function getValidationResults(backtestRunId, validationType = 'monte_carlo_walk_forward') {
  try {
    const result = await pool.query(
      `SELECT * FROM backtest_validations
       WHERE backtest_run_id = $1 AND validation_type = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [backtestRunId, validationType]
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
    logger.error('Error getting validation results', {
      backtestRunId,
      validationType,
      error: error.message
    });
    throw error;
  }
}

module.exports = {
  runMonteCarloWalkForwardValidation,
  getValidationResults
};

