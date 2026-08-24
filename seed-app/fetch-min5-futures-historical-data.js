/**
 * Fetch 5-Minute Futures Historical Data from Polygon API
 * 
 * This script:
 * 1. Queries all records from the 'futures' table
 * 2. For each future, fetches 5-minute bar data from Polygon API (5 years back)
 * 3. Stores data in 'min5_massive_future_history' table
 * 
 * Usage:
 *   # Fetch all futures (default: 5 years back)
 *   node scripts/fetch-min5-futures-historical-data.js
 * 
 *   # Fetch specific ticker with custom date range
 *   node scripts/fetch-min5-futures-historical-data.js --ticker ES --from 2024-12-01 --to 2025-03-31
 * 
 *   # Fetch specific ticker (default: 5 years back)
 *   node scripts/fetch-min5-futures-historical-data.js --ticker ES
 * 
 * Command-line Arguments:
 *   --ticker <SYMBOL>  - Specific ticker to fetch (e.g., "ES", "NQ")
 *   --from <YYYY-MM-DD> - Start date (default: 5 years ago)
 *   --to <YYYY-MM-DD>   - End date (default: yesterday)
 * 
 * Environment Variables Required:
 *   - MASSIVE_API_KEY: Polygon.io API key
 *   - DB_USER, DB_HOST, DB_NAME, DB_PASSWORD, DB_PORT: Database connection
 */

require('dotenv').config();
const pool = require('../config/dbConfig');
const axios = require('axios');
const moment = require('moment-timezone');
const { logger } = require('../utils/logger');

const MASSIVE_API_KEY = process.env.MASSIVE_API_KEY;
const REQUEST_DELAY = 1000; // 1 second delay between requests (Polygon rate limits)
const HISTORICAL_LOOKBACK_YEARS = 5; // Fetch 5 years of historical data
const MAX_CONCURRENT_REQUESTS = 5; // Process 5 futures in parallel

/**
 * Fetch 5-minute aggregates from Polygon API for a futures contract
 * 
 * @param {string} ticker - Futures ticker symbol (e.g., "ES", "NQ", "ESZ2024")
 * @param {string} startDate - Start date in YYYY-MM-DD format
 * @param {string} endDate - End date in YYYY-MM-DD format
 * @returns {Promise<Array|null>} Array of bar data or null on error
 */
async function fetchMin5FuturesData(ticker, startDate, endDate) {
  const url = `https://api.polygon.io/v2/aggs/ticker/${ticker}/range/5/minute/${startDate}/${endDate}?adjusted=true&sort=asc&limit=50000&apiKey=${MASSIVE_API_KEY}`;
  
  try {
    logger.info(`📡 Fetching 5-minute futures data from Polygon API for ${ticker}...`, {
      type: 'polygon_futures_api_request',
      ticker,
      startDate,
      endDate,
      url: url.replace(MASSIVE_API_KEY, '***REDACTED***')
    });

    const response = await axios.get(url, {
      timeout: 30000 // 30 second timeout
    });

    // Check response status
    if (response.data.status === 'OK') {
      if (response.data.resultsCount === 0 || !response.data.results || response.data.results.length === 0) {
        logger.warn(`⚠️  No data available for ${ticker} in date range ${startDate} to ${endDate}`, {
          type: 'polygon_futures_no_data',
          ticker,
          startDate,
          endDate,
          resultsCount: response.data.resultsCount || 0,
          responseStatus: response.data.status
        });
        return [];
      }

      const results = response.data.results || [];
      logger.info(`✅ Received ${results.length} 5-minute bars for ${ticker}`, {
        type: 'polygon_futures_api_response',
        ticker,
        recordCount: results.length,
        startDate,
        endDate
      });

      return results;
    } else {
      // Log full response for debugging
      logger.error(`❌ Polygon API returned error status for ${ticker}: ${response.data.status}`, {
        type: 'polygon_futures_api_error',
        ticker,
        status: response.data.status,
        message: response.data.message || 'Unknown error',
        fullResponse: JSON.stringify(response.data).substring(0, 500) // First 500 chars for debugging
      });
      return null;
    }
  } catch (error) {
    if (error.response) {
      // API returned error response
      logger.error(`❌ Polygon API error for ${ticker}: ${error.response.status} ${error.response.statusText}`, {
        type: 'polygon_futures_api_error',
        ticker,
        status: error.response.status,
        statusText: error.response.statusText,
        data: error.response.data
      });

      // Handle rate limiting (429)
      if (error.response.status === 429) {
        logger.warn(`⚠️  Rate limit hit for ${ticker}, will retry after delay`, {
          type: 'polygon_futures_rate_limit',
          ticker
        });
        // Return null to indicate retry needed
        return null;
      }

      // Handle 403 Forbidden (invalid API key or plan)
      if (error.response.status === 403) {
        logger.error(`❌ Forbidden access for ${ticker}. Check API key and plan permissions.`, {
          type: 'polygon_futures_forbidden',
          ticker
        });
        throw new Error('Polygon API access forbidden. Check API key and plan permissions.');
      }
    } else if (error.request) {
      // Request made but no response
      logger.error(`❌ No response from Polygon API for ${ticker}: ${error.message}`, {
        type: 'polygon_futures_network_error',
        ticker,
        error: error.message
      });
    } else {
      // Error in request setup
      logger.error(`❌ Error setting up request for ${ticker}: ${error.message}`, {
        type: 'polygon_futures_request_error',
        ticker,
        error: error.message
      });
    }

    return null;
  }
}

