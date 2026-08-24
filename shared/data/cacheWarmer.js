/**
 * Data Cache Warmer
 * 
 * Pre-loads common datasets into Redis cache on worker startup.
 * Ensures first research job gets cache hit instead of DB query.
 * 
 * Phase 2.1: Worker Startup Pre-Warming
 */

const { loadBarsFromDataBars } = require('./dataBarsLoader');
const { redis } = require('../../utils/redisHelper');
const zlib = require('zlib');
const util = require('util');
const gzip = util.promisify(zlib.gzip);
const gunzip = util.promisify(zlib.gunzip);

/**
 * Safe Redis command helper
 * Handles authentication errors gracefully and provides proper error handling
 * @param {string} command - Redis command name (e.g., 'info', 'get', 'set')
 * @param {...any} args - Arguments for the Redis command
 * @returns {Promise<any>} Result of the Redis command or null if auth error in dev mode
 * @throws {Error} If Redis not ready or non-auth error occurs
 */
async function safeRedisCommand(command, ...args) {
  if (!redis || redis.status !== 'ready') {
    throw new Error('Redis not ready');
  }
  
  try {
    return await redis[command](...args);
  } catch (error) {
    // Handle NOAUTH errors gracefully
    if (error.message && error.message.includes('NOAUTH')) {
      if (process.env.NODE_ENV === 'development') {
        // Silently skip in development mode (non-critical monitoring)
        return null;
      } else {
        // In production, throw error to indicate auth is required
        throw new Error('Redis authentication required');
      }
    }
    // Re-throw non-auth errors
    throw error;
  }
}

/**
 * Common datasets to pre-warm
 * Based on typical research job usage patterns
 */
const COMMON_DATASETS = [
  { symbol: 'ES', timeframe: '5m', from: '2008-01-01', to: '2025-12-31' },
  { symbol: 'ES', timeframe: '15m', from: '2008-01-01', to: '2025-12-31' },
  { symbol: 'ES', timeframe: '1h', from: '2008-01-01', to: '2025-12-31' },
  { symbol: 'NQ', timeframe: '5m', from: '2008-01-01', to: '2025-12-31' },
  { symbol: 'NQ', timeframe: '15m', from: '2008-01-01', to: '2025-12-31' },
  { symbol: 'NQ', timeframe: '1h', from: '2008-01-01', to: '2025-12-31' },
  // Add more as needed based on actual usage
];

/**
 * Check if dataset is already cached
 * @param {string} symbol
 * @param {string} timeframe
 * @returns {Promise<boolean>}
 */
async function isDatasetCached(symbol, timeframe) {
  if (!redis || redis.status !== 'ready') {
    return false;
  }
  
  const cacheKey = `bars:${symbol}:${timeframe}:full`;
  const exists = await redis.exists(cacheKey);
  return exists === 1;
}

/**
 * Warm a single dataset
 * @param {Object} dataset - {symbol, timeframe, from, to}
 * @returns {Promise<{success: boolean, cached: boolean, duration: number, error?: string, skipped?: boolean, barCount?: number}>}
 */
async function warmDataset(dataset) {
  const { symbol, timeframe, from, to } = dataset;
  const startTime = Date.now();
  
  try {
    // Check if already cached
    const alreadyCached = await isDatasetCached(symbol, timeframe);
    if (alreadyCached) {
      const duration = Date.now() - startTime;
      console.log(`✅ Cache already warm for ${symbol} ${timeframe} (${duration}ms)`);
      return { success: true, cached: true, duration, skipped: true };
    }
    
    // Load dataset (this will cache it automatically via loadBarsFromDataBars)
    console.log(`🔥 Warming cache for ${symbol} ${timeframe} from ${from} to ${to}...`);
    const bars = await loadBarsFromDataBars(
      symbol,
      timeframe,
      new Date(from),
      new Date(to),
      { useCache: true } // Ensure caching is enabled
    );
    
    const duration = Date.now() - startTime;
    console.log(`✅ Pre-warmed: ${symbol} ${timeframe} - ${bars.length.toLocaleString()} bars cached (${(duration / 1000).toFixed(2)}s)`);
    
    return { success: true, cached: false, duration, barCount: bars.length };
  } catch (error) {
    const duration = Date.now() - startTime;
    console.error(`❌ Failed to warm ${symbol} ${timeframe}: ${error.message} (${(duration / 1000).toFixed(2)}s)`);
    return { success: false, cached: false, duration, error: error.message };
  }
}

