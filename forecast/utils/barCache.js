/**
 * Forecast Engine Bar Cache
 * 
 * Integrates with existing MIDAS bar cache system.
 * Uses Redis for fast access and database for persistence.
 */

const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');
const { getCacheConfig } = require('../config/configLoader');
const moment = require('moment-timezone');
// Phase 2.2 - Check 1: Single Source of Truth — data_bars Table
const { loadBarsFromDataBars } = require('../../shared/data/dataBarsLoader');

/**
 * Load pre-resampled data from Redis (replacement for deleted dataPreResampler)
 * @param {string} redisKey - Redis key containing the bars data
 * @returns {Promise<Array<Object>>} Array of bar objects
 */
async function loadPreResampledData(redisKey) {
  if (!redisKey) {
    throw new Error('Redis key is required');
  }

  try {
    const cached = await redis.get(redisKey);
    if (!cached) {
      throw new Error(`Redis key not found: ${redisKey}`);
    }

    // Try parsing as JSON
    try {
      return JSON.parse(cached);
    } catch (parseError) {
      // Try base64 decode first (legacy format)
      try {
        const decoded = Buffer.from(cached, 'base64').toString('utf8');
        return JSON.parse(decoded);
      } catch (legacyError) {
        throw new Error(`Failed to parse cached data from ${redisKey}: ${legacyError.message}`);
      }
    }
  } catch (error) {
    console.error(`❌ Error loading pre-resampled data from ${redisKey}:`, error.message);
    throw error;
  }
}

const CACHE_TTL = getCacheConfig().forecastTTL || 300; // Load from config, default 5 minutes
const EST_TIMEZONE = 'America/New_York';

/**
 * Get bars for forecast calculation (PRODUCTION-GRADE)
 * Handles cold start: If no Run Engine snapshot exists → create one immediately
 * TIER-1 FIX #1: Use exact same source as Run Engine
 * FINAL PRODUCTION REVIEW - Tier-1 Fix #1: Always resolve active contract first
 * @param {string} symbolRoot - Symbol root (e.g., 'ES', 'NQ') - MUST be root, not contract
 * @param {string} timeframe - Timeframe name (e.g., '5min', '1hour')
 * @param {number} requiredBars - Number of bars needed (default: 500)
 * @returns {Promise<Array>} Array of bar objects
 */
async function getBarsForForecast(symbolRoot, timeframe, requiredBars = 500) {
  try {
    // FINAL PRODUCTION REVIEW - Tier-1 Fix #1: CRITICAL - Always resolve active contract first
    // Rollover day → wrong front-month → regime mismatch → death spiral
    // Never use root symbol — always resolve active contract first
    const { getActiveSymbol } = require('./symbols');
    const activeSymbol = await getActiveSymbol(symbolRoot);
    
    // Phase 2.2 - Check 1: Try data_bars table first (single source of truth)
    try {
      const toDate = new Date();
      // Estimate fromDate based on timeframe and required bars
      const timeframeMinutes = {
        '5min': 5,
        '15min': 15,
        '1hour': 60,
        '4hour': 240,
        'daily': 1440
      };
      const minutesPerBar = timeframeMinutes[timeframe] || 5;
      const fromDate = new Date(toDate.getTime() - (requiredBars * minutesPerBar * 60 * 1000));
      
      const bars = await loadBarsFromDataBars(
        activeSymbol,
        mapForecastTimeframeToRunEngine(timeframe),
        fromDate,
        toDate,
        { limit: requiredBars }
      );
      
      if (bars && bars.length >= requiredBars) {
        console.log(`✅ Loaded ${bars.length} bars from data_bars table for ${activeSymbol}/${timeframe}`);
        return bars.slice(-requiredBars);
      }
    } catch (error) {
      console.warn(`⚠️  Failed to load from data_bars table, falling back to snapshot method: ${error.message}`);
      // Fall through to snapshot method
    }
    
    // Step 1: Try Run Engine snapshot first (using active contract symbol)
    const snapshotQuery = `
      SELECT redis_key, data_hash, bar_count, from_date, to_date
      FROM data_snapshots
      WHERE symbol = $1 AND timeframe = $2
      ORDER BY created_at DESC
      LIMIT 1
    `;
    
    // Map forecast timeframe to Run Engine timeframe format
    const runEngineTimeframe = mapForecastTimeframeToRunEngine(timeframe);
    const snapshotResult = await pool.query(snapshotQuery, [activeSymbol, runEngineTimeframe]);
    
    if (snapshotResult.rows.length > 0 && snapshotResult.rows[0].redis_key) {
      const snapshot = snapshotResult.rows[0];
      
      // Load bars from Run Engine's Redis cache key
      try {
        const bars = await loadPreResampledData(snapshot.redis_key);
        if (bars && bars.length >= requiredBars) {
          console.log(`✅ Using Run Engine cached bars for ${activeSymbol}/${timeframe}: ${bars.length} bars`);
          return bars.slice(-requiredBars);
        }
      } catch (redisError) {
        console.warn(`Redis key ${snapshot.redis_key} not found, will create new snapshot`);
      }
    }

    // Step 2: No snapshot exists → create one on-the-fly (COLD START)
    // Use activeSymbol (not root) for cold start creation
    console.log(`⚠️  No snapshot for ${activeSymbol}/${timeframe} → creating on-the-fly`);
    const bars = await createSnapshotOnTheFly(activeSymbol, timeframe, requiredBars);
    
    if (bars && bars.length >= requiredBars) {
      return bars.slice(-requiredBars);
    }

    // Step 3: Fallback to forecast-specific cache (using activeSymbol)
    const cacheKey = `forecast:bars:${activeSymbol}:${timeframe}`;
    const cached = await redis.get(cacheKey);
    if (cached) {
      const cachedBars = JSON.parse(cached);
      if (cachedBars && cachedBars.length >= requiredBars) {
        return cachedBars.slice(-requiredBars);
      }
    }

    // Step 4: Last resort - load from database
    console.warn(`⚠️  Loading ${activeSymbol}/${timeframe} directly from database`);
    const dbBars = await loadBarsFromDatabase(activeSymbol, timeframe, requiredBars);
    
    if (dbBars && dbBars.length > 0) {
      await redis.setex(cacheKey, CACHE_TTL, JSON.stringify(dbBars));
      return dbBars.slice(-requiredBars);
    }
    
    return [];
  } catch (error) {
    console.error(`Error getting bars for ${symbolRoot}/${timeframe}:`, error.message);
    return []; // Return empty array to allow fallback regime
  }
}

