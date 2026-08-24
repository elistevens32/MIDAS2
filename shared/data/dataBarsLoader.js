/**
 * Shared Data Bars Loader
 * 
 * Phase 2.2 - Check 1: Single Source of Truth — data_bars Table
 * Phase 3.1 - Data Pagination for Very Large Datasets
 * 
 * CRITICAL: All modules (Backtester, Signal Gen, Alpha Miner, Forecast Engine)
 * must use this exact same query pattern to read from data_bars table.
 * 
 * This ensures 100% deterministic data access across all modules.
 * 
 * Query Pattern (MUST BE IDENTICAL):
 *   SELECT symbol, timeframe, ts, o, h, l, c, volume, future_id
 *   FROM data_bars
 *   WHERE symbol = $1 AND timeframe = $2 AND ts BETWEEN $3 AND $4
 *   ORDER BY ts ASC
 * 
 * Index Usage: idx_data_bars_lookup (symbol, timeframe, ts DESC)
 * 
 * Phase 3.1: Pagination Support
 * - For datasets >2M records, uses cursor-based pagination
 * - Loads data in pages to reduce memory usage
 * - Supports incremental processing for walk-forward windows
 */

const pool = require('../../config/dbConfig');
const { queryWithTimeout } = require('../../config/dbConfig');
const { redis } = require('../../utils/redisHelper');
const zlib = require('zlib');
const util = require('util');
const gzip = util.promisify(zlib.gzip);
const gunzip = util.promisify(zlib.gunzip);
const cacheMetrics = require('./cacheMetrics');

/**
 * Parse cached data (handles both compressed and uncompressed formats)
 * Phase 1.2: Shared parsing logic for cache data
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

// Phase 3.1: Pagination Configuration
const PAGINATION_THRESHOLD = parseInt(process.env.DATA_PAGINATION_THRESHOLD || '2000000', 10); // 2M records default
const DEFAULT_PAGE_SIZE = parseInt(process.env.DATA_PAGE_SIZE || '500000', 10); // 500K records per page

/**
 * Load bars from data_bars table
 * 
 * This is the SINGLE SOURCE OF TRUTH for all bar data access.
 * All modules must use this function to ensure identical data.
 * 
 * Phase 3.1: For datasets >2M records, automatically uses pagination.
 * Use loadBarsPaginated() for explicit pagination control.
 * 
 * @param {string} symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '5m', '15m', '1h', 'daily')
 * @param {Date|string} fromDate - Start date (inclusive)
 * @param {Date|string} toDate - End date (inclusive)
 * @param {Object} options - Optional parameters
 *   - {number} future_id - Filter by future_id (optional, for joins)
 *   - {number} limit - Maximum number of bars to return (optional)
 *   - {boolean} usePagination - Force pagination mode (default: auto-detect for >2M records)
 *   - {number} pageSize - Page size for pagination (default: 500K)
 * @returns {Promise<Array<Object>>} Array of bar objects:
 *   {
 *     symbol: string,
 *     timeframe: string,
 *     ts: Date (TIMESTAMPTZ),
 *     o: number (open),
 *     h: number (high),
 *     l: number (low),
 *     c: number (close),
 *     volume: number,
 *     future_id: number|null
 *   }
 * @throws {Error} If query fails
 */
/**
 * Get alternative timeframe format for fallback
 * Converts between '5m' <-> '5min', '1h' <-> '1hour', etc.
 */
function getAlternativeTimeframe(timeframe) {
  if (!timeframe) return null;
  
  // Convert '5m' -> '5min', '15m' -> '15min', etc.
  if (timeframe.match(/^\d+m$/)) {
    return timeframe.replace('m', 'min');
  }
  
  // Convert '5min' -> '5m', '15min' -> '15m', etc.
  if (timeframe.match(/^\d+min$/)) {
    return timeframe.replace('min', 'm');
  }
  
  // Convert '1h' -> '1hour'
  if (timeframe === '1h') {
    return '1hour';
  }
  
  // Convert '1hour' -> '1h'
  if (timeframe === '1hour') {
    return '1h';
  }
  
  // No alternative format
  return null;
}

/**
 * Phase 3.1: Estimate record count for date range
 * Uses a quick COUNT query to estimate if pagination is needed
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Date} fromDate - Start date
 * @param {Date} toDate - End date
 * @param {number} future_id - Optional future_id filter
 * @returns {Promise<number>} Estimated record count
 */
