/**
 * Backtester API Routes
 * Phase 4.1: Strategy Selection & Data Loading
 * Phase 4.2: D3.js Visualization Implementation
 * 
 * Provides API endpoints for Backtester Dashboard functionality
 */

const express = require('express');
const router = express.Router();
const pool = require('../config/dbConfig');
const logger = require('../utils/logger');
const {
  getShadowModeComparison,
  updateShadowModeComparison
} = require('../backtester/validation/shadowMode');
const { startShadowMode } = require('../backtester/jobs/shadowModeMonitor');
const {
  getValidationResults
} = require('../backtester/validation/monteCarloWalkForward');
const {
  getParameterStabilityResults
} = require('../backtester/validation/parameterStability');
const {
  exportBacktestToDeployment,
  validateBacktestForDeployment
} = require('../backtester/deployment/deploymentExporter');
const {
  formatBacktestResult
} = require('../backtester/api/backtestResultFormatter');
const {
  exportToTradingView
} = require('../backtester/export/tradingViewExporter');
const rateLimit = require('express-rate-limit');

// Apply authentication middleware to all routes
const { userAuth } = require('../config/authConfig');
router.use(userAuth);

// Rate limiting for API endpoints (Feature 5.5)
const apiRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // Limit each IP to 100 requests per windowMs
  message: 'Too many requests from this IP, please try again later.',
  standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
  legacyHeaders: false, // Disable the `X-RateLimit-*` headers
});

/**
 * GET /api/backtest/strategies
 * Get list of all strategies with available backtests (for selector dropdown)
 */
router.get('/strategies', async (req, res) => {
  try {
    const query = `
      SELECT 
        s.id,
        s.name,
        s.active,
        s.sharpe,
        s.max_drawdown,
        s.total_trades,
        s.avg_r_multiple,
        MAX(br.created_at) as last_backtest_date,
        MAX(br.id) as latest_backtest_run_id,
        MAX(br.status) as latest_backtest_status,
        MAX(br.expires_at) as latest_backtest_expires_at,
        COUNT(DISTINCT br.id) as backtest_count
      FROM strategies s
      LEFT JOIN backtest_runs br ON s.id = br.strategy_id
      GROUP BY s.id, s.name, s.active, s.sharpe, s.max_drawdown, s.total_trades, s.avg_r_multiple
      ORDER BY s.name ASC;
    `;
    const result = await pool.query(query);
    
    res.json({
      success: true,
      strategies: result.rows.map(row => ({
        id: row.id,
        name: row.name,
        active: row.active,
        sharpe: row.sharpe ? parseFloat(row.sharpe) : null,
        maxDrawdown: row.max_drawdown ? parseFloat(row.max_drawdown) : null,
        totalTrades: row.total_trades,
        avgRMultiple: row.avg_r_multiple ? parseFloat(row.avg_r_multiple) : null,
        lastBacktestDate: row.last_backtest_date,
        latestBacktestRunId: row.latest_backtest_run_id,
        status: row.latest_backtest_status || 'NONE',
        expiresAt: row.latest_backtest_expires_at,
        backtestCount: parseInt(row.backtest_count)
      }))
    });
  } catch (error) {
    logger.error('Error fetching strategies for backtest:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch strategies.'
    });
  }
});

/**
 * GET /api/backtest/:strategyId/latest
 * Get latest backtest for a strategy
 */
router.get('/:strategyId/latest', async (req, res) => {
  try {
    const strategyId = parseInt(req.params.strategyId);
    
    if (isNaN(strategyId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid strategy ID'
      });
    }

    const query = `
      SELECT * FROM backtest_runs
      WHERE strategy_id = $1
      ORDER BY created_at DESC
      LIMIT 1;
    `;
    const result = await pool.query(query, [strategyId]);
    
    if (result.rows.length > 0) {
      res.json({
        success: true,
        backtest: formatBacktestRun(result.rows[0])
      });
    } else {
      res.status(404).json({
        success: false,
        error: 'No backtest found for this strategy.'
      });
    }
  } catch (error) {
    logger.error(`Error fetching latest backtest for strategy ${req.params.strategyId}:`, error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch latest backtest.'
    });
  }
});

/**
 * GET /api/backtest/:strategyId/:runId
 * Get specific backtest run
 */
