/**
 * Backtest Result Formatter Module
 * 
 * Phase 5 - Feature 5.5: API Endpoint
 * 
 * **Purpose:** Format backtest results into comprehensive JSON for external tools
 * **Why:** Provides a complete, structured JSON response for API consumers
 * 
 * **Key Features:**
 * - Formats all backtest data into a single JSON object
 * - Includes equity curve, trades, metrics, validations
 * - Includes OOS decay analysis, regime breakdown
 * - Consistent structure for external tool consumption
 * 
 * @module backtester/api/backtestResultFormatter
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');

/**
 * Format complete backtest result for API response
 * 
 * @param {Object} backtestRun - Backtest run from database
 * @param {Object} options - Options:
 *   - {boolean} includeTrades - Include full trade list (default: true)
 *   - {boolean} includeEquityCurve - Include full equity curve (default: true)
 *   - {boolean} includeValidations - Include validation results (default: true)
 *   - {boolean} includeRegimeBreakdown - Include regime breakdown (default: true)
 * @returns {Promise<Object>} Formatted backtest result
 */
async function formatBacktestResult(backtestRun, options = {}) {
  const {
    includeTrades = true,
    includeEquityCurve = true,
    includeValidations = true,
    includeRegimeBreakdown = true
  } = options;
  
  try {
    const backtestRunId = backtestRun.id || backtestRun.run_id;
    
    // Base result structure
    const result = {
      strategy: {
        id: backtestRun.strategy_id,
        name: backtestRun.strategy_name || null
      },
      backtest: {
        id: backtestRun.id,
        runId: backtestRun.run_id || backtestRun.id,
        symbol: backtestRun.symbol,
        timeframe: backtestRun.timeframe,
        status: backtestRun.status,
        createdAt: backtestRun.created_at,
        updatedAt: backtestRun.updated_at,
        expiresAt: backtestRun.expires_at
      },
      metrics: {},
      trades: null,
      equityCurve: null,
      validations: null,
      regimeBreakdown: null,
      oosDecay: null
    };
    
    // Get metrics
    const metricsResult = await pool.query(
      `SELECT * FROM backtest_metrics WHERE backtest_run_id = $1 LIMIT 1`,
      [backtestRunId]
    );
    
    if (metricsResult.rows.length > 0) {
      const metrics = metricsResult.rows[0];
      result.metrics = {
        sharpe: parseFloat(metrics.sharpe_ratio) || null,
        maxDrawdown: parseFloat(metrics.max_drawdown) || null,
        totalPnL: parseFloat(metrics.total_pnl) || null,
        winRate: parseFloat(metrics.win_rate) || null,
        profitFactor: parseFloat(metrics.profit_factor) || null,
        totalTrades: parseInt(metrics.total_trades) || 0,
        avgRMultiple: parseFloat(metrics.avg_r_multiple) || null,
        cagr: parseFloat(metrics.cagr) || null,
        volatility: parseFloat(metrics.volatility) || null,
        sortino: parseFloat(metrics.sortino_ratio) || null,
        calmar: parseFloat(metrics.calmar_ratio) || null
      };
      
      // Include regime breakdown if available
      if (includeRegimeBreakdown && metrics.regime_breakdown) {
        try {
          result.regimeBreakdown = typeof metrics.regime_breakdown === 'string'
            ? JSON.parse(metrics.regime_breakdown)
            : metrics.regime_breakdown;
        } catch (error) {
          logger.warn('Error parsing regime breakdown', {
            backtestRunId,
            error: error.message
          });
        }
      }
    }
    
    // Get trades
    if (includeTrades) {
      const tradesResult = await pool.query(
        `SELECT * FROM backtest_trades 
         WHERE backtest_run_id = $1 
         ORDER BY entry_date ASC`,
        [backtestRunId]
      );
      
      result.trades = tradesResult.rows.map(trade => ({
        id: trade.id,
        entryDate: trade.entry_date,
        exitDate: trade.exit_date,
        entryPrice: parseFloat(trade.entry_price) || null,
        exitPrice: trade.exit_price ? parseFloat(trade.exit_price) : null,
        direction: trade.direction,
        quantity: parseInt(trade.quantity) || 1,
        pnl: parseFloat(trade.pnl) || null,
        realizedPnl: trade.realized_pnl ? parseFloat(trade.realized_pnl) : null,
        rMultiple: trade.r_multiple ? parseFloat(trade.r_multiple) : null,
        regime: trade.regime || null,
        holdingPeriod: trade.holding_period ? parseInt(trade.holding_period) : null
      }));
    }
    
    // Get equity curve
    if (includeEquityCurve) {
      const equityResult = await pool.query(
        `SELECT timestamp, equity FROM backtest_equity_curve 
         WHERE backtest_run_id = $1 
         ORDER BY timestamp ASC`,
        [backtestRunId]
      );
      
      result.equityCurve = equityResult.rows.map(point => ({
        timestamp: point.timestamp,
        equity: parseFloat(point.equity) || null
      }));
    }
    
    // Get validations
    if (includeValidations) {
      const validationsResult = await pool.query(
        `SELECT validation_type, status, results, pass_criteria, created_at
         FROM backtest_validations 
         WHERE backtest_run_id = $1`,
        [backtestRunId]
      );
      
      result.validations = validationsResult.rows.map(validation => ({
        type: validation.validation_type,
        status: validation.status,
        results: typeof validation.results === 'string'
          ? JSON.parse(validation.results)
          : validation.results,
        passCriteria: typeof validation.pass_criteria === 'string'
          ? JSON.parse(validation.pass_criteria)
          : validation.pass_criteria,
        createdAt: validation.created_at
      }));
    }
    
    // Get OOS decay analysis (if available in metrics)
    if (result.metrics && backtestRun.oos_decay) {
      try {
        result.oosDecay = typeof backtestRun.oos_decay === 'string'
          ? JSON.parse(backtestRun.oos_decay)
          : backtestRun.oos_decay;
      } catch (error) {
        logger.warn('Error parsing OOS decay', {
          backtestRunId,
          error: error.message
        });
      }
    }
    
    return result;
    
  } catch (error) {
    logger.error('Error formatting backtest result', {
      backtestRunId: backtestRun.id,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Format backtest result summary (lightweight version)
 * 
 * @param {Object} backtestRun - Backtest run from database
 * @returns {Promise<Object>} Formatted summary
 */
async function formatBacktestSummary(backtestRun) {
  return formatBacktestResult(backtestRun, {
    includeTrades: false,
    includeEquityCurve: false,
    includeValidations: false,
    includeRegimeBreakdown: false
  });
}

module.exports = {
  formatBacktestResult,
  formatBacktestSummary
};

