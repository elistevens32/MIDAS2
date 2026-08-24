/**
 * Extracted Registry Writer Functions
 * 
 * Phase 1: Functions extracted from midas-alpha-miner/registry/writer.js before Alpha Miner removal
 * 
 * These functions will be integrated into signal-gen/strategy-passport/ingester.js during
 * Strategy Passport ingestion development (MIDAS_UPDATES_DEC.md Phase 1.5).
 * 
 * NOTE: Some dependencies are Alpha Miner specific and will need to be adapted:
 * - shouldRejectStrategy (darkforest/analyzer) - used for validateDarkForest option
 * - updateStrategyCache (registry/cache) - Redis cache functionality
 * These can be made optional or removed when integrating for Strategy Passport ingestion.
 */

const pool = require('../../config/dbConfig');

/**
 * Generate strategy DNA fingerprint
 * 
 * Phase 2.2 - Check 6: Enhanced fingerprint includes all required components.
 * Uses shared fingerprint generator to ensure consistency across all modules.
 * 
 * Creates a hash from strategy parameters, bar type, and all version components:
 * - Parameters
 * - TSN filter versions
 * - Forecast Engine version
 * - Bar construction version
 * 
 * @param {Object} strategy - Strategy object
 * @returns {string} DNA fingerprint hash (32 bytes = 64 hex characters)
 */
function generateDnaFingerprint(strategy) {
  // Phase 2.2 - Check 6: Use shared fingerprint generator
  const { generateStrategyFingerprint } = require('../../shared/fingerprint/strategyFingerprint');
  
  const { bar_type, parameters, name, strategy_file } = strategy;
  
  // Generate fingerprint using shared generator
  return generateStrategyFingerprint({
    strategyName: name,
    strategyFile: strategy_file,
    parameters: parameters || {},
    symbol: strategy.symbol || null,
    timeframe: bar_type || null,
    tsnOverrides: strategy.tsn_overrides || {}
  });
}

/**
 * Check if strategy with same name exists
 * @param {string} name - Strategy name
 * @returns {Promise<Object|null>} Existing strategy or null
 */
async function findStrategyByName(name) {
  const query = 'SELECT * FROM strategies WHERE name = $1';
  const result = await pool.query(query, [name]);
  return result.rows[0] || null;
}

/**
 * Check if strategy with same DNA fingerprint exists
 * @param {string} dnaFingerprint - DNA fingerprint hash
 * @returns {Promise<Object|null>} Existing strategy or null
 */
async function findStrategyByDna(dnaFingerprint) {
  if (!dnaFingerprint) return null;
  
  const query = 'SELECT * FROM strategies WHERE dna_fingerprint = $1';
  const result = await pool.query(query, [dnaFingerprint]);
  return result.rows[0] || null;
}

/**
 * Validate strategy data before writing
 * @param {Object} strategy - Strategy object
 * @returns {Object} Validation result
 */