/**
 * Insert futures historical data into database
 * 
 * Matches the exact structure required by Run Engine (see Algo-Trading-Engine-Starter-Kit.md):
 * - future_id (UUID) - Links to futures table
 * - trade_date (TIMESTAMP WITH TIME ZONE) - Bar date/time in EST
 * - timestamp (BIGINT) - Unix timestamp in milliseconds (for Run Engine compatibility)
 * - formatted_timestamp (VARCHAR) - Human-readable timestamp
 * - open, high, low, close (NUMERIC) - OHLC prices (NOT NULL)
 * - volume (INTEGER) - Trading volume (NOT NULL)
 * - vw (NUMERIC) - Volume weighted average price
 * - num_trades (INTEGER) - Number of trades
 * - ticker (VARCHAR) - Futures ticker symbol
 * - trading_hours (VARCHAR) - Trading session (regular/extended)
 * 
 * Note: Table structure should match min5_massive_stock_history but with future_id instead of stock_id
 * 
 * @param {string} futureId - UUID of future record
 * @param {string} ticker - Futures ticker symbol
 * @param {Array} bars - Array of bar data from Polygon API
 * @returns {Promise<Object>} Insert result with counts
 */
async function insertFuturesHistory(futureId, ticker, bars) {
  if (!bars || bars.length === 0) {
    return { inserted: 0, skipped: 0, errors: 0 };
  }

  let inserted = 0;
  let skipped = 0;
  let errors = 0;

  // Check for existing data in batch (avoid duplicate inserts)
  // Polygon API returns timestamps in milliseconds
  const firstTimestamp = bars[0].t;
  const lastTimestamp = bars[bars.length - 1].t;
  
  const existingData = await pool.query(`
    SELECT timestamp 
    FROM min5_massive_future_history 
    WHERE future_id = $1 
      AND timestamp >= $2 
      AND timestamp <= $3
  `, [futureId, firstTimestamp, lastTimestamp]);

  const existingTimestamps = new Set(
    existingData.rows.map(row => row.timestamp ? row.timestamp.toString() : '')
  );

  // Prepare batch insert (batch size: 1000 records)
  const BATCH_SIZE = 1000;

  // Process in batches
  for (let i = 0; i < bars.length; i += BATCH_SIZE) {
    const batch = bars.slice(i, i + BATCH_SIZE);
    const values = [];

    for (const bar of batch) {
      // Skip if already exists
      const timestamp = bar.t; // Polygon API returns Unix timestamp in milliseconds
      if (existingTimestamps.has(timestamp.toString())) {
        skipped++;
        continue;
      }

      // Validate required fields (Run Engine requires all OHLCV fields)
      const open = parseFloat(bar.o);
      const high = parseFloat(bar.h);
      const low = parseFloat(bar.l);
      const close = parseFloat(bar.c);
      const volume = parseInt(bar.v || 0, 10);

      // Skip bars with invalid data (Run Engine requires valid OHLCV)
      if (isNaN(open) || isNaN(high) || isNaN(low) || isNaN(close) || volume <= 0) {
        logger.warn(`⚠️  Skipping bar with invalid data for ${ticker}:`, {
          type: 'futures_invalid_bar',
          ticker,
          timestamp,
          open, high, low, close, volume
        });
        skipped++;
        continue;
      }

      // Convert timestamp to EST date/time (for trade_date field)
      // Polygon timestamps are in milliseconds, convert to moment
      const barDate = moment.tz(timestamp, 'America/New_York');
      const tradeDate = barDate.toDate(); // TIMESTAMP WITH TIME ZONE

      // Format timestamp string (for formatted_timestamp field)
      const formattedTimestamp = barDate.format('YYYY-MM-DD HH:mm:ss');

      // Extract trading hours (regular market: 9:30 AM - 4:00 PM EST)
      const hour = barDate.hour();
      const minute = barDate.minute();
      const tradingHours = (hour > 9 || (hour === 9 && minute >= 30)) && hour < 16 
        ? 'regular' 
        : 'extended';

      // Volume weighted average price (use Polygon's vw if available, otherwise close)
      const vw = parseFloat(bar.vw || close);
      
      // Number of trades (Polygon returns 'n' field)
      const numTrades = parseInt(bar.n || 0, 10);

      // Store data in exact format required by Run Engine
      // Structure matches min5_massive_stock_history table (see Algo-Trading-Engine-Starter-Kit.md)
      values.push([
        futureId,              // future_id (UUID)
        tradeDate,             // trade_date (TIMESTAMP WITH TIME ZONE)
        timestamp,             // timestamp (BIGINT) - Unix milliseconds for Run Engine
        formattedTimestamp,    // formatted_timestamp (VARCHAR)
        open,                  // open (NUMERIC) - NOT NULL
        high,                  // high (NUMERIC) - NOT NULL
        low,                   // low (NUMERIC) - NOT NULL
        close,                 // close (NUMERIC) - NOT NULL
        volume,                // volume (INTEGER) - NOT NULL
        vw,                    // vw (NUMERIC) - Volume weighted average price
        numTrades,             // num_trades (INTEGER)
        ticker,                // ticker (VARCHAR) - For reference
        tradingHours           // trading_hours (VARCHAR) - regular/extended
      ]);
    }

    // Insert batch
    if (values.length > 0) {
      try {
        // Use unnest for efficient batch insert
        // Structure matches min5_massive_stock_history (see Algo-Trading-Engine-Starter-Kit.md)
        // Note: If table has price_bucket field, we need to handle it. Otherwise use standard structure.
        // Check if table has price_bucket by attempting insert with standard structure first
        
        try {
          // Try standard structure first (matching Run Engine requirements)
          await pool.query(`
            INSERT INTO min5_massive_future_history (
              future_id, trade_date, timestamp, formatted_timestamp,
              open, high, low, close, volume, vw, num_trades, ticker, trading_hours
            )
            SELECT * FROM UNNEST(
              $1::uuid[], $2::timestamp with time zone[], $3::bigint[], $4::text[],
              $5::numeric[], $6::numeric[], $7::numeric[], $8::numeric[],
              $9::integer[], $10::numeric[], $11::integer[], $12::text[], $13::text[]
            )
            ON CONFLICT DO NOTHING
          `, [
            values.map(v => v[0]), // future_id
            values.map(v => v[1]), // trade_date (TIMESTAMP WITH TIME ZONE)
            values.map(v => v[2]), // timestamp (BIGINT) - Unix milliseconds
            values.map(v => v[3]), // formatted_timestamp
            values.map(v => v[4]), // open
            values.map(v => v[5]), // high
            values.map(v => v[6]), // low
            values.map(v => v[7]), // close
            values.map(v => v[8]), // volume
            values.map(v => v[9]), // vw
            values.map(v => v[10]), // num_trades
            values.map(v => v[11]), // ticker
            values.map(v => v[12])  // trading_hours
          ]);
        } catch (error) {
          // If error suggests price_bucket is required, try with price_bucket
          if (error.message.includes('price_bucket') || error.message.includes('null value')) {
            logger.warn(`⚠️  Table requires price_bucket field, using close price as price_bucket for ${ticker}`, {
              type: 'futures_price_bucket_fallback',
              ticker,
              error: error.message
            });
            
            // Insert with price_bucket (using close price)
            await pool.query(`
              INSERT INTO min5_massive_future_history (
                future_id, trade_date, price_bucket, volume, ticker,
                vw, open, close, high, low, num_trades, timestamp, formatted_timestamp, trading_hours
              )
              SELECT * FROM UNNEST(
                $1::uuid[], $2::timestamp with time zone[], $3::numeric[], $4::bigint[], $5::text[],
                $6::numeric[], $7::numeric[], $8::numeric[], $9::numeric[], $10::numeric[],
                $11::integer[], $12::bigint[], $13::text[], $14::text[]
              )
              ON CONFLICT DO NOTHING
            `, [
              values.map(v => v[0]), // future_id
              values.map(v => v[1]), // trade_date
              values.map(v => v[7]), // price_bucket (using close price)
              values.map(v => v[8]), // volume
              values.map(v => v[11]), // ticker
              values.map(v => v[9]), // vw
              values.map(v => v[4]), // open
              values.map(v => v[7]), // close
              values.map(v => v[5]), // high
              values.map(v => v[6]), // low
              values.map(v => v[10]), // num_trades
              values.map(v => v[2]), // timestamp
              values.map(v => v[3]), // formatted_timestamp
              values.map(v => v[12]) // trading_hours
            ]);
          } else {
            throw error;
          }
        }

        inserted += values.length;
      } catch (error) {
        logger.error(`❌ Error inserting batch for ${ticker}: ${error.message}`, {
          type: 'futures_history_insert_error',
          ticker,
          futureId,
          batchSize: values.length,
          error: error.message,
          stack: error.stack
        });
        errors += values.length;
      }
    }
  }

  return { inserted, skipped, errors };
}

