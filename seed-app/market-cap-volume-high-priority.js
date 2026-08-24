/**
 * Market Cap & Volume High Priority Script
 * 
 * This script fetches market cap and recent week volume data for all tickers
 * in the stock_data table, assigns rankings, and classifies high-priority stocks.
 * 
 * Phases:
 * - Phase 1: Script Scaffolding & Shared Utilities (this file)
 * - Phase 2: Market Cap Fetch & Storage
 * - Phase 3: High Priority Classification
 * - Phase 4: Market Cap Ranking
 * - Phase 5: Weekly Volume Fetch & Storage
 * - Phase 6: Volume Ranking
 * - Phase 7: End-to-End Orchestration & Safety
 * - Phase 8: Validation & Testing
 * 
 * Execution:
 *   node seed-app/market-cap-volume-high-priority.js
 * 
 * Performance Considerations (Phase 8.3):
 * - With ~12,500 tickers and parallel processing (10 concurrent):
 *   - Phase 2 (Market Cap): ~10 minutes (12,500 / 10 * 0.5s = 625s)
 *   - Phase 5 (Volume): ~10 minutes (12,500 / 10 * 0.5s = 625s)
 *   - Phase 4 & 6 (Ranking): < 1 minute each (SQL-based, very fast)
 *   - Phase 3 (Classification): < 1 minute (SQL-based with per-row updates)
 *   - Total execution time: ~22 minutes (vs ~3.5 hours sequential)
 * 
 * For testing with limited subset:
 *   node tests/integration/market-cap-volume-validation-test.js [LIMIT]
 *   Example: node tests/integration/market-cap-volume-validation-test.js 10
 * 
 * For unit tests:
 *   node tests/unit/market-cap-volume-high-priority-test.js
 * 
 * Note: Current implementation processes one ticker at a time to simplify
 * rate-limit management. Future optimization could batch API calls or
 * implement parallel processing with careful rate-limit control.
 */

const axios = require('axios');
const path = require('path');
const pool = require('../config/dbConfig');
const moment = require('moment-timezone');
require('dotenv').config({ path: path.resolve(__dirname, '../.env') });

// ============================================================================
// Configuration Constants
// ============================================================================

const MASSIVE_API_KEY = process.env.MASSIVE_API_KEY;
const REQUEST_DELAY = 500; // Half-second delay between requests (Phase 0.5)
const CONCURRENCY_LIMIT = 10; // Process this many tickers in parallel (streamlines execution time)
const volumeThreshold = 1_000_000; // Phase 3: Minimum average daily volume
const marketCapThreshold = 3_000; // Phase 3: Maximum mar_cap_rank (top ~2,999)

// API Base URLs (Phase 0.3)
const MASSIVE_API_BASE_V3 = 'https://api.polygon.io/v3';
const MASSIVE_API_BASE_V2 = 'https://api.polygon.io/v2';

// Logging prefix for filtering
const LOG_PREFIX = '[MARKET_CAP_VOLUME]';

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Delay helper for rate limiting
 * @param {number} ms - Milliseconds to delay
 * @returns {Promise<void>}
 */
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Process items in parallel with controlled concurrency
 * @param {Array} items - Array of items to process
 * @param {Function} processor - Async function to process each item: (item, index) => Promise
 * @param {number} concurrency - Maximum number of concurrent operations
 * @returns {Promise<{results: Array, errors: Array}>} Results and errors
 */
const processInParallel = async (items, processor, concurrency = CONCURRENCY_LIMIT) => {
  const results = [];
  const errors = [];
  
  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    const batchPromises = batch.map((item, batchIndex) => 
      processor(item, i + batchIndex).catch(error => {
        errors.push({ item, error, index: i + batchIndex });
        return null;
      })
    );
    
    const batchResults = await Promise.all(batchPromises);
    results.push(...batchResults);
    
    // Rate limiting: delay between batches (not between individual items)
    if (i + concurrency < items.length) {
      await delay(REQUEST_DELAY);
    }
  }
  
  return { results, errors };
};

/**
 * Log with consistent prefix
 * @param {string} message - Log message
 * @param {string} level - Log level (info, warn, error)
 */
const log = (message, level = 'info') => {
  const timestamp = moment.tz('America/New_York').format('YYYY-MM-DD HH:mm:ss EST');
  const prefix = `${LOG_PREFIX} [${timestamp}]`;
  
  switch (level) {
    case 'error':
      console.error(`${prefix} ❌ ${message}`);
      break;
    case 'warn':
      console.warn(`${prefix} ⚠️  ${message}`);
      break;
    default:
      console.log(`${prefix} ℹ️  ${message}`);
  }
};

// ============================================================================
// Database Helpers (Phase 1.2)
// ============================================================================

/**
 * Get all tickers from stock_data table
 * Returns array of { id, ticker } objects
 * @returns {Promise<Array<{id: string, ticker: string}>>}
 */
const getAllTickers = async () => {
  try {
    const query = `
      SELECT id, ticker 
      FROM stock_data 
      WHERE ticker IS NOT NULL 
      ORDER BY ticker
    `;
    const result = await pool.query(query);
    log(`Retrieved ${result.rows.length} tickers from stock_data`);
    return result.rows;
  } catch (error) {
    log(`Error fetching tickers from database: ${error.message}`, 'error');
    throw error;
  }
};