function validateStrategyData(strategy) {
  const errors = [];

  // Required fields
  if (!strategy.name || typeof strategy.name !== 'string') {
    errors.push('Strategy name is required and must be a string');
  }
  if (!strategy.strategy_file || typeof strategy.strategy_file !== 'string') {
    errors.push('Strategy file is required and must be a string');
  }
  if (!strategy.bar_type || typeof strategy.bar_type !== 'string') {
    errors.push('Bar type is required and must be a string');
  }
  if (!strategy.parameters || typeof strategy.parameters !== 'object') {
    errors.push('Parameters are required and must be an object');
  }

  // Validate numeric fields
  if (strategy.sharpe !== undefined && (isNaN(strategy.sharpe) || strategy.sharpe < 0)) {
    errors.push('Sharpe must be a non-negative number');
  }
  if (strategy.darkforest_score !== undefined && (isNaN(strategy.darkforest_score) || strategy.darkforest_score < 0 || strategy.darkforest_score > 100)) {
    errors.push('Dark Forest score must be between 0 and 100');
  }
  if (strategy.toxicity_score !== undefined && (isNaN(strategy.toxicity_score) || strategy.toxicity_score < 0 || strategy.toxicity_score > 1)) {
    errors.push('Toxicity score must be between 0 and 1');
  }
  if (strategy.predator_score !== undefined && (isNaN(strategy.predator_score) || strategy.predator_score < 0 || strategy.predator_score > 1)) {
    errors.push('Predator score must be between 0 and 1');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Write strategy to registry
 * 
 * NOTE: This function includes Alpha Miner specific dependencies:
 * - shouldRejectStrategy (darkforest/analyzer) - used when validateDarkForest = true
 * - updateStrategyCache (registry/cache) - Redis cache functionality
 * 
 * When integrating for Strategy Passport ingestion, these should be made optional
 * or removed as Strategy Passports come pre-validated from Python Alpha Miner.
 * 
 * @param {Object} strategyResult - Strategy result object with all metrics
 * @param {Object} options - Options:
 *   - updateIfExists: Update existing strategy if name matches (default: false)
 *   - skipDuplicateCheck: Skip DNA fingerprint duplicate check (default: false)
 *   - validateDarkForest: Validate Dark Forest metrics before writing (default: true)
 *     NOTE: Requires shouldRejectStrategy from darkforest/analyzer - Alpha Miner specific
 * @returns {Promise<Object>} Result:
 *   - success: Boolean indicating success
 *   - strategyId: Strategy ID (if successful)
 *   - isUpdate: Boolean indicating if this was an update
 *   - errors: Array of errors (if any)
 *   - warnings: Array of warnings (if any)
 */
async function writeStrategyToRegistry(strategyResult, options = {}) {
  const {
    updateIfExists = false,
    skipDuplicateCheck = false,
    validateDarkForest = true
  } = options;

  const warnings = [];
  const errors = [];

  // Validate strategy data
  const validation = validateStrategyData(strategyResult);
  if (!validation.valid) {
    return {
      success: false,
      strategyId: null,
      isUpdate: false,
      errors: validation.errors,
      warnings: []
    };
  }

  // Validate Dark Forest metrics if enabled
  // NOTE: This requires shouldRejectStrategy from darkforest/analyzer (Alpha Miner specific)
  // For Strategy Passport ingestion, this validation should be skipped as passports come pre-validated
  if (validateDarkForest && strategyResult.darkforest_result) {
    try {
      const { shouldRejectStrategy } = require('../../midas-alpha-miner/darkforest/analyzer');
      
      const darkForestRejection = shouldRejectStrategy(
        strategyResult.darkforest_result,
        strategyResult,
        {
          tradeCount: {
            tradeCount: strategyResult.total_trades,
            startDate: strategyResult.start_date,
            endDate: strategyResult.end_date,
            oosTradeCount: strategyResult.oos_trade_count,
            oosStartDate: strategyResult.oos_start_date,
            oosEndDate: strategyResult.oos_end_date
          }
        }
      );

      if (darkForestRejection.rejected) {
        // Build detailed error message
        let errorMessage = `Strategy failed validation: ${darkForestRejection.reason}`;
        
        // Add R-Multiple specific error details if available
        if (darkForestRejection.rMultipleValidation && darkForestRejection.rMultipleValidation.failures) {
          errorMessage += '\nR-Multiple Validation Failures:';
          darkForestRejection.rMultipleValidation.failures.forEach(failure => {
            errorMessage += `\n  - ${failure}`;
          });
        }
        
        // Add other failure details
        if (darkForestRejection.failures && darkForestRejection.failures.length > 0) {
          errorMessage += '\nAdditional Failures:';
          darkForestRejection.failures.forEach(failure => {
            errorMessage += `\n  - ${failure}`;
          });
        }
        
        errors.push(errorMessage);
        return {
          success: false,
          strategyId: null,
          isUpdate: false,
          errors,
          warnings
        };
      }
    } catch (error) {
      // If darkforest/analyzer is not available (after Alpha Miner removal), skip validation
      warnings.push(`Dark Forest validation skipped: ${error.message}`);
    }
  }

  // Check for duplicate name
  const existingByName = await findStrategyByName(strategyResult.name);
  if (existingByName && !updateIfExists) {
    errors.push(`Strategy with name "${strategyResult.name}" already exists`);
    return {
      success: false,
      strategyId: existingByName.id,
      isUpdate: false,
      errors,
      warnings
    };
  }

  // Generate DNA fingerprint
  const dnaFingerprint = generateDnaFingerprint(strategyResult);

  // Check for duplicate DNA fingerprint (optional)
  if (!skipDuplicateCheck) {
    const existingByDna = await findStrategyByDna(dnaFingerprint);
    if (existingByDna && existingByDna.name !== strategyResult.name) {
      warnings.push(`Strategy with same DNA fingerprint exists: ${existingByDna.name} (ID: ${existingByDna.id})`);
    }
  }

  // Phase 2.5: Calculate R-Multiple aggregation if trades are provided
  let avg_r_multiple = strategyResult.avg_r_multiple;
  let r_multiple_distribution = strategyResult.r_multiple_distribution;
  
  if (strategyResult.trades && Array.isArray(strategyResult.trades) && strategyResult.trades.length > 0) {
    try {
      const { aggregateRMultipleMetrics } = require('../../utils/rMultipleCalculator');
      const rMultipleAgg = aggregateRMultipleMetrics(strategyResult.trades);
      if (rMultipleAgg.avg_r_multiple !== null) {
        avg_r_multiple = avg_r_multiple || rMultipleAgg.avg_r_multiple;
        r_multiple_distribution = r_multiple_distribution || rMultipleAgg.r_multiple_distribution;
      }
    } catch (error) {
      warnings.push(`R-Multiple calculation skipped: ${error.message}`);
    }
  }

  // Prepare data for insert/update
  const insertQuery = `
    INSERT INTO strategies (
      name, strategy_file, bar_type, parameters,
      sharpe, max_drawdown, half_life_months, darkforest_score,
      toxicity_score, predator_score, total_trades, trades_per_year,
      win_rate, profit_factor, oos_is_ratio, slippage_sharpe_degradation,
      regime_half_life_low_vix, regime_half_life_high_vix,
      regime_half_life_trending, regime_half_life_mean_reverting,
      spoofing_test_passed, spoofing_sharpe_degradation,
      oos_sharpe, oos_trades, oos_start_date, wfo_passes,
      avg_r_multiple, r_multiple_distribution,
      dna_fingerprint, active, updated_at
    ) VALUES (
      $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
      $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, NOW()
    )
    RETURNING id
  `;

  const updateQuery = `
    UPDATE strategies SET
      strategy_file = $2, bar_type = $3, parameters = $4,
      sharpe = $5, max_drawdown = $6, half_life_months = $7, darkforest_score = $8,
      toxicity_score = $9, predator_score = $10, total_trades = $11, trades_per_year = $12,
      win_rate = $13, profit_factor = $14, oos_is_ratio = $15, slippage_sharpe_degradation = $16,
      regime_half_life_low_vix = $17, regime_half_life_high_vix = $18,
      regime_half_life_trending = $19, regime_half_life_mean_reverting = $20,
      spoofing_test_passed = $21, spoofing_sharpe_degradation = $22,
      oos_sharpe = $23, oos_trades = $24, oos_start_date = $25, wfo_passes = $26,
      avg_r_multiple = $27, r_multiple_distribution = $28,
      dna_fingerprint = $29, updated_at = NOW()
    WHERE name = $1
    RETURNING id
  `;

  const values = [
    strategyResult.name,
    strategyResult.strategy_file,
    strategyResult.bar_type,
    JSON.stringify(strategyResult.parameters),
    strategyResult.sharpe || null,
    strategyResult.max_drawdown || null,
    strategyResult.half_life_months || null,
    strategyResult.darkforest_score || null,
    strategyResult.toxicity_score || null,
    strategyResult.predator_score || null,
    strategyResult.total_trades || null,
    strategyResult.trades_per_year || null,
    strategyResult.win_rate || null,
    strategyResult.profit_factor || null,
    strategyResult.oos_is_ratio || null,
    strategyResult.slippage_sharpe_degradation || null,
    strategyResult.regime_half_life_low_vix || null,
    strategyResult.regime_half_life_high_vix || null,
    strategyResult.regime_half_life_trending || null,
    strategyResult.regime_half_life_mean_reverting || null,
    strategyResult.spoofing_test_passed || false,
    strategyResult.spoofing_sharpe_degradation || null,
    // Phase 6: Brutal OOS Enforcement columns
    strategyResult.oos_sharpe || null,
    strategyResult.oos_trades || null,
    strategyResult.oos_start_date || '2021-01-01',
    strategyResult.wfo_passes || false,
    // Phase 2.5: R-Multiple Metrics
    avg_r_multiple || null,
    r_multiple_distribution ? JSON.stringify(r_multiple_distribution) : null,
    dnaFingerprint,
    strategyResult.active || false
  ];

  try {
    let result;
    let isUpdate = false;

    if (existingByName && updateIfExists) {
      // Update existing strategy
      result = await pool.query(updateQuery, values);
      isUpdate = true;
    } else {
      // Insert new strategy
      result = await pool.query(insertQuery, values);
    }

    const strategyId = result.rows[0].id;

    // Update Redis cache if strategy is active
    // NOTE: This requires updateStrategyCache from registry/cache (Alpha Miner specific)
    // For Strategy Passport ingestion, this can be made optional or removed
    if (strategyResult.active) {
      try {
        const { updateStrategyCache } = require('../../midas-alpha-miner/registry/cache');
        await updateStrategyCache(strategyId, {
          strategy: strategyResult,
          force: true
        });
      } catch (cacheError) {
        warnings.push(`Failed to update Redis cache: ${cacheError.message}`);
      }
    }

    return {
      success: true,
      strategyId,
      isUpdate,
      errors: [],
      warnings
    };

  } catch (error) {
    // Handle unique constraint violation
    if (error.code === '23505') { // PostgreSQL unique violation
      errors.push(`Strategy with name "${strategyResult.name}" already exists`);
      return {
        success: false,
        strategyId: null,
        isUpdate: false,
        errors,
        warnings
      };
    }

    // Handle other database errors
    errors.push(`Database error: ${error.message}`);
    return {
      success: false,
      strategyId: null,
      isUpdate: false,
      errors,
      warnings
    };
  }
}

module.exports = {
  writeStrategyToRegistry,
  generateDnaFingerprint,
  findStrategyByName,
  findStrategyByDna,
  validateStrategyData
};
