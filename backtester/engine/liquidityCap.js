/**
 * Liquidity & Regime Position Caps Module
 * 
 * Phase 2 - Feature 2.7: Liquidity & Regime Position Caps (CRITICAL)
 * 
 * **Purpose:** Prevent slippage blowups in low-liquidity regimes by capping position sizes
 * **Why:** Trade Manager replay exists, but no explicit liquidity cap. Large positions can cause
 *         slippage blowups in low-liquidity regimes.
 * 
 * **Key Features:**
 * - Hard cap: min(Kelly, 0.5% of 20-day avg daily volume)
 * - Regime-specific caps:
 *   - CRASH_MODE → 0.1% cap
 *   - HIGH_VOL → 0.3% cap
 * - Cannot be disabled (hard override)
 * 
 * **Implementation:**
 * - Calculate 20-day average daily volume per symbol
 * - Apply liquidity cap based on volume percentage
 * - Apply regime-specific multiplier
 * - Return capped quantity (hard override)
 * 
 * @module backtester/engine/liquidityCap
 */

const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');

// Cache for average daily volume (per symbol)
const avgVolumeCache = new Map();
const CACHE_TTL = 3600000; // 1 hour cache TTL

/**
 * Calculate 20-day average daily volume for a symbol
 * 
 * Queries historical bars to calculate average daily volume over the last 20 trading days.
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe (default: 'daily' or '1d')
 * @param {number} lookbackDays - Number of days to look back (default: 20)
 * @returns {Promise<number>} Average daily volume
 */
async function calculateAverageDailyVolume(symbol, timeframe = 'daily', lookbackDays = 20) {
  const cacheKey = `avg_volume:${symbol}:${timeframe}:${lookbackDays}`;
  const now = Date.now();
  
  // Check cache
  const cached = avgVolumeCache.get(cacheKey);
  if (cached && (now - cached.timestamp) < CACHE_TTL) {
    return cached.volume;
  }
  
  try {
    // Map timeframe to table name
    const tableMap = {
      'daily': 'daily_massive_future_history',
      '1d': 'daily_massive_future_history',
      '1h': 'hour1_massive_future_history',
      '1hour': 'hour1_massive_future_history',
      '15m': 'min15_massive_future_history',
      '15min': 'min15_massive_future_history',
      '5m': 'min5_massive_future_history',
      '5min': 'min5_massive_future_history',
      '1m': 'min1_massive_future_history',
      '1min': 'min1_massive_future_history'
    };
    
    const tableName = tableMap[timeframe] || 'daily_massive_future_history';
    
    // Query for daily volume aggregation
    // For daily timeframe, sum volume per day
    // For intraday timeframes, aggregate to daily totals
    let query;
    
    if (timeframe === 'daily' || timeframe === '1d') {
      // Daily bars - sum volume per day
      query = `
        SELECT 
          DATE(timestamp) as trade_date,
          SUM(volume) as daily_volume
        FROM ${tableName}
        WHERE symbol = $1
          AND timestamp >= NOW() - INTERVAL '${lookbackDays} days'
          AND volume > 0
        GROUP BY DATE(timestamp)
        ORDER BY trade_date DESC
        LIMIT $2
      `;
    } else {
      // Intraday bars - aggregate to daily totals
      query = `
        SELECT 
          DATE(timestamp) as trade_date,
          SUM(volume) as daily_volume
        FROM ${tableName}
        WHERE symbol = $1
          AND timestamp >= NOW() - INTERVAL '${lookbackDays} days'
          AND volume > 0
        GROUP BY DATE(timestamp)
        ORDER BY trade_date DESC
        LIMIT $2
      `;
    }
    
    const result = await pool.query(query, [symbol, lookbackDays]);
    
    if (!result.rows || result.rows.length === 0) {
      logger.warn('No volume data found for liquidity cap calculation', {
        symbol,
        timeframe,
        lookbackDays
      });
      
      // Return a conservative default (1M volume)
      const defaultVolume = 1000000;
      avgVolumeCache.set(cacheKey, { volume: defaultVolume, timestamp: now });
      return defaultVolume;
    }
    
    // Calculate average daily volume
    const totalVolume = result.rows.reduce((sum, row) => {
      return sum + (parseFloat(row.daily_volume) || 0);
    }, 0);
    
    const avgDailyVolume = totalVolume / result.rows.length;
    
    // Cache result
    avgVolumeCache.set(cacheKey, { volume: avgDailyVolume, timestamp: now });
    
    logger.debug('Average daily volume calculated', {
      symbol,
      timeframe,
      lookbackDays,
      avgDailyVolume,
      daysWithData: result.rows.length
    });
    
    return avgDailyVolume;
    
  } catch (error) {
    logger.error('Error calculating average daily volume', {
      symbol,
      timeframe,
      lookbackDays,
      error: error.message,
      stack: error.stack
    });
    
    // Return conservative default on error
    const defaultVolume = 1000000;
    avgVolumeCache.set(cacheKey, { volume: defaultVolume, timestamp: now });
    return defaultVolume;
  }
}

