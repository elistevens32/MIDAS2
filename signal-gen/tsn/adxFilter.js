/**
 * ADX Filter (Thou Shalt Not)
 * 
 * Blocks signals when ADX < threshold (choppy market condition).
 * Prevents trading in non-trending markets where strategies perform poorly.
 * 
 * Phase 5.1: ADX Choppy Market Filter
 * Impact: "+0.8-1.5 Sharpe" improvement by avoiding chop
 */

const configLoader = require('../config/configLoader');
const { adx } = require('../indicators');
const { logger } = require('../../utils/logger');

/**
 * Get current ADX value from bars
 * 
 * @param {Array<Object>} bars - Array of bar objects
 * @param {number} [period] - ADX period (default: 14)
 * @returns {number|null} Current ADX value or null if insufficient data
 */
function getAdxValue(bars, period = 14) {
  try {
    if (!bars || bars.length < 2 * period) {
      return null;
    }

    // Extract high, low, close arrays
    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);
    const close = bars.map(b => b.close);

    // Calculate ADX using the indicator wrapper
    // The adx.calculate function signature: calculate(high, low, close, period)
    // Note: adx.calculate is an alias for calculateADX which takes separate arguments
    const adxValues = adx.calculate(high, low, close, period);
    
    if (!adxValues || adxValues.length === 0) {
      return null;
    }

    // Get latest ADX value (filter out nulls)
    // Phase 5.1: ADX indicator returns objects with { adx, pdi, mdi } properties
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

/**
 * Check ADX filter
 * 
 * @param {Array<Object>} bars - Array of bar objects
 * @param {number} [threshold] - ADX threshold (default: from config.defaultThreshold)
 * @returns {Object} { blocked: boolean, reason: string, adxValue?: number, threshold?: number }
 */
function checkAdxFilter(bars, threshold = null) {
  try {
    const config = configLoader.loadConfig();
    // Phase 5.1: Use defaultThreshold (23) instead of minAdxGlobal (20)
    // This is the recommended threshold for blocking choppy markets
    const defaultThreshold = threshold || config.tsnFilters.adx.defaultThreshold || config.tsnFilters.adx.minAdxGlobal || 23;

    // Get current ADX value using helper function
    const currentAdx = getAdxValue(bars, 14);
    
    if (currentAdx === null) {
      return {
        blocked: false,
        reason: 'Insufficient bars for ADX calculation',
        adxValue: null,
        threshold: defaultThreshold
      };
    }

    // Block if ADX < threshold (choppy market)
    // Phase 5.1: Blocks signal when ADX < threshold (choppy/ranging market)
    // Ensure currentAdx is a valid number before using toFixed
    if (typeof currentAdx !== 'number' || isNaN(currentAdx)) {
      return {
        blocked: false,
        reason: 'Invalid ADX value',
        adxValue: null,
        threshold: defaultThreshold
      };
    }
    
    if (currentAdx < defaultThreshold) {
      return {
        blocked: true,
        reason: `ADX ${currentAdx.toFixed(2)} < ${defaultThreshold} (choppy market)`,
        adxValue: currentAdx,
        threshold: defaultThreshold
      };
    }

    return {
      blocked: false,
      reason: `ADX ${currentAdx.toFixed(2)} >= ${defaultThreshold} (trending market)`,
      adxValue: currentAdx,
      threshold: defaultThreshold
    };

  } catch (error) {
    logger.error('Error checking ADX filter', {
      error: error.message,
      stack: error.stack
    });
    // Fail open - don't block on calculation errors
    return {
      blocked: false,
      reason: `ADX filter error: ${error.message}`
    };
  }
}

module.exports = {
  checkAdxFilter,
  getAdxValue
};