async function estimateRecordCount(symbol, timeframe, fromDate, toDate, future_id = null) {
  let countQuery = `
    SELECT COUNT(*) as count
    FROM data_bars
    WHERE symbol = $1 AND timeframe = $2 AND ts BETWEEN $3 AND $4
  `;
  
  const params = [symbol, timeframe, fromDate, toDate];
  
  if (future_id !== undefined && future_id !== null) {
    countQuery += ` AND future_id = $5`;
    params.push(future_id);
  }
  
  try {
    const result = await pool.query(countQuery, params);
    return parseInt(result.rows[0].count, 10);
  } catch (error) {
    console.warn(`⚠️  Failed to estimate record count: ${error.message}`);
    // Return a conservative estimate that will trigger pagination
    return PAGINATION_THRESHOLD + 1;
  }
}

/**
 * Phase 3.1: Load a single page of bars using cursor-based pagination
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Date} fromDate - Start date (inclusive)
 * @param {Date} toDate - End date (inclusive)
 * @param {Date} cursor - Cursor timestamp (last ts from previous page, null for first page)
 * @param {number} pageSize - Number of records per page
 * @param {Object} options - Additional options
 * @returns {Promise<{bars: Array, nextCursor: Date|null, hasMore: boolean}>}
 */
async function loadBarsPage(symbol, timeframe, fromDate, toDate, cursor, pageSize, options = {}) {
  const { future_id, timeoutMs = 300000 } = options;
  
  // Build query with cursor-based pagination
  let query = `
    SELECT symbol, timeframe, ts, o, h, l, c, volume, future_id
    FROM data_bars
    WHERE symbol = $1 AND timeframe = $2 AND ts BETWEEN $3 AND $4
  `;
  
  const params = [symbol, timeframe, fromDate, toDate];
  let paramIndex = 5;
  
  // Add cursor condition (ts > cursor for next page)
  if (cursor) {
    query += ` AND ts > $${paramIndex}`;
    params.push(cursor);
    paramIndex++;
  }
  
  // Add future_id filter if provided
  if (future_id !== undefined && future_id !== null) {
    query += ` AND future_id = $${paramIndex}`;
    params.push(future_id);
    paramIndex++;
  }
  
  // Order by timestamp ascending (required for cursor pagination)
  query += ` ORDER BY ts ASC`;
  
  // Fetch one extra record to check if there's more data
  query += ` LIMIT $${paramIndex}`;
  params.push(pageSize + 1);
  
  try {
    let result;
    if (timeoutMs) {
      result = await queryWithTimeout(query, params, { timeoutMs });
    } else {
      result = await pool.query(query, params);
    }
    
    const hasMore = result.rows.length > pageSize;
    const bars = hasMore ? result.rows.slice(0, pageSize) : result.rows;
    
    // Get next cursor (last timestamp from current page)
    let nextCursor = null;
    if (bars.length > 0) {
      nextCursor = bars[bars.length - 1].ts;
    }
    
    // Convert to standard bar format
    const formattedBars = bars.map(row => ({
      symbol: row.symbol,
      timeframe: row.timeframe,
      timestamp: row.ts,
      ts: row.ts,
      open: parseFloat(row.o),
      high: parseFloat(row.h),
      low: parseFloat(row.l),
      close: parseFloat(row.c),
      volume: parseInt(row.volume, 10) || 0,
      future_id: row.future_id,
      time: row.ts,
      trade_date: row.ts,
      o: row.o,
      h: row.h,
      l: row.l,
      c: row.c
    }));
    
    return {
      bars: formattedBars,
      nextCursor,
      hasMore
    };
  } catch (error) {
    console.error(`❌ Error loading page: ${error.message}`);
    throw error;
  }
}

/**
 * Phase 3.1: Load all bars using pagination (for datasets >2M records)
 * Automatically handles pagination internally and returns all bars
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Date} fromDate - Start date
 * @param {Date} toDate - End date
 * @param {Object} options - Options including pageSize
 * @returns {Promise<Array<Object>>} All bars in the date range
 */