// ============================================================================
// API Helpers (Phase 1.3)
// ============================================================================

/**
 * Build Massive API URL with API key
 * @param {string} endpoint - API endpoint (without base URL)
 * @param {Object} params - Query parameters (without apiKey)
 * @param {string} version - API version ('v2' or 'v3')
 * @returns {string} Complete URL with API key
 */
const buildMassiveApiUrl = (endpoint, params = {}, version = 'v3') => {
  const baseUrl = version === 'v2' ? MASSIVE_API_BASE_V2 : MASSIVE_API_BASE_V3;
  const url = new URL(`${baseUrl}${endpoint}`);
  
  // Add all parameters
  Object.entries(params).forEach(([key, value]) => {
    if (value !== null && value !== undefined) {
      url.searchParams.append(key, value);
    }
  });
  
  // Always add API key last
  url.searchParams.append('apiKey', MASSIVE_API_KEY);
  
  return url.toString();
};

/**
 * Make HTTP request to Massive API with error handling
 * @param {string} url - Complete API URL
 * @param {string} endpointType - Type of endpoint for logging (e.g., 'Ticker Overview', 'Aggregates')
 * @returns {Promise<Object|null>} Response data or null on error
 */
const fetchMassiveApi = async (url, endpointType = 'API') => {
  try {
    const response = await axios.get(url);
    return response.data;
  } catch (error) {
    if (error.response) {
      log(`${endpointType} API error: ${error.response.status} - ${error.response.statusText}`, 'error');
      if (error.response.data) {
        log(`  Response: ${JSON.stringify(error.response.data)}`, 'error');
      }
    } else if (error.request) {
      log(`${endpointType} API request failed: ${error.message}`, 'error');
    } else {
      log(`${endpointType} API error: ${error.message}`, 'error');
    }
    return null;
  }
};

// ============================================================================
// Phase 2 - Market Cap Fetch & Storage
// ============================================================================

/**
 * Phase 2.1: Fetch market cap for a ticker using Ticker Overview endpoint
 * @param {string} ticker - Stock ticker symbol
 * @returns {Promise<number|null>} Market cap value or null if not available/error
 */
const fetchMarketCap = async (ticker) => {
  try {
    const endpoint = `/reference/tickers/${ticker}`;
    const url = buildMassiveApiUrl(endpoint, {}, 'v3');
    
    const data = await fetchMassiveApi(url, `Ticker Overview for ${ticker}`);
    
    if (!data || !data.results) {
      log(`No results returned for ticker ${ticker}`, 'warn');
      return null;
    }
    
    const marketCap = data.results.market_cap;
    
    if (marketCap === null || marketCap === undefined) {
      log(`No market_cap field in response for ticker ${ticker}`, 'warn');
      return null;
    }
    
    // Validate that market_cap is a number
    const marketCapNum = typeof marketCap === 'number' ? marketCap : parseFloat(marketCap);
    
    if (isNaN(marketCapNum)) {
      log(`Invalid market_cap value for ticker ${ticker}: ${marketCap}`, 'warn');
      return null;
    }
    
    return marketCapNum;
    
  } catch (error) {
    log(`Error fetching market cap for ticker ${ticker}: ${error.message}`, 'error');
    return null;
  }
};

/**
 * Phase 2.2: Update market cap in database
 * @param {string} stockId - Stock UUID from stock_data table
 * @param {number|null} marketCap - Market cap value (or null to skip)
 * @returns {Promise<boolean>} True if update was successful, false otherwise
 */
const updateMarketCap = async (stockId, marketCap) => {
  // Skip update if marketCap is null
  if (marketCap === null || marketCap === undefined) {
    return false;
  }
  
  try {
    const query = `
      UPDATE stock_data 
      SET market_cap = $1 
      WHERE id = $2
    `;
    
    const result = await pool.query(query, [marketCap, stockId]);
    
    if (result.rowCount === 0) {
      log(`No rows updated for stock_id ${stockId}`, 'warn');
      return false;
    }
    
    return true;
    
  } catch (error) {
    log(`Error updating market_cap for stock_id ${stockId}: ${error.message}`, 'error');
    return false;
  }
};

/**
 * Phase 2.3: Fetch and store market cap for all tickers
 * Enhanced with parallel processing for faster execution
 * @returns {Promise<{totalProcessed: number, successful: number, failed: number}>}
 */
