/**
 * Strategy Passport Ingester
 * 
 * Main ingestion logic for Strategy Passport JSON with idempotency
 * 
 * Phase 1.5: Strategy Passport Ingester
 * 
 * Usage:
 *   const ingester = require('./ingester');
 *   const result = await ingester.ingestStrategyPassport(passportJson, {
 *     dryRun: false,
 *     updateIfExists: false,
 *     skipDuplicates: false
 *   });
 */

const validator = require('./validator');
const transformer = require('./transformer');
const strategyMapper = require('./strategyMapper');
const paramValidator = require('./paramValidator');
const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');
const { generateStrategyFingerprint } = require('../../shared/fingerprint/strategyFingerprint');
const prometheusMetrics = require('../monitoring/prometheusMetrics');

/**
 * Map parameter names from Strategy Passport format (snake_case) to MIDAS format (camelCase)
 * 
 * Strategy Passport uses snake_case: fast_ma, mid_ma, rsi_period
 * MIDAS strategies expect camelCase: fast, mid, rsiPeriod
 * 
 * @param {Object} passportParams - Parameters from Strategy Passport (snake_case)
 * @param {string} strategyName - Strategy name to determine mapping rules
 * @returns {Object} Parameters in MIDAS format (camelCase)
 */
function mapParameterNames(passportParams, strategyName) {
  if (!passportParams || typeof passportParams !== 'object') {
    return {};
  }
  
  // Common parameter name mappings
  // Strategy-specific mappings can be added here
  const parameterMappings = {
    // Triple MA RSI mappings
    'triple_ma_rsi': {
      'fast_ma': 'fast',
      'mid_ma': 'mid',
      'slow_ma': 'slow',
      'rsi_period': 'rsiPeriod',
      'rsi_oversold': 'rsiOversold',
      'rsi_overbought': 'rsiOverbought'
    },
    // Add more strategy-specific mappings as needed
  };
  
  // Get strategy-specific mapping or use default
  const mapping = parameterMappings[strategyName] || {};
  
  // Map parameters
  const mappedParams = {};
  for (const [key, value] of Object.entries(passportParams)) {
    // Use mapped name if available, otherwise keep original
    const mappedKey = mapping[key] || key;
    mappedParams[mappedKey] = value;
  }
  
  return mappedParams;
}

/**
 * Find strategy by passport_id
 * 
 * @param {string} passportId - Passport ID from Strategy Passport
 * @returns {Promise<Object|null>} Existing strategy or null
 */
async function findStrategyByPassportId(passportId) {
  if (!passportId) {
    return null;
  }
  
  // Check if passport_id column exists (migration may not have been run)
  try {
    const query = 'SELECT * FROM strategies WHERE passport_id = $1';
    const result = await pool.query(query, [passportId]);
    return result.rows[0] || null;
  } catch (error) {
    // If column doesn't exist, fall back to checking by name
    // PostgreSQL error code 42703 = undefined_column, or error message contains "does not exist"
    const isMissingColumnError = error.code === '42703' || 
      (error.message && error.message.includes('does not exist') && error.message.includes('passport_id'));
    
    if (isMissingColumnError) {
      logger.warn('passport_id column does not exist, falling back to name check. Run migration: db/migrations/add-strategy-passport-columns.js', {
        passportId
      });
      // Fall back to name check (passport_id is used as name in transformer)
      const nameQuery = 'SELECT * FROM strategies WHERE name = $1';
      const result = await pool.query(nameQuery, [passportId]);
      return result.rows[0] || null;
    }
    logger.error('Error finding strategy by passport_id', {
      passportId,
      error: error.message,
      errorCode: error.code
    });
    throw error;
  }
}

/**
 * Find strategy by DNA fingerprint
 * 
 * @param {string} dnaFingerprint - DNA fingerprint hash
 * @returns {Promise<Object|null>} Existing strategy or null
 */
async function findStrategyByDna(dnaFingerprint) {
  if (!dnaFingerprint) {
    return null;
  }
  
  const query = 'SELECT * FROM strategies WHERE dna_fingerprint = $1';
  try {
    const result = await pool.query(query, [dnaFingerprint]);
    return result.rows[0] || null;
  } catch (error) {
    logger.error('Error finding strategy by DNA fingerprint', {
      error: error.message
    });
    throw error;
  }
}