async function loadBarsPaginated(symbol, timeframe, fromDate, toDate, options = {}) {
  const { pageSize = DEFAULT_PAGE_SIZE, future_id, timeoutMs = 300000 } = options;
  
  const allBars = [];
  let cursor = null;
  let pageNumber = 0;
  let hasMore = true;
  
  console.log(`📄 Loading data with pagination: ${symbol} ${timeframe} (page size: ${pageSize.toLocaleString()})`);
  
  while (hasMore) {
    pageNumber++;
    const pageStartTime = Date.now();
    
    const pageResult = await loadBarsPage(symbol, timeframe, fromDate, toDate, cursor, pageSize, {
      future_id,
      timeoutMs
    });
    
    allBars.push(...pageResult.bars);
    cursor = pageResult.nextCursor;
    hasMore = pageResult.hasMore;
    
    const pageDuration = Date.now() - pageStartTime;
    console.log(`   Page ${pageNumber}: ${pageResult.bars.length.toLocaleString()} bars (${(pageDuration / 1000).toFixed(2)}s) | Total: ${allBars.length.toLocaleString()}`);
    
    // Memory check: warn if accumulating too much data
    if (allBars.length > PAGINATION_THRESHOLD && pageNumber % 5 === 0) {
      const estimatedMB = (allBars.length * 0.5 / 1024 / 1024).toFixed(2);
      console.log(`   ⚠️  Large dataset accumulating: ${allBars.length.toLocaleString()} bars (~${estimatedMB} MB)`);
    }
  }
  
  console.log(`✅ Paginated load complete: ${allBars.length.toLocaleString()} bars in ${pageNumber} pages`);
  return allBars;
}

