/**
 * Deployment Revert Module
 * 
 * Phase 5 - Feature 5.12: One-Click Revert to Last Validated Version
 * 
 * **Purpose:** Instantly roll back to last known-good configuration when strategy starts underperforming
 * **Why:** Instantly roll back to last known-good configuration when strategy starts underperforming
 * 
 * **Key Features:**
 * - Find last validated (green) backtest for a deployment
 * - Roll back parameters, filters, and configuration
 * - Restart 63-day warm-up period
 * - Create audit log entry
 * 
 * @module backtester/deployment/deploymentRevert
 */

const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');
// Import calculateWarmupEndDate from deploymentExporter
// Note: calculateWarmupEndDate is not exported, so we'll define it here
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
const { checkBacktestExpiryById } = require('../expiry/backtestExpiry');
const { validateBacktestForDeployment } = require('./deploymentExporter');
const { formatBacktestResult } = require('../api/backtestResultFormatter');

/**
 * Find last validated (green) backtest for a deployment
 * 
 * A "green" backtest is one that:
 * - Is linked to the deployment (via backtest_run_id)
 * - Has passed all validation tests
 * - Meets deployment thresholds
 * - Is not expired
 * 
 * @param {number} deploymentId - Deployment ID
 * @returns {Promise<Object|null>} Last validated backtest run or null
 */
