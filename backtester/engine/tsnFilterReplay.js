/**
 * TSN Filter Chain Replay Module
 * 
 * Phase 2 - Feature 2.3: Full TSN Filter Chain
 * 
 * **Purpose:** Replay TSN filters exactly as they run live
 * **Why:** Must apply all live filters in exact same order
 * 
 * **Key Features:**
 * - Uses exact same TSN manager as live Signal Gen
 * - Applies filters in exact same order as live
 * - Handles consecutive loss tracking during backtest
 * - Supports deployment-specific TSN overrides
 * - Returns exact same filter result format as live
 * 
 * **Filter Order (EXACT as live):**
 * 1. ADX Filter (choppy market)
 * 2. Session Filter (opening noise)
 * 3. VIX Filter (volatility spikes)
 * 4. Consecutive Loss Filter (death spiral)
 * 5. ATR Spike Filter (volatility explosion)
 * 6. Forecast Engine Filter (regime + session/rollover)
 * 
 * @module backtester/engine/tsnFilterReplay
 */

const { logger } = require('../../utils/logger');
// Phase 2.2 - Check 4: Use shared TSN filter loader (100% shared code)
const { checkAllTsnFilters } = require('../../shared/tsn/tsnFilterLoader');

/**
 * Track consecutive losses for TSN filter during backtest
 * 
 * In live Signal Gen, consecutive losses are tracked in the database.
 * During backtest, we need to track them in memory.
 * 
 * @type {Map<string, Object>} Map of deploymentId -> { consecutiveLosses: number, lastLossTime: number }
 */
const backtestConsecutiveLosses = new Map();

/**
 * Reset consecutive loss tracking for a deployment
 * 
 * @param {string} deploymentId - Deployment ID
 */
function resetConsecutiveLossTracking(deploymentId) {
  backtestConsecutiveLosses.delete(deploymentId);
}

/**
 * Update consecutive loss tracking after a trade
 * 
 * @param {string} deploymentId - Deployment ID
 * @param {Object} trade - Trade object with pnl
 */
function updateConsecutiveLossTracking(deploymentId, trade) {
  if (!backtestConsecutiveLosses.has(deploymentId)) {
    backtestConsecutiveLosses.set(deploymentId, {
      consecutiveLosses: 0,
      lastLossTime: null
    });
  }
  
  const tracking = backtestConsecutiveLosses.get(deploymentId);
  
  if (trade.pnl < 0) {
    // Loss - increment counter
    tracking.consecutiveLosses++;
    tracking.lastLossTime = trade.exitTime || Date.now();
  } else {
    // Win - reset counter
    tracking.consecutiveLosses = 0;
    tracking.lastLossTime = null;
  }
}

/**
 * Get consecutive loss tracking for a deployment
 * 
 * @param {string} deploymentId - Deployment ID
 * @returns {Object} { consecutiveLosses: number, lastLossTime: number|null }
 */
function getConsecutiveLossTracking(deploymentId) {
  if (!backtestConsecutiveLosses.has(deploymentId)) {
    return {
      consecutiveLosses: 0,
      lastLossTime: null
    };
  }
  return backtestConsecutiveLosses.get(deploymentId);
}

/**
 * Replay TSN filter chain exactly as live Signal Gen
 * 
 * This function uses the exact same `checkAllTsnFilters()` function from Signal Gen.
 * It creates a deployment object that matches what live Signal Gen expects.
 * 
 * **CRITICAL:** For consecutive loss filter, we need to simulate database state.
 * We do this by temporarily updating the deployment's consecutive_losses field
 * before calling checkAllTsnFilters(), then restoring it.
 * 
 * @param {Object} config - TSN filter replay configuration:
 *   - {Array<Object>} bars - Bars array (up to current bar)
 *   - {string} symbol - Trading symbol
 *   - {string} timeframe - Timeframe
 *   - {string} strategyName - Strategy name
 *   - {Object} parameters - Strategy parameters
 *   - {string} deploymentId - Deployment ID (for tracking consecutive losses)
 *   - {Object} tsnOverrides - Optional TSN filter overrides (from deployment)
 * @returns {Promise<Object>} TSN filter result (exact format as live):
 *   - {boolean} blocked - Whether signal is blocked
 *   - {string} reason - Reason for blocking/passing
 *   - {string} filterName - Name of filter that blocked (if blocked)
 *   - {Object} ... - Additional filter-specific data
 */