/**
 * Update futures table with last processed date
 * 
 * @param {string} futureId - UUID of future record
 * @param {Date} lastDate - Last date processed
 */
async function updateFuturesLastDate(futureId, lastDate) {
  try {
    await pool.query(`
      UPDATE futures 
      SET min5_last_date = $1, min5_processed = true
      WHERE id = $2
    `, [lastDate, futureId]);
  } catch (error) {
    logger.error(`❌ Error updating last date for future ${futureId}: ${error.message}`, {
      type: 'futures_update_last_date_error',
      futureId,
      error: error.message
    });
  }
}

/**
 * Process a single future contract
 * 
 * @param {Object} future - Future record from database
 * @param {Object} [options] - Optional date range override
 * @param {string} [options.startDate] - Start date in YYYY-MM-DD format
 * @param {string} [options.endDate] - End date in YYYY-MM-DD format
 * @returns {Promise<Object>} Processing result
 */
async function processFuture(future, options = {}) {
  const { id: futureId, ticker, symbol } = future;

  logger.info(`🔄 Processing future: ${ticker} (${symbol})`, {
    type: 'futures_processing_start',
    futureId,
    ticker,
    symbol
  });

  try {
    // Use provided date range or calculate default (5 years back from today)
    let startDate, endDate;
    
    if (options.startDate && options.endDate) {
      startDate = moment.tz(options.startDate, 'America/New_York').startOf('day');
      endDate = moment.tz(options.endDate, 'America/New_York').endOf('day');
    } else {
      endDate = moment.tz('America/New_York').subtract(1, 'day'); // Yesterday (most recent complete day)
      startDate = endDate.clone().subtract(HISTORICAL_LOOKBACK_YEARS, 'years').startOf('day');
    }

    const startDateStr = startDate.format('YYYY-MM-DD');
    const endDateStr = endDate.format('YYYY-MM-DD');

    // Use symbol if available, otherwise use ticker
    // Note: Polygon may require contract-specific symbols (e.g., "ESZ2024" for December contract)
    // or may accept base symbols (e.g., "ES"). You may need to adjust based on your data.
    const polygonTicker = symbol || ticker;

    // Fetch data from Polygon API
    let bars = await fetchMin5FuturesData(polygonTicker, startDateStr, endDateStr);

    // Retry once if rate limited
    if (bars === null) {
      logger.warn(`⏳ Waiting 5 seconds before retry for ${ticker}...`, {
        type: 'futures_retry_wait',
        ticker
      });
      await new Promise(resolve => setTimeout(resolve, 5000));
      bars = await fetchMin5FuturesData(polygonTicker, startDateStr, endDateStr);
    }

    if (bars === null || bars.length === 0) {
      logger.warn(`⚠️  No data available for ${ticker} (${polygonTicker})`, {
        type: 'futures_no_data',
        ticker,
        polygonTicker,
        startDate: startDateStr,
        endDate: endDateStr
      });
      return { success: false, ticker, reason: 'no_data' };
    }

    // Insert data into database
    const result = await insertFuturesHistory(futureId, ticker, bars);

    // Update last processed date (for incremental updates)
    // Use most recent bar's timestamp converted to EST date
    if (result.inserted > 0) {
      const lastBar = bars[bars.length - 1];
      const lastTimestamp = lastBar.t; // Unix milliseconds from Polygon
      const lastDate = moment.tz(lastTimestamp, 'America/New_York').toDate();
      await updateFuturesLastDate(futureId, lastDate);
      
      logger.info(`✅ Updated min5_last_date for ${ticker}: ${moment.tz(lastTimestamp, 'America/New_York').format('YYYY-MM-DD HH:mm:ss')}`, {
        type: 'futures_last_date_updated',
        futureId,
        ticker,
        lastDate: moment.tz(lastTimestamp, 'America/New_York').format('YYYY-MM-DD')
      });
    }

    logger.info(`✅ Completed processing ${ticker}: ${result.inserted} inserted, ${result.skipped} skipped, ${result.errors} errors`, {
      type: 'futures_processing_complete',
      futureId,
      ticker,
      inserted: result.inserted,
      skipped: result.skipped,
      errors: result.errors
    });

    return {
      success: true,
      ticker,
      inserted: result.inserted,
      skipped: result.skipped,
      errors: result.errors
    };

  } catch (error) {
    logger.error(`❌ Error processing future ${ticker}: ${error.message}`, {
      type: 'futures_processing_error',
      futureId,
      ticker,
      error: error.message,
      stack: error.stack
    });

    return {
      success: false,
      ticker,
      reason: 'error',
      error: error.message
    };
  }
}

