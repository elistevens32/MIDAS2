/**
 * Phase 2.1: Shared Polygon Data Ingestion Service
 * 
 * Single source of truth for Polygon API integration and data_snapshots insertion.
 * Used by:
 * - Phase 2 script (fetch-data-snapshots-futures.js)
 * - Phase 2-B worker (polygonBulkIngestWorker.js)
 * - Phase 4 provider (futuresDataIngestion.js)
 * 
 * Features:
 * - Polygon API calls with rate limiting (configurable, default 5 calls/minute)
 * - 60-day chunking strategy (prevents API 400 errors on large date ranges)
 * - Timestamp conversion (milliseconds → PostgreSQL TIMESTAMPTZ, EST timezone)
 * - OHLCV validation (high >= low, etc.)
 * - UPSERT logic with ON CONFLICT DO NOTHING (prevents duplicates)
 * - Resume support via symbol_processing_state table
 * - Error handling with retry logic and exponential backoff
 * - Progress tracking and logging
 */

require('dotenv').config();
const axios = require('axios');
const moment = require('moment-timezone');
const pool = require('../config/dbConfig');
const { logger } = require('../utils/logger');

const MASSIVE_API_KEY = process.env.MASSIVE_API_KEY;
const DEFAULT_RATE_LIMIT = parseInt(process.env.POLYGON_RATE_LIMIT_PER_MINUTE || '5', 10);
const DEFAULT_CHUNK_DAYS = 60; // 60-day chunks prevent Polygon API 400 errors
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_DELAY_MS = 5000; // 5 seconds base delay

/**
 * Rate limiter: Ensures we don't exceed Polygon API rate limits
 */
class RateLimiter {
  constructor(callsPerMinute = DEFAULT_RATE_LIMIT) {
    this.callsPerMinute = callsPerMinute;
    this.callTimes = [];
  }

  async waitIfNeeded() {
    const now = Date.now();
    const oneMinuteAgo = now - 60000;

    // Remove calls older than 1 minute
    this.callTimes = this.callTimes.filter(time => time > oneMinuteAgo);

    // If we're at the limit, wait until the oldest call is 1 minute old
    if (this.callTimes.length >= this.callsPerMinute) {
      const oldestCall = Math.min(...this.callTimes);
      const waitTime = 60000 - (now - oldestCall) + 100; // Add 100ms buffer
      
      if (waitTime > 0) {
        logger.info(`⏳ Rate limit: waiting ${Math.ceil(waitTime / 1000)}s before next API call`, {
          type: 'polygon_rate_limit_wait',
          waitTimeMs: waitTime,
          callsInLastMinute: this.callTimes.length
        });
        await new Promise(resolve => setTimeout(resolve, waitTime));
      }
    }

    // Record this call
    this.callTimes.push(Date.now());
  }
}

// Global rate limiter instance
const rateLimiter = new RateLimiter(DEFAULT_RATE_LIMIT);

/**
 * Map timeframe to Polygon API parameters
 * 
 * @param {string} timeframe - Timeframe string ('1m', '5m', '15m', '1h', 'daily')
 * @returns {Object} Object with multiplier and timespan
 */
function mapTimeframeToPolygonParams(timeframe) {
  const mapping = {
    '1m': { multiplier: 1, timespan: 'minute' },
    '5m': { multiplier: 5, timespan: 'minute' },
    '15m': { multiplier: 15, timespan: 'minute' },
    '1h': { multiplier: 1, timespan: 'hour' },
    'hourly': { multiplier: 1, timespan: 'hour' },
    'daily': { multiplier: 1, timespan: 'day' },
    'day': { multiplier: 1, timespan: 'day' }
  };

  const params = mapping[timeframe.toLowerCase()];
  if (!params) {
    throw new Error(`Unsupported timeframe: ${timeframe}. Supported: ${Object.keys(mapping).join(', ')}`);
  }

  return params;
}

