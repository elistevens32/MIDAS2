/**
 * Bar Cache Module
 * 
 * Efficient bar caching system that uses Run Engine's pre-resampled data
 * Ensures 100% identical bars between backtest and live trading
 */

const configLoader = require('./config/configLoader');
const redis = require('../config/redisConfig');
const pool = require('../config/dbConfig');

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

/**
 * Get Redis cache key for bars
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe (e.g., '5m', '15m')
 * @returns {string} Redis key
 */
function getCacheKey(symbol, timeframe) {
  return `signal-gen:bars:${symbol}:${timeframe}`;
}

/**
 * Get cached bars from Redis or load from data_snapshots table
 * 
 * @param {string} symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '5m', '15m', '1h')
 * @param {number} [lookback] - Number of bars to return (default: from config)
 * @returns {Promise<Array<Object>>} Array of Bar objects
 */
async function getCachedBars(symbol, timeframe, lookback = null) {
  const config = configLoader.loadConfig();
  const requestedLookback = lookback || config.cache.defaultLookback;
  const cacheKey = getCacheKey(symbol, timeframe);

  try {
    // First check Redis cache
    const cachedData = await redis.get(cacheKey);
    
    if (cachedData) {
      const bars = JSON.parse(cachedData);
      
      // Return requested lookback (last N bars)
      if (bars.length > requestedLookback) {
        return bars.slice(-requestedLookback);
      }
      
      return bars;
    }

    // Not in Redis cache - load from data_snapshots table
    console.log(`📊 Loading bars from data_snapshots for ${symbol} ${timeframe}...`);
    
    const snapshotResult = await pool.query(
      `SELECT id, redis_key, bar_count 
       FROM data_snapshots 
       WHERE symbol = $1 AND timeframe = $2 
       ORDER BY created_at DESC 
       LIMIT 1`,
      [symbol, timeframe]
    );

    if (snapshotResult.rows.length === 0) {
      throw new Error(`No data snapshot found for ${symbol} ${timeframe}`);
    }

    const snapshot = snapshotResult.rows[0];
    
    if (!snapshot.redis_key) {
      throw new Error(`Snapshot ${snapshot.id} has no redis_key`);
    }

    // Load bars from Redis using snapshot's redis_key
    const bars = await loadPreResampledData(snapshot.redis_key);

    if (!bars || bars.length === 0) {
      throw new Error(`Empty bars from snapshot ${snapshot.redis_key}`);
    }

    // Cache in Redis with TTL from config
    const ttlSeconds = config.cache.ttlMinutes * 60;
    await redis.setex(cacheKey, ttlSeconds, JSON.stringify(bars));

    console.log(`✅ Cached ${bars.length} bars for ${symbol} ${timeframe} (TTL: ${config.cache.ttlMinutes} minutes)`);

    // Return requested lookback (last N bars)
    if (bars.length > requestedLookback) {
      return bars.slice(-requestedLookback);
    }

    return bars;

  } catch (error) {
    console.error(`❌ Error loading cached bars for ${symbol} ${timeframe}:`, error.message);
    throw error;
  }
}

/**
 * Update bar cache with new bar
 * Appends new bar to cache and maintains max lookback
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Object} newBar - New bar object {timestamp, open, high, low, close, volume}
 * @returns {Promise<void>}
 */
async function updateBarCache(symbol, timeframe, newBar) {
  const config = configLoader.loadConfig();
  const cacheKey = getCacheKey(symbol, timeframe);
  const maxLookback = config.cache.defaultLookback;

  try {
    // Get existing bars from cache
    const cachedData = await redis.get(cacheKey);
    let bars = [];

    if (cachedData) {
      bars = JSON.parse(cachedData);
    } else {
      // If cache doesn't exist, load from data_snapshots
      bars = await getCachedBars(symbol, timeframe, maxLookback);
    }

    // Append new bar
    bars.push(newBar);

    // Maintain max lookback (keep only last N bars)
    if (bars.length > maxLookback) {
      bars = bars.slice(-maxLookback);
    }

    // Update Redis cache with new TTL
    const ttlSeconds = config.cache.ttlMinutes * 60;
    await redis.setex(cacheKey, ttlSeconds, JSON.stringify(bars));

    console.log(`✅ Updated bar cache for ${symbol} ${timeframe} (${bars.length} bars)`);

  } catch (error) {
    console.error(`❌ Error updating bar cache for ${symbol} ${timeframe}:`, error.message);
    throw error;
  }
}

/**
 * Clear bar cache for symbol/timeframe
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<void>}
 */
async function clearBarCache(symbol, timeframe) {
  const cacheKey = getCacheKey(symbol, timeframe);

  try {
    await redis.del(cacheKey);
    console.log(`✅ Cleared bar cache for ${symbol} ${timeframe}`);
  } catch (error) {
    console.error(`❌ Error clearing bar cache for ${symbol} ${timeframe}:`, error.message);
    throw error;
  }
}

/**
 * Clear all bar caches (useful for testing or reset)
 * 
 * @returns {Promise<number>} Number of keys deleted
 */
async function clearAllBarCaches() {
  try {
    // Get all signal-gen bar cache keys
    const keys = await redis.keys('signal-gen:bars:*');
    
    if (keys.length === 0) {
      return 0;
    }

    const deleted = await redis.del(...keys);
    console.log(`✅ Cleared ${deleted} bar cache keys`);
    return deleted;
  } catch (error) {
    console.error('❌ Error clearing all bar caches:', error.message);
    throw error;
  }
}

/**
 * Get cache statistics
 * 
 * @returns {Promise<Object>} Cache statistics
 */
async function getCacheStats() {
  try {
    const keys = await redis.keys('signal-gen:bars:*');
    const stats = {
      totalCaches: keys.length,
      caches: []
    };

    for (const key of keys) {
      const ttl = await redis.ttl(key);
      const data = await redis.get(key);
      
      if (data) {
        const bars = JSON.parse(data);
        const match = key.match(/signal-gen:bars:(.+):(.+)/);
        
        if (match) {
          stats.caches.push({
            symbol: match[1],
            timeframe: match[2],
            barCount: bars.length,
            ttlSeconds: ttl,
            ttlMinutes: Math.floor(ttl / 60)
          });
        }
      }
    }

    return stats;
  } catch (error) {
    console.error('❌ Error getting cache stats:', error.message);
    throw error;
  }
}

module.exports = {
  getCachedBars,
  updateBarCache,
  clearBarCache,
  clearAllBarCaches,
  getCacheStats,
  getCacheKey
};

