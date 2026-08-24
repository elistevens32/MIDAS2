/**
 * Max Concurrent Positions Limit Check
 * Phase 7.3: Max Concurrent Positions Limit
 * 
 * ⚠️ TIER-2 FIX #7: Hard cap at 12-15 concurrent trades globally.
 * Prevents over-exposure even if all individual checks pass.
 * Must check BEFORE position sizing.
 * 
 * This is a simple but critical check: if we already have N open positions,
 * we don't allow any new positions, regardless of other risk checks.
 * 
 * Why this matters:
 * - Even if portfolio heat, drawdown, correlation all pass,
 *   having too many concurrent positions increases risk
 * - Prevents over-exposure during volatile periods
 * - Acts as a final safety net before position sizing
 */

const { logger } = require('../../utils/logger');
const configLoader = require('../config/configLoader');
const { getOpenPositions } = require('./portfolioHeat');

/**
 * Check max concurrent positions limit
 * 
 * @param {Object} [portfolioState] - Optional portfolio state (if not provided, will fetch)
 * @returns {Promise<Object>} Check result:
 *   {
 *     allowed: boolean,
 *     reason: string,
 *     currentPositions: number,
 *     maxPositions: number,
 *     action: 'ALLOW' | 'BLOCK'
 *   }
 */
async function checkMaxConcurrentPositions(portfolioState = null) {
  try {
    // Get configuration
    const maxPositions = configLoader.getMaxConcurrentPositions();
    
    if (!maxPositions || maxPositions < 1) {
      logger.warn('Max concurrent positions limit not configured or invalid', {
        maxPositions
      });
      // If not configured, allow (fail open)
      return {
        allowed: true,
        reason: 'Max concurrent positions limit not configured',
        currentPositions: 0,
        maxPositions: null,
        action: 'ALLOW'
      };
    }

    // Get current open positions count
    let currentPositions;
    if (portfolioState && portfolioState.positions) {
      currentPositions = portfolioState.positions.length;
    } else {
      // Fetch from database
      const positions = await getOpenPositions();
      currentPositions = positions.length;
    }

    // Check if we're at or over the limit
    if (currentPositions >= maxPositions) {
      logger.info('Signal blocked by max concurrent positions limit', {
        currentPositions,
        maxPositions,
        limit: maxPositions
      });
      
      return {
        allowed: false,
        reason: `Max concurrent positions limit: ${maxPositions} (current: ${currentPositions})`,
        currentPositions,
        maxPositions,
        action: 'BLOCK'
      };
    }

    // Under limit - allow
    return {
      allowed: true,
      reason: `Current positions: ${currentPositions}/${maxPositions}`,
      currentPositions,
      maxPositions,
      action: 'ALLOW'
    };
    
  } catch (error) {
    logger.error('Error checking max concurrent positions', {
      error: error.message,
      stack: error.stack
    });
    
    // On error, fail open (allow) to avoid blocking all trading
    // This is a safety measure - better to allow than block everything
    return {
      allowed: true,
      reason: `Error checking max concurrent positions: ${error.message}`,
      currentPositions: 0,
      maxPositions: null,
      action: 'ALLOW',
      error: error.message
    };
  }
}

module.exports = {
  checkMaxConcurrentPositions
};