/**
 * Chunk date range into smaller windows (default: 60 days)
 * 
 * @param {string|Date|moment.Moment} startDate - Start date
 * @param {string|Date|moment.Moment} endDate - End date
 * @param {number} chunkDays - Number of days per chunk (default: 60)
 * @returns {Array} Array of { start, end } objects (moment objects in EST)
 */
function chunkDateRange(startDate, endDate, chunkDays = DEFAULT_CHUNK_DAYS) {
  const start = moment.tz(startDate, 'America/New_York').startOf('day');
  const end = moment.tz(endDate, 'America/New_York').endOf('day');
  
  const chunks = [];
  let currentStart = start.clone();

  while (currentStart.isBefore(end) || currentStart.isSame(end, 'day')) {
    const currentEnd = moment.min(currentStart.clone().add(chunkDays - 1, 'days'), end);
    
    chunks.push({
      start: currentStart.clone(),
      end: currentEnd.clone()
    });

    currentStart = currentEnd.clone().add(1, 'day').startOf('day');
  }

  return chunks;
}

/**
 * Get last successful timestamp from symbol_processing_state table
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @returns {Promise<moment.Moment|null>} Last successful timestamp or null
 */
async function getLastSuccessfulTimestamp(symbol, timeframe) {
  try {
    const result = await pool.query(
      `SELECT last_successful_timestamp 
       FROM symbol_processing_state 
       WHERE symbol = $1 AND timeframe = $2`,
      [symbol, timeframe]
    );

    if (result.rows.length > 0 && result.rows[0].last_successful_timestamp) {
      return moment.tz(result.rows[0].last_successful_timestamp, 'America/New_York');
    }

    return null;
  } catch (error) {
    logger.error(`Error getting last successful timestamp for ${symbol}/${timeframe}:`, {
      type: 'polygon_get_last_timestamp_error',
      symbol,
      timeframe,
      error: error.message
    });
    return null;
  }
}

/**
 * Update symbol_processing_state after successful chunk
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @param {moment.Moment|Date|string} timestamp - Last successful timestamp
 */
async function updateProcessingState(symbol, timeframe, timestamp) {
  try {
    const timestampMoment = moment.tz(timestamp, 'America/New_York');
    const timestampTz = timestampMoment.toDate();

    await pool.query(
      `INSERT INTO symbol_processing_state (symbol, timeframe, last_successful_timestamp, last_updated)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (symbol, timeframe) 
       DO UPDATE SET 
         last_successful_timestamp = $3,
         last_updated = NOW()`,
      [symbol, timeframe, timestampTz]
    );
  } catch (error) {
    logger.error(`Error updating processing state for ${symbol}/${timeframe}:`, {
      type: 'polygon_update_processing_state_error',
      symbol,
      timeframe,
      error: error.message
    });
    // Don't throw - this is not critical for data ingestion
  }
}

/**
 * Convert Polygon API response bars to database format
 * 
 * @param {Array} polygonBars - Array of bar objects from Polygon API
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @returns {Array} Array of formatted bar objects ready for database insertion
 */
