/**
 * Phase 3.3: Parameter Stability Heatmap
 * 
 * Purpose: Detect over-optimization by testing parameter combinations
 * Pass Criteria: Stable profit zone >6 months
 * 
 * Implementation:
 * - Test parameter combinations across 2D parameter space
 * - Create heatmap visualization data
 * - Identify stable profit zones
 * - Detect over-optimization (narrow profit zones)
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');
const moment = require('moment-timezone');

/**
 * Run parameter stability analysis
 * 
 * Tests parameter combinations across a 2D parameter space to identify
 * stable profit zones. A stable zone is one where profitability persists
 * across multiple time periods (>6 months).
 * 
 * @param {Object} params - Analysis parameters
 * @param {number} params.backtestRunId - Base backtest run ID
 * @param {Object} params.baseCase - Base case backtest results
 * @param {Object} params.parameterSpace - Parameter space definition
 * @param {Array<string>} params.parameterPairs - Array of [param1, param2] pairs to test
 * @param {Function} params.runBacktestFn - Function to run backtest for a parameter set
 * @param {Object} params.options - Analysis options
 * @returns {Promise<Object>} Parameter stability results
 */
async function runParameterStabilityAnalysis(params) {
  const {
    backtestRunId,
    baseCase,
    parameterSpace,
    parameterPairs,
    runBacktestFn,
    options = {}
  } = params;

  logger.info('Starting parameter stability analysis', {
    backtestRunId,
    parameterPairs: parameterPairs.length,
    baseCaseSharpe: baseCase.sharpeRatio
  });

  const analysisStartTime = Date.now();

  try {
    // Validate inputs
    if (!parameterPairs || parameterPairs.length === 0) {
      throw new Error('At least one parameter pair is required');
    }

    if (parameterPairs.length > 2) {
      logger.warn('More than 2 parameter pairs provided, using first 2 for 2D heatmap');
    }

    // Use first parameter pair for 2D heatmap
    const [param1, param2] = parameterPairs[0];

    if (!parameterSpace[param1] || !parameterSpace[param2]) {
      throw new Error(`Parameters ${param1} and ${param2} must be defined in parameterSpace`);
    }

    // Generate parameter combinations for 2D grid
    const param1Values = generateParameterValues(parameterSpace[param1]);
    const param2Values = generateParameterValues(parameterSpace[param2]);

    logger.info('Generated parameter grid', {
      param1,
      param1Values: param1Values.length,
      param2,
      param2Values: param2Values.length,
      totalCombinations: param1Values.length * param2Values.length
    });

    // Test each parameter combination
    const heatmapData = [];
    const maxCombinations = options.maxCombinations || 100; // Limit for performance

    let combinationCount = 0;
    for (const val1 of param1Values) {
      for (const val2 of param2Values) {
        if (combinationCount >= maxCombinations) {
          logger.warn('Reached max combinations limit', { maxCombinations });
          break;
        }

        try {
          // Create parameter set with base case parameters + test values
          const testParams = {
            ...baseCase.parameters,
            [param1]: val1,
            [param2]: val2
          };

          // Run backtest with test parameters
          const result = await runBacktestFn({
            params: testParams,
            startDate: baseCase.fromDate,
            endDate: baseCase.toDate
          });

          heatmapData.push({
            param1,
            param1Value: val1,
            param2,
            param2Value: val2,
            sharpeRatio: result.sharpeRatio || 0,
            totalPnL: result.totalPnL || 0,
            totalTrades: result.totalTrades || 0,
            winRate: result.winRate || 0,
            maxDrawdown: result.maxDrawdown || 0
          });

          combinationCount++;
        } catch (error) {
          logger.warn('Parameter combination test failed', {
            param1,
            val1,
            param2,
            val2,
            error: error.message
          });
          // Continue with next combination
        }
      }
      if (combinationCount >= maxCombinations) break;
    }

    // Analyze stability across time periods
    const stabilityAnalysis = await analyzeStabilityAcrossPeriods(
      baseCase,
      parameterSpace,
      [param1, param2],
      runBacktestFn,
      options
    );

    // Identify stable profit zones
    const stableZones = identifyStableZones(heatmapData, stabilityAnalysis, options);

    // Calculate statistics
    const statistics = calculateStabilityStatistics(
      heatmapData,
      stableZones,
      baseCase,
      options
    );

    const results = {
      backtestRunId,
      parameterPairs: [[param1, param2]],
      heatmapData,
      stabilityAnalysis,
      stableZones,
      statistics,
      duration: Date.now() - analysisStartTime
    };

    // Store results in database
    await storeParameterStabilityResults(backtestRunId, results);

    logger.info('Parameter stability analysis completed', {
      backtestRunId,
      combinationsTested: heatmapData.length,
      stableZonesFound: stableZones.length,
      passed: statistics.passed,
      duration: results.duration
    });

    return results;
  } catch (error) {
    logger.error('Parameter stability analysis failed', {
      backtestRunId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Generate parameter values from parameter definition
 */
function generateParameterValues(paramDef) {
  if (paramDef.type === 'range') {
    const values = [];
    for (let val = paramDef.min; val <= paramDef.max; val += paramDef.step) {
      values.push(val);
    }
    return values;
  } else if (paramDef.type === 'choice') {
    return [...paramDef.values];
  } else {
    throw new Error(`Unknown parameter type: ${paramDef.type}`);
  }
}

/**
 * Analyze stability across different time periods
 * 
 * Tests parameter combinations across multiple rolling time periods
 * to identify which combinations remain profitable over time.
 */
async function analyzeStabilityAcrossPeriods(
  baseCase,
  parameterSpace,
  parameterPair,
  runBacktestFn,
  options
) {
  const [param1, param2] = parameterPair;
  const periodMonths = options.stabilityPeriodMonths || 6; // Default: 6 months
  const numPeriods = options.numStabilityPeriods || 4; // Test 4 periods

  logger.info('Analyzing stability across time periods', {
    periodMonths,
    numPeriods
  });

  // Generate time periods (rolling windows)
  const periods = generateTimePeriods(
    baseCase.fromDate,
    baseCase.toDate,
    periodMonths,
    numPeriods
  );

  // Get sample parameter combinations from heatmap
  // For stability analysis, we test a subset of combinations
  const param1Values = generateParameterValues(parameterSpace[param1]);
  const param2Values = generateParameterValues(parameterSpace[param2]);
  
  // Sample combinations (every Nth to reduce computation)
  const sampleStep = Math.max(1, Math.floor(Math.sqrt(param1Values.length * param2Values.length) / 10));
  const sampledCombinations = [];
  
  for (let i = 0; i < param1Values.length; i += sampleStep) {
    for (let j = 0; j < param2Values.length; j += sampleStep) {
      sampledCombinations.push([param1Values[i], param2Values[j]]);
    }
  }

  const stabilityResults = [];

  for (const period of periods) {
    const periodResults = [];

    for (const [val1, val2] of sampledCombinations) {
      try {
        const testParams = {
          ...baseCase.parameters,
          [param1]: val1,
          [param2]: val2
        };

        const result = await runBacktestFn({
          params: testParams,
          startDate: period.startDate,
          endDate: period.endDate
        });

        periodResults.push({
          param1,
          param1Value: val1,
          param2,
          param2Value: val2,
          period: period.index,
          periodStart: period.startDate,
          periodEnd: period.endDate,
          sharpeRatio: result.sharpeRatio || 0,
          totalPnL: result.totalPnL || 0,
          profitable: (result.totalPnL || 0) > 0
        });
      } catch (error) {
        logger.warn('Stability period test failed', {
          period: period.index,
          param1: val1,
          param2: val2,
          error: error.message
        });
      }
    }

    stabilityResults.push({
      period: period.index,
      startDate: period.startDate,
      endDate: period.endDate,
      results: periodResults
    });
  }

  return stabilityResults;
}

/**
 * Generate rolling time periods
 */
function generateTimePeriods(startDate, endDate, periodMonths, numPeriods) {
  const periods = [];
  const start = moment.tz(startDate, 'America/New_York');
  const end = moment.tz(endDate, 'America/New_York');
  const totalMonths = end.diff(start, 'months', true);
  const periodDuration = totalMonths / numPeriods;

  for (let i = 0; i < numPeriods; i++) {
    const periodStart = start.clone().add(i * periodDuration, 'months');
    const periodEnd = periodStart.clone().add(periodMonths, 'months');
    
    if (periodEnd.isAfter(end)) {
      periodEnd = end.clone();
    }

    periods.push({
      index: i + 1,
      startDate: periodStart.toDate(),
      endDate: periodEnd.toDate()
    });
  }

  return periods;
}

/**
 * Identify stable profit zones
 * 
 * A stable zone is one where profitability persists across multiple time periods.
 */
function identifyStableZones(heatmapData, stabilityAnalysis, options) {
  const minStablePeriods = options.minStablePeriods || 3; // Must be profitable in 3+ periods
  const minSharpe = options.minStableSharpe || 1.0; // Minimum Sharpe for stable zone

  // Group stability results by parameter combination
  const combinationStability = {};

  for (const periodData of stabilityAnalysis) {
    for (const result of periodData.results) {
      const key = `${result.param1Value}_${result.param2Value}`;
      
      if (!combinationStability[key]) {
        combinationStability[key] = {
          param1: result.param1,
          param1Value: result.param1Value,
          param2: result.param2,
          param2Value: result.param2Value,
          profitablePeriods: 0,
          totalPeriods: 0,
          avgSharpe: 0,
          sharpeSum: 0,
          periods: []
        };
      }

      combinationStability[key].totalPeriods++;
      if (result.profitable && result.sharpeRatio >= minSharpe) {
        combinationStability[key].profitablePeriods++;
      }
      combinationStability[key].sharpeSum += result.sharpeRatio;
      combinationStability[key].periods.push({
        period: result.period,
        sharpeRatio: result.sharpeRatio,
        totalPnL: result.totalPnL,
        profitable: result.profitable
      });
    }
  }

  // Calculate averages and identify stable zones
  const stableZones = [];

  for (const key in combinationStability) {
    const combo = combinationStability[key];
    combo.avgSharpe = combo.sharpeSum / combo.totalPeriods;
    combo.stabilityRatio = combo.profitablePeriods / combo.totalPeriods;

    // Stable zone: profitable in >= minStablePeriods and avgSharpe >= minSharpe
    if (combo.profitablePeriods >= minStablePeriods && combo.avgSharpe >= minSharpe) {
      stableZones.push({
        param1: combo.param1,
        param1Value: combo.param1Value,
        param2: combo.param2,
        param2Value: combo.param2Value,
        profitablePeriods: combo.profitablePeriods,
        totalPeriods: combo.totalPeriods,
        stabilityRatio: combo.stabilityRatio,
        avgSharpe: combo.avgSharpe,
        periods: combo.periods
      });
    }
  }

  // Sort by stability (most stable first)
  stableZones.sort((a, b) => {
    if (b.stabilityRatio !== a.stabilityRatio) {
      return b.stabilityRatio - a.stabilityRatio;
    }
    return b.avgSharpe - a.avgSharpe;
  });

  return stableZones;
}

/**
 * Calculate stability statistics
 */
function calculateStabilityStatistics(heatmapData, stableZones, baseCase, options) {
  const minStableZoneSize = options.minStableZoneSize || 5; // Minimum combinations in stable zone
  const minStableZoneMonths = options.minStableZoneMonths || 6; // Minimum stability duration

  // Check if stable zones exist and meet criteria
  const hasStableZones = stableZones.length > 0;
  const largestStableZone = stableZones.length > 0 
    ? Math.max(...stableZones.map(z => z.profitablePeriods))
    : 0;

  // Calculate zone coverage (percentage of parameter space that's stable)
  const totalCombinations = heatmapData.length;
  const stableCombinations = stableZones.length;
  const zoneCoverage = totalCombinations > 0 
    ? (stableCombinations / totalCombinations) * 100 
    : 0;

  // Check pass criteria: stable profit zone >6 months
  // We interpret this as: stable zones exist with profitability across >= 3 periods (6+ months)
  const passed = hasStableZones && 
                 largestStableZone >= 3 && // Profitable in at least 3 periods (6+ months)
                 stableZones.length >= minStableZoneSize; // At least N stable combinations

  return {
    totalCombinations,
    stableCombinations,
    zoneCoverage,
    largestStableZone,
    hasStableZones,
    passed,
    reason: passed 
      ? null 
      : `No stable profit zones found with >6 months stability (found ${stableZones.length} stable zones, largest: ${largestStableZone} periods)`
  };
}

/**
 * Store parameter stability results in database
 */
async function storeParameterStabilityResults(backtestRunId, results) {
  try {
    const status = results.statistics.passed ? 'passed' : 'failed';
    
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
        'parameter_stability',
        status,
        JSON.stringify(results),
        JSON.stringify({
          minStableZoneSize: 5,
          minStableZoneMonths: 6,
          minStablePeriods: 3,
          minStableSharpe: 1.0
        })
      ]
    );

    logger.debug('Stored parameter stability results', {
      backtestRunId,
      status
    });
  } catch (error) {
    logger.error('Error storing parameter stability results', {
      backtestRunId,
      error: error.message
    });
    // Don't throw - analysis can still succeed even if storage fails
  }
}

/**
 * Get parameter stability results for a backtest run
 */
async function getParameterStabilityResults(backtestRunId) {
  try {
    const result = await pool.query(
      `SELECT * FROM backtest_validations
       WHERE backtest_run_id = $1 AND validation_type = 'parameter_stability'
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
    logger.error('Error getting parameter stability results', {
      backtestRunId,
      error: error.message
    });
    throw error;
  }
}

module.exports = {
  runParameterStabilityAnalysis,
  getParameterStabilityResults
};

