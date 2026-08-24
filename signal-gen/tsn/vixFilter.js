/**
 * VIX & Gap Filter (Thou Shalt Not)
 * 
 * Blocks signals when VIX > threshold or gap > threshold.
 * Prevents trading in extreme volatility conditions.
 * 
 * Phase 5.3: VIX & Gap Filter
 * Impact: Saves accounts in crashes and volatile gaps
 */

const configLoader = require('../config/configLoader');
const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');

/**
 * Get current VIX value
 * 
 * Phase 5.3: Fetches current VIX from market data, caches in Redis (TTL: 1 minute),
 * and falls back to last known value if unavailable.
 * 
 * @returns {Promise<number|null>} Current VIX value or null if unavailable
 */
async function getVixValue() {
  try {
    // Phase 5.3: Check Redis cache first (TTL: 1 minute)
    const cachedVix = await redis.get('market:vix:current');
    if (cachedVix) {
      return parseFloat(cachedVix);
    }

    // Phase 5.3: Fetch from market data API
    // TODO: Integrate with market data provider (Polygon, Alpha Vantage, etc.)
    // For now, return null (filter will fail open)
    // In production, implement actual VIX data fetching:
    // const vixValue = await fetchVixFromMarketData();
    // if (vixValue !== null) {
    //   await redis.set('market:vix:current', vixValue.toString(), 'EX', 60); // 1 minute TTL
    //   await redis.set('market:vix:fallback', vixValue.toString(), 'EX', 3600); // 1 hour fallback
    //   return vixValue;
    // }
    
    // Phase 5.3: Fallback to last known value if unavailable
    const fallbackVix = await redis.get('market:vix:fallback');
    if (fallbackVix) {
      logger.warn('Using fallback VIX value (current VIX unavailable)', {
        vixValue: parseFloat(fallbackVix)
      });
      return parseFloat(fallbackVix);
    }

    logger.warn('VIX value unavailable (no cache or fallback)');
    return null;

  } catch (error) {
    logger.error('Error fetching VIX value', {
      error: error.message,
      stack: error.stack
    });
    return null;
  }
}

/**
 * Calculate gap percentage from bars
 * 
 * @param {Array<Object>} bars - Array of bar objects
 * @returns {number|null} Gap percentage (0-1) or null if insufficient bars
 */
function calculateGap(bars) {
  try {
    if (!bars || bars.length < 2) {
      return null;
    }

    const currentBar = bars[bars.length - 1];
    const previousBar = bars[bars.length - 2];

    if (!currentBar || !previousBar || !currentBar.open || !previousBar.close) {
      return null;
    }

    // Calculate gap: (open - previousClose) / previousClose
    const gap = (currentBar.open - previousBar.close) / previousBar.close;
    return Math.abs(gap); // Return absolute gap

  } catch (error) {
    logger.error('Error calculating gap', {
      error: error.message
    });
    return null;
  }
}

/**
 * Check VIX filter
 * 
 * @param {string} symbol - Trading symbol
 * @param {Array<Object>} bars - Array of bar objects
 * @param {number} [vixThreshold] - VIX threshold (default: from config)
 * @param {number} [gapThreshold] - Gap threshold (default: from config)
 * @returns {Promise<Object>} { blocked: boolean, reason: string, action?: string, vixValue?: number, gapValue?: number }
 */
async function checkVixFilter(symbol, bars, vixThreshold = null, gapThreshold = null) {
  try {
    const config = configLoader.loadConfig();
    const vixConfig = config.tsnFilters.vix || {};
    
    const vixThresh = vixThreshold !== null ? vixThreshold : (vixConfig.maxVix || 35);
    const gapThresh = gapThreshold !== null ? gapThreshold : (vixConfig.gapThreshold || 0.02);

    // Phase 5.3: Check VIX
    const vixValue = await getVixValue();
    if (vixValue !== null && vixValue > vixThresh) {
      // Phase 5.3: VIX > threshold → Pause ALL intraday strategies
      // Set Redis flag to pause all intraday deployments
      await redis.set('midas:vix:paused', 'true', 'EX', 3600); // 1 hour TTL
      await redis.set('midas:vix:paused:timestamp', Date.now().toString(), 'EX', 3600);
      await redis.set('midas:vix:paused:vixValue', vixValue.toString(), 'EX', 3600);
      
      // Phase 5.3: Send alert when VIX filter triggers
      logger.error('⚠️ VIX FILTER TRIGGERED - Pausing all intraday strategies', {
        vixValue: vixValue.toFixed(2),
        threshold: vixThresh,
        symbol,
        action: 'PAUSE_ALL'
      });
      
      // TODO: Send alert notification (email, Slack, etc.)
      // await sendAlert({
      //   type: 'VIX_FILTER_TRIGGERED',
      //   message: `VIX ${vixValue.toFixed(2)} > ${vixThresh} - All intraday strategies paused`,
      //   severity: 'HIGH'
      // });
      
      return {
        blocked: true,
        reason: `VIX ${vixValue.toFixed(2)} > ${vixThresh} (extreme volatility)`,
        action: 'PAUSE_ALL',
        vixValue,
        threshold: vixThresh
      };
    }

    // Check gap
    const gapValue = calculateGap(bars);
    if (gapValue !== null && gapValue > gapThresh) {
      return {
        blocked: true,
        reason: `Gap ${(gapValue * 100).toFixed(2)}% > ${(gapThresh * 100).toFixed(2)}% (volatile gap)`,
        action: 'BLOCK_SIGNAL',
        gapValue,
        threshold: gapThresh
      };
    }

    return {
      blocked: false,
      reason: vixValue !== null ? `VIX ${vixValue.toFixed(2)} <= ${vixThresh}` : 'VIX unavailable, gap OK',
      vixValue,
      gapValue
    };

  } catch (error) {
    logger.error('Error checking VIX filter', {
      symbol,
      error: error.message,
      stack: error.stack
    });
    // Fail open - don't block on calculation errors
    return {
      blocked: false,
      reason: `VIX filter error: ${error.message}`
    };
  }
}

module.exports = {
  checkVixFilter,
  getVixValue,
  calculateGap
};