router.get('/:strategyId/:runId', async (req, res) => {
  try {
    const strategyId = parseInt(req.params.strategyId);
    const runId = req.params.runId;
    
    if (isNaN(strategyId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid strategy ID'
      });
    }

    const query = `
      SELECT * FROM backtest_runs
      WHERE strategy_id = $1 AND (id = $2::INTEGER OR run_id = $2::TEXT);
    `;
    const result = await pool.query(query, [strategyId, runId]);
    
    if (result.rows.length > 0) {
      res.json({
        success: true,
        backtest: formatBacktestRun(result.rows[0])
      });
    } else {
      res.status(404).json({
        success: false,
        error: 'Backtest run not found.'
      });
    }
  } catch (error) {
    logger.error(`Error fetching backtest run ${req.params.runId} for strategy ${req.params.strategyId}:`, error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch backtest run.'
    });
  }
});

/**
 * GET /api/backtest/:strategyId/:runId/data
 * Get complete backtest data (equity curve, trades, metrics, regime breakdown, etc.)
 */
router.get('/:strategyId/:runId/data', async (req, res) => {
  try {
    const strategyId = parseInt(req.params.strategyId);
    const runId = req.params.runId;

    if (isNaN(strategyId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid strategy ID'
      });
    }

    // Get backtest run info
    const runQuery = `
      SELECT * FROM backtest_runs
      WHERE strategy_id = $1 AND (id = $2::INTEGER OR run_id = $2::TEXT)
    `;
    const runResult = await pool.query(runQuery, [strategyId, runId]);

    if (runResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Backtest run not found'
      });
    }

    const backtestRun = runResult.rows[0];

    // Get equity curve data (from metrics table)
    const equityQuery = `
      SELECT metric_date, metric_value
      FROM backtest_metrics
      WHERE backtest_run_id = $1
        AND metric_type = 'equity'
      ORDER BY metric_date ASC
    `;
    const equityResult = await pool.query(equityQuery, [backtestRun.id]);

    // Get drawdown data
    const drawdownQuery = `
      SELECT metric_date, metric_value
      FROM backtest_metrics
      WHERE backtest_run_id = $1
        AND metric_type = 'drawdown'
      ORDER BY metric_date ASC
    `;
    const drawdownResult = await pool.query(drawdownQuery, [backtestRun.id]);

    // Get rolling Sharpe data
    const sharpeQuery = `
      SELECT metric_date, metric_value
      FROM backtest_metrics
      WHERE backtest_run_id = $1
        AND metric_type = 'rolling_sharpe'
      ORDER BY metric_date ASC
    `;
    const sharpeResult = await pool.query(sharpeQuery, [backtestRun.id]);

    // Get rolling CAGR data
    const cagrQuery = `
      SELECT metric_date, metric_value
      FROM backtest_metrics
      WHERE backtest_run_id = $1
        AND metric_type = 'rolling_cagr'
      ORDER BY metric_date ASC
    `;
    const cagrResult = await pool.query(cagrQuery, [backtestRun.id]);

    // Get trades
    const tradesQuery = `
      SELECT *
      FROM backtest_trades
      WHERE backtest_run_id = $1
      ORDER BY entry_date ASC
    `;
    const tradesResult = await pool.query(tradesQuery, [backtestRun.id]);

    // Get regime breakdown
    const regimeQuery = `
      SELECT 
        regime,
        COUNT(*) as trade_count,
        SUM(pnl) as total_pnl,
        AVG(pnl) as avg_pnl,
        SUM(CASE WHEN pnl > 0 THEN 1 ELSE 0 END)::FLOAT / COUNT(*) as win_rate
      FROM backtest_trades
      WHERE backtest_run_id = $1
        AND regime IS NOT NULL
      GROUP BY regime
      ORDER BY total_pnl DESC
    `;
    const regimeResult = await pool.query(regimeQuery, [backtestRun.id]);

    // Get monthly returns (for heatmap)
    const monthlyQuery = `
      SELECT 
        DATE_TRUNC('month', entry_date) as month,
        SUM(pnl) as monthly_return
      FROM backtest_trades
      WHERE backtest_run_id = $1
      GROUP BY DATE_TRUNC('month', entry_date)
      ORDER BY month ASC
    `;
    const monthlyResult = await pool.query(monthlyQuery, [backtestRun.id]);

    // Get R-Multiple distribution from trades
    const rMultipleQuery = `
      SELECT 
        r_category,
        COUNT(*) as count
      FROM backtest_trades
      WHERE backtest_run_id = $1
        AND r_category IS NOT NULL
      GROUP BY r_category
    `;
    const rMultipleResult = await pool.query(rMultipleQuery, [backtestRun.id]);
    
    // Get R-Multiple metrics from backtest_runs
    const rMultipleMetricsQuery = `
      SELECT 
        avg_r_multiple,
        r_multiple_distribution
      FROM backtest_runs
      WHERE id = $1
    `;
    const rMultipleMetricsResult = await pool.query(rMultipleMetricsQuery, [backtestRun.id]);

    // Get parameter stability results (if available)
    let parameterStability = null;
    try {
      const stabilityResults = await getParameterStabilityData(backtestRun.id);
      if (stabilityResults && stabilityResults.results) {
        parameterStability = stabilityResults.results;
      }
    } catch (error) {
      logger.debug('No parameter stability results available', { backtestRunId: backtestRun.id });
    }

    // Get walk-forward results (if available)
    let walkForward = null;
    try {
      const wfResults = await getValidationResults(backtestRun.id, 'monte_carlo_walk_forward');
      if (wfResults && wfResults.results && wfResults.results.walkForward) {
        walkForward = wfResults.results.walkForward;
      }
    } catch (error) {
      logger.debug('No walk-forward results available', { backtestRunId: backtestRun.id });
    }

    // Get Monte Carlo results (if available)
    let monteCarlo = null;
    try {
      const mcResults = await getValidationResults(backtestRun.id, 'monte_carlo_walk_forward');
      if (mcResults && mcResults.results && mcResults.results.monteCarlo) {
        monteCarlo = mcResults.results.monteCarlo;
      }
    } catch (error) {
      logger.debug('No Monte Carlo results available', { backtestRunId: backtestRun.id });
    }

    // Format response
    res.json({
      success: true,
      data: {
        backtest: formatBacktestRun(backtestRun),
        equityCurve: equityResult.rows.map(row => ({
          date: row.metric_date,
          equity: parseFloat(row.metric_value)
        })),
        drawdown: drawdownResult.rows.map(row => ({
          date: row.metric_date,
          drawdown: parseFloat(row.metric_value)
        })),
        rollingSharpe: sharpeResult.rows.map(row => ({
          date: row.metric_date,
          sharpe: parseFloat(row.metric_value)
        })),
        rollingCAGR: cagrResult.rows.map(row => ({
          date: row.metric_date,
          cagr: parseFloat(row.metric_value)
        })),
        trades: tradesResult.rows.map(formatTrade),
        regimeBreakdown: regimeResult.rows.map(row => ({
          regime: row.regime,
          tradeCount: parseInt(row.trade_count),
          totalPnl: parseFloat(row.total_pnl),
          avgPnl: parseFloat(row.avg_pnl),
          winRate: parseFloat(row.win_rate)
        })),
        monthlyReturns: monthlyResult.rows.map(row => ({
          month: row.month,
          return: parseFloat(row.monthly_return)
        })),
        rMultipleDistribution: rMultipleResult.rows.reduce((acc, row) => {
          acc[row.r_category] = parseInt(row.count);
          return acc;
        }, {}),
        avgRMultiple: rMultipleMetricsResult.rows[0]?.avg_r_multiple 
          ? parseFloat(rMultipleMetricsResult.rows[0].avg_r_multiple) 
          : (backtestRun.avg_r_multiple ? parseFloat(backtestRun.avg_r_multiple) : null),
        rMultipleDistributionFull: rMultipleMetricsResult.rows[0]?.r_multiple_distribution 
          ? rMultipleMetricsResult.rows[0].r_multiple_distribution 
          : null,
        parameterStability: parameterStability,
        walkForward: walkForward,
        monteCarlo: monteCarlo
      }
    });
  } catch (error) {
    logger.error('Error fetching backtest data:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fetch backtest data'
    });
  }
});