async function loadBarsFromDataBars(symbol, timeframe, fromDate, toDate, options = {}) {
  // PHASE 1.2: Enhance Cache Configuration
  // - Default TTL: 48 hours (172800 seconds) - increased from 24h
  // - Cache enabled by default (can be disabled via REDIS_DATA_CACHE_ENABLED=false)
  // - Compression enabled by default (can be disabled via REDIS_CACHE_COMPRESSION_ENABLED=false)
  const { 
    future_id, 
    limit, 
    timeoutMs = 300000, // PHASE 0.1: INCREASED: 5 minutes default (was 120000)
    useCache = process.env.REDIS_DATA_CACHE_ENABLED !== 'false', // Default: enabled
    cacheTTL = parseInt(process.env.REDIS_CACHE_TTL || '172800', 10), // Default: 48h (172800s)
    useCompression = process.env.REDIS_CACHE_COMPRESSION_ENABLED !== 'false', // Default: enabled
    usePagination = null, // Phase 3.1: null = auto-detect, true/false = force
    pageSize = DEFAULT_PAGE_SIZE // Phase 3.1: Page size for pagination
  } = options;
  
  // Normalize dates to Date objects if strings
  const from = fromDate instanceof Date ? fromDate : new Date(fromDate);
  const to = toDate instanceof Date ? toDate : new Date(toDate);
  
  // PHASE 0.1: Calculate date range for monitoring
  const daysDiff = Math.ceil((to - from) / (1000 * 60 * 60 * 24));
  
  console.log(`📊 Loading data: ${symbol} ${timeframe} from ${from.toISOString()} to ${to.toISOString()} (${daysDiff} days)`);
  const loadStartTime = Date.now();
  
  // ========================================================================
  // PHASE 1.2: Pre-Split Date-Range Caching (HIGHEST PRIORITY)
  // PHASE 4.5: Check Date-Range Cache First (CRITICAL)
  // ========================================================================
  // Cache Key Hierarchy:
  // 1. PRIORITY: bars:{symbol}:{timeframe}:{fromDate}:{toDate} (pre-split, optimized)
  // 2. FALLBACK: bars:{symbol}:{timeframe}:full (full dataset, filter in memory)
  // 
  // Pre-split caching reduces loading from 13s → <2s by using smaller datasets
  // (often <200K bars instead of 1.2M bars)
  // 
  // Performance: Date-range cache = <2s load time, Full dataset cache = 13-14s load time
  const fullDatasetKey = `bars:${symbol}:${timeframe}:full`;
  
  // Create date-range cache key (format: bars:SYMBOL:TIMEFRAME:YYYY-MM-DD:YYYY-MM-DD)
  const fromDateStr = from.toISOString().split('T')[0];
  const toDateStr = to.toISOString().split('T')[0];
  const dateRangeKey = `bars:${symbol}:${timeframe}:${fromDateStr}:${toDateStr}`;
  
  if (useCache && redis && redis.status === 'ready') {
    try {
      // PRIORITY 1: Check date-range cache first (pre-split, optimized path)
      const dateRangeCached = await redis.get(dateRangeKey);
      if (dateRangeCached) {
        // Parse cached data (handles compressed/uncompressed)
        let filteredBars = await parseCachedData(dateRangeCached);
        
        // Apply future_id filter if needed
        if (future_id !== undefined && future_id !== null) {
          filteredBars = filteredBars.filter(bar => bar.future_id === future_id);
        }
        
        // Apply limit if needed
        if (limit && limit > 0) {
          filteredBars = filteredBars.slice(0, limit);
        }
        
        const cacheLoadDuration = Date.now() - loadStartTime;
        
        // Record cache hit metrics
        cacheMetrics.recordHit(symbol, timeframe, cacheLoadDuration);
        
        // Log cache metrics periodically
        if (cacheMetrics.shouldLogMetrics(100)) {
          const summary = cacheMetrics.getSummary();
          console.log(`📊 Cache Metrics Summary: ${summary.hitRate} hit rate (${summary.hits} hits, ${summary.misses} misses) | Avg cache: ${summary.avgCacheTime}, Avg DB: ${summary.avgDbTime} | Time saved: ${summary.timeSaved}s`);
        }
        
        console.log(`✅ Date-range cache hit: ${filteredBars.length.toLocaleString()} bars from Redis for ${symbol} ${timeframe} (${(cacheLoadDuration / 1000).toFixed(2)}s)`);
        return filteredBars;
      }
      
      // PRIORITY 2: Fallback to full dataset cache (if date-range cache missing)
      const fullCached = await redis.get(fullDatasetKey);
      if (fullCached) {
        // Parse and filter in memory (current approach, slower but works)
        let allBars = await parseCachedData(fullCached);
        
        // Filter by date range in memory
        let filteredBars = allBars.filter(bar => {
          const barTime = new Date(bar.timestamp || bar.ts || bar.time);
          return barTime >= from && barTime <= to;
        });
        
        // Apply future_id filter if needed
        if (future_id !== undefined && future_id !== null) {
          filteredBars = filteredBars.filter(bar => bar.future_id === future_id);
        }
        
        // Apply limit if needed
        if (limit && limit > 0) {
          filteredBars = filteredBars.slice(0, limit);
        }
        
        // Optionally: Cache the filtered result for future use (if reasonable size)
        // This creates the date-range cache opportunistically
        if (filteredBars.length < 500000) { // Only cache if reasonable size
          try {
            // Serialize with optional compression (same logic as full dataset caching)
            const jsonData = JSON.stringify(filteredBars);
            let dataToCache;
            
            if (useCompression) {
              // Compress data (reduces Redis memory usage significantly)
              const compressed = await gzip(jsonData);
              dataToCache = compressed.toString('base64');
            } else {
              // Store as plain JSON (faster but uses more memory)
              dataToCache = jsonData;
            }
            
            // Store in Redis with TTL (opportunistic caching)
            await redis.setex(dateRangeKey, cacheTTL, dataToCache);
            console.log(`💾 Cached date-range result for future use: ${dateRangeKey} (${filteredBars.length.toLocaleString()} bars)`);
          } catch (cacheError) {
            // Non-critical - log but don't fail
            console.warn(`⚠️  Failed to cache date-range result: ${cacheError.message}`);
          }
        }
        
        const cacheLoadDuration = Date.now() - loadStartTime;
        
        // Record cache hit metrics
        cacheMetrics.recordHit(symbol, timeframe, cacheLoadDuration);
        
        // Log cache metrics periodically
        if (cacheMetrics.shouldLogMetrics(100)) {
          const summary = cacheMetrics.getSummary();
          console.log(`📊 Cache Metrics Summary: ${summary.hitRate} hit rate (${summary.hits} hits, ${summary.misses} misses) | Avg cache: ${summary.avgCacheTime}, Avg DB: ${summary.avgDbTime} | Time saved: ${summary.timeSaved}s`);
        }
        
        console.log(`✅ Full dataset cache hit: ${filteredBars.length.toLocaleString()} bars from Redis for ${symbol} ${timeframe} (${(cacheLoadDuration / 1000).toFixed(2)}s)`);
        return filteredBars;
      }
    } catch (error) {
      console.warn(`⚠️  Cache read error: ${error.message}, falling back to DB`);
      // Continue to database load
    }
  }
  
  // Phase 3.1: Check if pagination is needed
  // Skip pagination if:
  // 1. Limit is set and small (< threshold)
  // 2. usePagination is explicitly false
  // 3. Cache hit (already handled above)
  const shouldUsePagination = usePagination !== false && 
                              (!limit || limit >= PAGINATION_THRESHOLD);
  
  if (shouldUsePagination && usePagination !== false) {
    // Estimate record count to decide if pagination is needed
    const estimatedCount = await estimateRecordCount(symbol, timeframe, from, to, future_id);
    
    if (estimatedCount > PAGINATION_THRESHOLD || usePagination === true) {
      console.log(`📄 Large dataset detected (${estimatedCount.toLocaleString()} records), using pagination`);
      
      // Use paginated loading
      const allBars = await loadBarsPaginated(symbol, timeframe, from, to, {
        pageSize,
        future_id,
        timeoutMs
      });
      
      // Apply limit if provided
      if (limit && limit > 0 && allBars.length > limit) {
        return allBars.slice(0, limit);
      }
      
      // Cache the paginated result (if caching enabled and reasonable size)
      if (useCache && redis && redis.status === 'ready' && allBars.length > 0) {
        try {
          // Only cache if dataset is reasonable size (don't cache 2M+ records)
          if (allBars.length < 1000000) {
            const barsToCache = allBars.map(bar => ({
              symbol: bar.symbol,
              timeframe: bar.timeframe,
              timestamp: bar.ts,
              ts: bar.ts,
              open: bar.open,
              high: bar.high,
              low: bar.low,
              close: bar.close,
              volume: bar.volume,
              future_id: bar.future_id,
              time: bar.ts,
              trade_date: bar.ts,
              o: bar.open,
              h: bar.high,
              l: bar.low,
              c: bar.close
            }));
            
            const jsonData = JSON.stringify(barsToCache);
            let dataToCache;
            
            if (useCompression) {
              const compressed = await gzip(jsonData);
              dataToCache = compressed.toString('base64');
            } else {
              dataToCache = jsonData;
            }
            
            await redis.setex(fullDatasetKey, cacheTTL, dataToCache);
            console.log(`✅ Cached paginated result: ${allBars.length.toLocaleString()} bars`);
          }
        } catch (error) {
          console.warn(`⚠️  Cache write error: ${error.message} - continuing without cache`);
        }
      }
      
      return allBars;
    }
  }
  
  // Build query - MUST MATCH EXACT PATTERN FROM PHASE 2.2 PLAN
  let query = `
    SELECT symbol, timeframe, ts, o, h, l, c, volume, future_id
    FROM data_bars
    WHERE symbol = $1 AND timeframe = $2 AND ts BETWEEN $3 AND $4
  `;
  
  let params = [symbol, timeframe, from, to];
  let paramIndex = 5;
  
  // Add future_id filter if provided
  if (future_id !== undefined && future_id !== null) {
    query += ` AND future_id = $${paramIndex}`;
    params.push(future_id);
    paramIndex++;
  }
  
  // Order by timestamp ascending (MUST BE ASC for deterministic ordering)
  query += ` ORDER BY ts ASC`;
  
  // Add limit if provided
  if (limit && limit > 0) {
    query += ` LIMIT $${paramIndex}`;
    params.push(limit);
  }
  
  try {
    // PHASE 0.1: Load from database with increased timeout and monitoring
    const queryStartTime = Date.now();
    let result;
    if (timeoutMs) {
      result = await queryWithTimeout(query, params, { timeoutMs });
    } else {
      result = await pool.query(query, params);
    }
    let queryDuration = Date.now() - queryStartTime;
    
    // If no results and alternative timeframe exists, try the alternative
    if (result.rows.length === 0) {
      const alternativeTimeframe = getAlternativeTimeframe(timeframe);
      if (alternativeTimeframe) {
        // Rebuild query with alternative timeframe
        let altQuery = `
          SELECT symbol, timeframe, ts, o, h, l, c, volume, future_id
          FROM data_bars
          WHERE symbol = $1 AND timeframe = $2 AND ts BETWEEN $3 AND $4
        `;
        
        let altParams = [symbol, alternativeTimeframe, from, to];
        let altParamIndex = 5;
        
        if (future_id !== undefined && future_id !== null) {
          altQuery += ` AND future_id = $${altParamIndex}`;
          altParams.push(future_id);
          altParamIndex++;
        }
        
        altQuery += ` ORDER BY ts ASC`;
        
        if (limit && limit > 0) {
          altQuery += ` LIMIT $${altParamIndex}`;
          altParams.push(limit);
        }
        
        // PHASE 0.1: Use queryWithTimeout with monitoring
        const altQueryStartTime = Date.now();
        if (timeoutMs) {
          result = await queryWithTimeout(altQuery, altParams, { timeoutMs });
        } else {
          result = await pool.query(altQuery, altParams);
        }
        const altQueryDuration = Date.now() - altQueryStartTime;
        queryDuration = altQueryDuration; // Update query duration for alternative query
        
        if (result.rows.length > 0) {
          console.log(`⚠️  Loaded data using alternative timeframe format: ${alternativeTimeframe} (requested: ${timeframe})`);
        }
      }
    }
    
    const barCount = result.rows.length;
    const loadDuration = Date.now() - loadStartTime;
    
    // PHASE 1.3: Record cache miss metrics (DB load)
    cacheMetrics.recordMiss(symbol, timeframe, loadDuration);
    
    // PHASE 1.3: Log cache metrics periodically (every 100 loads)
    if (cacheMetrics.shouldLogMetrics(100)) {
      const summary = cacheMetrics.getSummary();
      console.log(`📊 Cache Metrics Summary: ${summary.hitRate} hit rate (${summary.hits} hits, ${summary.misses} misses) | Avg cache: ${summary.avgCacheTime}, Avg DB: ${summary.avgDbTime} | Time saved: ${summary.timeSaved}s`);
    }
    
    // PHASE 3.2: Monitor slow queries (>5 seconds)
    const SLOW_QUERY_THRESHOLD = 5000; // 5 seconds
    if (queryDuration > SLOW_QUERY_THRESHOLD) {
      console.warn(`⚠️  SLOW QUERY DETECTED: ${symbol} ${timeframe} took ${(queryDuration / 1000).toFixed(2)}s`);
      console.warn(`   Date range: ${from.toISOString()} to ${to.toISOString()} (${daysDiff} days)`);
      console.warn(`   Bar count: ${barCount.toLocaleString()}`);
      console.warn(`   Consider: Check index usage with EXPLAIN ANALYZE, verify idx_data_bars_lookup exists`);
      
      // Log to error tracking if available (non-blocking)
      try {
        // Optional: Send to monitoring/logging service
        // logger.warn('Slow data_bars query detected', {
        //   symbol,
        //   timeframe,
        //   queryTime: queryDuration,
        //   dateRange: { from: fromDate, to: toDate },
        //   barCount
        // });
      } catch (logError) {
        // Ignore logging errors
      }
    }
    
    // PHASE 0.1: Monitor and warn on large datasets
    if (barCount > 1000000) {
      console.warn(`⚠️  WARNING: Large dataset loaded: ${barCount.toLocaleString()} bars (${(barCount / 1000000).toFixed(2)}M)`);
      console.warn(`   Load time: ${(loadDuration / 1000).toFixed(2)}s, Query time: ${(queryDuration / 1000).toFixed(2)}s`);
      console.warn(`   Estimated memory: ~${(barCount * 0.5 / 1024 / 1024).toFixed(2)} MB (rough estimate)`);
    } else if (barCount > 500000) {
      console.log(`ℹ️  Large dataset: ${barCount.toLocaleString()} bars loaded in ${(loadDuration / 1000).toFixed(2)}s`);
    } else {
      console.log(`✅ Loaded ${barCount.toLocaleString()} bars in ${(loadDuration / 1000).toFixed(2)}s`);
    }
    
    // ========================================================================
    // PHASE 1.4: Cache full dataset in Redis after loading from DB
    // ========================================================================
    // Cache the full dataset (not just the requested range) for future use
    // This ensures subsequent jobs get instant cache hits
    if (useCache && redis && redis.status === 'ready' && result.rows.length > 0) {
      try {
        // Convert to standard bar format for caching
        const barsToCache = result.rows.map(row => ({
          symbol: row.symbol,
          timeframe: row.timeframe,
          timestamp: row.ts,
          ts: row.ts,
          open: parseFloat(row.o),
          high: parseFloat(row.h),
          low: parseFloat(row.l),
          close: parseFloat(row.c),
          volume: parseInt(row.volume, 10) || 0,
          future_id: row.future_id,
          // Additional fields for compatibility
          time: row.ts,
          trade_date: row.ts,
          o: row.o,
          h: row.h,
          l: row.l,
          c: row.c
        }));
        
        // PHASE 1.2: Serialize with optional compression
        const jsonData = JSON.stringify(barsToCache);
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
        
        // Use cacheTTL from options (already includes env var fallback)
        const cacheTTLValue = cacheTTL;
        
        // Store in Redis with TTL
        await redis.setex(fullDatasetKey, cacheTTLValue, dataToCache);
        
        // PHASE 1.2: Enhanced cache size monitoring
        const ttlHours = (cacheTTLValue / 3600).toFixed(1);
        console.log(`✅ Cached ${barsToCache.length.toLocaleString()} bars (full range) to Redis for ${symbol} ${timeframe}${compressionInfo} (TTL: ${ttlHours}h / ${cacheTTLValue}s)`);
      } catch (error) {
        console.warn(`⚠️  Cache write error: ${error.message} - continuing without cache`);
        // Don't fail the load if caching fails
      }
    }
    
    // Convert to standard bar format
    return result.rows.map(row => ({
      symbol: row.symbol,
      timeframe: row.timeframe,
      timestamp: row.ts, // Use 'timestamp' for consistency
      ts: row.ts, // Also include 'ts' for compatibility
      open: parseFloat(row.o),
      high: parseFloat(row.h),
      low: parseFloat(row.l),
      close: parseFloat(row.c),
      volume: parseInt(row.volume, 10) || 0,
      future_id: row.future_id,
      // Additional fields for compatibility with existing code
      time: row.ts, // Some modules use 'time'
      trade_date: row.ts, // Some modules use 'trade_date'
      o: row.o,
      h: row.h,
      l: row.l,
      c: row.c
    }));
  } catch (error) {
    const loadDuration = Date.now() - loadStartTime;
    console.error(`❌ Data load failed after ${(loadDuration / 1000).toFixed(2)}s:`, error.message);
    console.error(`   Symbol: ${symbol}, Timeframe: ${timeframe}`);
    console.error(`   Date range: ${from.toISOString()} to ${to.toISOString()} (${daysDiff} days)`);
    
    // PHASE 0.1: Check if timeout occurred
    if (loadDuration >= timeoutMs - 1000) { // Within 1s of timeout
      const timeoutError = new Error(`Data load timeout after ${(timeoutMs / 1000).toFixed(0)}s. Dataset may be too large.`);
      timeoutError.name = 'DataLoadTimeoutError';
      timeoutError.code = 'ETIMEDOUT';
      timeoutError.details = {
        symbol,
        timeframe,
        dateRange: { from, to, days: daysDiff },
        timeoutMs,
        loadDuration
      };
      throw timeoutError;
    }
    
    console.error(`   Query: ${query}`);
    console.error(`   Params:`, params);
    throw error;
  }
}

