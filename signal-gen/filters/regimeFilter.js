/**
 * Strategy-Specific Regime Filter
 * 
 * Phase 6.1: Strategy-Specific Regime Filter
 * 
 * This module provides regime detection functions for strategy-specific filtering.
 * This is DIFFERENT from TSN ADX filter (TSN is global, this is per-strategy).
 * 
 * Strategies can use these functions in their `isRegimeValid()` method to filter
 * signals based on market regime (trending vs choppy).
 * 
 * Example usage:
 * ```javascript
 * isRegimeValid(bars) {
 *   return isTrendingMarket(bars, 25); // Require ADX > 25 for this strategy
 * }
 * ```
 */

const { adx } = require('../indicators');
const { logger } = require('../../utils/logger');

/**
 * Check if market is trending (ADX above threshold)
 * 
 * @param {Array<Object>} bars - Array of bar objects
 * @param {number} [minAdx=25] - Minimum ADX value for trending market
 * @param {number} [period=14] - ADX calculation period
 * @returns {boolean} True if market is trending (ADX > minAdx)
 */
function isTrendingMarket(bars, minAdx = 25, period = 14) {
  try {
    if (!bars || bars.length < 2 * period) {
      return false; // Insufficient data
    }

    // Extract high, low, close arrays
    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);
    const close = bars.map(b => b.close);

    // Calculate ADX using the indicator wrapper
    const adxValues = adx.calculate(high, low, close, period);
    
    if (!adxValues || adxValues.length === 0) {
      return false;
    }

    // Get latest ADX value
    const validValues = adxValues.filter(v => v !== null && v !== undefined);
    if (validValues.length === 0) {
      return false;
    }
    
    const latest = validValues[validValues.length - 1];
    
    // Extract adx property if it's an object, otherwise use the value directly
    let adxValue = null;
    if (typeof latest === 'object' && latest !== null && 'adx' in latest) {
      adxValue = typeof latest.adx === 'number' ? latest.adx : null;
    } else if (typeof latest === 'number') {
      adxValue = latest;
    }
    
    if (adxValue === null) {
      return false;
    }

    return adxValue > minAdx;

  } catch (error) {
    logger.error('Error checking trending market', {
      error: error.message,
      stack: error.stack
    });
    return false; // Fail closed - don't trade if we can't determine regime
  }
}

/**
 * Get market regime classification
 * 
 * @param {Array<Object>} bars - Array of bar objects
 * @param {number} [trendingThreshold=25] - ADX threshold for trending market
 * @param {number} [choppyThreshold=20] - ADX threshold for choppy market
 * @param {number} [period=14] - ADX calculation period
 * @returns {string} 'TRENDING', 'CHOP', or 'UNCERTAIN'
 */
function getMarketRegime(bars, trendingThreshold = 25, choppyThreshold = 20, period = 14) {
  try {
    if (!bars || bars.length < 2 * period) {
      return 'UNCERTAIN'; // Insufficient data
    }

    // Extract high, low, close arrays
    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);
    const close = bars.map(b => b.close);

    // Calculate ADX using the indicator wrapper
    const adxValues = adx.calculate(high, low, close, period);
    
    if (!adxValues || adxValues.length === 0) {
      return 'UNCERTAIN';
    }

    // Get latest ADX value
    const validValues = adxValues.filter(v => v !== null && v !== undefined);
    if (validValues.length === 0) {
      return 'UNCERTAIN';
    }
    
    const latest = validValues[validValues.length - 1];
    
    // Extract adx property if it's an object, otherwise use the value directly
    let adxValue = null;
    if (typeof latest === 'object' && latest !== null && 'adx' in latest) {
      adxValue = typeof latest.adx === 'number' ? latest.adx : null;
    } else if (typeof latest === 'number') {
      adxValue = latest;
    }
    
    if (adxValue === null) {
      return 'UNCERTAIN';
    }

    // Classify regime based on ADX value
    if (adxValue >= trendingThreshold) {
      return 'TRENDING';
    } else if (adxValue <= choppyThreshold) {
      return 'CHOP';
    } else {
      // ADX between choppyThreshold and trendingThreshold
      return 'UNCERTAIN';
    }

  } catch (error) {
    logger.error('Error getting market regime', {
      error: error.message,
      stack: error.stack
    });
    return 'UNCERTAIN'; // Fail closed - return uncertain if we can't determine
  }
}

/**
 * Get current ADX value
 * 
 * Helper function to get the raw ADX value for custom logic
 * 
 * @param {Array<Object>} bars - Array of bar objects
 * @param {number} [period=14] - ADX calculation period
 * @returns {number|null} Current ADX value or null if insufficient data
 */
function getAdxValue(bars, period = 14) {
  try {
    if (!bars || bars.length < 2 * period) {
      return null;
    }

    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);
    const close = bars.map(b => b.close);

    const adxValues = adx.calculate(high, low, close, period);
    
    if (!adxValues || adxValues.length === 0) {
      return null;
    }

    const validValues = adxValues.filter(v => v !== null && v !== undefined);
    if (validValues.length === 0) {
      return null;
    }
    
    const latest = validValues[validValues.length - 1];
    
    // Extract adx property if it's an object, otherwise use the value directly
    if (typeof latest === 'object' && latest !== null && 'adx' in latest) {
      return typeof latest.adx === 'number' ? latest.adx : null;
    } else if (typeof latest === 'number') {
      return latest;
    }
    
    return null;

  } catch (error) {
    logger.error('Error getting ADX value', {
      error: error.message,
      stack: error.stack
    });
    return null;
  }
}

module.exports = {
  isTrendingMarket,
  getMarketRegime,
  getAdxValue
};