/**
 * Helper function to get parameter stability data
 */
async function getParameterStabilityData(backtestRunId) {
  try {
    const results = await getParameterStabilityResults(backtestRunId);
    if (results && results.results) {
      return results;
    }
    return null;
  } catch (error) {
    logger.debug('No parameter stability results available', { backtestRunId });
    return null;
  }
}

/**
 * Helper function to format backtest run
 */
function formatBacktestRun(row) {
  return {
    id: row.id,
    runId: row.run_id,
    strategyId: row.strategy_id,
    status: row.status,
    fingerprint: row.fingerprint,
    expiresAt: row.expires_at,
    configuration: row.configuration,
    performanceSummary: row.performance_summary,
    sharpeRatio: row.sharpe_ratio ? parseFloat(row.sharpe_ratio) : null,
    maxDrawdown: row.max_drawdown ? parseFloat(row.max_drawdown) : null,
    totalPnl: row.total_pnl ? parseFloat(row.total_pnl) : null,
    totalTrades: row.total_trades,
    winRate: row.win_rate ? parseFloat(row.win_rate) : null,
    profitFactor: row.profit_factor ? parseFloat(row.profit_factor) : null,
    avgRMultiple: row.avg_r_multiple ? parseFloat(row.avg_r_multiple) : null,
    startingEquity: row.starting_equity ? parseFloat(row.starting_equity) : 100000,
    finalEquity: row.final_equity ? parseFloat(row.final_equity) : null,
    parameters: row.configuration?.parameters || {},
    createdAt: row.created_at
  };
}

