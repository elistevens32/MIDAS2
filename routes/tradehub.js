/**
 * Trade Hub API Routes
 * Phase 5: Trade Hub UI Development
 * 
 * Provides endpoints for:
 * - Trade Hub page rendering
 * - IBKR connection status
 * - Account summary
 * - Positions
 * - Orders
 * - Risk metrics
 * - Active strategies
 * - Emergency controls
 */

const express = require('express');
const router = express.Router();
const pool = require('../config/dbConfig');
const { userAuth } = require('../config/authConfig');
const { logger } = require('../utils/logger');
const redis = require('../config/redisConfig');

// Apply authentication to all routes
router.use(userAuth);

/**
 * GET /trade-hub
 * Render Trade Hub page
 */
router.get('/trade-hub', async (req, res) => {
  try {
    res.render('pages/trade-hub', {
      title: 'Trade Hub',
      user: req.user,
      tradingMode: req.tradingMode || process.env.TRADING_MODE || 'none',
      isLiveTrading: res.locals.isLiveTrading || false
    });
  } catch (error) {
    logger.error('Error rendering Trade Hub page:', {
      error: error.message,
      stack: error.stack
    });
    res.status(500).render('pages/404', { error: 'Error loading Trade Hub' });
  }
});

/**
 * GET /api/v1/trade-hub/status
 * Get IBKR connection status
 */
