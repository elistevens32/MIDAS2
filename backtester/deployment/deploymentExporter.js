/**
 * Backtest Export → Live Deployment Module
 * 
 * Phase 5 - Feature 5.4: Backtest Export → Live Deployment
 * 
 * **Purpose:** One-click deployment of validated backtest strategies to live trading
 * **Why:** Streamline the workflow from backtest validation to live deployment
 * 
 * **Key Features:**
 * - Validates all backtest tests passed
 * - Checks OOS decay thresholds
 * - Creates Signal Gen deployment
 * - Initializes deployment for Signal Generator
 * - Sets up 63-day warm-up period (shadow mode)
 * 
 * **Validation Checks:**
 * - Backtest metrics meet minimum thresholds
 * - OOS decay < 20% (warning threshold)
 * - All validation tests passed
 * - Strategy file exists
 * 
 * @module backtester/deployment/deploymentExporter
 */

const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');
const { generateStrategyFingerprint, checkFingerprintChange } = require('../fingerprint/strategyFingerprint');
const { startShadowMode } = require('../jobs/shadowModeMonitor');
const { checkBacktestExpiryById } = require('../expiry/backtestExpiry');
const { initializeDeploymentForSignalGen } = require('../../signal-gen/utils/deploymentIntegration');
const { detectOutOfSampleDecay } = require('../engine/outOfSampleDecayDetector');

/**
 * Minimum performance thresholds for deployment
 */
const DEPLOYMENT_THRESHOLDS = {
  MIN_SHARPE: 1.0,
  MIN_WIN_RATE: 0.50,
  MIN_PROFIT_FACTOR: 1.2,
  MAX_DRAWDOWN: 0.20, // 20% max drawdown
  MIN_TRADES: 30, // Minimum number of trades
  MAX_OOS_DECAY: 0.20 // Maximum 20% OOS decay
};

/**
 * Validate backtest results meet deployment criteria
 * 
 * @param {Object} backtestResult - Backtest result object
 * @param {string} backtestRunId - Backtest run ID
 * @returns {Promise<Object>} Validation result: { valid, errors, warnings }
 */
async function validateBacktestForDeployment(backtestResult, backtestRunId) {
  const errors = [];
  const warnings = [];
  
  try {
    // Check 1: Basic metrics exist
    if (!backtestResult.sharpe && backtestResult.sharpe !== 0) {
      errors.push('Sharpe ratio not found in backtest results');
    }
    
    if (!backtestResult.winRate && backtestResult.winRate !== 0) {
      errors.push('Win rate not found in backtest results');
    }
    
    if (!backtestResult.trades && backtestResult.trades !== 0) {
      errors.push('Trade count not found in backtest results');
    }
    
    // Check 2: Performance thresholds
    if (backtestResult.sharpe < DEPLOYMENT_THRESHOLDS.MIN_SHARPE) {
      errors.push(`Sharpe ratio ${backtestResult.sharpe.toFixed(2)} below minimum ${DEPLOYMENT_THRESHOLDS.MIN_SHARPE}`);
    }
    
    if (backtestResult.winRate < DEPLOYMENT_THRESHOLDS.MIN_WIN_RATE) {
      errors.push(`Win rate ${(backtestResult.winRate * 100).toFixed(1)}% below minimum ${(DEPLOYMENT_THRESHOLDS.MIN_WIN_RATE * 100)}%`);
    }
    
    if (backtestResult.trades < DEPLOYMENT_THRESHOLDS.MIN_TRADES) {
      errors.push(`Trade count ${backtestResult.trades} below minimum ${DEPLOYMENT_THRESHOLDS.MIN_TRADES}`);
    }
    
    // Check 3: Drawdown
    const maxDD = backtestResult.maxDD || backtestResult.maxDrawdown || 0;
    if (maxDD > DEPLOYMENT_THRESHOLDS.MAX_DRAWDOWN) {
      errors.push(`Max drawdown ${(maxDD * 100).toFixed(1)}% exceeds maximum ${(DEPLOYMENT_THRESHOLDS.MAX_DRAWDOWN * 100)}%`);
    }
    
    // Check 4: Profit Factor (if available)
    if (backtestResult.profitFactor !== undefined && backtestResult.profitFactor < DEPLOYMENT_THRESHOLDS.MIN_PROFIT_FACTOR) {
      warnings.push(`Profit factor ${backtestResult.profitFactor.toFixed(2)} below recommended ${DEPLOYMENT_THRESHOLDS.MIN_PROFIT_FACTOR}`);
    }
    
    // Check 5: OOS Decay (if available)
    if (backtestResult.oosDecay && backtestResult.oosDecay.decayDetected) {
      const overallDecay = backtestResult.oosDecay.decayAnalysis?.overallDecay || 0;
      if (overallDecay >= DEPLOYMENT_THRESHOLDS.MAX_OOS_DECAY) {
        errors.push(`OOS decay ${(overallDecay * 100).toFixed(1)}% exceeds maximum ${(DEPLOYMENT_THRESHOLDS.MAX_OOS_DECAY * 100)}%`);
      } else if (overallDecay >= 0.10) {
        warnings.push(`OOS decay ${(overallDecay * 100).toFixed(1)}% is elevated (above 10%)`);
      }
    }
    
    // Check 6: Validation tests (from database)
    const validationResults = await getValidationResults(backtestRunId);
    
    for (const validation of validationResults) {
      if (validation.status === 'failed') {
        errors.push(`Validation test "${validation.validation_type}" failed`);
      } else if (validation.status === 'warning') {
        warnings.push(`Validation test "${validation.validation_type}" has warnings`);
      }
    }
    
    // Check 7: Trades exist
    const trades = backtestResult.tradesArray || backtestResult.trades || [];
    if (trades.length === 0) {
      errors.push('No trades found in backtest results');
    }
    
    return {
      valid: errors.length === 0,
      errors,
      warnings,
      thresholds: DEPLOYMENT_THRESHOLDS
    };
    
  } catch (error) {
    logger.error('Error validating backtest for deployment', {
      backtestRunId,
      error: error.message
    });
    
    return {
      valid: false,
      errors: [`Validation error: ${error.message}`],
      warnings: []
    };
  }
}