const fetchAndStoreMarketCaps = async () => {
  log('Phase 2: Starting Market Cap Fetch & Storage');
  log('-'.repeat(60));
  log(`Using parallel processing with concurrency: ${CONCURRENCY_LIMIT} (${((12527 * 0.5) / CONCURRENCY_LIMIT / 60).toFixed(1)} minutes estimated vs ${((12527 * 0.5) / 60).toFixed(1)} minutes sequential)`);
  log('-'.repeat(60));
  
  const tickers = await getAllTickers();
  
  if (tickers.length === 0) {
    log('No tickers found in database', 'warn');
    return { totalProcessed: 0, successful: 0, failed: 0 };
  }
  
  log(`Processing ${tickers.length} tickers for market cap data`);
  
  const counters = { successful: 0, failed: 0 };
  const progressInterval = 50; // Log progress every N tickers
  const startTime = Date.now();
  
  // Process tickers in parallel batches
  const processor = async (tickerData, index) => {
    const { id: stockId, ticker } = tickerData;
    
    try {
      // Fetch market cap
      const marketCap = await fetchMarketCap(ticker);
      
      if (marketCap !== null) {
        // Update database
        const updateSuccess = await updateMarketCap(stockId, marketCap);
        
        if (updateSuccess) {
          counters.successful++;
          if ((index + 1) % progressInterval === 0) {
            const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
            log(`Progress: ${index + 1}/${tickers.length} tickers processed (${counters.successful} successful) - ${elapsed}s elapsed`);
          }
          return { success: true, ticker };
        } else {
          counters.failed++;
          log(`Failed to update market_cap for ticker ${ticker} (stock_id: ${stockId})`, 'warn');
          return { success: false, ticker, reason: 'db_update_failed' };
        }
      } else {
        counters.failed++;
        // Don't log every missing market cap to avoid spam - only log periodically
        if ((index + 1) % progressInterval === 0) {
          log(`Progress: ${index + 1}/${tickers.length} tickers processed - ${ticker} has no market cap data`);
        }
        return { success: false, ticker, reason: 'no_market_cap' };
      }
      
    } catch (error) {
      counters.failed++;
      log(`Error processing ticker ${ticker}: ${error.message}`, 'error');
      return { success: false, ticker, reason: 'error', error: error.message };
    }
  };
  
  await processInParallel(tickers, processor, CONCURRENCY_LIMIT);
  
  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  log(`Phase 2 complete: ${tickers.length} tickers processed`);
  log(`  ✅ Successful: ${counters.successful}`);
  log(`  ❌ Failed/Skipped: ${counters.failed}`);
  log(`  ⏱️  Duration: ${duration} seconds`);
  log('-'.repeat(60));
  
  return {
    totalProcessed: tickers.length,
    successful: counters.successful,
    failed: counters.failed
  };
};

// ============================================================================
// Phase 4 - Market Cap Ranking (`mar_cap_rank`)
// ============================================================================

/**
 * Phase 4.2: Recalculate market cap ranks using DENSE_RANK window function
 * - Only includes rows where market_cap IS NOT NULL
 * - Ranks descending by market_cap (highest = rank 1)
 * - Sets mar_cap_rank = NULL for rows with market_cap IS NULL
 * 
 * @returns {Promise<{ranked: number, nulled: number, minRank: number, maxRank: number, totalWithMarketCap: number}>}
 */
const recalculateMarketCapRanks = async () => {
  log('Phase 4: Starting Market Cap Ranking');
  log('-'.repeat(60));
  
  try {
    const startTime = Date.now();
    
    // Step 1: Update mar_cap_rank for rows with non-null market_cap using DENSE_RANK
    const updateQuery = `
      WITH ranked_stocks AS (
        SELECT 
          id,
          DENSE_RANK() OVER (ORDER BY market_cap DESC) AS rank_value
        FROM stock_data
        WHERE market_cap IS NOT NULL
      )
      UPDATE stock_data sd
      SET mar_cap_rank = rs.rank_value
      FROM ranked_stocks rs
      WHERE sd.id = rs.id
    `;
    
    const updateResult = await pool.query(updateQuery);
    const rankedCount = updateResult.rowCount;
    log(`Updated mar_cap_rank for ${rankedCount} stocks with market_cap`);
    
    // Step 2: Set mar_cap_rank = NULL for rows with market_cap IS NULL
    const nullQuery = `
      UPDATE stock_data
      SET mar_cap_rank = NULL
      WHERE market_cap IS NULL
    `;
    
    const nullResult = await pool.query(nullQuery);
    const nulledCount = nullResult.rowCount;
    log(`Set mar_cap_rank = NULL for ${nulledCount} stocks without market_cap`);
    
    // Step 3: Run diagnostics query
    const diagnosticsQuery = `
      SELECT 
        MIN(mar_cap_rank) AS min_rank,
        MAX(mar_cap_rank) AS max_rank,
        COUNT(*) AS total_with_market_cap
      FROM stock_data
      WHERE market_cap IS NOT NULL
    `;
    
    const diagnosticsResult = await pool.query(diagnosticsQuery);
    const diagnostics = diagnosticsResult.rows[0];
    const minRank = diagnostics.min_rank;
    const maxRank = diagnostics.max_rank;
    const totalWithMarketCap = parseInt(diagnostics.total_with_market_cap) || 0;
    
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    log(`Phase 4 complete: Market cap ranking recalculated`);
    log(`  ✅ Ranked stocks: ${rankedCount}`);
    log(`  📊 Rank range: ${minRank || 'N/A'} - ${maxRank || 'N/A'}`);
    log(`  📈 Total with market_cap: ${totalWithMarketCap}`);
    log(`  ⏱️  Duration: ${duration} seconds`);
    log('-'.repeat(60));
    
    return {
      ranked: rankedCount,
      nulled: nulledCount,
      minRank: minRank,
      maxRank: maxRank,
      totalWithMarketCap: totalWithMarketCap
    };
    
  } catch (error) {
    log(`Error recalculating market cap ranks: ${error.message}`, 'error');
    log(`Stack trace: ${error.stack}`, 'error');
    throw error;
  }
};