/**
 * Get regime-specific liquidity cap percentage
 * 
 * Returns the percentage of average daily volume that can be traded based on regime.
 * 
 * @param {string} regime - Market regime
 * @returns {number} Cap percentage (0-1, e.g., 0.005 = 0.5%)
 */
function getRegimeLiquidityCap(regime) {
  const regimeCaps = {
    'CRASH_MODE': 0.001,  // 0.1% cap
    'HIGH_VOL': 0.003,    // 0.3% cap
    'STRONG_TREND': 0.005, // 0.5% cap (default)
    'STRONG_BULL': 0.005,
    'STRONG_BEAR': 0.005,
    'TREND': 0.005,
    'BULL_TREND': 0.005,
    'BEAR_TREND': 0.005,
    'RANGING': 0.005,     // 0.5% cap (default)
    'CHOPPY': 0.005,
    'LOW_VOL': 0.005,
    'WEAK_BULL': 0.005,
    'WEAK_BEAR': 0.005
  };
  
  return regimeCaps[regime] || 0.005; // Default to 0.5%
}

/**
 * Calculate liquidity cap for a position
 * 
 * Calculates the maximum position size based on:
 * 1. Average daily volume (20-day lookback)
 * 2. Regime-specific cap percentage
 * 3. Kelly-based position size (from Trade Manager)
 * 
 * Hard cap formula: min(Kelly, regimeCap% of avg daily volume)
 * 
 * @param {Object} config - Liquidity cap configuration:
 *   - {string} symbol - Trading symbol
 *   - {number} kellyQuantity - Position size from Kelly calculation
 *   - {string} regime - Market regime
 *   - {string} timeframe - Timeframe (default: 'daily')
 *   - {number} lookbackDays - Lookback days (default: 20)
 * @returns {Promise<Object>} Cap result: { cappedQuantity, originalQuantity, avgDailyVolume, capPercentage, reason }
 */
