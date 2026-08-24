/**
 * Shared Forecast Regime Loader
 * 
 * Phase 2.2 - Check 3: Forecast Engine Consumption
 * 
 * CRITICAL: All modules (Signal Gen live, Backtester, Alpha Miner) must use
 * this exact same Redis key pattern and TTL behavior to consume Forecast Engine regimes.
 * 
 * Redis Key Pattern (MUST BE IDENTICAL):
 *   forecast:{symbol}:{timeframe}:current
 * 
 * TTL Behavior:
 *   - Uses forecastTTL from Forecast Engine config
 *   - Stale keys expire same way across all modules
 *   - Cold-start UNCLEAR keys handled identically
 */

const redis = require('../../config/redisConfig');
const { getCacheConfig } = require('../../forecast/config/configLoader');

/**
 * Get forecast regime from Redis
 * 
 * This is the SINGLE SOURCE OF TRUTH for forecast regime access.
 * All modules must use this function to ensure identical Redis key pattern and behavior.
 * 
 * @param {string} symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '5min', '15min', '1hour', 'daily')
 * @returns {Promise<Object|null>} Forecast object or null if not available:
 *   {
 *     regime: string,
 *     confidence: number,
 *     adx: number,
 *     symbol: string,
 *     updatedAt: timestamp,
 *     ...other forecast fields
 *   }
 */
async function getForecastRegime(symbol, timeframe) {
  try {
    // Phase 2.2 - Check 3: Use exact Redis key pattern
    // Pattern: forecast:{symbol}:{timeframe}:current
    const redisKey = `forecast:${symbol}:${timeframe}:current`;
    
    const data = await redis.get(redisKey);
    
    if (!data) {
      return null; // Key doesn't exist or expired
    }
    
    return JSON.parse(data);
  } catch (error) {
    console.error(`Error getting forecast regime for ${symbol}/${timeframe}:`, error.message);
    return null;
  }
}

/**
 * Get forecast regime with fallback to UNCLEAR
 * 
 * During cold start or when forecast is unavailable, returns UNCLEAR regime.
 * This matches the behavior described in Phase 2.2 Check 3.
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<string>} Regime name (or 'UNCLEAR' if not available)
 */
async function getForecastRegimeWithFallback(symbol, timeframe) {
  const forecast = await getForecastRegime(symbol, timeframe);
  
  if (!forecast || !forecast.regime) {
    return 'UNCLEAR'; // Cold-start fallback
  }
  
  return forecast.regime;
}

/**
 * Check if forecast key exists and is not expired
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<boolean>} True if key exists and is valid
 */
async function isForecastAvailable(symbol, timeframe) {
  const redisKey = `forecast:${symbol}:${timeframe}:current`;
  const ttl = await redis.ttl(redisKey);
  
  // TTL > 0 means key exists and hasn't expired
  // TTL = -1 means key exists but has no expiry (persistent)
  // TTL = -2 means key doesn't exist
  return ttl > 0 || ttl === -1;
}

/**
 * Get TTL for forecast key
 * 
 * Returns the time-to-live in seconds for the forecast key.
 * This allows modules to check if forecast is stale.
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<number>} TTL in seconds (-1 if no expiry, -2 if key doesn't exist)
 */
async function getForecastTTL(symbol, timeframe) {
  const redisKey = `forecast:${symbol}:${timeframe}:current`;
  return await redis.ttl(redisKey);
}

/**
 * Get expected TTL from config
 * 
 * Returns the configured TTL value from Forecast Engine config.
 * This is the TTL that Forecast Engine uses when writing regimes.
 * 
 * @returns {number} TTL in seconds
 */
function getExpectedTTL() {
  const cacheConfig = getCacheConfig();
  return cacheConfig.forecastTTL || 300; // Default 5 minutes
}

/**
 * Check if forecast is stale
 * 
 * A forecast is considered stale if:
 * 1. Key doesn't exist (TTL = -2)
 * 2. TTL is very low (< 10% of expected TTL)
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<boolean>} True if forecast is stale
 */
async function isForecastStale(symbol, timeframe) {
  const ttl = await getForecastTTL(symbol, timeframe);
  const expectedTTL = getExpectedTTL();
  
  // Key doesn't exist
  if (ttl === -2) {
    return true;
  }
  
  // Key exists but TTL is very low (< 10% of expected)
  if (ttl > 0 && ttl < (expectedTTL * 0.1)) {
    return true;
  }
  
  return false;
}

module.exports = {
  getForecastRegime,
  getForecastRegimeWithFallback,
  isForecastAvailable,
  getForecastTTL,
  getExpectedTTL,
  isForecastStale
};