// ============================================================================
// Phase 5 – Part 2 Weekly Volume Fetch & Storage
// ============================================================================

/**
 * Phase 5.1: Fetch recent week volume for a ticker using Aggregates endpoint
 * Gets the sum of the last 5 trading days' volume
 * @param {string} ticker - Stock ticker symbol
 * @returns {Promise<number|null>} Sum of last 5 trading days' volume or null if error/missing
 */
const fetchRecentWeekVolume = async (ticker) => {
  try {
    // Determine EST "today" and from date (Phase 0.4)
    const todayEst = moment.tz('America/New_York').format('YYYY-MM-DD');
    const fromEst = moment.tz(todayEst, 'YYYY-MM-DD', 'America/New_York')
      .subtract(14, 'days') // 14 calendar days to safely include 5 trading days
      .format('YYYY-MM-DD');
    
    // Build API URL for Aggregates endpoint
    const endpoint = `/aggs/ticker/${ticker}/range/1/day/${fromEst}/${todayEst}`;
    const params = {
      adjusted: true,
      sort: 'asc',
      limit: 50000
    };
    const url = buildMassiveApiUrl(endpoint, params, 'v2');
    
    const data = await fetchMassiveApi(url, `Aggregates for ${ticker}`);
    
    if (!data || !data.results || !Array.isArray(data.results) || data.results.length === 0) {
      log(`No results returned for ticker ${ticker}`, 'warn');
      return null;
    }
    
    // Map results to { date, volume } and sort by date ascending
    const volumeData = data.results
      .map(result => ({
        date: moment.tz(result.t, 'x', 'America/New_York').format('YYYY-MM-DD'), // t is Unix timestamp in milliseconds
        volume: result.v || 0 // v is volume
      }))
      .sort((a, b) => a.date.localeCompare(b.date)); // Sort ascending by date
    
    // Take the last 5 entries (most recent 5 trading days)
    const lastFiveDays = volumeData.slice(-5);
    
    if (lastFiveDays.length === 0) {
      log(`No volume data available for ticker ${ticker}`, 'warn');
      return null;
    }
    
    // Sum their volume values → recent_week_volume
    const recentWeekVolume = lastFiveDays.reduce((sum, day) => sum + (day.volume || 0), 0);
    
    if (recentWeekVolume === 0) {
      log(`Zero volume sum for ticker ${ticker}`, 'warn');
      return null;
    }
    
    // Ensure value is a valid integer (BIGINT compatible)
    // Convert to integer to avoid any floating point issues
    const volumeAsInteger = Math.floor(recentWeekVolume);
    
    // Validate the integer
    if (!Number.isInteger(volumeAsInteger) || !isFinite(volumeAsInteger) || volumeAsInteger < 0) {
      log(`Invalid volume sum for ticker ${ticker}: ${volumeAsInteger}`, 'warn');
      return null;
    }
    
    return volumeAsInteger;
    
  } catch (error) {
    log(`Error fetching recent week volume for ticker ${ticker}: ${error.message}`, 'error');
    return null;
  }
};

/**
 * Phase 5.2: Update recent week volume in database
 * @param {string} stockId - Stock UUID from stock_data table
 * @param {number|null} recentWeekVolume - Sum of last 5 trading days' volume (or null to skip)
 * @returns {Promise<boolean>} True if update was successful, false otherwise
 */
const updateRecentWeekVolume = async (stockId, recentWeekVolume) => {
  // Skip update if recentWeekVolume is null or invalid
  if (recentWeekVolume === null || recentWeekVolume === undefined) {
    return false;
  }
  
  // Ensure value is a valid integer for BIGINT column
  const volumeValue = Number.isInteger(recentWeekVolume) 
    ? recentWeekVolume 
    : Math.floor(Number(recentWeekVolume));
  
  // Final validation
  if (!Number.isInteger(volumeValue) || !isFinite(volumeValue) || volumeValue < 0) {
    log(`Invalid volume value for stock_id ${stockId}: ${recentWeekVolume} (converted: ${volumeValue})`, 'warn');
    return false;
  }
  
  try {
    const query = `
      UPDATE stock_data 
      SET avg_volume = $1::BIGINT
      WHERE id = $2
    `;
    
    const result = await pool.query(query, [volumeValue, stockId]);
    
    if (result.rowCount === 0) {
      log(`No rows updated for stock_id ${stockId}`, 'warn');
      return false;
    }
    
    return true;
    
  } catch (error) {
    log(`Error updating avg_volume for stock_id ${stockId}: ${error.message}`, 'error');
    log(`  Volume value: ${volumeValue} (type: ${typeof volumeValue})`, 'error');
    log(`  Error code: ${error.code}`, 'error');
    return false;
  }
};

/**
 * Phase 5.3: Fetch and store recent week volume for all tickers
 * @returns {Promise<{totalProcessed: number, successful: number, failed: number}>}
 */
