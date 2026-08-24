/**
 * Phase 3.1: Live vs Backtest Shadow Mode (Trust Meter)
 * 
 * Purpose: Prove backtest accuracy matches live trading
 * Pass Criteria: <3% P&L deviation over 3 months
 * 
 * This module:
 * - Runs backtester in parallel with live trading
 * - Compares P&L in real-time
 * - Alerts if deviation >3%
 * - Tracks comparison metrics
 */

const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');

/**
 * Calculate P&L deviation between live and backtest
 * @param {number} livePnL - Total live P&L
 * @param {number} backtestPnL - Total backtest P&L
 * @returns {Object} Deviation metrics
 */
function calculatePnLDeviation(livePnL, backtestPnL) {
  const deviation = livePnL - backtestPnL;
  const deviationPercent = backtestPnL !== 0 
    ? (deviation / Math.abs(backtestPnL)) * 100 
    : livePnL !== 0 ? 100 : 0;
  
  return {
    deviation,
    deviationPercent: Math.abs(deviationPercent),
    isWithinThreshold: Math.abs(deviationPercent) < 3.0
  };
}

/**
 * Get live P&L for a strategy from strategy_live_pnl table
 * @param {number} strategyId - Strategy ID
 * @param {Date} startDate - Start date for comparison period
 * @param {Date} endDate - End date for comparison period
 * @returns {Promise<Object>} Live P&L metrics
 */