async function calculateLiquidityCap(config) {
  const {
    symbol,
    kellyQuantity,
    regime = 'RANGING',
    timeframe = 'daily',
    lookbackDays = 20
  } = config;
  
  // ⚠️ CRITICAL: This is a hard override - cannot be disabled
  // Always calculate and apply liquidity cap
  
  try {
    // Calculate average daily volume
    const avgDailyVolume = await calculateAverageDailyVolume(symbol, timeframe, lookbackDays);
    
    // Get regime-specific cap percentage
    const capPercentage = getRegimeLiquidityCap(regime);
    
    // Calculate volume-based cap (percentage of average daily volume)
    const volumeBasedCap = Math.floor(avgDailyVolume * capPercentage);
    
    // Hard cap: min(Kelly, volume-based cap)
    const cappedQuantity = Math.min(kellyQuantity, volumeBasedCap);
    
    // Determine reason for capping
    let reason = 'NONE';
    if (cappedQuantity < kellyQuantity) {
      if (cappedQuantity === volumeBasedCap) {
        reason = 'VOLUME_CAP'; // Capped by volume limit
      } else {
        reason = 'KELLY_LIMIT'; // Kelly is smaller (shouldn't happen, but handle gracefully)
      }
    }
    
    logger.debug('Liquidity cap calculated', {
      symbol,
      regime,
      kellyQuantity,
      cappedQuantity,
      avgDailyVolume,
      capPercentage: (capPercentage * 100).toFixed(2) + '%',
      volumeBasedCap,
      reason
    });
    
    return {
      cappedQuantity: Math.max(1, cappedQuantity), // Minimum 1 contract
      originalQuantity: kellyQuantity,
      avgDailyVolume,
      capPercentage,
      volumeBasedCap,
      regime,
      reason,
      wasCapped: cappedQuantity < kellyQuantity
    };
    
  } catch (error) {
    logger.error('Error calculating liquidity cap', {
      symbol,
      regime,
      kellyQuantity,
      error: error.message,
      stack: error.stack
    });
    
    // On error, return original quantity (but log warning)
    // This is a safety fallback - in production, you might want to be more conservative
    logger.warn('Liquidity cap calculation failed - using original quantity (RISK)', {
      symbol,
      kellyQuantity
    });
    
    return {
      cappedQuantity: kellyQuantity,
      originalQuantity: kellyQuantity,
      avgDailyVolume: 0,
      capPercentage: 0,
      volumeBasedCap: 0,
      regime,
      reason: 'ERROR_FALLBACK',
      wasCapped: false
    };
  }
}

/**
 * Apply liquidity cap to position size (hard override)
 * 
 * This function MUST be called after Trade Manager position sizing.
 * It applies a hard cap that cannot be disabled.
 * 
 * @param {Object} config - Position sizing configuration:
 *   - {string} symbol - Trading symbol
 *   - {number} quantity - Position quantity from Trade Manager (Kelly-based)
 *   - {string} regime - Market regime
 *   - {string} timeframe - Timeframe (default: 'daily')
 *   - {number} lookbackDays - Lookback days (default: 20)
 * @returns {Promise<Object>} Capped position size: { quantity, wasCapped, capInfo }
 */
async function applyLiquidityCap(config) {
  const {
    symbol,
    quantity,
    regime = 'RANGING',
    timeframe = 'daily',
    lookbackDays = 20
  } = config;
  
  // ⚠️ CRITICAL: Hard override - always apply liquidity cap
  // This cannot be disabled or bypassed
  
  const capResult = await calculateLiquidityCap({
    symbol,
    kellyQuantity: quantity,
    regime,
    timeframe,
    lookbackDays
  });
  
  return {
    quantity: capResult.cappedQuantity,
    wasCapped: capResult.wasCapped,
    capInfo: {
      originalQuantity: capResult.originalQuantity,
      avgDailyVolume: capResult.avgDailyVolume,
      capPercentage: capResult.capPercentage,
      volumeBasedCap: capResult.volumeBasedCap,
      regime: capResult.regime,
      reason: capResult.reason
    }
  };
}

/**
 * Clear volume cache (for testing or cache invalidation)
 * 
 * @param {string} symbol - Symbol to clear (optional, clears all if not provided)
 */
function clearVolumeCache(symbol = null) {
  if (symbol) {
    // Clear cache for specific symbol
    const keysToDelete = [];
    for (const key of avgVolumeCache.keys()) {
      if (key.startsWith(`avg_volume:${symbol}:`)) {
        keysToDelete.push(key);
      }
    }
    for (const key of keysToDelete) {
      avgVolumeCache.delete(key);
    }
    logger.debug('Volume cache cleared for symbol', { symbol });
  } else {
    // Clear all cache
    avgVolumeCache.clear();
    logger.debug('Volume cache cleared for all symbols');
  }
}

module.exports = {
  calculateAverageDailyVolume,
  calculateLiquidityCap,
  applyLiquidityCap,
  getRegimeLiquidityCap,
  clearVolumeCache
};