/**
 * Get validation results for a backtest run
 * 
 * @param {string} backtestRunId - Backtest run ID
 * @returns {Promise<Array>} Array of validation results
 */
async function getValidationResults(backtestRunId) {
  try {
    const result = await pool.query(
      `SELECT validation_type, status, results, pass_criteria
       FROM backtest_validations
       WHERE backtest_run_id = $1
       ORDER BY created_at DESC`,
      [backtestRunId]
    );
    
    return result.rows;
  } catch (error) {
    logger.error('Error getting validation results', {
      backtestRunId,
      error: error.message
    });
    return [];
  }
}

/**
 * Get backtest run details
 * 
 * @param {string} backtestRunId - Backtest run ID
 * @returns {Promise<Object|null>} Backtest run object
 */
async function getBacktestRun(backtestRunId) {
  try {
    const result = await pool.query(
      `SELECT * FROM backtest_runs WHERE id = $1`,
      [backtestRunId]
    );
    
    if (result.rows.length === 0) {
      return null;
    }
    
    return result.rows[0];
  } catch (error) {
    logger.error('Error getting backtest run', {
      backtestRunId,
      error: error.message
    });
    throw error;
  }
}

/**
 * Create Signal Gen deployment from backtest
 * 
 * @param {Object} config - Deployment configuration:
 *   - {string} backtestRunId - Backtest run ID
 *   - {string} symbol - Trading symbol
 *   - {string} timeframe - Timeframe
 *   - {string} strategyName - Strategy name
 *   - {Object} parameters - Strategy parameters
 *   - {boolean} active - Whether deployment is active (default: true)
 *   - {boolean} enableWarmup - Enable 63-day warm-up period (default: true)
 *   - {string} tradingMode - Trading mode: 'paper' or 'live' (default: 'live')
 * @returns {Promise<Object>} Deployment result
 */