/**
 * Helper function to format trade
 */
function formatTrade(row) {
  return {
    id: row.id,
    tradeId: row.trade_id,
    backtestRunId: row.backtest_run_id,
    symbol: row.symbol,
    direction: row.direction,
    entryDate: row.entry_date,
    entryPrice: parseFloat(row.entry_price),
    exitDate: row.exit_date,
    exitPrice: row.exit_price ? parseFloat(row.exit_price) : null,
    quantity: row.quantity,
    pnl: parseFloat(row.pnl),
    pnlPercent: row.pnl_percent ? parseFloat(row.pnl_percent) : null,
    costs: row.costs ? parseFloat(row.costs) : 0,
    rMultiple: row.r_multiple ? parseFloat(row.r_multiple) : null,
    rCategory: row.r_category,
    regime: row.regime,
    holdingPeriodBars: row.holding_period_bars,
    riskAmount: row.risk_amount ? parseFloat(row.risk_amount) : null
  };
}

/**
 * POST /api/backtest/:strategyId/:runId/what-if
 * Run What-If scenario with modified parameters
 * Body: { parameters: { param1: value1, param2: value2, ... } }
 */
router.post('/:strategyId/:runId/what-if', async (req, res) => {
  try {
    const strategyId = parseInt(req.params.strategyId);
    const runId = req.params.runId;

    if (isNaN(strategyId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid strategy ID'
      });
    }

    const { parameters } = req.body;

    if (!parameters || typeof parameters !== 'object') {
      return res.status(400).json({
        success: false,
        error: 'Parameters object is required'
      });
    }

    // Get base backtest run
    const runQuery = `
      SELECT * FROM backtest_runs
      WHERE strategy_id = $1 AND (id = $2::INTEGER OR run_id = $2::TEXT)
    `;
    const runResult = await pool.query(runQuery, [strategyId, runId]);

    if (runResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Backtest run not found'
      });
    }

    const baseRun = runResult.rows[0];
    const baseParams = baseRun.configuration?.parameters || {};

    // Merge modified parameters with base parameters
    const modifiedParams = { ...baseParams, ...parameters };

    // TODO: In a real implementation, this would trigger a fast backtest re-run
    // For now, we'll return a mock response with modified data
    // The actual implementation would:
    // 1. Run backtest with modified parameters (optimized for <800ms)
    // 2. Return equity curve and metrics

    logger.info('What-If scenario requested', {
      strategyId,
      runId,
      modifiedParams
    });

    // For now, return a placeholder response
    // In production, this would call the backtest engine with modified parameters
    res.json({
      success: true,
      data: {
        backtest: {
          ...formatBacktestRun(baseRun),
          parameters: modifiedParams,
          sharpeRatio: baseRun.sharpe_ratio || 0,
          maxDrawdown: baseRun.max_drawdown || 0,
          totalPnl: baseRun.total_pnl || 0,
          totalTrades: baseRun.total_trades || 0,
          winRate: baseRun.win_rate || 0,
          finalEquity: baseRun.final_equity || 0
        },
        equityCurve: baseRun.equity_curve || [],
        message: 'What-If scenario completed (mock response - actual backtest re-run to be implemented)'
      }
    });
  } catch (error) {
    logger.error('Error running What-If scenario:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to run What-If scenario'
    });
  }
});