/**
 * Warm all common datasets
 * @param {Array<Object>} [datasets] - Optional custom datasets (defaults to COMMON_DATASETS)
 * @returns {Promise<Object>} Warming results
 */
async function warmDataCache(datasets = COMMON_DATASETS) {
  // Graceful fallback if Redis is down
  if (!redis || redis.status !== 'ready') {
    console.warn('⚠️  Redis not ready - skipping cache warming (workers will fallback to DB)');
    return { success: false, error: 'Redis not ready', skipped: true };
  }
  
  console.log(`🔥 Starting data cache pre-warming for ${datasets.length} datasets...`);
  const overallStartTime = Date.now();
  
  const results = {
    total: datasets.length,
    successful: 0,
    skipped: 0,
    failed: 0,
    details: []
  };
  
  // Warm datasets sequentially to avoid overwhelming DB/Redis
  for (const dataset of datasets) {
    const result = await warmDataset(dataset);
    results.details.push({
      symbol: dataset.symbol,
      timeframe: dataset.timeframe,
      ...result
    });
    
    if (result.success) {
      if (result.skipped) {
        results.skipped++;
      } else {
        results.successful++;
      }
    } else {
      results.failed++;
    }
    
    // Small delay between datasets to avoid overwhelming system
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  
  const overallDuration = Date.now() - overallStartTime;
  console.log(`✅ Cache pre-warming complete: ${results.successful} warmed, ${results.skipped} already cached, ${results.failed} failed (${(overallDuration / 1000).toFixed(2)}s)`);
  
  // Log Redis memory usage after pre-warming
  try {
    // Use safeRedisCommand to handle authentication errors gracefully
    const redisInfo = await safeRedisCommand('info', 'memory');
    
    // If redisInfo is null, it means auth error was suppressed in dev mode
    if (redisInfo === null) {
      // Silently skip memory monitoring in development (non-critical)
      return {
        ...results,
        duration: overallDuration
      };
    }
    
    const usedMemoryMatch = redisInfo.match(/used_memory:(\d+)/);
    const usedMemoryMB = usedMemoryMatch ? (parseInt(usedMemoryMatch[1]) / 1024 / 1024).toFixed(2) : 'unknown';
    console.log(`💾 Redis memory usage: ${usedMemoryMB} MB`);
    
    // Warn if memory usage is high (>80% of maxmemory if configured)
    const maxMemoryMatch = redisInfo.match(/maxmemory:(\d+)/);
    if (maxMemoryMatch && parseInt(maxMemoryMatch[1]) > 0) {
      const maxMemoryMB = parseInt(maxMemoryMatch[1]) / 1024 / 1024;
      const usagePercent = (parseInt(usedMemoryMatch[1]) / parseInt(maxMemoryMatch[1]) * 100).toFixed(1);
      if (usagePercent > 80) {
        console.warn(`⚠️  Redis memory usage high: ${usagePercent}% (${usedMemoryMB} MB / ${maxMemoryMB.toFixed(2)} MB)`);
      }
    }
  } catch (error) {
    // Handle non-auth errors (e.g., Redis connection issues)
    if (error.message && error.message.includes('Redis authentication required')) {
      // Auth required in production - log warning
      console.warn('⚠️  Redis authentication required for memory monitoring');
    } else {
      // Other errors (connection issues, etc.)
      console.warn('⚠️  Could not retrieve Redis memory info:', error.message);
    }
  }
  
  return {
    ...results,
    duration: overallDuration
  };
}

/**
 * Parse cached data (handles both compressed and uncompressed formats)
 * @param {string} cached - Cached data string
 * @returns {Promise<Array>} Parsed bar data
 */
async function parseCachedData(cached) {
  try {
    // Try decompressing first (gzip compressed data)
    const buffer = Buffer.from(cached, 'base64');
    const decompressed = await gunzip(buffer);
    return JSON.parse(decompressed.toString());
  } catch (decompressError) {
    // Not compressed, parse directly (backward compatibility + uncompressed option)
    try {
      // Try parsing as JSON directly (uncompressed data)
      return JSON.parse(cached);
    } catch (parseError) {
      // Try base64 decode first (legacy format)
      try {
        const decoded = Buffer.from(cached, 'base64').toString('utf8');
        return JSON.parse(decoded);
      } catch (legacyError) {
        throw new Error(`Failed to parse cached data: ${legacyError.message}`);
      }
    }
  }
}

/**
 * Warm date-range-specific caches
 * Pre-computes and caches filtered datasets for common date ranges
 * 
 * Phase 4.1: Pre-split caching for optimal performance
 * 
 * @param {string} symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '5m', '15m', '1h')
 * @param {Array<Object>} dateRanges - Array of date range objects: [{from: 'YYYY-MM-DD', to: 'YYYY-MM-DD'}, ...]
 * @param {Object} options - Optional parameters
 *   - {boolean} useCache - Whether to use cache (default: true)
 *   - {number} cacheTTL - Cache TTL in seconds (default: 172800 = 48h)
 *   - {boolean} useCompression - Whether to compress cached data (default: true)
 * @returns {Promise<Object>} Results: {successful: number, skipped: number, failed: number}
 */
async function warmDateRangeCaches(symbol, timeframe, dateRanges, options = {}) {
  const { 
    useCache = true, 
    cacheTTL = parseInt(process.env.REDIS_CACHE_TTL || '172800', 10), // Default: 48h
    useCompression = process.env.REDIS_CACHE_COMPRESSION_ENABLED !== 'false' // Default: enabled
  } = options;
  
  if (!redis || redis.status !== 'ready') {
    return { success: false, error: 'Redis not ready', successful: 0, skipped: 0, failed: 0 };
  }
  
  const results = { successful: 0, skipped: 0, failed: 0 };
  
  // Load full dataset once (if not already cached)
  const fullDatasetKey = `bars:${symbol}:${timeframe}:full`;
  let fullDataset = null;
  
  try {
    const cached = await redis.get(fullDatasetKey);
    if (cached) {
      // Parse cached full dataset
      console.log(`📦 Loading full dataset from cache for ${symbol} ${timeframe}...`);
      fullDataset = await parseCachedData(cached);
    } else {
      // Load from DB (this will cache the full dataset automatically)
      console.log(`📦 Loading full dataset from DB for ${symbol} ${timeframe}...`);
      fullDataset = await loadBarsFromDataBars(symbol, timeframe, null, null, { useCache });
    }
  } catch (error) {
    console.error(`❌ Failed to load full dataset for ${symbol} ${timeframe}: ${error.message}`);
    return { success: false, error: error.message, successful: 0, skipped: 0, failed: dateRanges.length };
  }
  
  if (!fullDataset || fullDataset.length === 0) {
    console.warn(`⚠️  No data found for ${symbol} ${timeframe}`);
    return { success: false, error: 'No data available', successful: 0, skipped: 0, failed: dateRanges.length };
  }
  
  // Pre-warm each date range
  for (const range of dateRanges) {
    const fromDate = new Date(range.from);
    const toDate = new Date(range.to);
    
    // Validate dates
    if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
      console.warn(`⚠️  Invalid date range: ${range.from} to ${range.to}`);
      results.failed++;
      continue;
    }
    
    // Filter full dataset by date range
    const filteredBars = fullDataset.filter(bar => {
      const barTime = new Date(bar.timestamp || bar.ts || bar.time);
      return barTime >= fromDate && barTime <= toDate;
    });
    
    // Create date-range cache key (format: bars:SYMBOL:TIMEFRAME:YYYY-MM-DD:YYYY-MM-DD)
    const fromDateStr = fromDate.toISOString().split('T')[0];
    const toDateStr = toDate.toISOString().split('T')[0];
    const dateRangeKey = `bars:${symbol}:${timeframe}:${fromDateStr}:${toDateStr}`;
    
    // Check if already cached
    const exists = await redis.exists(dateRangeKey);
    if (exists) {
      results.skipped++;
      console.log(`⏭️  Date-range cache already exists: ${dateRangeKey} (${filteredBars.length.toLocaleString()} bars)`);
      continue;
    }
    
    // Cache the filtered dataset
    try {
      // Serialize with optional compression (same logic as dataBarsLoader)
      const jsonData = JSON.stringify(filteredBars);
      let dataToCache;
      let cacheSizeMB;
      let compressionInfo = '';
      
      if (useCompression) {
        // Compress data (reduces Redis memory usage significantly)
        const compressed = await gzip(jsonData);
        dataToCache = compressed.toString('base64');
        cacheSizeMB = (compressed.length / 1024 / 1024).toFixed(2);
        const uncompressedSizeMB = (jsonData.length / 1024 / 1024).toFixed(2);
        const compressionRatio = ((1 - compressed.length / jsonData.length) * 100).toFixed(1);
        compressionInfo = ` (compressed: ${cacheSizeMB} MB from ${uncompressedSizeMB} MB, ${compressionRatio}% reduction)`;
      } else {
        // Store as plain JSON (faster but uses more memory)
        dataToCache = jsonData;
        cacheSizeMB = (jsonData.length / 1024 / 1024).toFixed(2);
        compressionInfo = ` (uncompressed: ${cacheSizeMB} MB)`;
      }
      
      // Store in Redis with TTL
      await redis.setex(dateRangeKey, cacheTTL, dataToCache);
      results.successful++;
      
      const ttlHours = (cacheTTL / 3600).toFixed(1);
      console.log(`✅ Pre-warmed date-range cache: ${dateRangeKey} (${filteredBars.length.toLocaleString()} bars)${compressionInfo} (TTL: ${ttlHours}h)`);
    } catch (error) {
      results.failed++;
      console.warn(`⚠️  Failed to cache date range ${dateRangeKey}: ${error.message}`);
    }
  }
  
  return results;
}

/**
 * Get cache warming configuration from environment
 * Allows customization of datasets to warm
 * @returns {{enabled: boolean, datasets: Array<Object>}}
 */
function getCacheWarmingConfig() {
  // Check if cache warming is disabled
  if (process.env.REDIS_CACHE_WARMING_ENABLED === 'false') {
    return { enabled: false, datasets: [] };
  }
  
  // Allow custom datasets via env var (JSON format)
  // Example: REDIS_CACHE_DATASETS='[{"symbol":"ES","timeframe":"5m","from":"2008-01-01","to":"2025-12-31"}]'
  if (process.env.REDIS_CACHE_DATASETS) {
    try {
      const customDatasets = JSON.parse(process.env.REDIS_CACHE_DATASETS);
      return { enabled: true, datasets: customDatasets };
    } catch (error) {
      console.warn('⚠️  Invalid REDIS_CACHE_DATASETS format, using defaults:', error.message);
    }
  }
  
  // Use default common datasets
  return { enabled: true, datasets: COMMON_DATASETS };
}

module.exports = {
  warmDataCache,
  warmDataset,
  warmDateRangeCaches,
  isDatasetCached,
  getCacheWarmingConfig,
  COMMON_DATASETS
};