/**
 * Write strategy to database
 * 
 * @param {Object} midasStrategy - Strategy object in MIDAS format
 * @returns {Promise<number>} Strategy ID
 */
async function writeStrategy(midasStrategy) {
  // Generate DNA fingerprint
  // Note: symbol is not stored in midasStrategy, use null or extract from raw_passport_json if needed
  const dnaFingerprint = generateStrategyFingerprint({
    strategyName: midasStrategy.name,
    strategyFile: midasStrategy.strategy_file,
    parameters: midasStrategy.parameters,
    symbol: null, // Symbol not stored in strategies table, only in passport
    timeframe: midasStrategy.bar_type || null,
    tsnOverrides: {}
  });
  
  // Try with passport columns first, fall back if they don't exist
  let insertQuery;
  let values;
  
  // Try full query with passport columns
  try {
    insertQuery = `
      INSERT INTO strategies (
        name, strategy_file, bar_type, parameters,
        sharpe, max_drawdown, half_life_months, darkforest_score,
        toxicity_score, predator_score, total_trades, trades_per_year,
        win_rate, profit_factor, oos_is_ratio, slippage_sharpe_degradation,
        regime_half_life_low_vix, regime_half_life_high_vix,
        regime_half_life_trending, regime_half_life_mean_reverting,
        spoofing_test_passed, spoofing_sharpe_degradation,
        dna_fingerprint, active,
        passport_id, passport_version, passport_created_at, raw_passport_json, status,
        created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
        $17, $18, $19, $20, $21, $22, $23, $24,
        $25, $26, $27, $28, $29,
        NOW(), NOW()
      )
      RETURNING id
    `;
    
    values = [
      midasStrategy.name,
      midasStrategy.strategy_file,
      midasStrategy.bar_type,
      JSON.stringify(midasStrategy.parameters),
      midasStrategy.sharpe || null,
      midasStrategy.max_drawdown || null,
      midasStrategy.half_life_months || null,
      midasStrategy.darkforest_score || null,
      midasStrategy.toxicity_score || null,
      midasStrategy.predator_score || null,
      midasStrategy.total_trades || null,
      midasStrategy.trades_per_year || null,
      midasStrategy.win_rate || null,
      midasStrategy.profit_factor || null,
      midasStrategy.oos_is_ratio || null,
      midasStrategy.slippage_sharpe_degradation || null,
      midasStrategy.regime_half_life_low_vix || null,
      midasStrategy.regime_half_life_high_vix || null,
      midasStrategy.regime_half_life_trending || null,
      midasStrategy.regime_half_life_mean_reverting || null,
      midasStrategy.spoofing_test_passed || false,
      midasStrategy.spoofing_sharpe_degradation || null,
      dnaFingerprint,
      midasStrategy.active || false,
      // Passport columns
      midasStrategy.passport_id,
      midasStrategy.passport_version || null,
      midasStrategy.passport_created_at || null,
      JSON.stringify(midasStrategy.raw_passport_json),
      midasStrategy.status || 'draft'
    ];
    
    const result = await pool.query(insertQuery, values);
    return result.rows[0].id;
    
  } catch (error) {
    // If passport columns don't exist, try without them
    // PostgreSQL error: column "passport_id" of relation "strategies" does not exist
    // Error code: 42703 = undefined_column
    const isMissingColumnError = error.code === '42703' || 
      (error.message && error.message.includes('does not exist') && (
        error.message.includes('passport_id') || 
        error.message.includes('passport_version') ||
        error.message.includes('raw_passport_json') ||
        error.message.includes('status')
      ));
    
    if (isMissingColumnError) {
      logger.warn('Passport columns do not exist, creating strategy without them. Run migration: db/migrations/add-strategy-passport-columns.js', {
        strategyName: midasStrategy.name
      });
      
      // Fallback query without passport columns
      insertQuery = `
        INSERT INTO strategies (
          name, strategy_file, bar_type, parameters,
          sharpe, max_drawdown, half_life_months, darkforest_score,
          toxicity_score, predator_score, total_trades, trades_per_year,
          win_rate, profit_factor, oos_is_ratio, slippage_sharpe_degradation,
          regime_half_life_low_vix, regime_half_life_high_vix,
          regime_half_life_trending, regime_half_life_mean_reverting,
          spoofing_test_passed, spoofing_sharpe_degradation,
          dna_fingerprint, active,
          created_at, updated_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
          $17, $18, $19, $20, $21, $22, $23, $24,
          NOW(), NOW()
        )
        RETURNING id
      `;
      
      values = [
        midasStrategy.name,
        midasStrategy.strategy_file,
        midasStrategy.bar_type,
        JSON.stringify(midasStrategy.parameters),
        midasStrategy.sharpe || null,
        midasStrategy.max_drawdown || null,
        midasStrategy.half_life_months || null,
        midasStrategy.darkforest_score || null,
        midasStrategy.toxicity_score || null,
        midasStrategy.predator_score || null,
        midasStrategy.total_trades || null,
        midasStrategy.trades_per_year || null,
        midasStrategy.win_rate || null,
        midasStrategy.profit_factor || null,
        midasStrategy.oos_is_ratio || null,
        midasStrategy.slippage_sharpe_degradation || null,
        midasStrategy.regime_half_life_low_vix || null,
        midasStrategy.regime_half_life_high_vix || null,
        midasStrategy.regime_half_life_trending || null,
        midasStrategy.regime_half_life_mean_reverting || null,
        midasStrategy.spoofing_test_passed || false,
        midasStrategy.spoofing_sharpe_degradation || null,
        dnaFingerprint,
        midasStrategy.active || false
      ];
      
      const result = await pool.query(insertQuery, values);
      return result.rows[0].id;
    }
    
    // Re-throw if it's a different error
    logger.error('Error writing strategy to database', {
      strategyName: midasStrategy.name,
      passportId: midasStrategy.passport_id,
      error: error.message
    });
    throw error;
  }
}