/**
 * POST /api/backtest/compare
 * Compare 2-3 strategies side-by-side
 * 
 * Phase 5 - Feature 5.14: Multi-Strategy Comparison (Advanced)
 * 
 * Body: {
 *   strategyIds: [1, 2, 3],
 *   runIds: [runId1, runId2, runId3] (optional - uses latest if not provided),
 *   options: {
 *     normalizeToStart: true,
 *     highlightOutperformance: true
 *   }
 * }
 */
router.post('/compare', async (req, res) => {
  try {
    const { strategyIds, runIds = [], options = {} } = req.body;
    
    if (!strategyIds || !Array.isArray(strategyIds) || strategyIds.length < 2) {
      return res.status(400).json({
        success: false,
        error: 'At least 2 strategy IDs required for comparison'
      });
    }
    
    if (strategyIds.length > 3) {
      return res.status(400).json({
        success: false,
        error: 'Maximum 3 strategies allowed for comparison'
      });
    }
    
    // Import comparison module
    const { compareStrategies, formatComparisonData } = require('../backtester/engine/multiStrategyComparison');
    
    // Load backtest results for each strategy
    const strategyResults = [];
    
    for (let i = 0; i < strategyIds.length; i++) {
      const strategyId = strategyIds[i];
      const runId = runIds[i] || null;
      
      // Get backtest run (use latest if runId not provided)
      let runQuery;
      let runParams;
      
      if (runId) {
        runQuery = `
          SELECT * FROM backtest_runs
          WHERE strategy_id = $1 AND (id = $2::INTEGER OR run_id = $2::TEXT)
        `;
        runParams = [strategyId, runId];
      } else {
        runQuery = `
          SELECT * FROM backtest_runs
          WHERE strategy_id = $1
          ORDER BY created_at DESC
          LIMIT 1
        `;
        runParams = [strategyId];
      }
      
      const runResult = await pool.query(runQuery, runParams);
      
      if (runResult.rows.length === 0) {
        logger.warn('No backtest found for strategy', { strategyId, runId });
        continue;
      }
      
      const backtestRun = runResult.rows[0];
      
      // Get strategy name
      const strategyQuery = `SELECT name FROM strategies WHERE id = $1`;
      const strategyResult = await pool.query(strategyQuery, [strategyId]);
      const strategyName = strategyResult.rows[0]?.name || `Strategy ${strategyId}`;
      
      // Load equity curve
      const equityQuery = `
        SELECT metric_date as timestamp, metric_value as equity
        FROM backtest_metrics
        WHERE backtest_run_id = $1 AND metric_type = 'equity'
        ORDER BY metric_date ASC
      `;
      const equityResult = await pool.query(equityQuery, [backtestRun.id]);
      
      // Load trades
      const tradesQuery = `
        SELECT *
        FROM backtest_trades
        WHERE backtest_run_id = $1
        ORDER BY entry_date ASC
      `;
      const tradesResult = await pool.query(tradesQuery, [backtestRun.id]);
      
      // Calculate metrics
      const metrics = {
        cagr: backtestRun.cagr ? parseFloat(backtestRun.cagr) : null,
        sharpeRatio: backtestRun.sharpe_ratio ? parseFloat(backtestRun.sharpe_ratio) : null,
        maxDrawdown: backtestRun.max_drawdown ? parseFloat(backtestRun.max_drawdown) : null,
        winRate: backtestRun.win_rate ? parseFloat(backtestRun.win_rate) : null,
        totalTrades: backtestRun.total_trades || 0,
        totalReturn: backtestRun.total_pnl ? parseFloat(backtestRun.total_pnl) : null,
        finalEquity: backtestRun.final_equity ? parseFloat(backtestRun.final_equity) : null,
        initialEquity: backtestRun.starting_equity ? parseFloat(backtestRun.starting_equity) : 100000
      };
      
      strategyResults.push({
        strategyId: backtestRun.strategy_id,
        strategyName: strategyName,
        equityCurve: equityResult.rows.map(row => ({
          timestamp: new Date(row.timestamp).getTime(),
          equity: parseFloat(row.equity)
        })),
        trades: tradesResult.rows.map(row => ({
          entryPrice: parseFloat(row.entry_price),
          exitPrice: row.exit_price ? parseFloat(row.exit_price) : null,
          entryTime: new Date(row.entry_date).getTime(),
          exitTime: row.exit_date ? new Date(row.exit_date).getTime() : null,
          direction: row.direction,
          pnl: parseFloat(row.pnl),
          regime: row.regime
        })),
        metrics: metrics
      });
    }
    
    if (strategyResults.length < 2) {
      return res.status(400).json({
        success: false,
        error: 'Insufficient backtest data for comparison'
      });
    }
    
    // Compare strategies
    const comparisonResult = compareStrategies(strategyResults, options);
    
    // Format for API response
    const formatted = formatComparisonData(comparisonResult);
    
    res.json({
      success: true,
      comparison: formatted
    });
  } catch (error) {
    logger.error('Error comparing strategies', {
      error: error.message,
      stack: error.stack
    });
    res.status(500).json({
      success: false,
      error: 'Failed to compare strategies'
    });
  }
});