const fetchAndStoreVolumes = async () => {
  log('Phase 5: Starting Weekly Volume Fetch & Storage');
  log('-'.repeat(60));
  log(`Using parallel processing with concurrency: ${CONCURRENCY_LIMIT} (${((12527 * 0.5) / CONCURRENCY_LIMIT / 60).toFixed(1)} minutes estimated vs ${((12527 * 0.5) / 60).toFixed(1)} minutes sequential)`);
  log('-'.repeat(60));
  
  const tickers = await getAllTickers();
  
  if (tickers.length === 0) {
    log('No tickers found in database', 'warn');
    return { totalProcessed: 0, successful: 0, failed: 0 };
  }
  
  log(`Processing ${tickers.length} tickers for recent week volume data`);
  
  const counters = { successful: 0, failed: 0 };
  const progressInterval = 50; // Log progress every N tickers
  const startTime = Date.now();
  
  // Process tickers in parallel batches
  const processor = async (tickerData, index) => {
    const { id: stockId, ticker } = tickerData;
    
    try {
      // Fetch recent week volume
      const recentWeekVolume = await fetchRecentWeekVolume(ticker);
      
      if (recentWeekVolume !== null) {
        // Update database
        const updateSuccess = await updateRecentWeekVolume(stockId, recentWeekVolume);
        
        if (updateSuccess) {
          counters.successful++;
          if ((index + 1) % progressInterval === 0) {
            const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
            log(`Progress: ${index + 1}/${tickers.length} tickers processed (${counters.successful} successful) - ${elapsed}s elapsed`);
          }
          return { success: true, ticker };
        } else {
          counters.failed++;
          log(`Failed to update avg_volume for ticker ${ticker} (stock_id: ${stockId})`, 'warn');
          return { success: false, ticker, reason: 'db_update_failed' };
        }
      } else {
        counters.failed++;
        // Don't log every missing volume to avoid spam - only log periodically
        if ((index + 1) % progressInterval === 0) {
          log(`Progress: ${index + 1}/${tickers.length} tickers processed - ${ticker} has no volume data`);
        }
        return { success: false, ticker, reason: 'no_volume' };
      }
      
    } catch (error) {
      counters.failed++;
      log(`Error processing ticker ${ticker}: ${error.message}`, 'error');
      return { success: false, ticker, reason: 'error', error: error.message };
    }
  };
  
  await processInParallel(tickers, processor, CONCURRENCY_LIMIT);
  
  const duration = ((Date.now() - startTime) / 1000).toFixed(2);
  log(`Phase 5 complete: ${tickers.length} tickers processed`);
  log(`  ✅ Successful: ${counters.successful}`);
  log(`  ❌ Failed/Skipped: ${counters.failed}`);
  log(`  ⏱️  Duration: ${duration} seconds`);
  log('-'.repeat(60));
  
  return {
    totalProcessed: tickers.length,
    successful: counters.successful,
    failed: counters.failed
  };
};

// ============================================================================
// Phase 6 – Volume Ranking (`volume_rank`)
// ============================================================================

/**
 * Phase 6.2: Recalculate volume ranks using DENSE_RANK window function
 * - Only includes rows where avg_volume IS NOT NULL
 * - Ranks descending by avg_volume (highest = rank 1)
 * - Sets volume_rank = NULL for rows with avg_volume IS NULL
 * 
 * @returns {Promise<{ranked: number, nulled: number, minRank: number, maxRank: number, totalWithVolume: number}>}
 */
const recalculateVolumeRanks = async () => {
  log('Phase 6: Starting Volume Ranking');
  log('-'.repeat(60));
  
  try {
    const startTime = Date.now();
    
    // Step 1: Update volume_rank for rows with non-null avg_volume using DENSE_RANK
    const updateQuery = `
      WITH ranked_stocks AS (
        SELECT 
          id,
          DENSE_RANK() OVER (ORDER BY avg_volume DESC) AS rank_value
        FROM stock_data
        WHERE avg_volume IS NOT NULL
      )
      UPDATE stock_data sd
      SET volume_rank = rs.rank_value
      FROM ranked_stocks rs
      WHERE sd.id = rs.id
    `;
    
    const updateResult = await pool.query(updateQuery);
    const rankedCount = updateResult.rowCount;
    log(`Updated volume_rank for ${rankedCount} stocks with avg_volume`);
    
    // Step 2: Set volume_rank = NULL for rows with avg_volume IS NULL
    const nullQuery = `
      UPDATE stock_data
      SET volume_rank = NULL
      WHERE avg_volume IS NULL
    `;
    
    const nullResult = await pool.query(nullQuery);
    const nulledCount = nullResult.rowCount;
    log(`Set volume_rank = NULL for ${nulledCount} stocks without avg_volume`);
    
    // Step 3: Run diagnostics query
    const diagnosticsQuery = `
      SELECT 
        MIN(volume_rank) AS min_rank,
        MAX(volume_rank) AS max_rank,
        COUNT(*) AS total_with_volume
      FROM stock_data
      WHERE avg_volume IS NOT NULL
    `;
    
    const diagnosticsResult = await pool.query(diagnosticsQuery);
    const diagnostics = diagnosticsResult.rows[0];
    const minRank = diagnostics.min_rank;
    const maxRank = diagnostics.max_rank;
    const totalWithVolume = parseInt(diagnostics.total_with_volume) || 0;
    
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    log(`Phase 6 complete: Volume ranking recalculated`);
    log(`  ✅ Ranked stocks: ${rankedCount}`);
    log(`  📊 Rank range: ${minRank || 'N/A'} - ${maxRank || 'N/A'}`);
    log(`  📈 Total with avg_volume: ${totalWithVolume}`);
    log(`  ⏱️  Duration: ${duration} seconds`);
    log('-'.repeat(60));
    
    return {
      ranked: rankedCount,
      nulled: nulledCount,
      minRank: minRank,
      maxRank: maxRank,
      totalWithVolume: totalWithVolume
    };
    
  } catch (error) {
    log(`Error recalculating volume ranks: ${error.message}`, 'error');
    log(`Stack trace: ${error.stack}`, 'error');
    throw error;
  }
};

