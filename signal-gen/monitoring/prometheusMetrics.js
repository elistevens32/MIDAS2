/**
 * Prometheus Metrics for Signal Gen
 * Phase 9.2: Prometheus Metrics Integration
 * 
 * Exposes Prometheus metrics for signal generation, TSN filters, and deployment status
 */

const promClient = require('prom-client');

// Collect default metrics (CPU, memory, event loop, etc.)
const collectDefaultMetrics = promClient.collectDefaultMetrics;
collectDefaultMetrics({ timeout: 5000 });

// Custom metrics for Signal Gen
const httpRequests = new promClient.Counter({
  name: 'midas_signalgens_http_requests_total',
  help: 'Total HTTP requests',
  labelNames: ['status']
});

const signalsEmitted = new promClient.Counter({
  name: 'midas_signals_emitted_total',
  help: 'Signals emitted',
  labelNames: ['symbol', 'direction', 'strategy_id']
});

const signalsBlocked = new promClient.Counter({
  name: 'midas_signals_blocked_total',
  help: 'Signals blocked by TSN filters',
  labelNames: ['filter_name', 'reason']
});

const activeDeployments = new promClient.Gauge({
  name: 'midas_active_deployments',
  help: 'Current active deployments'
});

const tradingHalted = new promClient.Gauge({
  name: 'midas_trading_halted',
  help: 'Trading halted flag (1 = halted, 0 = active)'
});

const maxHoldingExceeded = new promClient.Counter({
  name: 'midas_max_holding_exceeded_total',
  help: 'Count of positions that exceeded max holding time'
});

// Phase 4.1: Strategy Passport Ingestion Metrics
const passportIngestions = new promClient.Counter({
  name: 'midas_passport_ingestions_total',
  help: 'Total Strategy Passport ingestion attempts',
  labelNames: ['status'] // 'success', 'failed', 'skipped', 'updated', 'validation_failed'
});

const passportIngestionDuration = new promClient.Histogram({
  name: 'midas_passport_ingestion_duration_seconds',
  help: 'Strategy Passport ingestion duration in seconds',
  labelNames: ['status'],
  buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60]
});

// Phase 4.1: Regime Filtering Metrics
const regimeBlocks = new promClient.Counter({
  name: 'midas_regime_blocks_total',
  help: 'Signals blocked by regime filters',
  labelNames: ['regime', 'filter_type'] // regime: 'CRASH_MODE', 'HIGH_VOL', etc.; filter_type: 'forecast', 'strategy_specific'
});

const regimeDistribution = new promClient.Gauge({
  name: 'midas_regime_distribution',
  help: 'Current regime distribution by symbol/timeframe',
  labelNames: ['symbol', 'timeframe', 'regime']
});

// Phase 4.1: Signal-to-Trade Conversion Metrics
const signalToTradeConversion = new promClient.Counter({
  name: 'midas_signal_to_trade_conversions_total',
  help: 'Signal to trade conversion events',
  labelNames: ['status'] // 'converted', 'rejected', 'expired'
});

/**
 * Increment HTTP request counter
 * @param {string} status - HTTP status code (e.g., '200', '404', '500')
 */
function incrementHttpRequest(status) {
  httpRequests.inc({ status: status.toString() });
}

/**
 * Increment signals emitted counter
 * @param {string} symbol - Stock symbol
 * @param {string} direction - Signal direction ('long' or 'short')
 * @param {string|number} strategyId - Strategy ID
 */
function incrementSignalsEmitted(symbol, direction, strategyId) {
  signalsEmitted.inc({
    symbol: symbol || 'unknown',
    direction: direction || 'unknown',
    strategy_id: strategyId?.toString() || 'unknown'
  });
}

/**
 * Increment signals blocked counter
 * @param {string} filterName - TSN filter name (e.g., 'ADX', 'SESSION', 'VIX')
 * @param {string} reason - Reason for blocking
 */
function incrementSignalsBlocked(filterName, reason) {
  signalsBlocked.inc({
    filter_name: filterName || 'unknown',
    reason: reason || 'unknown'
  });
}

/**
 * Update active deployments gauge
 * @param {number} count - Number of active deployments
 */
function setActiveDeployments(count) {
  activeDeployments.set(count || 0);
}

/**
 * Update trading halted gauge
 * @param {boolean} halted - Whether trading is halted
 */
async function updateTradingHalted(halted) {
  tradingHalted.set(halted ? 1 : 0);
}

/**
 * Increment max holding time exceeded counter
 */
function incrementMaxHoldingExceeded() {
  maxHoldingExceeded.inc();
}

/**
 * Phase 4.1: Increment Strategy Passport ingestion counter
 * @param {string} status - Ingestion status ('success', 'failed', 'skipped', 'updated', 'validation_failed')
 */