function convertPolygonBarsToDbFormat(polygonBars, symbol, timeframe) {
  if (!polygonBars || polygonBars.length === 0) {
    return [];
  }

  const formattedBars = [];

  for (const bar of polygonBars) {
    // Validate required fields
    if (!bar.t || bar.o === undefined || bar.h === undefined || bar.l === undefined || bar.c === undefined || !bar.v) {
      logger.warn(`Skipping invalid bar: missing required fields`, {
        type: 'polygon_invalid_bar',
        symbol,
        timeframe,
        bar: JSON.stringify(bar).substring(0, 200)
      });
      continue;
    }

    // Parse values
    const timestampMs = parseInt(bar.t, 10);
    const open = parseFloat(bar.o);
    const high = parseFloat(bar.h);
    const low = parseFloat(bar.l);
    const close = parseFloat(bar.c);
    const volume = parseInt(bar.v, 10);

    // Validate numeric values
    if (isNaN(timestampMs) || isNaN(open) || isNaN(high) || isNaN(low) || isNaN(close) || isNaN(volume)) {
      logger.warn(`Skipping bar with invalid numeric values`, {
        type: 'polygon_invalid_numeric',
        symbol,
        timeframe,
        timestamp: timestampMs
      });
      continue;
    }

    // Validate OHLCV integrity
    if (high < low || high < open || high < close || low > open || low > close) {
      logger.warn(`Skipping bar with invalid OHLCV values: high=${high}, low=${low}, open=${open}, close=${close}`, {
        type: 'polygon_invalid_ohlcv',
        symbol,
        timeframe,
        timestamp: timestampMs
      });
      continue;
    }

    // Convert timestamp to EST
    const timestampMoment = moment.tz(timestampMs, 'America/New_York');
    const timestampTz = timestampMoment.toDate();

    formattedBars.push({
      symbol,
      timeframe,
      timestamp: timestampTz,
      open,
      high,
      low,
      close,
      volume,
      source_timeframe: timeframe, // Mark as native timeframe
      from_date: timestampMoment.clone().startOf('day').toDate(),
      to_date: timestampMoment.clone().endOf('day').toDate()
    });
  }

  return formattedBars;
}

/**
 * UPSERT bars into data_snapshots table
 * 
 * @param {Array} bars - Array of formatted bar objects
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '1m', '5m')
 * @returns {Promise<Object>} Result with inserted count
 */
async function upsertBarsToDataSnapshots(bars, symbol, timeframe) {
  if (!bars || bars.length === 0) {
    return { inserted: 0, skipped: 0, errors: 0 };
  }

  let inserted = 0;
  let skipped = 0;
  let errors = 0;

  // Batch size for efficient insertion
  const BATCH_SIZE = 1000;

  for (let i = 0; i < bars.length; i += BATCH_SIZE) {
    const batch = bars.slice(i, i + BATCH_SIZE);

    try {
      // Use UNNEST for efficient batch insert
      const values = batch.map(bar => [
        bar.symbol,
        bar.timeframe,
        bar.timestamp,
        bar.open,
        bar.high,
        bar.low,
        bar.close,
        bar.volume,
        bar.source_timeframe,
        bar.from_date,
        bar.to_date
      ]);

      const result = await pool.query(
        `INSERT INTO data_snapshots (
          symbol, timeframe, timestamp, open, high, low, close, volume,
          source_timeframe, from_date, to_date
        )
        SELECT * FROM UNNEST(
          $1::varchar[], $2::varchar[], $3::timestamptz[],
          $4::numeric[], $5::numeric[], $6::numeric[], $7::numeric[], $8::bigint[],
          $9::varchar[], $10::date[], $11::date[]
        )
        ON CONFLICT (symbol, timeframe, timestamp) DO NOTHING`,
        [
          values.map(v => v[0]), // symbol
          values.map(v => v[1]), // timeframe
          values.map(v => v[2]), // timestamp
          values.map(v => v[3]), // open
          values.map(v => v[4]), // high
          values.map(v => v[5]), // low
          values.map(v => v[6]), // close
          values.map(v => v[7]), // volume
          values.map(v => v[8]), // source_timeframe
          values.map(v => v[9]), // from_date
          values.map(v => v[10])  // to_date
        ]
      );

      inserted += result.rowCount || batch.length;
    } catch (error) {
      logger.error(`Error inserting batch for ${symbol}/${timeframe}:`, {
        type: 'polygon_upsert_error',
        symbol,
        timeframe,
        batchSize: batch.length,
        error: error.message,
        stack: error.stack
      });
      errors += batch.length;
    }
  }

  return { inserted, skipped, errors };
}