/**
 * Map Forecast Engine timeframe to Run Engine timeframe format
 * Run Engine supports: '1m', '5m', '15m', '1h', 'daily'
 * For longer timeframes (weekly+), we'll resample from daily
 * @param {string} forecastTimeframe - Forecast timeframe (e.g., '5min', '1hour')
 * @returns {string} Run Engine timeframe (e.g., '5m', '1h')
 */
function mapForecastTimeframeToRunEngine(forecastTimeframe) {
  const mapping = {
    '5min': '5m',
    '15min': '15m',
    '1hour': '1h',
    '4hour': '4h',
    'daily': 'daily',
    // For weekly+, we'll need to resample from daily in the calculator
    // For now, pass through and let preResampleData handle it
    'weekly': 'daily',
    'monthly': 'daily',
    'quarterly': 'daily',
    'yearly': 'daily'
  };
  return mapping[forecastTimeframe] || forecastTimeframe;
}

/**
 * Map Run Engine timeframe to Forecast Engine timeframe format
 * @param {string} runEngineTimeframe - Run Engine timeframe (e.g., '5m', '1h')
 * @returns {string} Forecast timeframe (e.g., '5min', '1hour')
 */
function mapRunEngineTimeframeToForecast(runEngineTimeframe) {
  const mapping = {
    '5m': '5min',
    '15m': '15min',
    '1h': '1hour',
    '4h': '4hour',
    'daily': 'daily',
    'weekly': 'weekly',
    'monthly': 'monthly',
    'quarterly': 'quarterly',
    'yearly': 'yearly'
  };
  return mapping[runEngineTimeframe] || runEngineTimeframe;
}

/**
 * Create snapshot on-the-fly if Run Engine snapshot doesn't exist
 * Uses data_bars table directly
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {number} requiredBars - Required bars
 * @returns {Promise<Array>} Array of bars
 */
async function createSnapshotOnTheFly(symbol, timeframe, requiredBars) {
  try {
    // Map forecast timeframe to Run Engine format
    const runEngineTimeframe = mapForecastTimeframeToRunEngine(timeframe);
    
    // Calculate date range (oversample to ensure we have enough)
    const toDate = moment().tz(EST_TIMEZONE).toDate();
    
    // Calculate multiplier based on timeframe
    let multiplier;
    let unit;
    if (timeframe === '5min' || timeframe === '15min') {
      multiplier = 2;
      unit = 'minutes';
    } else if (timeframe === '1hour' || timeframe === '4hour') {
      multiplier = 3;
      unit = 'hours';
    } else {
      multiplier = 5;
      unit = 'days';
    }
    
    const fromDate = moment(toDate).subtract(requiredBars * multiplier, unit).toDate();
    
    // Load bars directly from data_bars table
    const bars = await loadBarsFromDataBars(symbol, runEngineTimeframe, fromDate, toDate, { limit: requiredBars * multiplier });
    
    if (bars && bars.length > 0) {
      console.log(`✅ Loaded bars on-the-fly for ${symbol}/${timeframe}: ${bars.length} bars`);
      return bars;
    }
    
    return [];
  } catch (error) {
    console.error(`Error creating snapshot on-the-fly:`, error.message);
    return [];
  }
}