async function findLastValidatedBacktest(deploymentId) {
  try {
    // Get deployment details
    const deploymentResult = await pool.query(
      `SELECT id, strategy_id, symbol, timeframe, backtest_run_id 
       FROM strategy_deployments 
       WHERE id = $1`,
      [deploymentId]
    );
    
    if (deploymentResult.rows.length === 0) {
      throw new Error(`Deployment ${deploymentId} not found`);
    }
    
    const deployment = deploymentResult.rows[0];
    const strategyId = deployment.strategy_id;
    
    // Find all backtests for this strategy that:
    // 1. Have passed validation (all validation tests passed)
    // 2. Meet deployment thresholds
    // 3. Are not expired
    // 4. Are ordered by creation date (most recent first)
    const backtestQuery = `
      SELECT 
        br.id,
        br.strategy_id,
        br.symbol,
        br.timeframe,
        br.parameters,
        br.status,
        br.expires_at,
        br.created_at,
        br.sharpe_ratio,
        br.max_drawdown,
        br.total_pnl,
        br.total_trades,
        br.win_rate,
        br.profit_factor,
        br.avg_r_multiple,
        -- Check if all validations passed
        COUNT(bv.id) FILTER (WHERE bv.status = 'passed') as passed_validations,
        COUNT(bv.id) FILTER (WHERE bv.status = 'failed') as failed_validations,
        COUNT(bv.id) as total_validations
      FROM backtest_runs br
      LEFT JOIN backtest_validations bv ON br.id = bv.backtest_run_id
      WHERE br.strategy_id = $1
        AND br.symbol = $2
        AND br.timeframe = $3
        AND br.status = 'ACTIVE' -- Not expired
      GROUP BY br.id
      HAVING 
        -- All validations passed (or no validations exist)
        (COUNT(bv.id) = 0 OR COUNT(bv.id) FILTER (WHERE bv.status = 'failed') = 0)
        -- Meet minimum thresholds
        AND (br.sharpe_ratio IS NULL OR br.sharpe_ratio >= 1.0)
        AND (br.win_rate IS NULL OR br.win_rate >= 0.50)
        AND (br.total_trades IS NULL OR br.total_trades >= 30)
        AND (br.max_drawdown IS NULL OR br.max_drawdown <= 0.20)
      ORDER BY br.created_at DESC
      LIMIT 1
    `;
    
    const backtestResult = await pool.query(backtestQuery, [
      strategyId,
      deployment.symbol,
      deployment.timeframe
    ]);
    
    if (backtestResult.rows.length === 0) {
      logger.warn('No validated backtest found for deployment', {
        deploymentId,
        strategyId,
        symbol: deployment.symbol,
        timeframe: deployment.timeframe
      });
      return null;
    }
    
    const backtestRun = backtestResult.rows[0];
    
    // Double-check expiry
    const expiryCheck = await checkBacktestExpiryById(backtestRun.id);
    if (expiryCheck.isExpired) {
      logger.warn('Last validated backtest is expired', {
        deploymentId,
        backtestRunId: backtestRun.id,
        expiresAt: expiryCheck.expiresAt
      });
      return null;
    }
    
    // Validate backtest meets deployment criteria
    const formattedResult = await formatBacktestResult(backtestRun, {
      includeTrades: false,
      includeEquityCurve: false,
      includeValidations: true,
      includeRegimeBreakdown: false
    });
    
    const validation = await validateBacktestForDeployment(formattedResult, backtestRun.id);
    if (!validation.valid) {
      logger.warn('Last validated backtest does not meet deployment criteria', {
        deploymentId,
        backtestRunId: backtestRun.id,
        errors: validation.errors
      });
      return null;
    }
    
    logger.info('Found last validated backtest for deployment', {
      deploymentId,
      backtestRunId: backtestRun.id,
      createdAt: backtestRun.created_at,
      sharpeRatio: backtestRun.sharpe_ratio,
      passedValidations: backtestRun.passed_validations
    });
    
    return backtestRun;
    
  } catch (error) {
    logger.error('Error finding last validated backtest', {
      deploymentId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Revert deployment to last validated version
 * 
 * This function:
 * 1. Finds the last validated backtest
 * 2. Extracts configuration (parameters, TSN overrides, etc.)
 * 3. Updates deployment with that configuration
 * 4. Restarts 63-day warm-up period
 * 5. Creates audit log entry
 * 
 * @param {Object} config - Revert configuration:
 *   - {number} deploymentId - Deployment ID
 *   - {string} reason - Reason for revert (optional)
 *   - {string} revertedBy - User who initiated revert (optional)
 * @returns {Promise<Object>} Revert result
 */
async function revertDeploymentToLastValidatedVersion(config) {
  const {
    deploymentId,
    reason = 'Revert to last validated version',
    revertedBy = 'system'
  } = config;
  
  try {
    logger.info('Reverting deployment to last validated version', {
      deploymentId,
      reason,
      revertedBy
    });
    
    // Step 1: Get current deployment
    const deploymentResult = await pool.query(
      `SELECT * FROM strategy_deployments WHERE id = $1`,
      [deploymentId]
    );
    
    if (deploymentResult.rows.length === 0) {
      throw new Error(`Deployment ${deploymentId} not found`);
    }
    
    const currentDeployment = deploymentResult.rows[0];
    
    // Step 2: Find last validated backtest
    const lastValidatedBacktest = await findLastValidatedBacktest(deploymentId);
    
    if (!lastValidatedBacktest) {
      return {
        success: false,
        error: 'No validated backtest found for this deployment',
        deploymentId
      };
    }
    
    // Step 3: Extract configuration from backtest
    // Note: We need to get the full backtest run to extract TSN overrides
    // For now, we'll use the parameters from the backtest run
    const backtestParameters = lastValidatedBacktest.parameters 
      ? (typeof lastValidatedBacktest.parameters === 'string' 
          ? JSON.parse(lastValidatedBacktest.parameters) 
          : lastValidatedBacktest.parameters)
      : {};
    
    // Get TSN overrides from backtest run (if stored)
    // Note: TSN overrides might not be stored in backtest_runs table
    // We'll need to check if they're stored elsewhere or use defaults
    const tsnOverrides = {}; // TODO: Extract from backtest if stored
    
    // Step 4: Calculate new warm-up end date (restart 63-day warm-up)
    const warmupUntil = calculateWarmupEndDate();
    
    // Step 5: Update deployment with reverted configuration
    await pool.query(
      `UPDATE strategy_deployments 
       SET 
         parameters = $1,
         tsn_overrides = $2,
         warmup_until = $3,
         backtest_run_id = $4,
         updated_at = NOW()
       WHERE id = $5`,
      [
        JSON.stringify(backtestParameters),
        JSON.stringify(tsnOverrides),
        warmupUntil,
        lastValidatedBacktest.id,
        deploymentId
      ]
    );
    
    // Step 6: Create audit log entry
    await createRevertAuditLog({
      deploymentId,
      backtestRunId: lastValidatedBacktest.id,
      reason,
      revertedBy,
      previousParameters: currentDeployment.parameters,
      newParameters: backtestParameters,
      previousWarmupUntil: currentDeployment.warmup_until,
      newWarmupUntil: warmupUntil
    });
    
    logger.info('Deployment reverted successfully', {
      deploymentId,
      backtestRunId: lastValidatedBacktest.id,
      warmupUntil,
      reason
    });
    
    // Step 7: Get updated deployment
    const updatedDeploymentResult = await pool.query(
      `SELECT * FROM strategy_deployments WHERE id = $1`,
      [deploymentId]
    );
    const updatedDeployment = updatedDeploymentResult.rows[0];
    
    return {
      success: true,
      deployment: {
        id: updatedDeployment.id,
        symbol: updatedDeployment.symbol,
        timeframe: updatedDeployment.timeframe,
        strategyName: updatedDeployment.strategy_name,
        parameters: backtestParameters,
        tsnOverrides,
        warmupUntil,
        backtestRunId: lastValidatedBacktest.id
      },
      backtest: {
        id: lastValidatedBacktest.id,
        createdAt: lastValidatedBacktest.created_at,
        sharpeRatio: lastValidatedBacktest.sharpe_ratio,
        winRate: lastValidatedBacktest.win_rate,
        totalTrades: lastValidatedBacktest.total_trades
      },
      warmupUntil,
      reason
    };
    
  } catch (error) {
    logger.error('Error reverting deployment', {
      deploymentId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Create audit log entry for revert operation
 * 
 * @param {Object} config - Audit log configuration:
 *   - {number} deploymentId - Deployment ID
 *   - {number} backtestRunId - Backtest run ID used for revert
 *   - {string} reason - Reason for revert
 *   - {string} revertedBy - User who initiated revert
 *   - {Object} previousParameters - Previous deployment parameters
 *   - {Object} newParameters - New deployment parameters
 *   - {Date} previousWarmupUntil - Previous warm-up end date
 *   - {Date} newWarmupUntil - New warm-up end date
 * @returns {Promise<void>}
 */
async function createRevertAuditLog(config) {
  const {
    deploymentId,
    backtestRunId,
    reason,
    revertedBy,
    previousParameters,
    newParameters,
    previousWarmupUntil,
    newWarmupUntil
  } = config;
  
  try {
    // Check if audit_log table exists
    const tableExists = await pool.query(
      `SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'audit_log'
      )`
    );
    
    if (!tableExists.rows[0].exists) {
      logger.warn('audit_log table does not exist - skipping audit log entry', {
        deploymentId
      });
      return;
    }
    
    // Insert audit log entry
    await pool.query(
      `INSERT INTO audit_log (
        entity_type,
        entity_id,
        action,
        details,
        performed_by,
        created_at
      ) VALUES ($1, $2, $3, $4, $5, NOW())`,
      [
        'deployment',
        deploymentId,
        'revert',
        JSON.stringify({
          backtestRunId,
          reason,
          previousParameters,
          newParameters,
          previousWarmupUntil,
          newWarmupUntil,
          timestamp: new Date().toISOString()
        }),
        revertedBy
      ]
    );
    
    logger.debug('Revert audit log entry created', {
      deploymentId,
      backtestRunId
    });
    
  } catch (error) {
    logger.error('Error creating revert audit log', {
      deploymentId,
      error: error.message
    });
    // Don't throw - audit log failure shouldn't block revert
  }
}

/**
 * Get revert history for a deployment
 * 
 * @param {number} deploymentId - Deployment ID
 * @returns {Promise<Array>} Revert history
 */
async function getRevertHistory(deploymentId) {
  try {
    // Check if audit_log table exists
    const tableExists = await pool.query(
      `SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' 
        AND table_name = 'audit_log'
      )`
    );
    
    if (!tableExists.rows[0].exists) {
      return [];
    }
    
    // Get revert history from audit log
    const result = await pool.query(
      `SELECT * FROM audit_log 
       WHERE entity_type = 'deployment' 
         AND entity_id = $1 
         AND action = 'revert'
       ORDER BY created_at DESC`,
      [deploymentId]
    );
    
    return result.rows.map(row => ({
      id: row.id,
      deploymentId: row.entity_id,
      action: row.action,
      details: typeof row.details === 'string' ? JSON.parse(row.details) : row.details,
      performedBy: row.performed_by,
      createdAt: row.created_at
    }));
    
  } catch (error) {
    logger.error('Error getting revert history', {
      deploymentId,
      error: error.message
    });
    return [];
  }
}

module.exports = {
  findLastValidatedBacktest,
  revertDeploymentToLastValidatedVersion,
  createRevertAuditLog,
  getRevertHistory
};