// ============================================================================
// Phase 3 - High Priority Classification (Market Cap & Volume)
// ============================================================================

/**
 * Phase 3.2: Reset all high_priority flags to false
 * @returns {Promise<number>} Number of rows updated
 */
const resetHighPriorityFlags = async () => {
  try {
    const query = `
      UPDATE stock_data 
      SET high_priority = false
    `;
    
    const result = await pool.query(query);
    log(`Reset ${result.rowCount} high_priority flags to false`);
    return result.rowCount;
  } catch (error) {
    log(`Error resetting high_priority flags: ${error.message}`, 'error');
    throw error;
  }
};

/**
 * Phase 3.3: Classify high priority stocks based on volume and market cap thresholds
 * Executes two independent checks:
 * - Check 1: avg_volume / 5 > volumeThreshold (1,000,000)
 * - Check 2: mar_cap_rank < marketCapThreshold (3,000)
 * 
 * @returns {Promise<{totalEvaluated: number, totalHighPriority: number, volumeCheckOnly: number, marketCapCheckOnly: number, bothChecks: number, skipped: number}>}
 */
const classifyHighPriorityStocks = async () => {
  log('Phase 3: Starting High Priority Classification');
  log('-'.repeat(60));
  
  try {
    // Query all records with avg_volume and mar_cap_rank
    const query = `
      SELECT id, avg_volume, mar_cap_rank 
      FROM stock_data
      ORDER BY id
    `;
    
    const result = await pool.query(query);
    const records = result.rows;
    
    log(`Evaluating ${records.length} records for high priority classification`);
    
    let totalHighPriority = 0;
    let volumeCheckOnly = 0;
    let marketCapCheckOnly = 0;
    let bothChecks = 0;
    let skipped = 0;
    
    const startTime = Date.now();
    const progressInterval = 1000; // Log progress every N records
    
    for (let i = 0; i < records.length; i++) {
      const { id, avg_volume, mar_cap_rank } = records[i];
      
      // Track which checks qualify for this record
      let volumeCheckQualifies = false;
      let marketCapCheckQualifies = false;
      
      // Calculate average daily volume (avg_volume is sum of 5 trading days)
      let avgDailyVolume = null;
      if (avg_volume !== null && avg_volume !== undefined && avg_volume > 0) {
        avgDailyVolume = avg_volume / 5;
      }
      
      // Check 1: Volume threshold check
      if (avgDailyVolume !== null && avgDailyVolume > volumeThreshold) {
        volumeCheckQualifies = true;
        try {
          await pool.query(
            'UPDATE stock_data SET high_priority = true WHERE id = $1',
            [id]
          );
          volumeCheckOnly++;
          totalHighPriority++;
        } catch (error) {
          log(`Error updating high_priority for record ${id} (volume check): ${error.message}`, 'error');
        }
      }
      
      // Check 2: Market cap rank threshold check (independent check)
      if (mar_cap_rank !== null && mar_cap_rank !== undefined && mar_cap_rank < marketCapThreshold) {
        marketCapCheckQualifies = true;
        try {
          // Update to true - idempotent if already set by Check 1
          await pool.query(
            'UPDATE stock_data SET high_priority = true WHERE id = $1',
            [id]
          );
          
          // Track statistics
          if (volumeCheckQualifies) {
            // Both checks qualified - adjust counters
            volumeCheckOnly--; // Remove from volumeCheckOnly
            totalHighPriority--; // Already counted
            bothChecks++;
            totalHighPriority++;
          } else {
            // Only market cap check qualified
            marketCapCheckOnly++;
            totalHighPriority++;
          }
        } catch (error) {
          log(`Error updating high_priority for record ${id} (market cap check): ${error.message}`, 'error');
        }
      }
      
      // Track skipped records (no valid data for either check)
      if (!volumeCheckQualifies && !marketCapCheckQualifies) {
        if ((avgDailyVolume === null || avgDailyVolume === 0) && 
            (mar_cap_rank === null || mar_cap_rank === undefined)) {
          skipped++;
        }
      }
      
      // Progress logging
      if ((i + 1) % progressInterval === 0) {
        const elapsed = ((Date.now() - startTime) / 1000).toFixed(1);
        log(`Progress: ${i + 1}/${records.length} records evaluated (${totalHighPriority} high priority) - ${elapsed}s elapsed`);
      }
    }
    
    const duration = ((Date.now() - startTime) / 1000).toFixed(2);
    log(`Phase 3 complete: ${records.length} records evaluated`);
    log(`  ✅ Total high priority: ${totalHighPriority}`);
    log(`  📊 Breakdown by check:`);
    log(`     - Volume Check only: ${volumeCheckOnly}`);
    log(`     - Market Cap Check only: ${marketCapCheckOnly}`);
    log(`     - Both checks: ${bothChecks}`);
    log(`  ⏭️  Skipped (no valid data): ${skipped}`);
    log(`  ⏱️  Duration: ${duration} seconds`);
    log('-'.repeat(60));
    
    return {
      totalEvaluated: records.length,
      totalHighPriority,
      volumeCheckOnly,
      marketCapCheckOnly,
      bothChecks,
      skipped
    };
    
  } catch (error) {
    log(`Error in high priority classification: ${error.message}`, 'error');
    throw error;
  }
};