/**
 * Get cached bars (legacy wrapper - calls getBarsForForecast)
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {number} barsNeeded - Bars needed
 * @returns {Promise<Array>} Array of bars
 */
async function getCachedBars(symbol, timeframe, barsNeeded) {
  return getBarsForForecast(symbol, timeframe, barsNeeded);
}

/**
 * Load native data or resample from finest available
 * PRODUCTION-GRADE: Always load from data_bars table
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<Array>} Array of bars
 */
async function loadNativeOrResample(symbol, timeframe) {
  const runEngineTimeframe = mapForecastTimeframeToRunEngine(timeframe);
  
  // Load directly from data_bars table
  const toDate = moment().tz(EST_TIMEZONE).toDate();
  const fromDate = moment(toDate).subtract(1000, 'days').toDate(); // Get enough bars
  
  try {
    const bars = await loadBarsFromDataBars(symbol, runEngineTimeframe, fromDate, toDate);
    if (bars && bars.length > 0) {
      return bars;
    }
  } catch (error) {
    console.warn(`Loading failed for ${symbol}/${timeframe}: ${error.message}`);
  }

  return [];
}

/**
 * Load bars from database (fallback method)
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {number} barsNeeded - Number of bars needed
 * @returns {Promise<Array>} Array of bar objects
 */
async function loadBarsFromDatabase(symbol, timeframe, barsNeeded) {
  // Try native or resample first
  const bars = await loadNativeOrResample(symbol, timeframe);
  if (bars && bars.length >= barsNeeded) {
    return bars.slice(-barsNeeded);
  }

  // If loadNativeOrResample didn't work, try loading directly from data_bars
  const runEngineTimeframe = mapForecastTimeframeToRunEngine(timeframe);
  const toDate = moment().tz(EST_TIMEZONE).toDate();
  
  let multiplier;
  let unit;
  if (timeframe === '5min' || timeframe === '15min') {
    multiplier = 2;
    unit = 'minutes';
  } else if (timeframe === '1hour' || timeframe === '4hour') {
    multiplier = 3;
    unit = 'hours';
  } else {
    multiplier = 5;
    unit = 'days';
  }
  
  const fromDate = moment(toDate).subtract(barsNeeded * multiplier, unit).toDate();

  try {
    const dbBars = await loadBarsFromDataBars(symbol, runEngineTimeframe, fromDate, toDate, { limit: barsNeeded * multiplier });
    if (dbBars && dbBars.length > 0) {
      // Convert to forecast format if needed
      return dbBars.map(bar => ({
        timestamp: bar.ts || bar.timestamp || bar.time || bar.trade_date,
        open: parseFloat(bar.o || bar.open),
        high: parseFloat(bar.h || bar.high),
        low: parseFloat(bar.l || bar.low),
        close: parseFloat(bar.c || bar.close),
        volume: parseInt(bar.volume || 0, 10)
      })).slice(-barsNeeded);
    }
  } catch (error) {
    console.warn(`Error loading bars from database: ${error.message}`);
  }

  return [];
}

/**
 * Update bar cache with new bar
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {Object} newBar - New bar object
 */
async function updateBarCache(symbol, timeframe, newBar) {
  const cacheKey = `forecast:bars:${symbol}:${timeframe}`;
  
  try {
    const cached = await redis.get(cacheKey);
    let bars = cached ? JSON.parse(cached) : [];
    
    // Append new bar
    bars.push(newBar);
    
    // Maintain max lookback (keep last 1000 bars)
    if (bars.length > 1000) {
      bars = bars.slice(-1000);
    }
    
    // Update cache
    await redis.setex(cacheKey, CACHE_TTL, JSON.stringify(bars));
    
    console.log(`✅ Updated bar cache for ${symbol}/${timeframe}: ${bars.length} bars`);
  } catch (error) {
    console.error(`Error updating bar cache:`, error.message);
  }
}

module.exports = {
  getBarsForForecast,
  getCachedBars,
  loadNativeOrResample,
  createSnapshotOnTheFly,
  updateBarCache,
  mapForecastTimeframeToRunEngine,
  mapRunEngineTimeframeToForecast
};