/**
 * Fetch bars from Polygon API (without storing to database)
 * Used by Phase 2-B worker for Parquet-first ingestion
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} polygonTicker - Polygon ticker (e.g., 'ES1:COM', 'CL1:COM')
 * @param {string} timeframe - Timeframe ('1m', '5m', '15m', '1h', 'daily')
 * @param {string|Date|moment.Moment} startDate - Start date
 * @param {string|Date|moment.Moment} endDate - End date
 * @param {Object} options - Options
 * @param {boolean} options.returnBars - If true, returns bars array instead of inserting
 * @returns {Promise<Array>} Array of formatted bar objects
 */
async function fetchBars(symbol, polygonTicker, timeframe, startDate, endDate, options = {}) {
  const { returnBars = true } = options;

  if (!returnBars) {
    throw new Error('fetchBars() requires returnBars=true option');
  }

  // Map timeframe to Polygon API parameters
  const { multiplier, timespan } = mapTimeframeToPolygonParams(timeframe);

  // Format dates
  const startMoment = moment.tz(startDate, 'America/New_York').startOf('day');
  const endMoment = moment.tz(endDate, 'America/New_York').endOf('day');
  const startDateStr = startMoment.format('YYYY-MM-DD');
  const endDateStr = endMoment.format('YYYY-MM-DD');

  // Build Polygon API URL
  const url = `https://api.polygon.io/v2/aggs/ticker/${polygonTicker}/range/${multiplier}/${timespan}/${startDateStr}/${endDateStr}?adjusted=true&sort=asc&limit=50000&apiKey=${MASSIVE_API_KEY}`;

  let retries = 0;
  const maxRetries = options.maxRetries || DEFAULT_MAX_RETRIES;

  while (retries <= maxRetries) {
    try {
      // Rate limiting
      await rateLimiter.waitIfNeeded();

      logger.info(`📡 Fetching ${timeframe} bars from Polygon API: ${symbol} (${polygonTicker})`, {
        type: 'polygon_fetch_bars',
        symbol,
        polygonTicker,
        timeframe,
        startDate: startDateStr,
        endDate: endDateStr
      });

      const response = await axios.get(url, {
        timeout: 30000 // 30 second timeout
      });

      // Check response status
      if (response.data.status === 'OK') {
        if (response.data.resultsCount === 0 || !response.data.results || response.data.results.length === 0) {
          logger.warn(`No data available for ${symbol} (${polygonTicker}) in date range`, {
            type: 'polygon_no_data',
            symbol,
            polygonTicker,
            timeframe,
            startDate: startDateStr,
            endDate: endDateStr
          });
          return [];
        }

        const bars = response.data.results || [];
        logger.info(`✅ Received ${bars.length} bars for ${symbol} (${polygonTicker})`, {
          type: 'polygon_fetch_success',
          symbol,
          polygonTicker,
          timeframe,
          barCount: bars.length
        });

        // Store raw response in options for callback
        if (options.saveRawResponse) {
          options.rawResponse = response.data;
        }

        // Convert to database format
        return convertPolygonBarsToDbFormat(bars, symbol, timeframe);
      } else {
        throw new Error(`Polygon API returned error status: ${response.data.status} - ${response.data.message || 'Unknown error'}`);
      }
    } catch (error) {
      // Handle rate limiting (429)
      if (error.response && error.response.status === 429) {
        const retryDelay = DEFAULT_RETRY_DELAY_MS * Math.pow(2, retries); // Exponential backoff
        
        logger.warn(`Rate limit hit for ${symbol} (${polygonTicker}), retrying in ${retryDelay}ms...`, {
          type: 'polygon_rate_limit_retry',
          symbol,
          polygonTicker,
          retry: retries + 1,
          maxRetries
        });

        if (retries < maxRetries) {
          await new Promise(resolve => setTimeout(resolve, retryDelay));
          retries++;
          continue;
        }
      }

      // Handle 404 - Ticker not found (don't retry)
      if (error.response && error.response.status === 404) {
        const errorMessage = error.response.data?.error || error.response.data?.message || 'Not Found';
        logger.error(`❌ Polygon API: Ticker not found for ${symbol} (${polygonTicker}): ${errorMessage}`, {
          type: 'polygon_ticker_not_found',
          symbol,
          polygonTicker,
          status: 404,
          errorMessage,
          troubleshooting: {
            possibleCauses: [
              'API key may not have access to futures data - check your Polygon.io subscription plan',
              `Ticker format "${polygonTicker}" may be incorrect for this date range`,
              'Ticker may not exist in Polygon database for the requested date range',
              'Historical data may not be available for this symbol/timeframe combination'
            ],
            suggestions: [
              'Verify your Polygon.io subscription includes futures data access',
              `Check if ${polygonTicker} is the correct ticker format for ${symbol}`,
              'Try a more recent date range to test if ticker exists',
              'Verify ticker format in Polygon.io documentation or dashboard'
            ]
          }
        });
        
        // Throw a helpful error immediately (don't retry 404s)
        const helpfulError = new Error(
          `Polygon API: Ticker "${polygonTicker}" not found (404). ` +
          `Possible causes: API key lacks futures access, ticker format incorrect, or data unavailable for this date range. ` +
          `Check your Polygon.io subscription plan and ticker format.`
        );
        helpfulError.statusCode = 404;
        helpfulError.symbol = symbol;
        helpfulError.polygonTicker = polygonTicker;
        throw helpfulError;
      }

      // Handle 403 - Forbidden (API key issue or subscription tier limitation)
      if (error.response && error.response.status === 403) {
        const errorData = error.response.data || {};
        const errorMessage = errorData.message || errorData.error || 'Access forbidden';
        const isHistoricalDataLimit = errorMessage.toLowerCase().includes('data timeframe') || 
                                      errorMessage.toLowerCase().includes('plan doesn\'t include') ||
                                      errorData.status === 'NOT_AUTHORIZED';
        
        logger.error(`❌ Polygon API: Access forbidden for ${symbol} (${polygonTicker}). ${errorMessage}`, {
          type: 'polygon_forbidden',
          symbol,
          polygonTicker,
          status: 403,
          statusText: error.response.statusText,
          message: errorMessage,
          errorData: errorData,
          isHistoricalDataLimit: isHistoricalDataLimit,
          startDate: startDateStr,
          endDate: endDateStr
        });
        
        // Provide specific error message based on the issue
        let helpfulMessage;
        if (isHistoricalDataLimit) {
          helpfulMessage = `Polygon API: Subscription plan limitation (403). Your plan doesn't include historical data from ${startDateStr}. ` +
                          `Polygon.io subscription plans typically limit historical data access (e.g., Starter plan: 2 years, Developer: 5 years). ` +
                          `Try using a more recent date range (e.g., --from 2023-01-01) or upgrade your plan at https://polygon.io/pricing`;
        } else {
          helpfulMessage = `Polygon API: Access forbidden (403). Your API key may not have access to futures data. ` +
                          `Please verify your Polygon.io subscription plan includes futures market data access. ` +
                          `Error: ${errorMessage}`;
        }
        
        const forbiddenError = new Error(helpfulMessage);
        forbiddenError.statusCode = 403;
        forbiddenError.isHistoricalDataLimit = isHistoricalDataLimit;
        throw forbiddenError;
      }

      // Handle other errors
      if (error.response) {
        logger.error(`Polygon API error for ${symbol} (${polygonTicker}): ${error.response.status}`, {
          type: 'polygon_api_error',
          symbol,
          polygonTicker,
          status: error.response.status,
          statusText: error.response.statusText,
          data: error.response.data
        });
      } else {
        logger.error(`Error fetching bars for ${symbol} (${polygonTicker}): ${error.message}`, {
          type: 'polygon_fetch_error',
          symbol,
          polygonTicker,
          error: error.message
        });
      }

      if (retries >= maxRetries) {
        throw error;
      }

      // Retry with exponential backoff (only for non-404, non-403 errors)
      const retryDelay = DEFAULT_RETRY_DELAY_MS * Math.pow(2, retries);
      await new Promise(resolve => setTimeout(resolve, retryDelay));
      retries++;
    }
  }

  return [];
}