/**
 * Update existing strategy
 * 
 * @param {number} strategyId - Strategy ID
 * @param {Object} midasStrategy - Updated strategy object
 * @returns {Promise<Object>} Updated strategy
 */
async function updateStrategy(strategyId, midasStrategy) {
  // Generate DNA fingerprint
  // Note: symbol is not stored in midasStrategy, use null or extract from raw_passport_json if needed
  const dnaFingerprint = generateStrategyFingerprint({
    strategyName: midasStrategy.name,
    strategyFile: midasStrategy.strategy_file,
    parameters: midasStrategy.parameters,
    symbol: null, // Symbol not stored in strategies table, only in passport
    timeframe: midasStrategy.bar_type || null,
    tsnOverrides: {}
  });
  
  const updateQuery = `
    UPDATE strategies SET
      strategy_file = $2, bar_type = $3, parameters = $4,
      sharpe = $5, max_drawdown = $6, half_life_months = $7, darkforest_score = $8,
      toxicity_score = $9, predator_score = $10, total_trades = $11, trades_per_year = $12,
      win_rate = $13, profit_factor = $14, oos_is_ratio = $15, slippage_sharpe_degradation = $16,
      regime_half_life_low_vix = $17, regime_half_life_high_vix = $18,
      regime_half_life_trending = $19, regime_half_life_mean_reverting = $20,
      spoofing_test_passed = $21, spoofing_sharpe_degradation = $22,
      dna_fingerprint = $23,
      passport_version = $24, passport_created_at = $25, raw_passport_json = $26, status = $27,
      updated_at = NOW()
    WHERE id = $1
    RETURNING *
  `;
  
  const values = [
    strategyId,
    midasStrategy.strategy_file,
    midasStrategy.bar_type,
    JSON.stringify(midasStrategy.parameters),
    midasStrategy.sharpe || null,
    midasStrategy.max_drawdown || null,
    midasStrategy.half_life_months || null,
    midasStrategy.darkforest_score || null,
    midasStrategy.toxicity_score || null,
    midasStrategy.predator_score || null,
    midasStrategy.total_trades || null,
    midasStrategy.trades_per_year || null,
    midasStrategy.win_rate || null,
    midasStrategy.profit_factor || null,
    midasStrategy.oos_is_ratio || null,
    midasStrategy.slippage_sharpe_degradation || null,
    midasStrategy.regime_half_life_low_vix || null,
    midasStrategy.regime_half_life_high_vix || null,
    midasStrategy.regime_half_life_trending || null,
    midasStrategy.regime_half_life_mean_reverting || null,
    midasStrategy.spoofing_test_passed || false,
    midasStrategy.spoofing_sharpe_degradation || null,
    dnaFingerprint,
    midasStrategy.passport_version || null,
    midasStrategy.passport_created_at || null,
    JSON.stringify(midasStrategy.raw_passport_json),
    midasStrategy.status || 'draft'
  ];
  
  try {
    const result = await pool.query(updateQuery, values);
    return result.rows[0];
  } catch (error) {
    // If passport columns don't exist, try without them
    const isMissingColumnError = error.code === '42703' || 
      (error.message && error.message.includes('does not exist') && (
        error.message.includes('passport_version') ||
        error.message.includes('passport_created_at') ||
        error.message.includes('raw_passport_json') ||
        error.message.includes('status')
      ));
    
    if (isMissingColumnError) {
      logger.warn('Passport columns do not exist, updating strategy without them. Run migration: db/migrations/add-strategy-passport-columns.js', {
        strategyId
      });
      
      // Fallback query without passport columns
      const fallbackUpdateQuery = `
        UPDATE strategies SET
          strategy_file = $2, bar_type = $3, parameters = $4,
          sharpe = $5, max_drawdown = $6, half_life_months = $7, darkforest_score = $8,
          toxicity_score = $9, predator_score = $10, total_trades = $11, trades_per_year = $12,
          win_rate = $13, profit_factor = $14, oos_is_ratio = $15, slippage_sharpe_degradation = $16,
          regime_half_life_low_vix = $17, regime_half_life_high_vix = $18,
          regime_half_life_trending = $19, regime_half_life_mean_reverting = $20,
          spoofing_test_passed = $21, spoofing_sharpe_degradation = $22,
          dna_fingerprint = $23,
          updated_at = NOW()
        WHERE id = $1
        RETURNING *
      `;
      
      const fallbackValues = [
        strategyId,
        midasStrategy.strategy_file,
        midasStrategy.bar_type,
        JSON.stringify(midasStrategy.parameters),
        midasStrategy.sharpe || null,
        midasStrategy.max_drawdown || null,
        midasStrategy.half_life_months || null,
        midasStrategy.darkforest_score || null,
        midasStrategy.toxicity_score || null,
        midasStrategy.predator_score || null,
        midasStrategy.total_trades || null,
        midasStrategy.trades_per_year || null,
        midasStrategy.win_rate || null,
        midasStrategy.profit_factor || null,
        midasStrategy.oos_is_ratio || null,
        midasStrategy.slippage_sharpe_degradation || null,
        midasStrategy.regime_half_life_low_vix || null,
        midasStrategy.regime_half_life_high_vix || null,
        midasStrategy.regime_half_life_trending || null,
        midasStrategy.regime_half_life_mean_reverting || null,
        midasStrategy.spoofing_test_passed || false,
        midasStrategy.spoofing_sharpe_degradation || null,
        dnaFingerprint
      ];
      
      const result = await pool.query(fallbackUpdateQuery, fallbackValues);
      return result.rows[0];
    }
    
    logger.error('Error updating strategy', {
      strategyId,
      error: error.message,
      errorCode: error.code
    });
    throw error;
  }
}

