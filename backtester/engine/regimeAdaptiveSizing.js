/**
 * Regime-Adaptive Position Sizing Module
 * 
 * Phase 4 - Feature 5.2: Regime-Adaptive Position Sizing
 * 
 * **Purpose:** Adjust position sizes based on market regime
 * **Why:** Different regimes require different position sizing:
 *         - STRONG_TREND: 2x size (trends are profitable, size up)
 *         - RANGING: 0.5x size (choppy markets, reduce size)
 *         - Other regimes: 1x size (default)
 * 
 * **Key Features:**
 * - Integrates with Forecast Engine for regime detection
 * - Applies regime-specific multipliers to position sizes
 * - Supports custom multipliers per regime
 * - Works with existing Kelly-based position sizing
 * 
 * **Regime Multipliers:**
 * - STRONG_TREND / STRONG_BULL / STRONG_BEAR: 2.0x
 * - BULL_TREND / BEAR_TREND: 1.5x
 * - RANGING / CHOPPY: 0.5x
 * - HIGH_VOL: 0.75x (reduce size in high volatility)
 * - CRASH_MODE: 0.25x (minimal size in crash)
 * - Default: 1.0x
 * 
 * @module backtester/engine/regimeAdaptiveSizing
 */

const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');

/**
 * Get regime multiplier for position sizing
 * 
 * Returns the multiplier to apply to base position size based on market regime.
 * 
 * @param {string} regime - Market regime from Forecast Engine
 * @param {Object} options - Options:
 *   - { customMultipliers: Object } - Override default multipliers
 * @returns {number} Position size multiplier (0.25 to 2.0)
 */
function getRegimeMultiplier(regime, options = {}) {
  const { customMultipliers = {} } = options;
  
  // Default regime multipliers
  const defaultMultipliers = {
    // Strong trends - size up (2x)
    'STRONG_TREND': 2.0,
    'STRONG_BULL': 2.0,
    'STRONG_BEAR': 2.0,
    
    // Regular trends - moderate size up (1.5x)
    'BULL_TREND': 1.5,
    'BEAR_TREND': 1.5,
    'TREND': 1.5,
    
    // Weak trends - normal size (1x)
    'WEAK_BULL': 1.0,
    'WEAK_BEAR': 1.0,
    
    // Ranging/choppy - reduce size (0.5x)
    'RANGING': 0.5,
    'CHOPPY': 0.5,
    
    // High volatility - reduce size (0.75x)
    'HIGH_VOL': 0.75,
    
    // Crash mode - minimal size (0.25x)
    'CRASH_MODE': 0.25,
    
    // Low volatility - normal size (1x)
    'LOW_VOL': 1.0,
    
    // Insufficient data - conservative (0.75x)
    'INSUFFICIENT_DATA': 0.75,
    
    // Default - normal size (1x)
    'DEFAULT': 1.0
  };
  
  // Merge custom multipliers with defaults
  const multipliers = { ...defaultMultipliers, ...customMultipliers };
  
  // Get multiplier for regime
  const multiplier = multipliers[regime] || multipliers['DEFAULT'];
  
  // Clamp to reasonable bounds (0.25 to 2.0)
  const clampedMultiplier = Math.max(0.25, Math.min(2.0, multiplier));
  
  logger.debug('Regime multiplier calculated', {
    regime,
    multiplier: clampedMultiplier
  });
  
  return clampedMultiplier;
}

/**
 * Get current regime from Forecast Engine
 * 
 * Retrieves the current market regime for a symbol/timeframe from Forecast Engine.
 * 
 * @param {string} symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '5min', '1hour', 'daily')
 * @returns {Promise<string>} Current regime or 'RANGING' if not available
 */