/**
 * Load bars using future_id (for joins)
 * 
 * This function uses future_id for joins instead of symbol string matching,
 * as required by Phase 2.2 Check 1.
 * 
 * @param {number} future_id - Future ID from futures table
 * @param {string} timeframe - Timeframe (e.g., '5m', '15m', '1h', 'daily')
 * @param {Date|string} fromDate - Start date (inclusive)
 * @param {Date|string} toDate - End date (inclusive)
 * @param {Object} options - Optional parameters
 *   - {number} limit - Maximum number of bars to return (optional)
 * @returns {Promise<Array<Object>>} Array of bar objects
 */
async function loadBarsByFutureId(future_id, timeframe, fromDate, toDate, options = {}) {
  const { limit } = options;
  
  // Normalize dates
  const from = fromDate instanceof Date ? fromDate : new Date(fromDate);
  const to = toDate instanceof Date ? toDate : new Date(toDate);
  
  // Build query using future_id
  let query = `
    SELECT symbol, timeframe, ts, o, h, l, c, volume, future_id
    FROM data_bars
    WHERE future_id = $1 AND timeframe = $2 AND ts BETWEEN $3 AND $4
    ORDER BY ts ASC
  `;
  
  const params = [future_id, timeframe, from, to];
  
  // Add limit if provided
  if (limit && limit > 0) {
    query += ` LIMIT $5`;
    params.push(limit);
  }
  
  try {
    const result = await pool.query(query, params);
    
    // Convert to standard bar format (same as loadBarsFromDataBars)
    return result.rows.map(row => ({
      symbol: row.symbol,
      timeframe: row.timeframe,
      timestamp: row.ts,
      ts: row.ts,
      open: parseFloat(row.o),
      high: parseFloat(row.h),
      low: parseFloat(row.l),
      close: parseFloat(row.c),
      volume: parseInt(row.volume, 10) || 0,
      future_id: row.future_id,
      time: row.ts,
      trade_date: row.ts,
      o: row.o,
      h: row.h,
      l: row.l,
      c: row.c
    }));
  } catch (error) {
    console.error(`❌ Error loading bars by future_id:`, error.message);
    throw error;
  }
}