function incrementPassportIngestion(status) {
  passportIngestions.inc({ status: status || 'unknown' });
}

/**
 * Phase 4.1: Record Strategy Passport ingestion duration
 * @param {number} durationSeconds - Ingestion duration in seconds
 * @param {string} status - Ingestion status
 */
function recordPassportIngestionDuration(durationSeconds, status) {
  passportIngestionDuration.observe({ status: status || 'unknown' }, durationSeconds);
}

/**
 * Phase 4.1: Increment regime block counter
 * @param {string} regime - Regime type (e.g., 'CRASH_MODE', 'HIGH_VOL', 'CHOPPY')
 * @param {string} filterType - Filter type ('forecast', 'strategy_specific')
 */
function incrementRegimeBlock(regime, filterType) {
  regimeBlocks.inc({
    regime: regime || 'unknown',
    filter_type: filterType || 'unknown'
  });
}

/**
 * Phase 4.1: Update regime distribution gauge
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {string} regime - Current regime
 */
function updateRegimeDistribution(symbol, timeframe, regime) {
  regimeDistribution.set({
    symbol: symbol || 'unknown',
    timeframe: timeframe || 'unknown',
    regime: regime || 'unknown'
  }, 1);
}

/**
 * Phase 4.1: Increment signal-to-trade conversion counter
 * @param {string} status - Conversion status ('converted', 'rejected', 'expired')
 */
function incrementSignalToTradeConversion(status) {
  signalToTradeConversion.inc({ status: status || 'unknown' });
}

/**
 * Get active deployment count from database
 * Phase 1.5: Updated to use COALESCE for paused column (defensive approach)
 * @returns {Promise<number>} Active deployment count
 */
async function getActiveDeploymentCount() {
  try {
    const pool = require('../../config/dbConfig');
    // Phase 1.5: Use COALESCE to handle cases where paused column might not exist
    // Also check both status = 'active' and active = true for compatibility
    const result = await pool.query(
      `SELECT COUNT(*) as count 
       FROM strategy_deployments 
       WHERE (status = 'active' OR status IS NULL)
         AND (COALESCE(paused, false) = false)
         AND (active = true OR active IS NULL)`
    );
    return parseInt(result.rows[0]?.count || 0, 10);
  } catch (error) {
    const { logger } = require('../../utils/logger');
    logger.error('Error getting active deployment count', { error: error.message });
    return 0;
  }
}

/**
 * Update active deployments metric
 * Called periodically to keep metric current
 */
async function updateActiveDeployments() {
  try {
    const count = await getActiveDeploymentCount();
    setActiveDeployments(count);
  } catch (error) {
    const { logger } = require('../../utils/logger');
    logger.error('Error updating active deployments metric', { error: error.message });
  }
}

/**
 * Update trading halted metric
 * Checks Redis for trading halted flag
 */
async function updateTradingHaltedMetric() {
  try {
    const redis = require('../../config/redisConfig');
    const halted = await redis.get('midas:trading:halted');
    await updateTradingHalted(halted === 'true' || halted === '1');
  } catch (error) {
    const { logger } = require('../../utils/logger');
    logger.error('Error updating trading halted metric', { error: error.message });
  }
}

/**
 * Start periodic metric updates
 * Updates active deployments and trading halted status every 30 seconds
 */
function startPeriodicUpdates() {
  // Update active deployments every 30 seconds
  setInterval(() => {
    updateActiveDeployments().catch(err => {
      const { logger } = require('../../utils/logger');
      logger.error('Error in periodic active deployments update', { error: err.message });
    });
  }, 30000);

  // Update trading halted status every 30 seconds
  setInterval(() => {
    updateTradingHaltedMetric().catch(err => {
      const { logger } = require('../../utils/logger');
      logger.error('Error in periodic trading halted update', { error: err.message });
    });
  }, 30000);

  // Initial update
  updateActiveDeployments().catch(() => {});
  updateTradingHaltedMetric().catch(() => {});
}

module.exports = {
  // Metrics registry (for /metrics endpoint)
  register: promClient.register,
  
  // Metric increment/update functions
  incrementHttpRequest,
  incrementSignalsEmitted,
  incrementSignalsBlocked,
  setActiveDeployments,
  updateTradingHalted,
  incrementMaxHoldingExceeded,
  
  // Phase 4.1: Strategy Passport Ingestion Metrics
  incrementPassportIngestion,
  recordPassportIngestionDuration,
  
  // Phase 4.1: Regime Filtering Metrics
  incrementRegimeBlock,
  updateRegimeDistribution,
  
  // Phase 4.1: Signal-to-Trade Conversion Metrics
  incrementSignalToTradeConversion,
  
  // Helper functions
  getActiveDeploymentCount,
  updateActiveDeployments,
  updateTradingHaltedMetric,
  startPeriodicUpdates
};