async function getLivePnL(strategyId, startDate, endDate) {
  try {
    const result = await pool.query(
      `SELECT 
        COALESCE(SUM(realized_pnl), 0) as total_pnl,
        COUNT(*) as trade_count
       FROM strategy_live_pnl
       WHERE strategy_id = $1
         AND exit_time >= $2
         AND exit_time <= $3`,
      [strategyId, startDate, endDate]
    );
    
    return {
      totalPnL: parseFloat(result.rows[0].total_pnl) || 0,
      tradeCount: parseInt(result.rows[0].trade_count) || 0
    };
  } catch (error) {
    logger.error('Error getting live P&L', {
      strategyId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Get backtest P&L for a backtest run
 * @param {number} backtestRunId - Backtest run ID
 * @param {Date} startDate - Start date for comparison period
 * @param {Date} endDate - End date for comparison period
 * @returns {Promise<Object>} Backtest P&L metrics
 */
async function getBacktestPnL(backtestRunId, startDate, endDate) {
  try {
    // Get backtest run details
    const runResult = await pool.query(
      `SELECT total_pnl, total_trades, from_date, to_date
       FROM backtest_runs
       WHERE id = $1`,
      [backtestRunId]
    );
    
    if (runResult.rows.length === 0) {
      throw new Error(`Backtest run ${backtestRunId} not found`);
    }
    
    const run = runResult.rows[0];
    
    // For now, use total_pnl from backtest_runs
    // TODO: Phase 2 - Filter by date range when backtest_trades table exists
    // For Phase 3.1, we'll use the full backtest P&L and scale by time period
    
    // Calculate proportion of backtest period covered by comparison period
    const runStart = new Date(run.from_date);
    const runEnd = new Date(run.to_date);
    const runDuration = (runEnd - runStart) / (1000 * 60 * 60 * 24); // days
    const comparisonDuration = (endDate - startDate) / (1000 * 60 * 60 * 24); // days
    
    // Scale P&L proportionally (simplified - assumes linear P&L distribution)
    // TODO: Phase 2 - Use actual trade-level data for accurate comparison
    const scaledPnL = runDuration > 0 
      ? (parseFloat(run.total_pnl) || 0) * (comparisonDuration / runDuration)
      : parseFloat(run.total_pnl) || 0;
    
    return {
      totalPnL: scaledPnL,
      tradeCount: parseInt(run.total_trades) || 0
    };
  } catch (error) {
    logger.error('Error getting backtest P&L', {
      backtestRunId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Update or create shadow mode comparison record
 * @param {Object} params - Comparison parameters
 * @returns {Promise<Object>} Shadow mode record
 */
async function updateShadowModeComparison({
  strategyId,
  backtestRunId,
  deploymentId = null,
  startDate,
  endDate,
  alertThresholdPercent = 3.0
}) {
  try {
    // Get live and backtest P&L
    const liveMetrics = await getLivePnL(strategyId, startDate, endDate);
    const backtestMetrics = await getBacktestPnL(backtestRunId, startDate, endDate);
    
    // Calculate deviation
    const deviation = calculatePnLDeviation(
      liveMetrics.totalPnL,
      backtestMetrics.totalPnL
    );
    
    // Calculate days tracked
    const daysTracked = Math.floor((endDate - startDate) / (1000 * 60 * 60 * 24));
    
    // Determine status
    let status = 'TRACKING';
    let lastAlertAt = null;
    
    if (!deviation.isWithinThreshold) {
      status = 'ALERTED';
      lastAlertAt = new Date();
    }
    
    // Check if record exists
    const existingResult = await pool.query(
      `SELECT id FROM backtest_shadow_mode
       WHERE strategy_id = $1 AND backtest_run_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [strategyId, backtestRunId]
    );
    
    if (existingResult.rows.length > 0) {
      // Update existing record
      const recordId = existingResult.rows[0].id;
      await pool.query(
        `UPDATE backtest_shadow_mode
         SET comparison_start_date = $1,
             comparison_end_date = $2,
             days_tracked = $3,
             live_total_pnl = $4,
             backtest_total_pnl = $5,
             pnl_deviation = $6,
             pnl_deviation_percent = $7,
             live_trades = $8,
             backtest_trades = $9,
             trade_count_deviation = $10,
             status = $11,
             last_alert_at = $12,
             last_updated = NOW()
         WHERE id = $13`,
        [
          startDate,
          endDate,
          daysTracked,
          liveMetrics.totalPnL,
          backtestMetrics.totalPnL,
          deviation.deviation,
          deviation.deviationPercent,
          liveMetrics.tradeCount,
          backtestMetrics.tradeCount,
          liveMetrics.tradeCount - backtestMetrics.tradeCount,
          status,
          lastAlertAt,
          recordId
        ]
      );
      
      logger.info('Updated shadow mode comparison', {
        strategyId,
        backtestRunId,
        deviationPercent: deviation.deviationPercent.toFixed(2),
        status
      });
      
      return {
        id: recordId,
        ...deviation,
        liveMetrics,
        backtestMetrics,
        status,
        daysTracked
      };
    } else {
      // Create new record
      const insertResult = await pool.query(
        `INSERT INTO backtest_shadow_mode (
          strategy_id, backtest_run_id, deployment_id,
          comparison_start_date, comparison_end_date, days_tracked,
          live_total_pnl, backtest_total_pnl, pnl_deviation, pnl_deviation_percent,
          live_trades, backtest_trades, trade_count_deviation,
          status, last_alert_at, alert_threshold_percent
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
        RETURNING id`,
        [
          strategyId,
          backtestRunId,
          deploymentId,
          startDate,
          endDate,
          daysTracked,
          liveMetrics.totalPnL,
          backtestMetrics.totalPnL,
          deviation.deviation,
          deviation.deviationPercent,
          liveMetrics.tradeCount,
          backtestMetrics.tradeCount,
          liveMetrics.tradeCount - backtestMetrics.tradeCount,
          status,
          lastAlertAt,
          alertThresholdPercent
        ]
      );
      
      logger.info('Created shadow mode comparison', {
        strategyId,
        backtestRunId,
        deviationPercent: deviation.deviationPercent.toFixed(2),
        status
      });
      
      return {
        id: insertResult.rows[0].id,
        ...deviation,
        liveMetrics,
        backtestMetrics,
        status,
        daysTracked
      };
    }
  } catch (error) {
    logger.error('Error updating shadow mode comparison', {
      strategyId,
      backtestRunId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Get shadow mode comparison for a strategy
 * @param {number} strategyId - Strategy ID
 * @returns {Promise<Object|null>} Latest shadow mode comparison
 */
async function getShadowModeComparison(strategyId) {
  try {
    const result = await pool.query(
      `SELECT 
        sm.*,
        br.symbol, br.timeframe, br.from_date as backtest_from_date, br.to_date as backtest_to_date,
        br.sharpe_ratio, br.max_drawdown, br.total_pnl as backtest_total_pnl_full
       FROM backtest_shadow_mode sm
       JOIN backtest_runs br ON sm.backtest_run_id = br.id
       WHERE sm.strategy_id = $1
       ORDER BY sm.last_updated DESC
       LIMIT 1`,
      [strategyId]
    );
    
    if (result.rows.length === 0) {
      return null;
    }
    
    return result.rows[0];
  } catch (error) {
    logger.error('Error getting shadow mode comparison', {
      strategyId,
      error: error.message
    });
    throw error;
  }
}

/**
 * Check if deviation threshold is exceeded and trigger alert
 * @param {number} strategyId - Strategy ID
 * @returns {Promise<Object|null>} Alert data if threshold exceeded
 */
async function checkAndAlertDeviation(strategyId) {
  try {
    const comparison = await getShadowModeComparison(strategyId);
    
    if (!comparison) {
      return null;
    }
    
    // Check if deviation exceeds threshold
    if (Math.abs(comparison.pnl_deviation_percent) > comparison.alert_threshold_percent) {
      // Only alert if not already alerted recently (within last hour)
      const lastAlert = comparison.last_alert_at 
        ? new Date(comparison.last_alert_at)
        : null;
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
      
      if (!lastAlert || lastAlert < oneHourAgo) {
        // Emit alert event to Redis stream
        await redis.xadd('backtest:shadow:alerts', '*',
          'strategyId', strategyId.toString(),
          'deviationPercent', comparison.pnl_deviation_percent.toFixed(2),
          'livePnL', comparison.live_total_pnl.toString(),
          'backtestPnL', comparison.backtest_total_pnl.toString(),
          'daysTracked', comparison.days_tracked.toString(),
          'timestamp', new Date().toISOString()
        );
        
        logger.warn('Shadow mode deviation threshold exceeded', {
          strategyId,
          deviationPercent: comparison.pnl_deviation_percent,
          threshold: comparison.alert_threshold_percent
        });
        
        return {
          strategyId,
          deviationPercent: comparison.pnl_deviation_percent,
          threshold: comparison.alert_threshold_percent,
          livePnL: comparison.live_total_pnl,
          backtestPnL: comparison.backtest_total_pnl,
          daysTracked: comparison.days_tracked
        };
      }
    }
    
    return null;
  } catch (error) {
    logger.error('Error checking deviation alert', {
      strategyId,
      error: error.message
    });
    throw error;
  }
}

module.exports = {
  calculatePnLDeviation,
  getLivePnL,
  getBacktestPnL,
  updateShadowModeComparison,
  getShadowModeComparison,
  checkAndAlertDeviation
};