router.get('/api/v1/trade-hub/status', async (req, res) => {
  try {
    const { isConnected } = require('../ibkr/connection');
    const connected = isConnected();
    
    // Check trading disabled flag
    const tradingDisabled = await redis.get('trading:disabled');
    const tradingDisabledReason = await redis.get('trading:disabled:reason');
    const tradingDisabledTimestamp = await redis.get('trading:disabled:timestamp');
    
    // Check watchdog heartbeat
    const watchdogHeartbeat = await redis.get('watchdog:heartbeat');
    const watchdogActive = watchdogHeartbeat ? (Date.now() - parseInt(watchdogHeartbeat, 10)) < 90000 : false;
    
    res.json({
      success: true,
      data: {
        connected,
        tradingMode: process.env.TRADING_MODE || 'none',
        tradingDisabled: tradingDisabled === 'true',
        tradingDisabledReason: tradingDisabledReason || null,
        tradingDisabledTimestamp: tradingDisabledTimestamp || null,
        watchdogActive
      }
    });
  } catch (error) {
    logger.error('Error getting Trade Hub status:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/v1/trade-hub/health
 * Get Trade Hub health check (for /status endpoint integration)
 * Phase 4.2: Includes circuit breaker status
 */
router.get('/api/v1/trade-hub/health', async (req, res) => {
  try {
    const { isConnected, getConnectionStatus } = require('../ibkr/connection');
    const { getLiveEquity, getTodayPnL } = require('../ibkr/monitoring');
    
    const connected = isConnected();
    const connectionStatus = getConnectionStatus();
    const tradingDisabled = await redis.get('trading:disabled');
    const watchdogHeartbeat = await redis.get('watchdog:heartbeat');
    const watchdogActive = watchdogHeartbeat ? (Date.now() - parseInt(watchdogHeartbeat, 10)) < 90000 : false;
    
    // Get risk metrics
    let equity = 0;
    let dailyPnL = 0;
    try {
      equity = getLiveEquity();
      dailyPnL = getTodayPnL();
    } catch (error) {
      // If monitoring fails, still return health check
    }
    
    // Phase 4.2: Determine overall status based on connection and circuit breaker
    let overallStatus = 'healthy';
    if (!connected) {
      if (connectionStatus.circuitBreaker.state === 'OPEN') {
        overallStatus = 'unhealthy'; // Circuit open = unhealthy
      } else {
        overallStatus = 'warning'; // Disconnected but circuit not open = warning
      }
    } else if (!watchdogActive || tradingDisabled === 'true') {
      overallStatus = 'warning';
    }
    
    const health = {
      status: overallStatus,
      ibkr: {
        connected,
        tradingMode: process.env.TRADING_MODE || 'none',
        tradingDisabled: tradingDisabled === 'true',
        // Phase 4.2: Include circuit breaker status
        circuitBreaker: connectionStatus.circuitBreaker
      },
      watchdog: {
        active: watchdogActive,
        lastHeartbeat: watchdogHeartbeat ? parseInt(watchdogHeartbeat, 10) : null
      },
      account: {
        equity,
        dailyPnL
      }
    };
    
    res.json({
      success: true,
      data: health
    });
  } catch (error) {
    logger.error('Error getting Trade Hub health:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * Phase 4.2: GET /api/v1/trade-hub/ibkr/health
 * Get IBKR connection health check with circuit breaker status
 */
router.get('/api/v1/trade-hub/ibkr/health', async (req, res) => {
  try {
    const { isConnected, getConnectionStatus } = require('../ibkr/connection');
    
    const connected = isConnected();
    const connectionStatus = getConnectionStatus();
    
    // Determine health status
    let healthStatus = 'healthy';
    if (!connected) {
      if (connectionStatus.circuitBreaker.state === 'OPEN') {
        healthStatus = 'unhealthy';
      } else if (connectionStatus.circuitBreaker.state === 'HALF_OPEN') {
        healthStatus = 'degraded';
      } else {
        healthStatus = 'warning';
      }
    }
    
    res.json({
      success: true,
      data: {
        status: healthStatus,
        connected,
        connectionStatus,
        timestamp: new Date().toISOString()
      }
    });
  } catch (error) {
    logger.error('Error getting IBKR health:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/v1/trade-hub/account-summary
 * Get account summary
 */
router.get('/api/v1/trade-hub/account-summary', async (req, res) => {
  try {
    const { getLiveEquity, getBuyingPower, getNetLiquidationValue, getTodayPnL } = require('../ibkr/monitoring');
    
    const equity = getLiveEquity();
    const buyingPower = getBuyingPower();
    const netLiquidation = getNetLiquidationValue();
    const dailyPnL = getTodayPnL();
    
    res.json({
      success: true,
      data: {
        equity,
        buyingPower,
        netLiquidation,
        dailyPnL
      }
    });
  } catch (error) {
    logger.error('Error getting account summary:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/v1/trade-hub/positions
 * Get all positions
 */
router.get('/api/v1/trade-hub/positions', async (req, res) => {
  try {
    const { getPositions, calculatePositionPnL } = require('../ibkr/positionManager');
    
    const positions = getPositions();
    const positionsWithPnL = positions.map(pos => {
      const pnl = calculatePositionPnL(pos);
      return {
        symbol: pos.contract?.symbol || 'Unknown',
        quantity: pos.position || 0,
        averagePrice: pos.avgCost || 0,
        currentPrice: pos.marketPrice || 0,
        marketValue: pos.marketValue || 0,
        unrealizedPnL: pnl?.unrealizedPnL || 0,
        realizedPnL: pnl?.realizedPnL || 0,
        totalPnL: pnl?.totalPnL || 0
      };
    });
    
    res.json({
      success: true,
      data: positionsWithPnL
    });
  } catch (error) {
    logger.error('Error getting positions:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/v1/trade-hub/orders
 * Get recent orders
 */
router.get('/api/v1/trade-hub/orders', async (req, res) => {
  try {
    const { limit = 50 } = req.query;
    
    const result = await pool.query(
      `SELECT * FROM ibkr_orders 
       ORDER BY created_at DESC 
       LIMIT $1`,
      [parseInt(limit)]
    );
    
    res.json({
      success: true,
      data: result.rows
    });
  } catch (error) {
    logger.error('Error getting orders:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/v1/trade-hub/risk-metrics
 * Get risk metrics
 */
router.get('/api/v1/trade-hub/risk-metrics', async (req, res) => {
  try {
    const { getLiveEquity, getPositions, getTodayPnL, getPortfolioValueAtRisk } = require('../ibkr/monitoring');
    
    const equity = getLiveEquity();
    const dailyPnL = getTodayPnL();
    const positions = getPositions();
    
    // Calculate total portfolio heat
    const totalMarketValue = positions.reduce((sum, pos) => sum + Math.abs(pos.marketValue || 0), 0);
    const portfolioHeat = equity > 0 ? totalMarketValue / equity : 0;
    
    // Get portfolio value at risk
    const portfolioVaR = getPortfolioValueAtRisk();
    
    // Get daily loss limit
    const dailyLossLimit = equity * (parseFloat(process.env.RISK_DAILY_LOSS_LIMIT || '0.04'));
    
    res.json({
      success: true,
      data: {
        equity,
        dailyPnL,
        portfolioHeat,
        portfolioVaR,
        dailyLossLimit,
        dailyLossLimitRemaining: dailyLossLimit + dailyPnL // Positive = remaining, negative = exceeded
      }
    });
  } catch (error) {
    logger.error('Error getting risk metrics:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/v1/trade-hub/strategies
 * Get active strategies
 */
router.get('/api/v1/trade-hub/strategies', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM strategy_deployments WHERE status = $1 ORDER BY deployed_at DESC',
      ['active']
    );
    
    // Parse parameters JSONB
    const strategies = result.rows.map(row => ({
      ...row,
      parameters: typeof row.parameters === 'string' ? JSON.parse(row.parameters) : row.parameters
    }));
    
    res.json({
      success: true,
      data: strategies
    });
  } catch (error) {
    logger.error('Error getting strategies:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/v1/trade-hub/emergency-flatten
 * Emergency flatten all positions
 */
router.post('/api/v1/trade-hub/emergency-flatten', async (req, res) => {
  try {
    const { emergencyFlatten } = require('../ibkr/emergencyFlatten');
    const { reason } = req.body;
    
    const result = await emergencyFlatten(reason || 'MANUAL');
    
    res.json({
      success: true,
      data: result
    });
  } catch (error) {
    logger.error('Error executing emergency flatten:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/v1/trade-hub/strategies/:id/pause
 * Pause a strategy
 */
router.post('/api/v1/trade-hub/strategies/:id/pause', async (req, res) => {
  try {
    const { id } = req.params;
    
    const result = await pool.query(
      'UPDATE strategy_deployments SET status = $1, paused_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *',
      ['paused', id]
    );
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Strategy not found'
      });
    }
    
    // Set Redis flag
    await redis.set(`deployment:${id}:paused`, 'true');
    
    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    logger.error('Error pausing strategy:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/v1/trade-hub/strategies/:id/resume
 * Resume a strategy
 */
router.post('/api/v1/trade-hub/strategies/:id/resume', async (req, res) => {
  try {
    const { id } = req.params;
    
    const result = await pool.query(
      'UPDATE strategy_deployments SET status = $1, paused_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = $2 RETURNING *',
      ['active', id]
    );
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Strategy not found'
      });
    }
    
    // Remove Redis flag
    await redis.del(`deployment:${id}:paused`);
    
    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    logger.error('Error resuming strategy:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/v1/trade-hub/strategies/:id/stop
 * Stop a strategy
 */
router.post('/api/v1/trade-hub/strategies/:id/stop', async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;
    
    const result = await pool.query(
      'UPDATE strategy_deployments SET status = $1, stopped_at = CURRENT_TIMESTAMP, stop_reason = $2, updated_at = CURRENT_TIMESTAMP WHERE id = $3 RETURNING *',
      ['stopped', reason || 'Manual stop', id]
    );
    
    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        error: 'Strategy not found'
      });
    }
    
    // Remove Redis flag
    await redis.del(`deployment:${id}:paused`);
    
    res.json({
      success: true,
      data: result.rows[0]
    });
  } catch (error) {
    logger.error('Error stopping strategy:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/v1/trade-hub/trading/resume
 * Resume trading (requires 2FA - placeholder for Phase 6)
 */
router.post('/api/v1/trade-hub/trading/resume', async (req, res) => {
  try {
    // TODO: Implement 2FA verification in Phase 6
    // For now, just remove the trading disabled flag
    
    await redis.del('trading:disabled');
    await redis.del('trading:disabled:reason');
    await redis.del('trading:disabled:timestamp');
    
    res.json({
      success: true,
      message: 'Trading resumed'
    });
  } catch (error) {
    logger.error('Error resuming trading:', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

module.exports = router;