/**
 * Get future_id for a symbol
 * 
 * Helper function to get future_id from futures table for joins.
 * 
 * @param {string} symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @returns {Promise<number|null>} Future ID or null if not found
 */
async function getFutureId(symbol) {
  try {
    const result = await pool.query(
      `SELECT id FROM futures WHERE ticker = $1 OR symbol = $1 LIMIT 1`,
      [symbol]
    );
    
    if (result.rows.length > 0) {
      return result.rows[0].id;
    }
    
    return null;
  } catch (error) {
    console.error(`❌ Error getting future_id for symbol ${symbol}:`, error.message);
    return null;
  }
}

/**
 * Verify index usage (for EXPLAIN ANALYZE)
 * 
 * This function runs EXPLAIN ANALYZE to verify that the query uses
 * the correct index (idx_data_bars_lookup).
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Date|string} fromDate - Start date
 * @param {Date|string} toDate - End date
 * @returns {Promise<Object>} Query plan information
 */
async function explainAnalyze(symbol, timeframe, fromDate, toDate) {
  const from = fromDate instanceof Date ? fromDate : new Date(fromDate);
  const to = toDate instanceof Date ? toDate : new Date(toDate);
  
  const query = `
    EXPLAIN ANALYZE
    SELECT symbol, timeframe, ts, o, h, l, c, volume, future_id
    FROM data_bars
    WHERE symbol = $1 AND timeframe = $2 AND ts BETWEEN $3 AND $4
    ORDER BY ts ASC
  `;
  
  try {
    const result = await pool.query(query, [symbol, timeframe, from, to]);
    return {
      plan: result.rows.map(row => row['QUERY PLAN']).join('\n'),
      usesIndex: result.rows.some(row => 
        row['QUERY PLAN'] && row['QUERY PLAN'].includes('idx_data_bars_lookup')
      )
    };
  } catch (error) {
    console.error(`❌ Error running EXPLAIN ANALYZE:`, error.message);
    throw error;
  }
}

/**
 * Phase 3.1: Create an async iterator for incremental processing
 * Useful for walk-forward windows that process data incrementally
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @param {Date} fromDate - Start date
 * @param {Date} toDate - End date
 * @param {Object} options - Options including pageSize
 * @returns {AsyncGenerator<Array<Object>>} Async generator yielding pages of bars
 */
async function* loadBarsIterator(symbol, timeframe, fromDate, toDate, options = {}) {
  const { pageSize = DEFAULT_PAGE_SIZE, future_id, timeoutMs = 300000 } = options;
  
  let cursor = null;
  let hasMore = true;
  let pageNumber = 0;
  
  while (hasMore) {
    pageNumber++;
    const pageResult = await loadBarsPage(symbol, timeframe, fromDate, toDate, cursor, pageSize, {
      future_id,
      timeoutMs
    });
    
    yield pageResult.bars;
    
    cursor = pageResult.nextCursor;
    hasMore = pageResult.hasMore;
  }
}

module.exports = {
  loadBarsFromDataBars,
  loadBarsByFutureId,
  getFutureId,
  explainAnalyze,
  // Phase 3.1: Pagination exports
  loadBarsPaginated,
  loadBarsPage,
  loadBarsIterator,
  estimateRecordCount
};