/**
 * Parse command-line arguments
 * 
 * @returns {Object} Parsed arguments
 */
function parseCommandLineArgs() {
  const args = process.argv.slice(2);
  const parsed = {
    ticker: null,
    from: null,
    to: null
  };

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--ticker' && i + 1 < args.length) {
      parsed.ticker = args[i + 1];
      i++;
    } else if (args[i] === '--from' && i + 1 < args.length) {
      parsed.from = args[i + 1];
      i++;
    } else if (args[i] === '--to' && i + 1 < args.length) {
      parsed.to = args[i + 1];
      i++;
    }
  }

  return parsed;
}

/**
 * Main execution function
 */
async function main() {
  // Display usage if help requested (check before any other processing)
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('\n📖 Usage:');
    console.log('  node scripts/fetch-min5-futures-historical-data.js [options]');
    console.log('\nOptions:');
    console.log('  --ticker <SYMBOL>    Specific ticker to fetch (e.g., "ES", "NQ")');
    console.log('  --from <YYYY-MM-DD>  Start date (default: 5 years ago)');
    console.log('  --to <YYYY-MM-DD>    End date (default: yesterday)');
    console.log('  --help, -h           Show this help message');
    console.log('\nExamples:');
    console.log('  # Fetch all futures (5 years back)');
    console.log('  node scripts/fetch-min5-futures-historical-data.js');
    console.log('\n  # Fetch ES for specific date range');
    console.log('  node scripts/fetch-min5-futures-historical-data.js --ticker ES --from 2024-12-01 --to 2025-03-31');
    console.log('\n  # Fetch ES (5 years back)');
    console.log('  node scripts/fetch-min5-futures-historical-data.js --ticker ES\n');
    process.exit(0);
  }

  // Parse command-line arguments
  const cliArgs = parseCommandLineArgs();
  
  logger.info('🚀 Starting 5-minute futures historical data fetch...', {
    type: 'futures_fetch_start',
    lookbackYears: HISTORICAL_LOOKBACK_YEARS,
    cliArgs
  });

  try {
    // Validate API key
    if (!MASSIVE_API_KEY) {
      throw new Error('MASSIVE_API_KEY environment variable is required');
    }

    // Validate date range if provided
    if (cliArgs.from && !moment(cliArgs.from, 'YYYY-MM-DD', true).isValid()) {
      throw new Error(`Invalid --from date format: ${cliArgs.from}. Use YYYY-MM-DD format.`);
    }
    if (cliArgs.to && !moment(cliArgs.to, 'YYYY-MM-DD', true).isValid()) {
      throw new Error(`Invalid --to date format: ${cliArgs.to}. Use YYYY-MM-DD format.`);
    }
    if (cliArgs.from && cliArgs.to && moment(cliArgs.from).isAfter(moment(cliArgs.to))) {
      throw new Error(`Start date (${cliArgs.from}) must be before end date (${cliArgs.to})`);
    }

    // Display configuration
    if (cliArgs.ticker || cliArgs.from || cliArgs.to) {
      console.log('\n📋 Configuration:');
      if (cliArgs.ticker) {
        console.log(`   Ticker: ${cliArgs.ticker}`);
      }
      if (cliArgs.from) {
        console.log(`   From: ${cliArgs.from}`);
      } else {
        console.log(`   From: ${moment.tz('America/New_York').subtract(HISTORICAL_LOOKBACK_YEARS, 'years').format('YYYY-MM-DD')} (default: 5 years ago)`);
      }
      if (cliArgs.to) {
        console.log(`   To: ${cliArgs.to}`);
      } else {
        console.log(`   To: ${moment.tz('America/New_York').subtract(1, 'day').format('YYYY-MM-DD')} (default: yesterday)`);
      }
      console.log('');
    }

    // Query all active futures (or limit to 1 for testing, or filter by specific ticker)
    // By default, only process symbols that are known to work with Polygon API
    const TEST_MODE = process.env.TEST_SINGLE_FUTURE === 'true';
    const TEST_TICKER = cliArgs.ticker || process.env.TEST_TICKER; // Command-line arg takes precedence
    const PROCESS_ALL = process.env.PROCESS_ALL_FUTURES === 'true'; // Process all futures (including ones that may not work)
    
    // Symbols that are confirmed to work with Polygon API (from test results)
    const WORKING_SYMBOLS = ['CL', 'ES', 'NG'];
    
    let whereClause = 'WHERE active = true';
    let limitClause = '';
    
    if (TEST_TICKER) {
      whereClause += ` AND ticker = '${TEST_TICKER}'`;
    } else if (TEST_MODE) {
      limitClause = 'LIMIT 1';
    } else if (!PROCESS_ALL) {
      // Only process symbols that are known to work
      const symbolsList = WORKING_SYMBOLS.map(s => `'${s}'`).join(',');
      whereClause += ` AND ticker IN (${symbolsList})`;
      logger.info(`📊 Processing only working symbols: ${WORKING_SYMBOLS.join(', ')}`, {
        type: 'futures_working_symbols_filter',
        symbols: WORKING_SYMBOLS
      });
      console.log(`\n📊 Processing only working symbols: ${WORKING_SYMBOLS.join(', ')}`);
      console.log(`   (Set PROCESS_ALL_FUTURES=true to process all futures)\n`);
    }
    
    const futuresResult = await pool.query(`
      SELECT id, ticker, symbol, name, active
      FROM futures
      ${whereClause}
      ORDER BY ticker
      ${limitClause}
    `);

    if (futuresResult.rows.length === 0) {
      logger.warn('⚠️  No active futures found in database', {
        type: 'futures_no_records'
      });
      return;
    }

    const futures = futuresResult.rows;
    
    if (TEST_MODE) {
      logger.info(`🧪 TEST MODE: Processing only 1 future for testing`, {
        type: 'futures_test_mode',
        future: futures.length > 0 ? futures[0].ticker : 'none'
      });
      console.log('\n🧪 TEST MODE: Processing only 1 future');
    }
    
    logger.info(`📊 Found ${futures.length} active futures to process`, {
      type: 'futures_found',
      count: futures.length,
      testMode: TEST_MODE
    });

    // Prepare date range options if provided via command-line
    const dateRangeOptions = (cliArgs.from || cliArgs.to) ? {
      startDate: cliArgs.from,
      endDate: cliArgs.to
    } : null;

    // Process futures (with concurrency control)
    const results = [];
    for (let i = 0; i < futures.length; i += MAX_CONCURRENT_REQUESTS) {
      const batch = futures.slice(i, i + MAX_CONCURRENT_REQUESTS);

      // Process batch in parallel
      const batchPromises = batch.map(future => processFuture(future, dateRangeOptions));
      const batchResults = await Promise.all(batchPromises);
      results.push(...batchResults);

      // Wait between batches (rate limiting)
      if (i + MAX_CONCURRENT_REQUESTS < futures.length) {
        logger.info(`⏳ Waiting ${REQUEST_DELAY}ms before next batch...`, {
          type: 'futures_batch_wait',
          processed: i + batch.length,
          total: futures.length
        });
        await new Promise(resolve => setTimeout(resolve, REQUEST_DELAY));
      }
    }

    // Summary
    const successful = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;
    const totalInserted = results.reduce((sum, r) => sum + (r.inserted || 0), 0);
    const totalSkipped = results.reduce((sum, r) => sum + (r.skipped || 0), 0);

    logger.info('✅ Futures data fetch completed!', {
      type: 'futures_fetch_complete',
      total: futures.length,
      successful,
      failed,
      totalInserted,
      totalSkipped
    });

    console.log('\n📊 Summary:');
    console.log(`   Total futures processed: ${futures.length}`);
    console.log(`   Successful: ${successful}`);
    console.log(`   Failed: ${failed}`);
    console.log(`   Total records inserted: ${totalInserted}`);
    console.log(`   Total records skipped: ${totalSkipped}`);

    if (failed > 0) {
      console.log('\n❌ Failed futures:');
      results.filter(r => !r.success).forEach(r => {
        console.log(`   - ${r.ticker}: ${r.reason}${r.error ? ` (${r.error})` : ''}`);
      });
    }

  } catch (error) {
    logger.error(`❌ Fatal error in futures data fetch: ${error.message}`, {
      type: 'futures_fetch_fatal_error',
      error: error.message,
      stack: error.stack
    });

    console.error('\n❌ Fatal error:', error.message);
    process.exit(1);
  } finally {
    // Don't close pool - it's managed globally
    logger.info('🏁 Futures data fetch script completed', {
      type: 'futures_fetch_end'
    });
  }
}

// Run script if executed directly
if (require.main === module) {
  main().catch(error => {
    console.error('Unhandled error:', error);
    process.exit(1);
  });
}

module.exports = {
  fetchMin5FuturesData,
  insertFuturesHistory,
  processFuture
};