/**
 * POST /api/backtest/:backtestRunId/deploy
 * Export backtest to live deployment (one-click deployment)
 * 
 * Phase 5 - Feature 5.4: Backtest Export → Live Deployment
 */
router.post('/:backtestRunId/deploy', async (req, res) => {
  try {
    const { backtestRunId } = req.params;
    const {
      symbol,
      timeframe,
      strategyName,
      parameters = {},
      skipValidation = false,
      enableWarmup = true
    } = req.body;
    
    // Get backtest result from latest run data
    // For now, we'll require the client to pass the backtest result
    // In the future, we can load it from the database
    const backtestResult = req.body.backtestResult;
    
    if (!backtestResult) {
      return res.status(400).json({
        success: false,
        error: 'Backtest result must be provided in request body'
      });
    }
    
    logger.info('Deployment export requested', {
      backtestRunId,
      symbol,
      timeframe,
      strategyName,
      skipValidation
    });
    
    // Export to deployment (force live trading mode)
    const result = await exportBacktestToDeployment({
      backtestRunId,
      backtestResult,
      symbol,
      timeframe,
      strategyName,
      parameters,
      skipValidation,
      enableWarmup,
      tradingMode: 'live' // Force live trading for this endpoint
    });
    
    if (!result.success) {
      return res.status(400).json(result);
    }
    
    res.json(result);
    
  } catch (error) {
    logger.error('Error exporting backtest to deployment', {
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/backtest/:backtestRunId/validate
 * Validate backtest results for deployment
 */
router.get('/:backtestRunId/validate', async (req, res) => {
  try {
    const { backtestRunId } = req.params;
    
    // Get backtest result from request query or body
    const backtestResult = req.body.backtestResult || req.query.backtestResult;
    
    if (!backtestResult) {
      return res.status(400).json({
        success: false,
        error: 'Backtest result must be provided'
      });
    }
    
    // Parse if string
    const parsedResult = typeof backtestResult === 'string'
      ? JSON.parse(backtestResult)
      : backtestResult;
    
    // Validate
    const validation = await validateBacktestForDeployment(parsedResult, backtestRunId);
    
    res.json({
      success: true,
      validation
    });
    
  } catch (error) {
    logger.error('Error validating backtest for deployment', {
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/backtest/:strategyId
 * Get full JSON result for latest backtest (for external tools)
 * 
 * Phase 5 - Feature 5.5: API Endpoint
 * 
 * Returns complete backtest data in JSON format suitable for external tools.
 * Includes all metrics, trades, equity curve, validations, and regime breakdown.
 * 
 * NOTE: This route is placed at the end to avoid conflicts with more specific routes.
 * Express matches routes in order, so more specific routes (with more path segments)
 * will be matched first.
 */
router.get('/:strategyId', apiRateLimiter, async (req, res) => {
  try {
    const strategyId = parseInt(req.params.strategyId);
    
    if (isNaN(strategyId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid strategy ID'
      });
    }
    
    // Get latest backtest run for strategy
    const runQuery = `
      SELECT * FROM backtest_runs
      WHERE strategy_id = $1
      ORDER BY created_at DESC
      LIMIT 1
    `;
    
    const runResult = await pool.query(runQuery, [strategyId]);
    
    if (runResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'No backtest found for this strategy'
      });
    }
    
    const backtestRun = runResult.rows[0];
    
    // Format complete backtest result
    const formattedResult = await formatBacktestResult(backtestRun, {
      includeTrades: req.query.includeTrades !== 'false',
      includeEquityCurve: req.query.includeEquityCurve !== 'false',
      includeValidations: req.query.includeValidations !== 'false',
      includeRegimeBreakdown: req.query.includeRegimeBreakdown !== 'false'
    });
    
    // Add metadata
    formattedResult.metadata = {
      apiVersion: '1.0',
      generatedAt: new Date().toISOString(),
      strategyId: strategyId,
      backtestRunId: backtestRun.id
    };
    
    res.json({
      success: true,
      data: formattedResult
    });
    
  } catch (error) {
    logger.error('Error fetching backtest result for API', {
      strategyId: req.params.strategyId,
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: 'Failed to fetch backtest result'
      });
    }
  });

/**
 * POST /api/backtest/:backtestRunId/deploy-paper
 * Deploy backtest to paper trading (safety net)
 * 
 * Phase 5 - Feature 5.10: One-Click Paper Deploy
 * 
 * Creates a deployment in paper trading mode as a safety net before live deployment.
 * This allows testing the strategy in a risk-free environment.
 */
router.post('/:backtestRunId/deploy-paper', async (req, res) => {
  try {
    const backtestRunId = req.params.backtestRunId;
    
    logger.info('Paper deploy requested', {
      backtestRunId,
      userId: req.user?.id || req.user?.username
    });
    
    // Get backtest run
    const runQuery = `
      SELECT * FROM backtest_runs WHERE id = $1
    `;
    const runResult = await pool.query(runQuery, [backtestRunId]);
    
    if (runResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Backtest run not found'
      });
    }
    
    const backtestRun = runResult.rows[0];
    
    // Feature 5.11 - Check if backtest is expired (MANDATORY)
    const { checkBacktestExpiryById } = require('../backtester/expiry/backtestExpiry');
    const expiryCheck = await checkBacktestExpiryById(backtestRunId);
    if (expiryCheck.isExpired) {
      logger.warn('Paper deployment blocked: backtest expired', {
        backtestRunId,
        status: expiryCheck.status,
        reason: expiryCheck.reason,
        expiresAt: expiryCheck.expiresAt
      });
      
      return res.status(400).json({
        success: false,
        error: 'Backtest expired - cannot deploy from expired backtest',
        expiryCheck,
        deployment: null
      });
    }
    
    // Format backtest result
    const formattedResult = await formatBacktestResult(backtestRun, {
      includeTrades: true,
      includeEquityCurve: true,
      includeValidations: false,
      includeRegimeBreakdown: false
    });
    
    // Parse if string
    const parsedResult = typeof formattedResult === 'string'
      ? JSON.parse(formattedResult)
      : formattedResult;
    
    // Deploy to paper trading mode
    const result = await exportBacktestToDeployment({
      backtestRunId: parseInt(backtestRunId),
      backtestResult: parsedResult,
      skipValidation: req.body.skipValidation === true,
      enableWarmup: req.body.enableWarmup !== false,
      tradingMode: 'paper' // Force paper trading mode
    });
    
    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: result.error || 'Paper deployment failed',
        validation: result.validation,
        fingerprintCheck: result.fingerprintCheck
      });
    }
    
    logger.info('Paper deployment successful', {
      backtestRunId,
      deploymentId: result.deployment?.id,
      tradingMode: 'paper'
    });
    
    res.json({
      success: true,
      message: 'Backtest deployed to paper trading successfully',
      deployment: result.deployment,
      shadowMode: result.shadowMode,
      fingerprintCheck: result.fingerprintCheck,
      tradingMode: 'paper',
      warning: 'This deployment is in PAPER TRADING mode. No real money will be used.'
    });
    
  } catch (error) {
    logger.error('Error deploying to paper trading', {
      backtestRunId: req.params.backtestRunId,
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to deploy to paper trading'
    });
  }
});

/**
 * POST /api/backtest/deployment/:deploymentId/revert
 * Revert deployment to last validated version
 * 
 * Phase 5 - Feature 5.12: One-Click Revert to Last Validated Version
 * 
 * Instantly rolls back deployment to last known-good configuration
 */
router.post('/deployment/:deploymentId/revert', apiRateLimiter, async (req, res) => {
  try {
    const deploymentId = parseInt(req.params.deploymentId);
    
    if (isNaN(deploymentId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid deployment ID'
      });
    }
    
    const { reason, revertedBy } = req.body;
    
    logger.info('Revert deployment requested', {
      deploymentId,
      reason,
      revertedBy: revertedBy || req.user?.id || req.user?.username || 'system',
      userId: req.user?.id || req.user?.username
    });
    
    const { revertDeploymentToLastValidatedVersion } = require('../backtester/deployment/deploymentRevert');
    
    const result = await revertDeploymentToLastValidatedVersion({
      deploymentId,
      reason: reason || 'Revert to last validated version',
      revertedBy: revertedBy || req.user?.id || req.user?.username || 'system'
    });
    
    if (!result.success) {
      return res.status(400).json({
        success: false,
        error: result.error || 'Revert failed',
        deploymentId
      });
    }
    
    logger.info('Deployment reverted successfully', {
      deploymentId,
      backtestRunId: result.backtest?.id,
      warmupUntil: result.warmupUntil
    });
    
    res.json({
      success: true,
      message: 'Deployment reverted to last validated version successfully',
      deployment: result.deployment,
      backtest: result.backtest,
      warmupUntil: result.warmupUntil,
      reason: result.reason,
      warning: '63-day warm-up period has been restarted. Position sizing will be capped at 10% Kelly during warm-up.'
    });
    
  } catch (error) {
    logger.error('Error reverting deployment', {
      deploymentId: req.params.deploymentId,
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to revert deployment'
    });
  }
});

/**
 * GET /api/backtest/deployment/:deploymentId/revert-history
 * Get revert history for a deployment
 * 
 * Phase 5 - Feature 5.12: One-Click Revert to Last Validated Version
 * 
 * Returns history of revert operations for a deployment
 */
router.get('/deployment/:deploymentId/revert-history', apiRateLimiter, async (req, res) => {
  try {
    const deploymentId = parseInt(req.params.deploymentId);
    
    if (isNaN(deploymentId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid deployment ID'
      });
    }
    
    const { getRevertHistory } = require('../backtester/deployment/deploymentRevert');
    
    const history = await getRevertHistory(deploymentId);
    
    res.json({
      success: true,
      deploymentId,
      history
    });
    
  } catch (error) {
    logger.error('Error getting revert history', {
      deploymentId: req.params.deploymentId,
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: 'Failed to get revert history'
    });
  }
});