async function getCurrentRegime(symbol, timeframe) {
  try {
    // Phase 2.2 - Check 3: Use shared forecast regime loader (identical Redis key pattern)
    const { getForecastRegimeWithFallback } = require('../../shared/forecast/forecastRegimeLoader');
    const regime = await getForecastRegimeWithFallback(symbol, timeframe);
    
    // Fallback to UNCLEAR if not available (matches Forecast Engine cold-start behavior)
    if (regime === 'UNCLEAR') {
      // Fallback: Try to get from database
      const pool = require('../../config/dbConfig');
      const result = await pool.query(
        `SELECT regime 
         FROM forecast_history 
         WHERE symbol = $1 AND timeframe = $2 
         ORDER BY created_at DESC 
         LIMIT 1`,
        [symbol, timeframe]
      );
      
      if (result.rows.length > 0 && result.rows[0].regime) {
        return result.rows[0].regime;
      }
      
      // Default to RANGING if no regime data available (conservative)
      logger.warn('No regime data available, defaulting to RANGING', {
        symbol,
        timeframe
      });
      return 'RANGING';
    }
    
    return regime;
    
  } catch (error) {
    logger.error('Error getting current regime', {
      symbol,
      timeframe,
      error: error.message
    });
    // Default to RANGING on error (conservative)
    return 'RANGING';
  }
}

/**
 * Apply regime-adaptive sizing to position size
 * 
 * Takes a base position size (from Kelly calculation) and applies regime multiplier.
 * 
 * @param {number} baseQuantity - Base position quantity (from Kelly sizing)
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Object} options - Options:
 *   - { regime: string } - Override regime (if not provided, fetches from Forecast Engine)
 *   - { customMultipliers: Object } - Custom multipliers
 * @returns {Promise<Object>} Adjusted position size: { quantity, multiplier, regime, baseQuantity }
 */
async function applyRegimeAdaptiveSizing(baseQuantity, symbol, timeframe, options = {}) {
  try {
    // Get regime (from options or Forecast Engine)
    let regime = options.regime;
    
    if (!regime) {
      regime = await getCurrentRegime(symbol, timeframe);
    }
    
    // Get regime multiplier
    const multiplier = getRegimeMultiplier(regime, {
      customMultipliers: options.customMultipliers
    });
    
    // Apply multiplier to base quantity
    const adjustedQuantity = Math.floor(baseQuantity * multiplier);
    
    // Ensure minimum 1 contract if base quantity > 0
    const finalQuantity = baseQuantity > 0 && adjustedQuantity < 1 ? 1 : adjustedQuantity;
    
    logger.debug('Regime-adaptive sizing applied', {
      symbol,
      timeframe,
      regime,
      baseQuantity,
      multiplier,
      adjustedQuantity: finalQuantity
    });
    
    return {
      quantity: finalQuantity,
      multiplier,
      regime,
      baseQuantity,
      wasAdjusted: multiplier !== 1.0
    };
    
  } catch (error) {
    logger.error('Error applying regime-adaptive sizing', {
      symbol,
      timeframe,
      baseQuantity,
      error: error.message
    });
    
    // On error, return base quantity (no adjustment)
    return {
      quantity: baseQuantity,
      multiplier: 1.0,
      regime: 'RANGING',
      baseQuantity,
      wasAdjusted: false
    };
  }
}

/**
 * Get regime sizing configuration
 * 
 * Returns the configuration for regime-adaptive sizing, including all multipliers.
 * 
 * @returns {Object} Configuration: { multipliers, enabled }
 */
function getRegimeSizingConfig() {
  return {
    enabled: true,
    multipliers: {
      'STRONG_TREND': 2.0,
      'STRONG_BULL': 2.0,
      'STRONG_BEAR': 2.0,
      'BULL_TREND': 1.5,
      'BEAR_TREND': 1.5,
      'TREND': 1.5,
      'WEAK_BULL': 1.0,
      'WEAK_BEAR': 1.0,
      'RANGING': 0.5,
      'CHOPPY': 0.5,
      'HIGH_VOL': 0.75,
      'CRASH_MODE': 0.25,
      'LOW_VOL': 1.0,
      'INSUFFICIENT_DATA': 0.75,
      'DEFAULT': 1.0
    },
    description: 'Regime-adaptive position sizing: 2x in STRONG_TREND, 0.5x in RANGING'
  };
}

/**
 * Validate regime multiplier
 * 
 * Ensures multiplier is within reasonable bounds.
 * 
 * @param {number} multiplier - Multiplier to validate
 * @returns {boolean} True if valid
 */
function validateRegimeMultiplier(multiplier) {
  return typeof multiplier === 'number' && 
         multiplier >= 0.25 && 
         multiplier <= 2.0 &&
         !isNaN(multiplier);
}

module.exports = {
  getRegimeMultiplier,
  getCurrentRegime,
  applyRegimeAdaptiveSizing,
  getRegimeSizingConfig,
  validateRegimeMultiplier
};