/**
 * Ingest Strategy Passport JSON
 * 
 * Main ingestion function with full validation and idempotency handling
 * 
 * @param {Object} passportJson - Strategy Passport JSON object
 * @param {Object} options - Options:
 *   - dryRun: boolean - If true, validate and transform but don't write to DB (default: false)
 *   - updateIfExists: boolean - Update existing strategy if duplicate found (default: false)
 *   - skipDuplicates: boolean - Skip if duplicate found (default: false)
 * @returns {Promise<Object>} Result:
 *   - strategyId: number - Strategy ID (if successful)
 *   - status: string - 'ingested', 'updated', 'skipped', 'would_create', 'would_update'
 *   - dryRun: boolean - Whether this was a dry run
 *   - errors: string[] - Array of errors (if any)
 * 
 * @example
 *   const result = await ingestStrategyPassport(passportJson, {
 *     dryRun: false,
 *     updateIfExists: true
 *   });
 */
async function ingestStrategyPassport(passportJson, options = {}) {
  const {
    dryRun = false,
    updateIfExists = false,
    skipDuplicates = false
  } = options;
  
  const errors = [];
  const startTime = Date.now();
  
  try {
    // Log full original passport JSON (for audit/debugging)
    logger.info('Ingesting Strategy Passport', {
      passportId: passportJson.strategy_id,
      strategyName: passportJson.strategy_name,
      symbol: passportJson.symbol,
      timeframe: passportJson.timeframe,
      dryRun,
      updateIfExists,
      skipDuplicates
    });
    
    // 1. Validate against schema
    const validation = validator.validateStrategyPassport(passportJson);
    if (!validation.valid) {
      // Phase 4.4: Enhanced error messages with field-level details
      const errorDetails = validation.errors.map(e => {
        const fieldPath = e.field || e.path || 'unknown';
        return `${fieldPath}: ${e.message}`;
      }).join('; ');
      
      const errorMsg = `Invalid Strategy Passport - ${validation.errors.length} error(s): ${errorDetails}`;
      errors.push(errorMsg);
      
      // Phase 4.1: Track validation failure
      const duration = (Date.now() - startTime) / 1000;
      prometheusMetrics.incrementPassportIngestion('validation_failed');
      prometheusMetrics.recordPassportIngestionDuration(duration, 'validation_failed');
      
      // Phase 4.4: Enhanced structured logging
      logger.warn('Strategy Passport validation failed', {
        passportId: passportJson.strategy_id,
        strategyName: passportJson.strategy_name,
        symbol: passportJson.symbol,
        timeframe: passportJson.timeframe,
        errorCount: validation.errors.length,
        errors: validation.errors.map(e => ({
          field: e.field || e.path,
          message: e.message,
          keyword: e.keyword
        })),
        durationSeconds: duration
      });
      
      return {
        strategyId: null,
        status: 'validation_failed',
        errorCategory: 'validation',
        errorCount: validation.errors.length,
        dryRun,
        errors
      };
    }
    
    // 2. Transform to MIDAS format
    const midasStrategy = transformer.transformPassportToMidas(passportJson);
    
    // 3. Check if strategy file exists
    const fileCheck = strategyMapper.validateStrategyFileExists(passportJson.strategy_name);
    if (!fileCheck.exists) {
      // Phase 4.4: Enhanced error message with actionable guidance
      const attemptedPathsList = fileCheck.attemptedPaths.length > 0 
        ? `\nChecked paths:\n${fileCheck.attemptedPaths.map(p => `  - ${p}`).join('\n')}`
        : '';
      const errorMsg = `Strategy file not found: "${passportJson.strategy_name}".${attemptedPathsList}\n\nAction: Ensure the strategy file exists in the strategies directory with the correct name.`;
      errors.push(errorMsg);
      
      // Phase 4.1: Track file not found failure
      const duration = (Date.now() - startTime) / 1000;
      prometheusMetrics.incrementPassportIngestion('failed');
      prometheusMetrics.recordPassportIngestionDuration(duration, 'failed');
      
      // Phase 4.4: Enhanced structured logging
      logger.warn('Strategy file not found', {
        passportId: passportJson.strategy_id,
        strategyName: passportJson.strategy_name,
        symbol: passportJson.symbol,
        timeframe: passportJson.timeframe,
        attemptedPaths: fileCheck.attemptedPaths,
        errorCategory: 'file_not_found',
        durationSeconds: duration
      });
      
      return {
        strategyId: null,
        status: 'file_not_found',
        errorCategory: 'file_not_found',
        attemptedPaths: fileCheck.attemptedPaths,
        dryRun,
        errors
      };
    }
    
    // 4. Map parameter names from snake_case to camelCase
    const mappedParameters = mapParameterNames(passportJson.parameters, passportJson.strategy_name);
    midasStrategy.parameters = mappedParameters;
    
    // 5. Validate parameters
    let paramValidation;
    try {
      paramValidation = await paramValidator.validateParameters(
        mappedParameters,
        fileCheck.filePath
      );
    } catch (error) {
      // Phase 4.4: Handle parameter validation errors gracefully
      const errorMsg = `Parameter validation error: ${error.message}. This may indicate the strategy file cannot be loaded or has syntax errors.`;
      errors.push(errorMsg);
      
      const duration = (Date.now() - startTime) / 1000;
      prometheusMetrics.incrementPassportIngestion('failed');
      prometheusMetrics.recordPassportIngestionDuration(duration, 'failed');
      
      logger.error('Parameter validation threw an error', {
        passportId: passportJson.strategy_id,
        strategyName: passportJson.strategy_name,
        symbol: passportJson.symbol,
        timeframe: passportJson.timeframe,
        filePath: fileCheck.filePath,
        error: error.message,
        stack: error.stack,
        errorCategory: 'parameter_validation_error',
        durationSeconds: duration
      });
      
      return {
        strategyId: null,
        status: 'parameter_validation_failed',
        errorCategory: 'parameter_validation_error',
        dryRun,
        errors
      };
    }
    
    if (!paramValidation.valid) {
      // Phase 4.4: Enhanced error message with parameter details
      const errorDetails = paramValidation.errors.length > 0
        ? `\nParameter errors:\n${paramValidation.errors.map(e => `  - ${e}`).join('\n')}`
        : '';
      const errorMsg = `Invalid parameters for strategy "${passportJson.strategy_name}".${errorDetails}\n\nAction: Check that parameter names and values match the strategy's expected format.`;
      errors.push(errorMsg);
      
      // Phase 4.1: Track parameter validation failure
      const duration = (Date.now() - startTime) / 1000;
      prometheusMetrics.incrementPassportIngestion('failed');
      prometheusMetrics.recordPassportIngestionDuration(duration, 'failed');
      
      // Phase 4.4: Enhanced structured logging
      logger.warn('Parameter validation failed', {
        passportId: passportJson.strategy_id,
        strategyName: passportJson.strategy_name,
        symbol: passportJson.symbol,
        timeframe: passportJson.timeframe,
        parameterCount: Object.keys(mappedParameters).length,
        errorCount: paramValidation.errors.length,
        errors: paramValidation.errors,
        errorCategory: 'parameter_validation_failed',
        durationSeconds: duration
      });
      
      return {
        strategyId: null,
        status: 'parameter_validation_failed',
        errorCategory: 'parameter_validation_failed',
        errorCount: paramValidation.errors.length,
        dryRun,
        errors
      };
    }
    
    // 6. Check for duplicate (idempotency) - use passport_id
    // Wrap in try-catch to handle missing passport_id column gracefully
    let existing = null;
    try {
      existing = await findStrategyByPassportId(passportJson.strategy_id);
    } catch (error) {
      // If passport_id column doesn't exist, log warning and continue
      // (fallback logic in findStrategyByPassportId should handle this, but extra safety)
      if (error.code === '42703' || (error.message && error.message.includes('does not exist'))) {
        logger.warn('Cannot check for duplicates: passport_id column missing. Run migration: db/migrations/add-strategy-passport-columns.js');
        existing = null; // Continue as if no duplicate found
      } else {
        throw error; // Re-throw if it's a different error
      }
    }
    
    if (existing) {
      if (updateIfExists) {
        // Update existing strategy
        if (dryRun) {
          const duration = (Date.now() - startTime) / 1000;
          prometheusMetrics.incrementPassportIngestion('would_update');
          prometheusMetrics.recordPassportIngestionDuration(duration, 'would_update');
          
          logger.info('Strategy Passport would be updated (dry run)', {
            passportId: passportJson.strategy_id,
            strategyId: existing.id,
            durationSeconds: duration
          });
          
          return {
            strategyId: existing.id,
            status: 'would_update',
            dryRun: true,
            errors: []
          };
        }
        const updated = await updateStrategy(existing.id, midasStrategy);
        const duration = (Date.now() - startTime) / 1000;
        prometheusMetrics.incrementPassportIngestion('updated');
        prometheusMetrics.recordPassportIngestionDuration(duration, 'updated');
        
        logger.info('Strategy Passport updated successfully', {
          passportId: passportJson.strategy_id,
          strategyId: updated.id,
          durationSeconds: duration
        });
        
        return {
          strategyId: updated.id,
          status: 'updated',
          dryRun: false,
          errors: []
        };
      } else if (skipDuplicates) {
        const duration = (Date.now() - startTime) / 1000;
        prometheusMetrics.incrementPassportIngestion('skipped');
        prometheusMetrics.recordPassportIngestionDuration(duration, 'skipped');
        
        logger.info('Strategy Passport skipped (duplicate)', {
          passportId: passportJson.strategy_id,
          strategyId: existing.id,
          durationSeconds: duration
        });
        
        return {
          strategyId: existing.id,
          status: 'skipped',
          reason: 'duplicate',
          dryRun: false,
          errors: []
        };
      } else {
        errors.push(`Strategy already exists: ${passportJson.strategy_id}`);
        const duration = (Date.now() - startTime) / 1000;
        prometheusMetrics.incrementPassportIngestion('duplicate');
        prometheusMetrics.recordPassportIngestionDuration(duration, 'duplicate');
        
        logger.warn('Strategy Passport duplicate detected', {
          passportId: passportJson.strategy_id,
          strategyId: existing.id,
          durationSeconds: duration
        });
        
        return {
          strategyId: existing.id,
          status: 'duplicate',
          dryRun,
          errors
        };
      }
    }
    
    // 7. Check for duplicate by DNA fingerprint (optional additional check)
    // Note: symbol is from passport, not midasStrategy
    const dnaFingerprint = generateStrategyFingerprint({
      strategyName: midasStrategy.name,
      strategyFile: midasStrategy.strategy_file,
      parameters: midasStrategy.parameters,
      symbol: passportJson.symbol || null,
      timeframe: midasStrategy.bar_type || null,
      tsnOverrides: {}
    });
    
    const existingByDna = await findStrategyByDna(dnaFingerprint);
    if (existingByDna) {
      // Check passport_id if column exists, otherwise skip this check
      const existingPassportId = existingByDna.passport_id || null;
      if (existingPassportId !== null && existingPassportId !== passportJson.strategy_id) {
        logger.warn('Strategy with same DNA fingerprint exists', {
          passportId: passportJson.strategy_id,
          existingStrategyId: existingByDna.id,
          existingPassportId: existingPassportId
        });
        // Don't fail - just log warning (passport_id is the primary idempotency check)
      }
    }
    
    // 8. If dry run, return without writing
    if (dryRun) {
      const duration = (Date.now() - startTime) / 1000;
      prometheusMetrics.incrementPassportIngestion('would_create');
      prometheusMetrics.recordPassportIngestionDuration(duration, 'would_create');
      
      logger.info('Strategy Passport would be created (dry run)', {
        passportId: passportJson.strategy_id,
        strategyName: passportJson.strategy_name,
        durationSeconds: duration
      });
      
      return {
        strategyId: null,
        status: 'would_create',
        valid: true,
        wouldCreate: true,
        midasStrategy,
        dryRun: true,
        errors: []
      };
    }
    
    // 9. Write to strategies table
    const strategyId = await writeStrategy(midasStrategy);
    
    // 10. Optionally create deployment if requested
    let deployment = null;
    if (options.autoCreateDeployment) {
      try {
        const deploymentCreator = require('./deploymentCreator');
        const deploymentResult = await deploymentCreator.createDeploymentFromStrategy(strategyId, {
          autoCreateDeployment: true,
          symbol: passportJson.symbol || null,
          active: options.deploymentActive !== undefined ? options.deploymentActive : false
        });
        deployment = deploymentResult.deployment;
        logger.info('Deployment created automatically', {
          deploymentId: deployment?.id,
          strategyId,
          symbol: passportJson.symbol
        });
      } catch (deploymentError) {
        logger.warn('Failed to create deployment automatically', {
          strategyId,
          error: deploymentError.message
        });
        // Don't fail ingestion if deployment creation fails
      }
    }
    
    // 11. Track successful ingestion and return result
    const duration = (Date.now() - startTime) / 1000;
    prometheusMetrics.incrementPassportIngestion('success');
    prometheusMetrics.recordPassportIngestionDuration(duration, 'success');
    
    logger.info('Strategy Passport ingested successfully', {
      strategyId,
      passportId: passportJson.strategy_id,
      strategyName: passportJson.strategy_name,
      symbol: passportJson.symbol,
      timeframe: passportJson.timeframe,
      deploymentCreated: !!deployment,
      durationSeconds: duration
    });
    
    return {
      strategyId,
      status: 'ingested',
      dryRun: false,
      errors: [],
      deployment: deployment || null
    };
    
  } catch (error) {
    // Phase 4.4: Enhanced error handling with categorization
    const duration = (Date.now() - startTime) / 1000;
    prometheusMetrics.incrementPassportIngestion('failed');
    prometheusMetrics.recordPassportIngestionDuration(duration, 'failed');
    
    // Categorize error type for better error messages
    let errorCategory = 'unknown';
    let errorMessage = error.message;
    let actionableMessage = error.message;
    
    // Database errors
    if (error.code === '23505') { // Unique constraint violation
      errorCategory = 'duplicate';
      errorMessage = `Strategy already exists with this passport_id: ${passportJson?.strategy_id}`;
      actionableMessage = 'Strategy already exists. Use updateIfExists=true to update, or skipDuplicates=true to skip.';
    } else if (error.code === '23503') { // Foreign key violation
      errorCategory = 'foreign_key';
      errorMessage = `Referenced resource does not exist: ${error.message}`;
      actionableMessage = 'Check that all referenced resources (e.g., strategy files, deployments) exist.';
    } else if (error.code === '23502') { // Not null violation
      errorCategory = 'required_field';
      errorMessage = `Required field missing: ${error.message}`;
      actionableMessage = 'Ensure all required fields are provided in the Strategy Passport.';
    } else if (error.code === '22003') { // Numeric value out of range
      errorCategory = 'data_range';
      errorMessage = `Numeric value out of range: ${error.message}`;
      actionableMessage = 'Check that numeric values (e.g., win_rate, sharpe) are within valid ranges.';
    } else if (error.code === '42703') { // Undefined column
      errorCategory = 'schema_mismatch';
      errorMessage = `Database column does not exist: ${error.message}`;
      actionableMessage = 'Run database migration: db/migrations/add-strategy-passport-columns.js';
    } else if (error.code === 'ECONNREFUSED' || error.code === 'ETIMEDOUT') {
      errorCategory = 'database_connection';
      errorMessage = `Database connection failed: ${error.message}`;
      actionableMessage = 'Check database connection and ensure PostgreSQL is running.';
    } else if (error.message && error.message.includes('JSON')) {
      errorCategory = 'data_format';
      errorMessage = `Data format error: ${error.message}`;
      actionableMessage = 'Ensure Strategy Passport is valid JSON and matches the schema.';
    } else if (error.message && error.message.includes('file')) {
      errorCategory = 'file_system';
      errorMessage = `File system error: ${error.message}`;
      actionableMessage = 'Check file permissions and ensure strategy files are accessible.';
    }
    
    // Phase 4.4: Enhanced structured error logging
    logger.error('Error ingesting Strategy Passport', {
      passportId: passportJson?.strategy_id || 'unknown',
      strategyName: passportJson?.strategy_name || 'unknown',
      symbol: passportJson?.symbol || 'unknown',
      timeframe: passportJson?.timeframe || 'unknown',
      errorCategory,
      errorCode: error.code || 'N/A',
      errorMessage,
      actionableMessage,
      stack: error.stack,
      durationSeconds: duration,
      dryRun,
      updateIfExists,
      skipDuplicates
    });
    
    errors.push(actionableMessage || errorMessage);
    return {
      strategyId: null,
      status: 'error',
      errorCategory,
      errorCode: error.code || null,
      dryRun,
      errors
    };
  }
}

module.exports = {
  ingestStrategyPassport,
  mapParameterNames,
  findStrategyByPassportId,
  findStrategyByDna,
  writeStrategy,
  updateStrategy
};
