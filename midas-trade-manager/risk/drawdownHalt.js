/**
 * Max Drawdown Check
 * Phase 2.2: Global Risk Rules Implementation
 * 
 * Tracks peak equity over the last 30 days and calculates drawdown from peak.
 * Halts trading if drawdown exceeds threshold (4%).
 * 
 * ⚠️ CRITICAL: Uses 30-day rolling peak (not all-time peak)
 * This prevents drawdown halts from persisting indefinitely after a large gain.
 */

const { logger } = require('../../utils/logger');
const { getLiveEquity } = require('../../ibkr/monitoring');
const { getDrawdownConfig } = require('../config/configLoader');
const redis = require('../../config/redisConfig');

// Redis key for equity curve (sorted set: score = timestamp, value = equity)
const EQUITY_CURVE_KEY = 'midas:equity:curve';
const PEAK_EQUITY_KEY = 'midas:equity:peak'; // Cached peak equity for fast lookup

/**
 * Record current equity to equity curve
 * Called periodically (every 60 seconds) to track equity over time
 * 
 * @param {number} [equity] - Current equity (if not provided, fetches from IBKR)
 * @returns {Promise<void>}
 */
async function recordEquity(equity = null) {
  try {
    const currentEquity = equity || getLiveEquity();
    
    if (!currentEquity || currentEquity <= 0) {
      logger.warn('Invalid equity value for recording', { equity: currentEquity });
      return;
    }

    const timestamp = Date.now();
    
    // Add to Redis sorted set (score = timestamp, member = timestamp:equity for uniqueness)
    // Use timestamp:equity as member to ensure uniqueness (same equity at different times)
    const member = `${timestamp}:${currentEquity}`;
    await redis.zadd(EQUITY_CURVE_KEY, timestamp, member);
    
    // Update cached peak equity if current equity is higher
    const cachedPeak = await redis.get(PEAK_EQUITY_KEY);
    if (!cachedPeak || currentEquity > parseFloat(cachedPeak)) {
      await redis.set(PEAK_EQUITY_KEY, currentEquity.toString());
    }
    
    // Clean up old data (keep only last 60 days for safety)
    const sixtyDaysAgo = timestamp - (60 * 24 * 60 * 60 * 1000);
    await redis.zremrangebyscore(EQUITY_CURVE_KEY, 0, sixtyDaysAgo);
    
    logger.debug('Equity recorded to curve', {
      equity: currentEquity,
      timestamp
    });
  } catch (error) {
    logger.error('Error recording equity to curve', {
      error: error.message,
      stack: error.stack
    });
  }
}

/**
 * Get peak equity over the last N days
 * 
 * @param {number} lookbackDays - Number of days to look back (default: 30)
 * @returns {Promise<number>} Peak equity value
 */
async function getPeakEquity(lookbackDays = 30) {
  try {
    const now = Date.now();
    const lookbackMs = lookbackDays * 24 * 60 * 60 * 1000;
    const startTimestamp = now - lookbackMs;
    
    // Get all equity values in the lookback period from sorted set
    const equityValues = await redis.zrangebyscore(
      EQUITY_CURVE_KEY,
      startTimestamp,
      now,
      'WITHSCORES'
    );
    
    if (!equityValues || equityValues.length === 0) {
      // No historical data - use cached peak or current equity
      const cachedPeak = await redis.get(PEAK_EQUITY_KEY);
      if (cachedPeak) {
        return parseFloat(cachedPeak);
      }
      
      // Fallback to current equity
      const currentEquity = getLiveEquity();
      if (currentEquity > 0) {
        // Initialize peak with current equity
        await redis.set(PEAK_EQUITY_KEY, currentEquity.toString());
        return currentEquity;
      }
      
      logger.warn('No equity data available for peak calculation');
      return 0;
    }
    
    // Extract equity values from members (format: timestamp:equity)
    // WITHSCORES returns: [member1, score1, member2, score2, ...]
    // Members are in format: timestamp:equity
    let peakEquity = 0;
    for (let i = 0; i < equityValues.length; i += 2) {
      const member = equityValues[i]; // Format: "timestamp:equity"
      if (member && typeof member === 'string') {
        // Extract equity value from member (format: timestamp:equity)
        const parts = member.split(':');
        if (parts.length >= 2) {
          const equity = parseFloat(parts[parts.length - 1]); // Get last part (equity)
          if (!isNaN(equity) && equity > peakEquity) {
            peakEquity = equity;
          }
        }
      }
    }
    
    // Update cached peak if we found a higher value
    if (peakEquity > 0) {
      const cachedPeak = await redis.get(PEAK_EQUITY_KEY);
      if (!cachedPeak || peakEquity > parseFloat(cachedPeak)) {
        await redis.set(PEAK_EQUITY_KEY, peakEquity.toString());
      }
    }
    
    return peakEquity;
  } catch (error) {
    logger.error('Error getting peak equity', {
      lookbackDays,
      error: error.message,
      stack: error.stack
    });
    
    // Fallback to cached peak
    try {
      const cachedPeak = await redis.get(PEAK_EQUITY_KEY);
      if (cachedPeak) {
        return parseFloat(cachedPeak);
      }
    } catch (e) {
      // Ignore fallback errors
    }
    
    // Final fallback to current equity
    const currentEquity = getLiveEquity();
    return currentEquity > 0 ? currentEquity : 0;
  }
}