async function replayTsnFilters(config) {
  const {
    bars,
    symbol,
    timeframe,
    strategyName,
    parameters = {},
    deploymentId = 'backtest',
    tsnOverrides = {}
  } = config;
  
  if (!bars || bars.length === 0) {
    logger.warn('No bars provided for TSN filter replay', {
      symbol,
      timeframe
    });
    // Fail open - don't block on missing bars
    return {
      blocked: false,
      reason: 'No bars provided for TSN filter check',
      filterName: null
    };
  }
  
  // Create deployment object (exact format as live Signal Gen expects)
  // This is what checkAllTsnFilters() expects
  const deployment = {
    id: deploymentId,
    strategy_name: strategyName,
    strategy_file: strategyName,
    parameters: parameters,
    symbol: symbol,
    timeframe: timeframe,
    tsn_overrides: tsnOverrides, // Deployment-specific TSN overrides
    // Consecutive loss tracking (simulated from backtest state)
    consecutive_losses: 0, // Will be updated from backtest tracking
    last_loss_time: null // Will be updated from backtest tracking
  };
  
  // Get consecutive loss tracking from backtest state
  const lossTracking = getConsecutiveLossTracking(deploymentId);
  deployment.consecutive_losses = lossTracking.consecutiveLosses;
  deployment.last_loss_time = lossTracking.lastLossTime;
  
  // CRITICAL: Use exact same TSN filter check as live Signal Gen
  // This ensures 100% identical behavior
  try {
    const tsnResult = await checkAllTsnFilters(deployment, bars, symbol);
    
    // Log TSN filter result (for debugging)
    if (tsnResult.blocked) {
      logger.debug('TSN filter blocked signal in backtest', {
        deploymentId,
        filterName: tsnResult.filterName,
        reason: tsnResult.reason,
        symbol,
        timeframe
      });
    }
    
    return tsnResult;
    
  } catch (error) {
    logger.error('Error replaying TSN filters', {
      deploymentId,
      symbol,
      timeframe,
      error: error.message,
      stack: error.stack
    });
    
    // Fail open - don't block on errors (same as live)
    return {
      blocked: false,
      reason: `TSN filter error: ${error.message}`,
      filterName: null
    };
  }
}

/**
 * Replay TSN filters at a specific bar index
 * 
 * This function replays TSN filters at a specific point in time,
 * using only bars up to that index (no lookahead).
 * 
 * @param {Object} config - TSN filter replay configuration:
 *   - {Array<Object>} bars - Full bars array
 *   - {number} barIndex - Current bar index (0-based)
 *   - {string} symbol - Trading symbol
 *   - {string} timeframe - Timeframe
 *   - {string} strategyName - Strategy name
 *   - {Object} parameters - Strategy parameters
 *   - {string} deploymentId - Deployment ID
 *   - {Object} tsnOverrides - Optional TSN filter overrides
 * @returns {Promise<Object>} TSN filter result
 */
async function replayTsnFiltersAtBarIndex(config) {
  const {
    bars,
    barIndex,
    symbol,
    timeframe,
    strategyName,
    parameters = {},
    deploymentId = 'backtest',
    tsnOverrides = {}
  } = config;
  
  if (!bars || bars.length === 0) {
    return {
      blocked: false,
      reason: 'No bars provided',
      filterName: null
    };
  }
  
  if (barIndex < 0 || barIndex >= bars.length) {
    logger.warn('Invalid bar index for TSN filter replay', {
      barIndex,
      barCount: bars.length
    });
    return {
      blocked: false,
      reason: 'Invalid bar index',
      filterName: null
    };
  }
  
  // CRITICAL: Only use bars up to current index (no lookahead)
  // This is exactly how live Signal Gen works
  const barsUpToNow = bars.slice(0, barIndex + 1);
  
  // Replay TSN filters with bars up to current index
  return await replayTsnFilters({
    bars: barsUpToNow,
    symbol,
    timeframe,
    strategyName,
    parameters,
    deploymentId,
    tsnOverrides
  });
}

/**
 * Initialize TSN filter tracking for a backtest run
 * 
 * Call this at the start of a backtest to reset tracking state.
 * 
 * @param {string} deploymentId - Deployment ID
 */
function initializeTsnFilterTracking(deploymentId) {
  resetConsecutiveLossTracking(deploymentId);
  logger.debug('TSN filter tracking initialized for backtest', {
    deploymentId
  });
}

/**
 * Clean up TSN filter tracking after a backtest run
 * 
 * Call this at the end of a backtest to clean up tracking state.
 * 
 * @param {string} deploymentId - Deployment ID
 */
function cleanupTsnFilterTracking(deploymentId) {
  resetConsecutiveLossTracking(deploymentId);
  logger.debug('TSN filter tracking cleaned up after backtest', {
    deploymentId
  });
}

module.exports = {
  replayTsnFilters,
  replayTsnFiltersAtBarIndex,
  initializeTsnFilterTracking,
  cleanupTsnFilterTracking,
  updateConsecutiveLossTracking,
  getConsecutiveLossTracking,
  resetConsecutiveLossTracking
};

