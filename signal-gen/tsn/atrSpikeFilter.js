/**
 * ATR Spike Filter (Thou Shalt Not)
 * 
 * Blocks/halves/pauses signals when ATR > threshold × average ATR.
 * Prevents blowups in volatility spikes.
 * 
 * Phase 5.5: ATR Explosion Filter
 * ⚠️ CRITICAL FIX: Add action: 'BLOCK' option (not just halve size)
 * 
 * Why: In a true vol explosion (like March 2020), halving size is not enough
 * Impact: Prevents blowups in volatility spikes
 */

const configLoader = require('../config/configLoader');
const { atr } = require('../indicators');
const { logger } = require('../../utils/logger');

/**
 * Calculate average ATR over lookback period
 * 
 * @param {Array<Object>} bars - Array of bar objects
 * @param {number} lookbackDays - Number of days to look back
 * @returns {number|null} Average ATR or null if insufficient data
 */
function calculateAtrAverage(bars, lookbackDays) {
  try {
    if (!bars || bars.length < 14) {
      return null;
    }

    // Estimate bars per day (assuming 5m bars = 78 bars/day for ES/NQ)
    // For more accuracy, could calculate based on actual bar timestamps
    const barsPerDay = 78; // Conservative estimate for 5m bars
    const lookbackBars = Math.min(bars.length, lookbackDays * barsPerDay);

    if (lookbackBars < 14) {
      return null;
    }

    // Get bars for lookback period
    const lookbackBarsArray = bars.slice(-lookbackBars);
    const high = lookbackBarsArray.map(b => b.high);
    const low = lookbackBarsArray.map(b => b.low);
    const close = lookbackBarsArray.map(b => b.close);

    // Calculate ATR(14) for lookback period
    // Phase 5.5: ATR indicator wrapper expects separate arguments, not object
    const atrValues = atr.calculate(high, low, close, 14);
    
    if (!atrValues || atrValues.length === 0) {
      return null;
    }

    // Calculate average ATR
    const sum = atrValues.reduce((acc, val) => acc + val, 0);
    const average = sum / atrValues.length;

    return average;

  } catch (error) {
    logger.error('Error calculating ATR average', {
      error: error.message
    });
    return null;
  }
}

/**
 * Get ATR ratio (current ATR / average ATR)
 * 
 * Phase 5.5: Returns current ATR / average ATR ratio.
 * 
 * @param {Array<Object>} bars - Array of bar objects
 * @param {number} [lookbackDays] - Lookback days for average (default: from config)
 * @returns {number|null} ATR ratio or null if insufficient data
 */
function getAtrRatio(bars, lookbackDays = null) {
  try {
    const config = configLoader.loadConfig();
    const lookback = lookbackDays !== null ? lookbackDays : (config.tsnFilters.atrSpike.lookbackDays || 20);

    if (!bars || bars.length < 14) {
      return null;
    }

    // Get current ATR
    // Phase 5.5: ATR indicator wrapper expects separate arguments, not object
    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);
    const close = bars.map(b => b.close);

    const atrValues = atr.calculate(high, low, close, 14);
    if (!atrValues || atrValues.length === 0) {
      return null;
    }

    const currentAtr = atrValues[atrValues.length - 1];

    // Get average ATR
    const averageAtr = calculateAtrAverage(bars, lookback);
    if (averageAtr === null || averageAtr === 0) {
      return null;
    }

    const ratio = currentAtr / averageAtr;
    return ratio;

  } catch (error) {
    logger.error('Error getting ATR ratio', {
      error: error.message
    });
    return null;
  }
}

/**
 * Check ATR spike filter
 * 
 * @param {Array<Object>} bars - Array of bar objects
 * @param {number} [multiplier] - ATR multiplier threshold (default: from config)
 * @param {number} [lookbackDays] - Lookback days for average (default: from config)
 * @returns {Object} { blocked: boolean, reason: string, action?: string, atrRatio?: number, sizeMultiplier?: number }
 */
function checkAtrSpikeFilter(bars, multiplier = null, lookbackDays = null) {
  try {
    const config = configLoader.loadConfig();
    const atrConfig = config.tsnFilters.atrSpike || {};
    
    // Phase 5.5: Get configuration values
    const mult = multiplier !== null ? multiplier : (atrConfig.maxAtrRatio || 2.0);
    const lookback = lookbackDays !== null ? lookbackDays : (atrConfig.lookbackDays || 20);
    const action = atrConfig.action || 'BLOCK'; // 'BLOCK' (recommended), 'HALVE_SIZE', 'PAUSE'

    // Phase 5.5: Get ATR ratio (current ATR / average ATR)
    const atrRatio = getAtrRatio(bars, lookback);
    
    if (atrRatio === null) {
      return {
        blocked: false,
        reason: 'Insufficient data for ATR spike calculation',
        atrRatio: null,
        threshold: mult
      };
    }

    // Phase 5.5: Check if ATR spike detected (current ATR > average ATR * multiplier)
    if (atrRatio > mult) {
      // Phase 5.5: CRITICAL FIX - BLOCK action (recommended for extreme volatility)
      if (action === 'BLOCK') {
        logger.warn('⚠️ ATR spike detected - blocking signal', {
          atrRatio: atrRatio.toFixed(2),
          threshold: mult,
          action: 'BLOCK'
        });
        return {
          blocked: true,
          reason: `ATR spike detected (${atrRatio.toFixed(2)}x average)`,
          action: 'BLOCK',
          atrRatio,
          threshold: mult
        };
      } else if (action === 'HALVE_SIZE') {
        // Phase 5.5: Halve position size (doesn't block signal, but reduces size)
        logger.warn('⚠️ ATR spike detected - halving position size', {
          atrRatio: atrRatio.toFixed(2),
          threshold: mult,
          action: 'HALVE_SIZE',
          sizeMultiplier: 0.5
        });
        return {
          blocked: false,
          reason: `ATR spike - halving size (${atrRatio.toFixed(2)}x average)`,
          action: 'HALVE_SIZE',
          sizeMultiplier: 0.5,
          atrRatio,
          threshold: mult
        };
      } else if (action === 'PAUSE') {
        // Phase 5.5: Pause deployment temporarily
        logger.warn('⚠️ ATR spike detected - pausing deployment', {
          atrRatio: atrRatio.toFixed(2),
          threshold: mult,
          action: 'PAUSE'
        });
        return {
          blocked: true,
          reason: `ATR spike - pausing deployment (${atrRatio.toFixed(2)}x average)`,
          action: 'PAUSE',
          atrRatio,
          threshold: mult
        };
      }
    }

    return {
      blocked: false,
      reason: `ATR ratio ${atrRatio.toFixed(2)} <= ${mult}`,
      atrRatio,
      threshold: mult
    };

  } catch (error) {
    logger.error('Error checking ATR spike filter', {
      error: error.message,
      stack: error.stack
    });
    // Fail open - don't block on calculation errors
    return {
      blocked: false,
      reason: `ATR spike filter error: ${error.message}`
    };
  }
}

module.exports = {
  checkAtrSpikeFilter,
  calculateAtrAverage,
  getAtrRatio
};