/**
 * Calculate current drawdown from peak equity
 * 
 * @param {number} currentEquity - Current account equity
 * @param {number} peakEquity - Peak equity value
 * @returns {number} Drawdown as decimal (e.g., 0.04 = 4%)
 */
function calculateDrawdown(currentEquity, peakEquity) {
  if (!peakEquity || peakEquity <= 0) {
    logger.warn('Invalid peak equity for drawdown calculation', { peakEquity });
    return 0;
  }
  
  if (currentEquity >= peakEquity) {
    // Current equity is at or above peak - no drawdown
    return 0;
  }
  
  // Drawdown = (peak - current) / peak
  const drawdown = (peakEquity - currentEquity) / peakEquity;
  
  return Math.max(0, drawdown); // Ensure non-negative
}

/**
 * Check max drawdown
 * 
 * @param {Object} [portfolioState] - Optional portfolio state (if not provided, will fetch)
 * @returns {Promise<Object>} Drawdown check result
 */
async function checkMaxDrawdown(portfolioState = null) {
  try {
    // Get configuration
    const config = getDrawdownConfig();
    const alertThreshold = config.alertThreshold || 0.02; // 2%
    const haltThreshold = config.haltThreshold || 0.04; // 4%
    const lookbackDays = config.peakEquityLookbackDays || 30;
    
    // Get current equity
    let currentEquity;
    if (portfolioState && portfolioState.equity) {
      currentEquity = portfolioState.equity;
    } else {
      currentEquity = getLiveEquity();
    }
    
    if (!currentEquity || currentEquity <= 0) {
      logger.warn('Invalid equity for drawdown check', { equity: currentEquity });
      return {
        allowed: true, // Allow if we can't determine equity (fail-safe)
        reason: 'Invalid equity - cannot calculate drawdown',
        drawdown: 0,
        currentEquity: 0,
        peakEquity: 0
      };
    }
    
    // Get peak equity over lookback period
    const peakEquity = await getPeakEquity(lookbackDays);
    
    if (!peakEquity || peakEquity <= 0) {
      // No peak equity available - initialize with current equity
      await recordEquity(currentEquity);
      return {
        allowed: true,
        reason: 'No historical peak equity - initializing with current equity',
        drawdown: 0,
        currentEquity,
        peakEquity: currentEquity
      };
    }
    
    // Calculate drawdown
    const drawdown = calculateDrawdown(currentEquity, peakEquity);
    const drawdownPercent = drawdown * 100;
    
    // Check halt threshold (4%)
    if (drawdown >= haltThreshold) {
      return {
        allowed: false,
        reason: `Drawdown (${drawdownPercent.toFixed(2)}%) exceeds halt threshold (${(haltThreshold * 100).toFixed(2)}%)`,
        action: 'HALT_ALL',
        drawdown,
        drawdownPercent,
        currentEquity,
        peakEquity,
        lookbackDays
      };
    }
    
    // Check alert threshold (2%)
    if (drawdown >= alertThreshold) {
      return {
        allowed: true,
        reason: `Drawdown (${drawdownPercent.toFixed(2)}%) exceeds alert threshold (${(alertThreshold * 100).toFixed(2)}%) - consider reducing position sizes`,
        action: 'ALERT',
        drawdown,
        drawdownPercent,
        currentEquity,
        peakEquity,
        lookbackDays
      };
    }
    
    // Drawdown within acceptable limits
    return {
      allowed: true,
      reason: `Drawdown (${drawdownPercent.toFixed(2)}%) within acceptable limits`,
      action: 'ALLOW',
      drawdown,
      drawdownPercent,
      currentEquity,
      peakEquity,
      lookbackDays
    };
    
  } catch (error) {
    logger.error('Error checking max drawdown', {
      error: error.message,
      stack: error.stack
    });
    
    // Fail-safe: allow on error (but log it)
    return {
      allowed: true,
      reason: `Error checking drawdown: ${error.message}`,
      action: 'ALLOW',
      drawdown: 0,
      currentEquity: 0,
      peakEquity: 0
    };
  }
}

/**
 * Initialize equity tracking
 * Records current equity and sets up periodic recording
 * Should be called when Trade Manager starts
 * 
 * @param {number} [intervalSeconds] - Recording interval in seconds (default: 60)
 * @returns {NodeJS.Timeout} Interval timer (can be cleared if needed)
 */
function initializeEquityTracking(intervalSeconds = 60) {
  // Record initial equity
  recordEquity().catch(err => {
    logger.error('Error recording initial equity', { error: err.message });
  });
  
  // Set up periodic recording
  const intervalMs = intervalSeconds * 1000;
  const timer = setInterval(() => {
    recordEquity().catch(err => {
      logger.error('Error recording equity in periodic task', { error: err.message });
    });
  }, intervalMs);
  
  logger.info('Equity tracking initialized', {
    intervalSeconds,
    equityCurveKey: EQUITY_CURVE_KEY,
    peakEquityKey: PEAK_EQUITY_KEY
  });
  
  return timer;
}

module.exports = {
  checkMaxDrawdown,
  getPeakEquity,
  calculateDrawdown,
  recordEquity,
  initializeEquityTracking
};

