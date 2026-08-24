/**
 * Forecast Engine Replay Utilities
 * 
 * Phase 2.2 - Check 3: Forecast Engine Consumption
 * 
 * Provides utilities for backtester to replay exact Redis state at specific timestamps.
 * Ensures backtester can replay the exact same forecast state that existed at that time.
 */

const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');
const { getForecastRegime } = require('./forecastRegimeLoader');

/**
 * Get forecast regime at a specific timestamp (for backtesting)
 * 
 * During backtesting, we need to replay the exact forecast state that existed
 * at each timestamp. This function:
 * 1. First tries Redis (current state)
 * 2. Falls back to database (forecast_history table) for historical timestamps
 * 3. Returns UNCLEAR if no data available (matches cold-start behavior)
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Date|number} timestamp - Timestamp to replay (Date object or Unix timestamp)
 * @returns {Promise<Object|null>} Forecast object or null
 */
async function getForecastAtTimestamp(symbol, timeframe, timestamp) {
  try {
    // Normalize timestamp
    const ts = timestamp instanceof Date ? timestamp : new Date(timestamp);
    
    // Phase 2.2 - Check 3: Try Redis first (for current/live state)
    // This matches live system behavior
    const currentForecast = await getForecastRegime(symbol, timeframe);
    
    // If Redis has data and it's recent (within last hour), use it
    // Otherwise, query database for historical state
    if (currentForecast && currentForecast.updatedAt) {
      const forecastTime = new Date(currentForecast.updatedAt);
      const timeDiff = Math.abs(ts.getTime() - forecastTime.getTime());
      
      // If timestamp is within 1 hour of forecast time, use Redis data
      if (timeDiff < 3600000) { // 1 hour in milliseconds
        return currentForecast;
      }
    }
    
    // Fallback: Query database for historical forecast at specific timestamp
    // This allows backtester to replay exact state at any point in time
    const result = await pool.query(
      `SELECT regime, confidence, adx, plus_di, minus_di, atr_ratio, vix, 
              hurst_exponent, adf_p_value, adf_test_statistic, created_at
       FROM forecast_history
       WHERE symbol = $1 AND timeframe = $2 AND created_at <= $3
       ORDER BY created_at DESC
       LIMIT 1`,
      [symbol, timeframe, ts]
    );
    
    if (result.rows.length > 0) {
      const row = result.rows[0];
      return {
        regime: row.regime,
        confidence: parseFloat(row.confidence) || 0,
        adx: parseFloat(row.adx) || 0,
        plusDI: parseFloat(row.plus_di) || 0,
        minusDI: parseFloat(row.minus_di) || 0,
        atrRatio: parseFloat(row.atr_ratio) || 0,
        vix: row.vix ? parseFloat(row.vix) : null,
        hurstExponent: row.hurst_exponent ? parseFloat(row.hurst_exponent) : null,
        adfTest: row.adf_p_value ? {
          pValue: parseFloat(row.adf_p_value),
          testStatistic: row.adf_test_statistic ? parseFloat(row.adf_test_statistic) : null
        } : null,
        updatedAt: row.created_at,
        symbol: symbol
      };
    }
    
    // No data available - return null (will be handled as UNCLEAR by caller)
    return null;
    
  } catch (error) {
    console.error(`Error getting forecast at timestamp for ${symbol}/${timeframe}:`, error.message);
    return null;
  }
}

/**
 * Get forecast regime with UNCLEAR fallback (for cold-start scenarios)
 * 
 * During cold start or when forecast is unavailable, returns UNCLEAR regime.
 * This matches the behavior described in Phase 2.2 Check 3.
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Date|number} [timestamp] - Optional timestamp (for backtesting)
 * @returns {Promise<string>} Regime name (or 'UNCLEAR' if not available)
 */
async function getForecastRegimeWithUnclearFallback(symbol, timeframe, timestamp = null) {
  let forecast;
  
  if (timestamp) {
    // Backtesting: Get forecast at specific timestamp
    forecast = await getForecastAtTimestamp(symbol, timeframe, timestamp);
  } else {
    // Live: Get current forecast
    forecast = await getForecastRegime(symbol, timeframe);
  }
  
  if (!forecast || !forecast.regime) {
    return 'UNCLEAR'; // Cold-start fallback
  }
  
  return forecast.regime;
}

/**
 * Check if forecast key would have existed at a specific timestamp
 * 
 * For backtesting, this helps determine if a forecast was available at a given time.
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Date|number} timestamp - Timestamp to check
 * @returns {Promise<boolean>} True if forecast would have existed at that time
 */
async function wasForecastAvailableAtTimestamp(symbol, timeframe, timestamp) {
  const forecast = await getForecastAtTimestamp(symbol, timeframe, timestamp);
  return forecast !== null;
}

module.exports = {
  getForecastAtTimestamp,
  getForecastRegimeWithUnclearFallback,
  wasForecastAvailableAtTimestamp
};