// ============================================================================
// Main Orchestration Function (Phase 1.1)
// ============================================================================

/**
 * Phase 7: Main execution function
 * Orchestrates all phases of the market cap and volume high priority process
 * 
 * Execution order:
 * 1. Phase 2: Market Cap Fetch & Storage
 * 2. Phase 4: Market Cap Ranking
 * 3. Phase 5: Weekly Volume Fetch & Storage
 * 4. Phase 6: Volume Ranking
 * 5. Phase 3: High Priority Classification (after all rankings complete)
 * 
 * Idempotency (Phase 7.3):
 * - Safe to run multiple times
 * - Market cap and avg_volume updates overwrite old values
 * - Rankings recomputed from scratch each time
 * - No state stored outside stock_data table
 */
const run = async () => {
  const startTime = Date.now();
  const startTimestamp = moment.tz('America/New_York').format('YYYY-MM-DD HH:mm:ss EST');
  
  // Phase 7.2: Structured logging - Start of script
  log('Starting Market Cap & Volume High Priority script');
  log(`Execution start time: ${startTimestamp}`);
  log('='.repeat(60));
  
  // Track overall statistics for structured logging
  const executionStats = {
    startTime: startTimestamp,
    endTime: null,
    totalDuration: null,
    phases: {}
  };
  
  try {
    // Phase 7.1: Initialize and orchestrate all phases
    
    // Phase 2 - Market Cap Fetch & Storage
    log('Phase 2: Market Cap Fetch & Storage');
    const phase2Results = await fetchAndStoreMarketCaps();
    executionStats.phases.phase2 = {
      totalProcessed: phase2Results.totalProcessed,
      successful: phase2Results.successful,
      failed: phase2Results.failed,
      apiErrors: phase2Results.failed // Failed includes API errors
    };
    
    // Phase 4 - Market Cap Ranking (must execute before Phase 3)
    log('');
    log('Phase 4: Market Cap Ranking');
    const phase4Results = await recalculateMarketCapRanks();
    executionStats.phases.phase4 = {
      ranked: phase4Results.ranked,
      minRank: phase4Results.minRank,
      maxRank: phase4Results.maxRank,
      totalWithMarketCap: phase4Results.totalWithMarketCap
    };
    
    // Phase 5 - Weekly Volume Fetch & Storage
    log('');
    log('Phase 5: Weekly Volume Fetch & Storage');
    const phase5Results = await fetchAndStoreVolumes();
    executionStats.phases.phase5 = {
      totalProcessed: phase5Results.totalProcessed,
      successful: phase5Results.successful,
      failed: phase5Results.failed,
      apiErrors: phase5Results.failed // Failed includes API errors
    };
    
    // Phase 6 - Volume Ranking (must execute before Phase 3)
    log('');
    log('Phase 6: Volume Ranking');
    const phase6Results = await recalculateVolumeRanks();
    executionStats.phases.phase6 = {
      ranked: phase6Results.ranked,
      minRank: phase6Results.minRank,
      maxRank: phase6Results.maxRank,
      totalWithVolume: phase6Results.totalWithVolume
    };
    
    // Phase 3 - High Priority Classification
    // NOTE: Phase 3 executes after rankings (Phase 4 and Phase 6) are complete
    log('');
    log('Phase 3: High Priority Classification');
    await resetHighPriorityFlags();
    const phase3Results = await classifyHighPriorityStocks();
    executionStats.phases.phase3 = {
      totalEvaluated: phase3Results.totalEvaluated,
      totalHighPriority: phase3Results.totalHighPriority,
      volumeCheckOnly: phase3Results.volumeCheckOnly,
      marketCapCheckOnly: phase3Results.marketCapCheckOnly,
      bothChecks: phase3Results.bothChecks,
      skipped: phase3Results.skipped
    };
    
    // Phase 7.2: Structured logging - Final summary
    const totalDuration = ((Date.now() - startTime) / 1000).toFixed(2);
    const endTimestamp = moment.tz('America/New_York').format('YYYY-MM-DD HH:mm:ss EST');
    executionStats.endTime = endTimestamp;
    executionStats.totalDuration = parseFloat(totalDuration);
    
    log('='.repeat(60));
    log('SCRIPT EXECUTION COMPLETE');
    log('='.repeat(60));
    log(`Execution end time: ${endTimestamp}`);
    log(`Total execution time: ${totalDuration} seconds (${(totalDuration / 60).toFixed(2)} minutes)`);
    log('');
    log('PHASE SUMMARIES:');
    log('-'.repeat(60));
    
    // Phase 2 Summary
    log(`Phase 2 - Market Cap Fetch:`);
    log(`  ✅ Successful: ${phase2Results.successful}/${phase2Results.totalProcessed}`);
    log(`  ❌ Failed/Skipped: ${phase2Results.failed}`);
    log(`  📊 API Errors: Included in failed count`);
    
    // Phase 4 Summary
    log(`Phase 4 - Market Cap Ranking:`);
    log(`  ✅ Ranked: ${phase4Results.ranked} stocks`);
    log(`  📊 Rank range: ${phase4Results.minRank || 'N/A'} - ${phase4Results.maxRank || 'N/A'}`);
    log(`  📈 Total with market_cap: ${phase4Results.totalWithMarketCap}`);
    
    // Phase 5 Summary
    log(`Phase 5 - Volume Fetch:`);
    log(`  ✅ Successful: ${phase5Results.successful}/${phase5Results.totalProcessed}`);
    log(`  ❌ Failed/Skipped: ${phase5Results.failed}`);
    log(`  📊 API Errors: Included in failed count`);
    
    // Phase 6 Summary
    log(`Phase 6 - Volume Ranking:`);
    log(`  ✅ Ranked: ${phase6Results.ranked} stocks`);
    log(`  📊 Rank range: ${phase6Results.minRank || 'N/A'} - ${phase6Results.maxRank || 'N/A'}`);
    log(`  📈 Total with avg_volume: ${phase6Results.totalWithVolume}`);
    
    // Phase 3 Summary
    log(`Phase 3 - High Priority Classification:`);
    log(`  ✅ High Priority: ${phase3Results.totalHighPriority}/${phase3Results.totalEvaluated}`);
    log(`  📊 Breakdown:`);
    log(`     - Volume Check only: ${phase3Results.volumeCheckOnly}`);
    log(`     - Market Cap Check only: ${phase3Results.marketCapCheckOnly}`);
    log(`     - Both checks: ${phase3Results.bothChecks}`);
    log(`  ⏭️  Skipped: ${phase3Results.skipped}`);
    
    // Phase 7.2: Structured JSON log entry for monitoring/parsing
    const structuredLog = {
      event: 'market_cap_volume_script_complete',
      timestamp: endTimestamp,
      duration_seconds: parseFloat(totalDuration),
      phases: executionStats.phases
    };
    console.log('\n' + JSON.stringify(structuredLog, null, 2));
    
    log('='.repeat(60));
    log('✅ Script completed successfully');
    
    return executionStats;
    
  } catch (error) {
    // Phase 7.2: Enhanced error logging
    const errorTimestamp = moment.tz('America/New_York').format('YYYY-MM-DD HH:mm:ss EST');
    const errorDuration = ((Date.now() - startTime) / 1000).toFixed(2);
    
    log(`❌ Fatal error in script execution: ${error.message}`, 'error');
    log(`Error occurred at: ${errorTimestamp}`);
    log(`Execution duration before error: ${errorDuration} seconds`, 'error');
    log(`Stack trace: ${error.stack}`, 'error');
    
    // Phase 7.2: Structured error log
    const structuredErrorLog = {
      event: 'market_cap_volume_script_error',
      timestamp: errorTimestamp,
      duration_seconds: parseFloat(errorDuration),
      error: error.message,
      stack: error.stack,
      phases_completed: Object.keys(executionStats.phases)
    };
    console.error('\n' + JSON.stringify(structuredErrorLog, null, 2));
    
    throw error;
  } finally {
    // Phase 7.1: Ensure DB pool is closed on completion
    try {
      await pool.end();
      log('Database connection pool closed');
    } catch (closeError) {
      log(`Error closing database pool: ${closeError.message}`, 'warn');
    }
  }
};

// ============================================================================
// Script Entry Point
// ============================================================================

// Execute main function if run directly
if (require.main === module) {
  run()
    .then(() => {
      log('Script completed successfully');
      process.exit(0);
    })
    .catch(error => {
      log(`Script failed: ${error.message}`, 'error');
      process.exit(1);
    });
}

// Export functions for potential use in tests or other modules
module.exports = {
  getAllTickers,
  buildMassiveApiUrl,
  fetchMassiveApi,
  delay,
  log,
  run,
  // Phase 2 exports
  fetchMarketCap,
  updateMarketCap,
  fetchAndStoreMarketCaps,
  // Phase 3 exports
  resetHighPriorityFlags,
  classifyHighPriorityStocks,
  // Phase 4 exports
  recalculateMarketCapRanks,
  // Phase 5 exports
  fetchRecentWeekVolume,
  updateRecentWeekVolume,
  fetchAndStoreVolumes,
  // Phase 6 exports
  recalculateVolumeRanks,
  // Export constants for testing
  volumeThreshold,
  marketCapThreshold,
  REQUEST_DELAY,
  CONCURRENCY_LIMIT,
  MASSIVE_API_BASE_V2,
  MASSIVE_API_BASE_V3
};