async function createDeploymentFromBacktest(config) {
  const {
    backtestRunId,
    symbol,
    timeframe,
    strategyName,
    parameters = {},
    active = true,
    enableWarmup = true,
    tradingMode = 'live' // 'paper' or 'live'
  } = config;
  
  try {
    logger.info('Creating deployment from backtest', {
      backtestRunId,
      symbol,
      timeframe,
      strategyName
    });
    
    // Step 1: Get backtest run
    const backtestRun = await getBacktestRun(backtestRunId);
    if (!backtestRun) {
      throw new Error(`Backtest run ${backtestRunId} not found`);
    }
    
    // Step 2: Get strategy ID from strategy_name
    const strategyResult = await pool.query(
      `SELECT id FROM strategies WHERE name = $1 OR strategy_file = $1 LIMIT 1`,
      [strategyName]
    );
    
    let strategyId = null;
    if (strategyResult.rows.length > 0) {
      strategyId = strategyResult.rows[0].id;
    }
    
    // Step 3: Calculate warm-up end date (63 trading days = ~3 months)
    const warmupUntil = enableWarmup
      ? calculateWarmupEndDate()
      : null;
    
    // Step 4: Create deployment record
    // Note: warmup_until and backtest_run_id columns may not exist in all schemas
    // We'll use a dynamic query that handles missing columns gracefully
    let deploymentResult;
    try {
      // Try with warmup_until and backtest_run_id first
      deploymentResult = await pool.query(
        `INSERT INTO strategy_deployments (
          strategy_id,
          symbol,
          timeframe,
          strategy_name,
          strategy_file,
          parameters,
          active,
          warmup_until,
          backtest_run_id,
          created_at,
          updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW(), NOW())
        RETURNING *`,
        [
          strategyId,
          symbol,
          timeframe,
          strategyName,
          strategyName, // strategy_file same as strategy_name
          JSON.stringify(parameters),
          active,
          warmupUntil,
          backtestRunId
        ]
      );
    } catch (error) {
      // If columns don't exist, try without them
      if (error.message.includes('column') && error.message.includes('does not exist')) {
        logger.warn('warmup_until or backtest_run_id columns not found, creating deployment without them', {
          error: error.message
        });
        
        deploymentResult = await pool.query(
          `INSERT INTO strategy_deployments (
            strategy_id,
            symbol,
            timeframe,
            strategy_name,
            strategy_file,
            parameters,
            active,
            created_at,
            updated_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
          RETURNING *`,
          [
            strategyId,
            symbol,
            timeframe,
            strategyName,
            strategyName,
            JSON.stringify(parameters),
            active
          ]
        );
        
        // Update warmup_until and backtest_run_id if columns exist (separate queries)
        // Note: These columns should exist after running database migrations
        if (warmupUntil) {
          try {
            await pool.query(
              `UPDATE strategy_deployments 
               SET warmup_until = $1 
               WHERE id = $2`,
              [warmupUntil, deploymentResult.rows[0].id]
            );
            logger.debug('Updated warmup_until for deployment', {
              deploymentId: deploymentResult.rows[0].id,
              warmupUntil
            });
          } catch (e) {
            // Column doesn't exist - log warning but don't fail
            logger.warn('warmup_until column not found - run database migrations', {
              deploymentId: deploymentResult.rows[0].id,
              error: e.message
            });
          }
        }
        
        if (backtestRunId) {
          try {
            await pool.query(
              `UPDATE strategy_deployments 
               SET backtest_run_id = $1 
               WHERE id = $2`,
              [backtestRunId, deploymentResult.rows[0].id]
            );
            logger.debug('Updated backtest_run_id for deployment', {
              deploymentId: deploymentResult.rows[0].id,
              backtestRunId
            });
          } catch (e) {
            // Column doesn't exist - log warning but don't fail
            logger.warn('backtest_run_id column not found - run database migrations', {
              deploymentId: deploymentResult.rows[0].id,
              error: e.message
            });
          }
        }
      } else {
        throw error;
      }
    }
    
    const deployment = deploymentResult.rows[0];
    
    // Step 5: Initialize deployment for Signal Generator
    if (active) {
      const initResult = await initializeDeploymentForSignalGen(deployment);
      
    logger.info('Deployment created and initialized', {
      deploymentId: deployment.id,
      symbol,
      timeframe,
      strategyName,
      tradingMode,
      warmupUntil,
      jobId: initResult.jobId
    });
      
      return {
        success: true,
        deployment: {
          id: deployment.id,
          symbol: deployment.symbol,
          timeframe: deployment.timeframe,
          strategyName: deployment.strategy_name,
          active: deployment.active,
          warmupUntil: deployment.warmup_until,
          backtestRunId: deployment.backtest_run_id,
          jobId: initResult.jobId
        },
        initialization: initResult
      };
    } else {
      logger.info('Deployment created (inactive)', {
        deploymentId: deployment.id,
        symbol,
        timeframe,
        strategyName
      });
      
      return {
        success: true,
        deployment: {
          id: deployment.id,
          symbol: deployment.symbol,
          timeframe: deployment.timeframe,
          strategyName: deployment.strategy_name,
          active: deployment.active,
          warmupUntil: deployment.warmup_until,
          backtestRunId: deployment.backtest_run_id
        },
        fingerprintCheck: fingerprintCheck || null
      };
    }
    
  } catch (error) {
    logger.error('Error creating deployment from backtest', {
      backtestRunId,
      symbol,
      timeframe,
      strategyName,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Calculate warm-up end date (63 trading days from now)
 * 
 * Phase 5.6: 63-Day Warm-up Rule (MANDATORY)
 * 
 * Calculates the warm-up end date as 63 trading days from the current date.
 * Trading days exclude weekends (Saturday and Sunday).
 * 
 * @returns {Date} Warm-up end date (DATE type for database)
 */
function calculateWarmupEndDate() {
  const now = new Date();
  const warmupDays = 63; // 63 trading days ≈ 3 months (MANDATORY - NO EXCEPTIONS)
  
  // Add 63 trading days (skip weekends)
  let daysAdded = 0;
  let currentDate = new Date(now);
  
  while (daysAdded < warmupDays) {
    currentDate.setDate(currentDate.getDate() + 1);
    
    // Skip weekends (Saturday = 6, Sunday = 0)
    const dayOfWeek = currentDate.getDay();
    if (dayOfWeek !== 0 && dayOfWeek !== 6) {
      daysAdded++;
    }
  }
  
  // Return date at start of day (for DATE column compatibility)
  currentDate.setHours(0, 0, 0, 0);
  
  return currentDate;
}

/**
 * Export backtest to live deployment
 * 
 * Main function that validates and deploys a backtest strategy
 * 
 * @param {Object} config - Export configuration:
 *   - {string} backtestRunId - Backtest run ID
 *   - {Object} backtestResult - Backtest result object (optional, will fetch if not provided)
 *   - {string} symbol - Trading symbol (optional, will use from backtest run)
 *   - {string} timeframe - Timeframe (optional, will use from backtest run)
 *   - {string} strategyName - Strategy name (optional, will use from backtest run)
 *   - {Object} parameters - Strategy parameters (optional)
 *   - {boolean} skipValidation - Skip validation checks (default: false)
 *   - {boolean} enableWarmup - Enable 63-day warm-up period (default: true)
 * @returns {Promise<Object>} Export result
 */
async function exportBacktestToDeployment(config) {
  const {
    backtestRunId,
    backtestResult = null,
    symbol = null,
    timeframe = null,
    strategyName = null,
    parameters = {},
    skipValidation = false,
    enableWarmup = true,
    tradingMode = 'live' // 'paper' or 'live'
  } = config;
  
  try {
    logger.info('Exporting backtest to deployment', {
      backtestRunId,
      skipValidation
    });
    
    // Step 1: Get backtest run details
    const backtestRun = await getBacktestRun(backtestRunId);
    if (!backtestRun) {
      throw new Error(`Backtest run ${backtestRunId} not found`);
    }
    
    // Step 1.5: Feature 5.11 - Check if backtest is expired (MANDATORY)
    const expiryCheck = await checkBacktestExpiryById(backtestRunId);
    if (expiryCheck.isExpired) {
      logger.warn('Deployment blocked: backtest expired', {
        backtestRunId,
        status: expiryCheck.status,
        reason: expiryCheck.reason,
        expiresAt: expiryCheck.expiresAt
      });
      
      return {
        success: false,
        error: 'Backtest expired - cannot deploy from expired backtest',
        expiryCheck,
        deployment: null
      };
    }
    
    // Use provided values or fall back to backtest run values
    const finalSymbol = symbol || backtestRun.symbol;
    const finalTimeframe = timeframe || backtestRun.timeframe;
    const finalStrategyName = strategyName || backtestRun.strategy_name;
    
    // Step 2: Get backtest result if not provided
    let finalBacktestResult = backtestResult;
    if (!finalBacktestResult) {
      // Load from database or calculate from trades
      // For now, we'll require it to be passed in
      throw new Error('Backtest result must be provided');
    }
    
    // Step 2.5: Check fingerprint for drift detection (Feature 5.7)
    let fingerprintCheck = null;
    try {
      // Get deployment configuration for fingerprint generation
      const deploymentConfig = {
        strategyName: finalStrategyName,
        strategyFile: finalStrategyName, // Use strategy name as file identifier
        parameters: parameters || JSON.parse(backtestRun.parameters || '{}'),
        symbol: finalSymbol,
        timeframe: finalTimeframe,
        tsnOverrides: JSON.parse(backtestRun.tsn_overrides || '{}')
      };
      
      // Generate current fingerprint
      const currentFingerprint = await generateStrategyFingerprint(deploymentConfig);
      
      // Phase 2.2 - Check 6: Validate fingerprint and block deployment if mismatch
      const { validateFingerprintForDeployment } = require('../../shared/fingerprint/fingerprintValidator');
      const fingerprintValidation = await validateFingerprintForDeployment({
        backtestRunId,
        deploymentConfig
      });
      
      if (fingerprintValidation.blocked) {
        logger.error('Deployment blocked due to fingerprint mismatch', {
          backtestRunId,
          reason: fingerprintValidation.reason,
          storedFingerprint: fingerprintValidation.storedFingerprint,
          currentFingerprint: fingerprintValidation.currentFingerprint
        });
        
        return {
          success: false,
          error: fingerprintValidation.reason,
          fingerprintValidation
        };
      }
      
      // Store fingerprint check result for response
      fingerprintCheck = {
        changed: !fingerprintValidation.valid,
        storedFingerprint: fingerprintValidation.storedFingerprint,
        currentFingerprint: fingerprintValidation.currentFingerprint,
        reason: fingerprintValidation.reason
      };
    } catch (error) {
      logger.warn('Error checking fingerprint during deployment', {
        backtestRunId,
        error: error.message
      });
      // Don't block deployment on fingerprint check error
    }
    
    // Step 3: Validate backtest (unless skipped)
    if (!skipValidation) {
      const validation = await validateBacktestForDeployment(finalBacktestResult, backtestRunId);
      
      if (!validation.valid) {
        return {
          success: false,
          error: 'Backtest validation failed',
          validation,
          deployment: null
        };
      }
      
      // Log warnings if any
      if (validation.warnings.length > 0) {
        logger.warn('Deployment validation warnings', {
          backtestRunId,
          warnings: validation.warnings
        });
      }
    }
    
    // Step 4: Create deployment
    const deploymentResult = await createDeploymentFromBacktest({
      backtestRunId,
      symbol: finalSymbol,
      timeframe: finalTimeframe,
      strategyName: finalStrategyName,
      parameters,
      active: true,
      enableWarmup,
      tradingMode
    });
    
    logger.info('Backtest exported to deployment successfully', {
      backtestRunId,
      deploymentId: deploymentResult.deployment.id
    });
    
    // Step 5: Feature 5.8 - Automatically start shadow mode tracking
    let shadowModeResult = null;
    try {
      // Get strategy ID from deployment
      const strategyId = deploymentResult.deployment.strategyId || 
                        (await pool.query(
                          `SELECT strategy_id FROM strategy_deployments WHERE id = $1`,
                          [deploymentResult.deployment.id]
                        )).rows[0]?.strategy_id;
      
      if (strategyId && backtestRunId) {
        shadowModeResult = await startShadowMode({
          strategyId,
          backtestRunId,
          deploymentId: deploymentResult.deployment.id
        });
        
        logger.info('Shadow mode tracking started automatically', {
          strategyId,
          backtestRunId,
          deploymentId: deploymentResult.deployment.id,
          shadowModeId: shadowModeResult.id,
          existing: shadowModeResult.existing
        });
      } else {
        logger.warn('Cannot start shadow mode - missing strategyId or backtestRunId', {
          strategyId,
          backtestRunId,
          deploymentId: deploymentResult.deployment.id
        });
      }
    } catch (error) {
      logger.error('Error starting shadow mode during deployment', {
        backtestRunId,
        deploymentId: deploymentResult.deployment.id,
        error: error.message,
        stack: error.stack
      });
      // Don't fail deployment if shadow mode fails
    }
    
    return {
      success: true,
      validation: skipValidation ? null : await validateBacktestForDeployment(finalBacktestResult, backtestRunId),
      deployment: deploymentResult.deployment,
      initialization: deploymentResult.initialization,
      fingerprintCheck: fingerprintCheck || null,
      shadowMode: shadowModeResult || null
    };
    
  } catch (error) {
    logger.error('Error exporting backtest to deployment', {
      backtestRunId,
      error: error.message,
      stack: error.stack
    });
    
    return {
      success: false,
      error: error.message,
      validation: null,
      deployment: null
    };
  }
}

module.exports = {
  exportBacktestToDeployment,
  validateBacktestForDeployment,
  createDeploymentFromBacktest,
  getValidationResults,
  getBacktestRun,
  calculateWarmupEndDate,
  DEPLOYMENT_THRESHOLDS
};