/**
 * Fetch and store bars for a symbol/timeframe/date range
 * Main function used by Phase 2 script and Phase 4 provider
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @param {string} polygonTicker - Polygon ticker (e.g., 'ES1:COM', 'CL1:COM')
 * @param {string} timeframe - Timeframe ('1m', '5m', '15m', '1h', 'daily')
 * @param {string|Date|moment.Moment} startDate - Start date
 * @param {string|Date|moment.Moment} endDate - End date
 * @param {Object} options - Options
 * @param {number} options.chunkDays - Days per chunk (default: 60)
 * @param {boolean} options.skipIfExists - Skip if data already exists (default: false)
 * @param {boolean} options.resume - Resume from last successful timestamp (default: true)
 * @returns {Promise<Object>} Result with statistics
 */
async function fetchAndStoreBars(symbol, polygonTicker, timeframe, startDate, endDate, options = {}) {
  const {
    chunkDays = DEFAULT_CHUNK_DAYS,
    skipIfExists = false,
    resume = true,
    onChunkProgress = null, // Optional callback: (currentChunk, totalChunks, stats) => void
    onChunkComplete = null, // Optional callback: (chunkIndex, result) => void
    onRawData = null        // Optional callback: (startDate, endDate, rawResponse) => void
  } = options;

  // Check for resume point
  let actualStartDate = moment.tz(startDate, 'America/New_York').startOf('day');
  if (resume) {
    const lastTimestamp = await getLastSuccessfulTimestamp(symbol, timeframe);
    if (lastTimestamp && lastTimestamp.isAfter(actualStartDate)) {
      logger.info(`Resuming ${symbol}/${timeframe} from ${lastTimestamp.format('YYYY-MM-DD')}`, {
        type: 'polygon_resume',
        symbol,
        timeframe,
        resumeFrom: lastTimestamp.format('YYYY-MM-DD')
      });
      actualStartDate = lastTimestamp.clone().add(1, 'day').startOf('day');
    }
  }

  const endMoment = moment.tz(endDate, 'America/New_York').endOf('day');

  // Chunk date range
  const chunks = chunkDateRange(actualStartDate, endMoment, chunkDays);

  logger.info(`Processing ${symbol}/${timeframe}: ${chunks.length} chunks from ${actualStartDate.format('YYYY-MM-DD')} to ${endMoment.format('YYYY-MM-DD')}`, {
    type: 'polygon_fetch_start',
    symbol,
    polygonTicker,
    timeframe,
    chunkCount: chunks.length,
    startDate: actualStartDate.format('YYYY-MM-DD'),
    endDate: endMoment.format('YYYY-MM-DD')
  });

  let totalInserted = 0;
  let totalSkipped = 0;
  let totalErrors = 0;
  let lastSuccessfulTimestamp = null;
  let stoppedEarly = false;
  let stopReason = null;

  // Process each chunk
  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const chunkStartStr = chunk.start.format('YYYY-MM-DD');
    const chunkEndStr = chunk.end.format('YYYY-MM-DD');

    logger.info(`Processing chunk ${i + 1}/${chunks.length}: ${chunkStartStr} to ${chunkEndStr}`, {
      type: 'polygon_chunk_start',
      symbol,
      timeframe,
      chunk: i + 1,
      totalChunks: chunks.length,
      startDate: chunkStartStr,
      endDate: chunkEndStr
    });

    try {
      // Fetch bars
      const fetchOptions = { returnBars: true, saveRawResponse: !!onRawData };
      const bars = await fetchBars(symbol, polygonTicker, timeframe, chunk.start, chunk.end, fetchOptions);
      
      // Save raw API response if callback provided
      if (onRawData && fetchOptions.rawResponse) {
        onRawData(chunk.start, chunk.end, fetchOptions.rawResponse);
      }

      if (bars.length === 0) {
        logger.warn(`No bars returned for chunk ${i + 1}/${chunks.length}`, {
          type: 'polygon_chunk_no_bars',
          symbol,
          timeframe,
          chunk: i + 1
        });
        continue;
      }

      // Store bars
      const result = await upsertBarsToDataSnapshots(bars, symbol, timeframe);
      totalInserted += result.inserted;
      totalSkipped += result.skipped;
      totalErrors += result.errors;

      // Call progress callback if provided
      if (onChunkProgress) {
        onChunkProgress(i + 1, chunks.length, {
          inserted: result.inserted,
          skipped: result.skipped,
          errors: result.errors
        });
      }

      // Update last successful timestamp
      if (bars.length > 0) {
        const lastBar = bars[bars.length - 1];
        lastSuccessfulTimestamp = moment.tz(lastBar.timestamp, 'America/New_York');
        await updateProcessingState(symbol, timeframe, lastSuccessfulTimestamp);
      }

      // Call chunk complete callback if provided
      if (onChunkComplete) {
        onChunkComplete(i, {
          inserted: result.inserted,
          skipped: result.skipped,
          errors: result.errors,
          barCount: bars.length
        });
      }

      logger.info(`✅ Chunk ${i + 1}/${chunks.length} completed: ${result.inserted} inserted, ${result.skipped} skipped`, {
        type: 'polygon_chunk_complete',
        symbol,
        timeframe,
        chunk: i + 1,
        inserted: result.inserted,
        skipped: result.skipped,
        errors: result.errors
      });
    } catch (error) {
      logger.error(`❌ Error processing chunk ${i + 1}/${chunks.length}: ${error.message}`, {
        type: 'polygon_chunk_error',
        symbol,
        timeframe,
        chunk: i + 1,
        error: error.message,
        statusCode: error.statusCode
      });
      totalErrors++;
      
      // Stop processing immediately for permanent errors (404, 403)
      // These errors will occur for all chunks, so no point continuing
      if (error.statusCode === 404 || error.statusCode === 403) {
        const remainingChunks = chunks.length - (i + 1);
        stoppedEarly = true;
        stopReason = error.message;
        logger.error(`🛑 Stopping chunk processing early due to permanent error (${error.statusCode}). ${remainingChunks} remaining chunks will also fail.`, {
          type: 'polygon_stopped_early',
          symbol,
          timeframe,
          polygonTicker,
          statusCode: error.statusCode,
          processedChunks: i + 1,
          remainingChunks,
          error: error.message
        });
        
        // Break out of loop - don't process remaining chunks
        break;
      }
      // For transient errors, continue with next chunk
    }
  }

  // Log completion message
  const completionMessage = stoppedEarly 
    ? `⚠️  Stopped early ${symbol}/${timeframe}: ${totalInserted} inserted, ${totalSkipped} skipped, ${totalErrors} errors (${stopReason})`
    : `✅ Completed ${symbol}/${timeframe}: ${totalInserted} inserted, ${totalSkipped} skipped, ${totalErrors} errors`;
    
  logger.info(completionMessage, {
    type: 'polygon_fetch_complete',
    symbol,
    polygonTicker,
    timeframe,
    totalInserted,
    totalSkipped,
    totalErrors,
    chunkCount: chunks.length,
    stoppedEarly: stoppedEarly,
    stopReason: stopReason
  });

  return {
    symbol,
    timeframe,
    totalInserted,
    totalSkipped,
    totalErrors,
    chunkCount: chunks.length,
    lastSuccessfulTimestamp: lastSuccessfulTimestamp ? lastSuccessfulTimestamp.toDate() : null
  };
}

module.exports = {
  fetchAndStoreBars,
  fetchBars,
  chunkDateRange,
  getLastSuccessfulTimestamp,
  updateProcessingState,
  mapTimeframeToPolygonParams,
  convertPolygonBarsToDbFormat,
  upsertBarsToDataSnapshots
};

