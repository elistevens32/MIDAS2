/**
 * Phase 3.1: Shadow Mode Monitoring Job
 * 
 * Monitors live vs backtest P&L comparisons for all active strategies
 * Runs periodically to update shadow mode comparisons and trigger alerts
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');
const {
  updateShadowModeComparison,
  checkAndAlertDeviation
} = require('../validation/shadowMode');

/**
 * Monitor all active shadow mode comparisons
 * Updates P&L comparisons and checks for threshold violations
 */
async function monitorShadowMode() {
  try {
    logger.info('Starting shadow mode monitoring', {
      type: 'shadow_mode_monitor_start'
    });
    
    // Get all active shadow mode comparisons
    const result = await pool.query(
      `SELECT DISTINCT
        sm.strategy_id,
        sm.backtest_run_id,
        sm.deployment_id,
        sm.comparison_start_date,
        br.from_date as backtest_from_date,
        br.to_date as backtest_to_date
       FROM backtest_shadow_mode sm
       JOIN backtest_runs br ON sm.backtest_run_id = br.id
       WHERE sm.status IN ('TRACKING', 'ALERTED')
       ORDER BY sm.last_updated DESC`
    );
    
    if (result.rows.length === 0) {
      logger.info('No active shadow mode comparisons to monitor');
      return { processed: 0, alerted: 0 };
    }
    
    let processed = 0;
    let alerted = 0;
    const now = new Date();
    
    for (const row of result.rows) {
      try {
        // Update comparison with current date as end date
        const comparison = await updateShadowModeComparison({
          strategyId: row.strategy_id,
          backtestRunId: row.backtest_run_id,
          deploymentId: row.deployment_id,
          startDate: new Date(row.comparison_start_date),
          endDate: now
        });
        
        processed++;
        
        // Check for deviation threshold violation
        const alert = await checkAndAlertDeviation(row.strategy_id);
        if (alert) {
          alerted++;
          logger.warn('Shadow mode deviation alert triggered', {
            strategyId: row.strategy_id,
            deviationPercent: alert.deviationPercent,
            daysTracked: alert.daysTracked
          });
        }
      } catch (error) {
        logger.error('Error monitoring shadow mode for strategy', {
          strategyId: row.strategy_id,
          error: error.message,
          stack: error.stack
        });
      }
    }
    
    logger.info('Shadow mode monitoring completed', {
      type: 'shadow_mode_monitor_complete',
      processed,
      alerted
    });
    
    return { processed, alerted };
  } catch (error) {
    logger.error('Error in shadow mode monitoring', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Start shadow mode tracking for a strategy deployment
 * Called when a deployment is activated
 * 
 * @param {Object} params - Shadow mode start parameters
 * @param {number} params.strategyId - Strategy ID
 * @param {number} params.backtestRunId - Backtest run ID to compare against
 * @param {number} [params.deploymentId] - Deployment ID (optional)
 * @returns {Promise<Object>} Shadow mode record
 */
async function startShadowMode({ strategyId, backtestRunId, deploymentId = null }) {
  try {
    // Get backtest run details
    const runResult = await pool.query(
      `SELECT from_date, to_date FROM backtest_runs WHERE id = $1`,
      [backtestRunId]
    );
    
    if (runResult.rows.length === 0) {
      throw new Error(`Backtest run ${backtestRunId} not found`);
    }
    
    const run = runResult.rows[0];
    const startDate = new Date(); // Start tracking from now
    
    // Check if shadow mode already exists for this strategy/backtest combination
    const existingResult = await pool.query(
      `SELECT id FROM backtest_shadow_mode
       WHERE strategy_id = $1 AND backtest_run_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [strategyId, backtestRunId]
    );
    
    if (existingResult.rows.length > 0) {
      logger.info('Shadow mode already exists for strategy/backtest', {
        strategyId,
        backtestRunId,
        shadowModeId: existingResult.rows[0].id
      });
      return { id: existingResult.rows[0].id, existing: true };
    }
    
    // Create initial shadow mode record
    const insertResult = await pool.query(
      `INSERT INTO backtest_shadow_mode (
        strategy_id, backtest_run_id, deployment_id,
        comparison_start_date, comparison_end_date, days_tracked,
        live_total_pnl, backtest_total_pnl, pnl_deviation, pnl_deviation_percent,
        live_trades, backtest_trades, trade_count_deviation,
        status, alert_threshold_percent
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
      RETURNING id`,
      [
        strategyId,
        backtestRunId,
        deploymentId,
        startDate,
        startDate, // Initially same as start date
        0, // No days tracked yet
        0, // No live P&L yet
        0, // No backtest P&L yet (will be calculated on first update)
        0, // No deviation yet
        0, // No deviation percent yet
        0, // No live trades yet
        0, // No backtest trades yet
        0, // No trade count deviation yet
        'TRACKING', // Initial status
        3.0 // Default 3% threshold
      ]
    );
    
    logger.info('Started shadow mode tracking', {
      strategyId,
      backtestRunId,
      deploymentId,
      shadowModeId: insertResult.rows[0].id
    });
    
    return {
      id: insertResult.rows[0].id,
      existing: false
    };
  } catch (error) {
    logger.error('Error starting shadow mode', {
      strategyId,
      backtestRunId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  monitorShadowMode,
  startShadowMode
};