/**
 * GET /api/backtest/:backtestRunId/expiry-status
 * Get expiry status for a backtest run
 * 
 * Phase 5 - Feature 5.11: Backtest Auto-Expiry (90-Day Rule)
 * 
 * Returns expiry status including days remaining and expiry date
 */
router.get('/:backtestRunId/expiry-status', async (req, res) => {
  try {
    const backtestRunId = parseInt(req.params.backtestRunId);
    
    if (isNaN(backtestRunId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid backtest run ID'
      });
    }
    
    const { checkBacktestExpiryById } = require('../backtester/expiry/backtestExpiry');
    const expiryStatus = await checkBacktestExpiryById(backtestRunId);
    
    res.json({
      success: true,
      expiryStatus
    });
    
  } catch (error) {
    logger.error('Error checking backtest expiry status', {
      backtestRunId: req.params.backtestRunId,
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: 'Failed to check expiry status'
    });
  }
});

/**
 * GET /api/backtest/:strategyId/:runId/tradingview
 * Export backtest results to TradingView Pine Script v5 format
 * 
 * Phase 5 - Feature 5.9: Export to TradingView
 * 
 * Returns Pine Script v5 code that can be pasted into TradingView
 */
router.get('/:strategyId/:runId/tradingview', async (req, res) => {
  try {
    const strategyId = parseInt(req.params.strategyId);
    const runId = req.params.runId;
    
    if (isNaN(strategyId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid strategy ID'
      });
    }
    
    // Get backtest run
    const runQuery = `
      SELECT * FROM backtest_runs
      WHERE strategy_id = $1 AND (id = $2::INTEGER OR run_id = $2::TEXT)
      LIMIT 1
    `;
    
    const runResult = await pool.query(runQuery, [strategyId, runId]);
    
    if (runResult.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Backtest run not found'
      });
    }
    
    const backtestRun = runResult.rows[0];
    
    // Format backtest result
    const formattedResult = await formatBacktestResult(backtestRun, {
      includeTrades: true,
      includeEquityCurve: true,
      includeValidations: false,
      includeRegimeBreakdown: false
    });
    
    // Export to TradingView
    const exportResult = exportToTradingView(formattedResult);
    
    // Set headers for file download
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${exportResult.filename}"`);
    
    // Send Pine Script code
    res.send(exportResult.pineScript);
    
  } catch (error) {
    logger.error('Error exporting backtest to TradingView', {
      strategyId: req.params.strategyId,
      runId: req.params.runId,
      error: error.message,
      stack: error.stack
    });
    
    res.status(500).json({
      success: false,
      error: 'Failed to export backtest to TradingView'
    });
  }
});

module.exports = router;
