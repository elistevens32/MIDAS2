/**
 * Massive Daily Historical Data Fetch Provider
 * 
 * @module jobs/providers/data-ingestion/massive-fetch-daily-historical-data
 * @description
 * This provider creates individual jobs for fetching Massive daily historical data.
 * It processes all high-priority stocks by creating one job per stock, enabling
 * parallel processing and individual error isolation.
 * 
 * **Phase 1 Implementation**: Daily reset, placeholder jobs
 * **Phase 2 Implementation**: Optimized job creation with date range adjustment and completeness checks
 * **Phase 3 Implementation**: Worker processing (see jobs/workers.js)
 * **Phase 4 Implementation**: Weekend check to skip execution on weekends
 * **Phase 5 Implementation**: Removed global maxLastDate check - always execute when called, rely on per-stock logic for duplicate prevention
 * 
 * @example
 * ```javascript
 * const provider = require('./massive-fetch-daily-historical-data');
 * const result = await provider.createJobs({}, 'flow-123');
 * // Creates 3,000+ jobs (one per high-priority stock)
 * ```
 */

const { dataIngestionQueue } = require('../../queues');
const { addJobWithWorkerVerification, ensureWorkersHealthy } = require('../../../utils/workerVerification');
const pool = require('../../../config/dbConfig');
const moment = require('moment-timezone');
const path = require('path');
// Phase 3.2: Use fs.promises for async file operations (non-blocking)
const fs = require('fs').promises;
const alertManager = require('../../../services/alerting/alert-manager');

// Phase 1: Recent inventory check configuration
const RECENT_LOOKBACK_DAYS = 90; // Bounded recent window for completeness checks
const MARKET_CALENDAR_MARKET = 'US'; // Market identifier used in market_calendar table

// Phase 3.2: In-memory cache for validation config with TTL
// Cache config for 5 minutes to avoid repeated file reads while allowing updates
const validationConfigCache = {
  data: null,
  timestamp: null,
  ttl: 5 * 60 * 1000 // 5 minutes in milliseconds
};

/**
 * Load validation configuration from JSON file (async, non-blocking)
 * Phase 3.2: Replaced synchronous file read with async version and added caching
 * 
 * @param {string|null} flowId - Flow ID for logging context
 * @returns {Promise<Object>} Validation configuration object
 */
const loadValidationConfig = async (flowId = null) => {
  // Check cache first
  const now = Date.now();
  if (validationConfigCache.data && validationConfigCache.timestamp) {
    const cacheAge = now - validationConfigCache.timestamp;
    if (cacheAge < validationConfigCache.ttl) {
      // Cache is still valid
      return validationConfigCache.data;
    }
  }
  
  try {
    const configPath = path.join(__dirname, '../data-validation/validation-config.json');
    // Phase 3.2: Use async file read instead of blocking readFileSync
    const configData = await fs.readFile(configPath, 'utf8');
    const config = JSON.parse(configData);
    
    // Update cache
    validationConfigCache.data = config;
    validationConfigCache.timestamp = now;
    
    return config;
  } catch (error) {
    console.warn('⚠️  [MASSIVE PROVIDER] Failed to load validation config, using defaults:', error.message);
    
    // Phase 2.3: Alert for validation config load failure
    try {
      await alertManager.createAlert({
        type: 'massive-daily-fetch-config-load-failure',
        category: 'data-ingestion',
        severity: 'warning',
        title: 'Massive Daily Fetch - Validation Config Load Failed',
        message: `Failed to load validation configuration file. Error: ${error.message}. Using default configuration. Completeness checks may be inaccurate.`,
        context_data: {
          provider: 'massive-fetch-daily-historical-data',
          flowId,
          error: error.message,
          configPath: path.join(__dirname, '../data-validation/validation-config.json'),
          timestamp: new Date().toISOString()
        },
        source: 'massive-fetch-daily-historical-data'
      }).catch(alertError => {
        console.error('❌ [MASSIVE PROVIDER] Failed to create config load alert:', alertError.message);
      });
    } catch (alertError) {
      console.error('❌ [MASSIVE PROVIDER] Error creating config load alert:', alertError.message);
    }
    
    const defaultConfig = { completeness: { checkDay: 5 } }; // Default to Friday (5)
    
    // Cache default config as well (with shorter TTL to retry sooner)
    validationConfigCache.data = defaultConfig;
    validationConfigCache.timestamp = now;
    
    return defaultConfig;
  }
};

/**
 * Phase 1 Helper: Get recent data completeness summary (read-only)
 *
 * - Uses a bounded recent date window (e.g., last 60–90 calendar days)
 * - Uses EST timezone for all date calculations
 * - Uses market_calendar to determine expected trading days (excludes holidays)
 * - Checks whether each expected trading day has at least one row
 *   in daily_massive_stock_history (coarse completeness signal)
 *
 * NOTE: Phase 1 is logging-only. This helper must not change control flow.
 *
 * @param {string} endDate - End date in YYYY-MM-DD format (current day in EST)
 * @param {number} lookbackDays - Number of calendar days to look back from endDate
 * @param {string|null} flowId - Flow ID for logging context
 * @returns {Promise<Object|null>} Summary object or null if check fails
 */
const getRecentDataCompletenessSummary = async (endDate, lookbackDays = RECENT_LOOKBACK_DAYS, flowId = null) => {
  try {
    // Calculate start date for recent window using EST timezone
    const end = moment.tz(endDate, 'YYYY-MM-DD', 'America/New_York');
    const start = end.clone().subtract(lookbackDays, 'days');
    const startDate = start.format('YYYY-MM-DD');

    // Step 1: Get expected trading days from market_calendar (preferred)
    let expectedTradingDays = [];
    try {
      const calendarQuery = `
        SELECT trade_date
        FROM market_calendar
        WHERE trade_date BETWEEN $1 AND $2
          AND market = $3
          AND is_open = true
        ORDER BY trade_date
      `;
      const calendarResult = await pool.query(calendarQuery, [startDate, endDate, MARKET_CALENDAR_MARKET]);

      if (calendarResult.rows.length > 0) {
        expectedTradingDays = calendarResult.rows.map(row =>
          moment.tz(row.trade_date, 'America/New_York').format('YYYY-MM-DD')
        );
      } else {
        // No rows in market_calendar for this range – fall back to Mon–Fri approximation
        console.warn('⚠️  [MASSIVE PROVIDER] No rows in market_calendar for recent window, using Mon–Fri fallback');
        const fallbackDay = start.clone();
        while (fallbackDay.isSameOrBefore(end)) {
          if (fallbackDay.isoWeekday() <= 5) {
            expectedTradingDays.push(fallbackDay.format('YYYY-MM-DD'));
          }
          fallbackDay.add(1, 'day');
        }
      }
    } catch (calendarError) {
      // Fail-open: fallback to simple Mon–Fri logic if market_calendar query fails
      console.warn(`⚠️  [MASSIVE PROVIDER] Failed to query market_calendar, falling back to Mon–Fri logic: ${calendarError.message}`);
      const fallbackDay = start.clone();
      while (fallbackDay.isSameOrBefore(end)) {
        if (fallbackDay.isoWeekday() <= 5) {
          expectedTradingDays.push(fallbackDay.format('YYYY-MM-DD'));
        }
        fallbackDay.add(1, 'day');
      }
    }

    // Short-circuit if no expected trading days (nothing to check)
    if (expectedTradingDays.length === 0) {
      const summary = {
        event: 'massive_recent_inventory_check',
        flowId,
        startDate,
        endDate,
        lookbackDays,
        expectedTradingDays: 0,
        daysWithData: 0,
        hasGaps: false,
        missingDates: [],
        note: 'No expected trading days in recent window'
      };
      console.log(JSON.stringify(summary));
      return summary;
    }

    // Step 2: Get counts of rows per trade_date from daily_massive_stock_history
    const historyQuery = `
      SELECT trade_date, COUNT(*) AS record_count
      FROM daily_massive_stock_history
      WHERE trade_date BETWEEN $1 AND $2
      GROUP BY trade_date
    `;
    const historyResult = await pool.query(historyQuery, [startDate, endDate]);

    const recordsByDate = {};
    for (const row of historyResult.rows) {
      const dateKey = moment.tz(row.trade_date, 'America/New_York').format('YYYY-MM-DD');
      recordsByDate[dateKey] = parseInt(row.record_count, 10) || 0;
    }

    // Step 3: Determine which expected trading days have zero records
    const missingDates = [];
    let daysWithData = 0;

    for (const dateStr of expectedTradingDays) {
      const count = recordsByDate[dateStr] || 0;
      if (count === 0) {
        missingDates.push(dateStr);
      } else {
        daysWithData += 1;
      }
    }

    const summary = {
      event: 'massive_recent_inventory_check',
      flowId,
      startDate,
      endDate,
      lookbackDays,
      expectedTradingDays: expectedTradingDays.length,
      daysWithData,
      hasGaps: missingDates.length > 0,
      missingDates: missingDates.slice(0, 25), // Bound size for logging
      missingDatesTruncated: missingDates.length > 25 ? missingDates.length - 25 : 0
    };

    // Phase 1 requirement: logging-only, no control flow changes
    console.log(JSON.stringify(summary));
    console.log(
      `📊 [MASSIVE PROVIDER] Recent inventory check: ${daysWithData}/${expectedTradingDays.length} trading days have data` +
      (summary.hasGaps ? `, gaps detected on ${missingDates.length} day(s)` : ', no gaps detected')
    );

    return summary;
  } catch (error) {
    // Fail-open: log and return null, do not throw
    console.warn(`⚠️  [MASSIVE PROVIDER] Recent inventory check failed: ${error.message}`);
    console.warn(error.stack);
    return null;
  }
};

/**
 * Configuration constants for Massive data fetch
 * @constant {number} CHUNK_SIZE - Number of stocks per chunk for BullMQ addBulk() operations
 * @constant {number} HOLIDAY_BUFFER - Buffer for holidays when calculating expected record count
 * @constant {number} HISTORICAL_YEARS - Number of years of historical data to fetch (5 years - Phase 2: Adjusted for Massive subscription plan limits)
 */
const CHUNK_SIZE = 500; // Stocks per chunk for BullMQ addBulk (optimized for Redis performance)
const HOLIDAY_BUFFER = 50; // Buffer for NYSE holidays when calculating expected record count
const HISTORICAL_YEARS = 5; // Number of years of historical data to fetch (reduced from 6 to match Massive plan limits)

/**
 * Calculate expected minimum record count for a date range
 * Approximation: Weekdays minus holiday buffer
 * 
 * @param {string} startDate - Start date in YYYY-MM-DD format
 * @param {string} endDate - End date in YYYY-MM-DD format
 * @returns {number} Expected minimum record count
 */
const calculateExpectedMinCount = (startDate, endDate) => {
  let count = 0;
  // Phase 3: Use EST timezone for date parsing and comparisons
  let day = moment.tz(startDate, 'YYYY-MM-DD', 'America/New_York');
  const end = moment.tz(endDate, 'YYYY-MM-DD', 'America/New_York');
  
  while (day.isSameOrBefore(end)) {
    if (day.isoWeekday() <= 5) count++; // Weekday (Mon-Fri)
    day.add(1, 'day');
  }
  
  // Subtract buffer for holidays (47 actual NYSE closures + 3 margin for variances)
  return Math.max(0, count - HOLIDAY_BUFFER);
};

/**
 * Calculate the start date for historical data fetch (5 years before end date)
 * Phase 2: Adjusted from 6 years to 5 years to match Massive subscription plan limits
 * 
 * @param {string} endDate - End date in YYYY-MM-DD format (current day)
 * @returns {string} Start date in YYYY-MM-DD format (5 years before end date)
 */
const calculateStartDate = (endDate) => {
  return moment(endDate, 'YYYY-MM-DD')
    .tz('America/New_York')
    .subtract(HISTORICAL_YEARS, 'years')
    .format('YYYY-MM-DD');
};

/**
 * Get high-priority stocks with optimized data (Phase 2 Implementation)
 * 
 * Queries the stock_data table for high-priority stocks that need processing,
 * including MAX(trade_date) and COUNT(*) from daily_massive_stock_history.
 * Only returns stocks where daily_processed = false.
 * 
 * @async
 * @function getHighPriorityStocksOptimized
 * @param {string} endDate - End date in YYYY-MM-DD format (for completeness check)
 * @returns {Promise<Array<Object>>} Array of stock objects with properties:
 *   - {string} id - Stock UUID
 *   - {string} ticker - Stock ticker symbol
 *   - {Date|null} daily_last_date - Last date processed (or null)
 *   - {boolean} daily_processed - Whether stock has been processed
 *   - {Date|null} max_trade_date - Maximum trade_date from daily_massive_stock_history (or null)
 *   - {number} record_count - Count of records in daily_massive_stock_history
 * @throws {Error} If database query fails
 * 
 * @example
 * ```javascript
 * const stocks = await getHighPriorityStocksOptimized('2025-11-03');
 * console.log(`Found ${stocks.length} stocks needing updates`);
 * ```
 */
const getHighPriorityStocksOptimized = async (endDate, flowId = null) => {
  try {
    const query = `
      SELECT 
        sd.id, 
        sd.ticker, 
        sd.daily_last_date, 
        sd.daily_processed,
        (SELECT MAX(trade_date) FROM daily_massive_stock_history WHERE stock_id = sd.id) as max_trade_date,
        (SELECT COUNT(*) FROM daily_massive_stock_history WHERE stock_id = sd.id) as record_count
      FROM stock_data sd 
      WHERE sd.high_priority = true 
        AND sd.daily_processed = false
      ORDER BY sd.ticker
    `;
    
    const { rows } = await pool.query(query);
    console.log(`📊 [MASSIVE PROVIDER] Found ${rows.length} stocks needing processing`);
    
    return rows;
  } catch (error) {
    console.error('❌ [MASSIVE PROVIDER] Error fetching high-priority stocks:', error.message);
    
    // Phase 2.3: Alert for database query failure
    try {
      await alertManager.createAlert({
        type: 'massive-daily-fetch-stock-query-failure',
        category: 'data-ingestion',
        severity: 'critical',
        title: 'Massive Daily Fetch - Stock Query Failed',
        message: `Failed to query high-priority stocks from database. Error: ${error.message}. Cannot determine which stocks need data fetching.`,
        context_data: {
          provider: 'massive-fetch-daily-historical-data',
          flowId,
          error: error.message,
          stack: error.stack,
          timestamp: new Date().toISOString()
        },
        source: 'massive-fetch-daily-historical-data'
      });
    } catch (alertError) {
      console.error('❌ [MASSIVE PROVIDER] Failed to create stock query alert:', alertError.message);
    }
    
    throw error;
  }
};

module.exports = {
  jobConfig: {
    name: 'massive-fetch-daily-historical-data',
    description: 'Massive daily historical data fetch provider',
    queue: 'data-ingestion-queue',
    data: {
      type: 'data-ingestion',
      script: 'massive-fetch-daily-historical-data.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  /**
   * Create jobs for high-priority stocks using optimized job creation logic
   * 
   * **Implementation Phases:**
   * - Phase 1: Daily reset, placeholder jobs
   * - Phase 2: Optimized job creation with date range adjustment and completeness checks
   * - Phase 4: Weekend check to skip execution on weekends
   * - Phase 5: Removed global maxLastDate check - always execute when called
   * 
 * **Processing Flow:**
 * 1. Weekend check: Skip if today is weekend (Saturday/Sunday)
 * 2. Reset daily_processed flags: Reset all high-priority stocks to allow processing
   * 3. Optimized stock query: Get stocks with MAX(trade_date) and COUNT(*) subqueries
   * 4. Date range adjustment: Adjust startDate per stock based on existing data
   * 5. Completeness check: Weekly check (Friday) triggers backfills for incomplete data
   * 6. Job creation: Create jobs only for stocks needing updates, in chunks of 500
   * 
   * **Duplicate Prevention:**
   * - Per-stock logic prevents duplicates by checking max_trade_date
   * - Worker-level duplicate detection prevents duplicate inserts
   * - No global date check needed - provider always executes when called
   * 
     * **Job Structure**: Each job has type 'daily' which routes to processMassiveJob in workers.js
     * **Date Range**: Adjusted per stock based on MAX(trade_date), or calculated start date (5 years before end date) for backfills
     * **Chunking**: 500 stocks per chunk to optimize Redis/BullMQ performance
   * 
   * @async
   * @function createJobs
   * @param {Object} [parameters={}] - Flow parameters (currently unused, reserved for future use)
   * @param {string|null} [flowId=null] - Flow ID for tracking job creation in flow execution history
   * @returns {Promise<Object>} Job creation results with the following structure:
   *   - {boolean} success - Whether job creation succeeded
   *   - {number} totalJobsCreated - Total number of jobs successfully created
   *   - {number} failedJobs - Number of jobs that failed to create
   *   - {number} duration - Job creation duration in milliseconds
   *   - {number} totalStocks - Total number of high-priority stocks processed
   *   - {number} chunks - Number of chunks processed
   *   - {string} flowId - Flow ID that was passed in
     *   - {string} dateRange - Date range formatted as "START_DATE to END_DATE" (start date is 5 years before end date)
     *   - {boolean} [skipped] - Whether execution was skipped
     *   - {string} [skipReason] - Reason for skipping (weekend, no_stocks_needing_processing)
     *   - {string} [placeholderJobId] - Placeholder job ID if skipped
     *   - {number} [skippedStocks] - Number of stocks skipped due to no new data
     *   - {number} [backfillsTriggered] - Number of backfills triggered (weekly check only)
     *   - {string} [error] - Error message if success is false
   * 
   * @example
   * ```javascript
   * const result = await provider.createJobs({}, 'flow-123');
   * console.log(`Created ${result.totalJobsCreated} jobs in ${result.duration}ms`);
   * if (result.skipped) {
   *   console.log(`Skipped: ${result.skipReason}`);
   * }
   * ```
   */
  createJobs: async function(parameters = {}, flowId = null) {
    const startTime = Date.now();
    
    try {
      // Phase 6.1: Verify workers are healthy before creating jobs
      // ⚠️ BEST PRACTICE (2025): Ensure workers are running via PM2 before job creation
      try {
        await ensureWorkersHealthy({
          minInstances: 1,
          processName: 'midas-workers',
          requireReadinessFile: true
        });
      } catch (workerError) {
        const errorMessage = `Workers are not healthy. Cannot create jobs. ${workerError.message}`;
        console.error(`❌ [MASSIVE PROVIDER] ${errorMessage}`);
        
        // Create alert for worker unavailability
        try {
          await alertManager.createAlert({
            type: 'massive-daily-fetch-worker-unavailable',
            category: 'data-ingestion',
            severity: 'critical',
            title: 'Massive Daily Fetch - Workers Not Available',
            message: errorMessage,
            context_data: {
              provider: 'massive-fetch-daily-historical-data',
              flowId,
              error: workerError.message,
              timestamp: new Date().toISOString()
            },
            source: 'massive-fetch-daily-historical-data'
          });
        } catch (alertError) {
          console.error('❌ [MASSIVE PROVIDER] Failed to create worker unavailability alert:', alertError.message);
        }
        
        // Throw error to prevent job creation
        throw new Error(errorMessage);
      }
      
      // Calculate end date (current day in EST)
      const endDate = moment().tz('America/New_York').format('YYYY-MM-DD');
      
      // Phase 1 & 2: Run recent inventory check up front (logging + completeness signal).
      const inventorySummary = await getRecentDataCompletenessSummary(
        endDate,
        RECENT_LOOKBACK_DAYS,
        flowId
      );
      // NOTE: We intentionally do NOT gate execution on day-of-week.
      // The only reason to skip work should be data completeness, not calendar day.
      
      // Step 1: Reset daily_processed flags to allow processing (Phase 5: Always reset, no date check)
      try {
        const resetResult = await pool.query(`
          UPDATE stock_data 
          SET daily_processed = false 
          WHERE high_priority = true
        `);
        
        console.log(`🔄 [MASSIVE PROVIDER] Reset ${resetResult.rowCount} stocks (daily_processed = false)`);
      } catch (resetError) {
        console.error('❌ [MASSIVE PROVIDER] Error resetting daily_processed flags:', resetError.message);
        // Continue with job creation even if reset fails (fail-open approach)
      }
      
      // Step 2: Get high-priority stocks with optimized data (Phase 2 Implementation)
      const stocks = await getHighPriorityStocksOptimized(endDate, flowId);
      
      if (!stocks || stocks.length === 0) {
        // Phase 2.3: Alert for zero stocks found
        try {
          await alertManager.createAlert({
            type: 'massive-daily-fetch-zero-stocks',
            category: 'data-ingestion',
            severity: 'warning',
            title: 'Massive Daily Fetch - No Stocks Found',
            message: 'No high-priority stocks found that need daily historical data fetching. This may indicate all stocks are up-to-date or a database query issue.',
            context_data: {
              provider: 'massive-fetch-daily-historical-data',
              flowId,
              totalStocks: 0,
              timestamp: new Date().toISOString()
            },
            source: 'massive-fetch-daily-historical-data'
          });
        } catch (alertError) {
          console.error('❌ [MASSIVE PROVIDER] Failed to create zero stocks alert:', alertError.message);
        }
        
        return {
          success: true,
          totalJobsCreated: 0,
          failedJobs: 0,
          duration: Date.now() - startTime,
          totalStocks: 0,
          chunks: 0,
          skipped: true,
          skipReason: 'no_stocks_needing_processing',
          flowId: flowId
        };
      }
      
      // Calculate start date (5 years before end date)
      const startDate = calculateStartDate(endDate);
      
      // Calculate expected minimum count for completeness check (Phase 2)
      const expectedMinCount = calculateExpectedMinCount(startDate, endDate);
      // Phase 3.2: Await async loadValidationConfig (non-blocking file read)
      const validationConfig = await loadValidationConfig(flowId);
      const checkDay = validationConfig.completeness?.checkDay || 5; // Default to Friday (5)
      const isWeeklyCheck = moment().tz('America/New_York').isoWeekday() === checkDay;
      const TOLERANCE = 5;
      
      let backfillCount = 0;
      const totalChunks = Math.ceil(stocks.length / CHUNK_SIZE);
      let totalJobsCreated = 0;
      let totalJobsFailed = 0;
      let skippedCount = 0;
      
      // Step 3: Create jobs in chunks using BullMQ addBulk() with optimized date ranges
      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        const chunkStart = chunkIndex * CHUNK_SIZE;
        const chunkEnd = Math.min(chunkStart + CHUNK_SIZE, stocks.length);
        const chunkStocks = stocks.slice(chunkStart, chunkEnd);
        
        try {
          // Prepare bulk job data with optimized date ranges (Phase 2)
          const bulkJobs = [];
          
          for (let i = 0; i < chunkStocks.length; i++) {
            const stock = chunkStocks[i];
            let adjustedStart;
            
            // Handle date calculation with error handling and timezone consistency
            try {
              if (stock.max_trade_date) {
                // Format max_trade_date and add 1 day (Phase 1: Use EST timezone)
                const maxTradeDateStr = moment.tz(stock.max_trade_date, 'America/New_York').format('YYYY-MM-DD');
                adjustedStart = moment.tz(maxTradeDateStr, 'YYYY-MM-DD', 'America/New_York')
                  .add(1, 'day')
                  .format('YYYY-MM-DD');
              } else {
                // No existing data, use calculated start date (5 years before end date)
                adjustedStart = startDate;
              }
            } catch (err) {
              console.warn(`⚠️  [MASSIVE PROVIDER] Invalid max_trade_date for ${stock.ticker}: ${err.message}. Falling back to calculated start date.`);
              adjustedStart = startDate;
            }
            
            // Weekly completeness check: if incomplete (below threshold with tolerance), trigger full backfill
            if (isWeeklyCheck && stock.record_count < (expectedMinCount - TOLERANCE)) {
              adjustedStart = startDate; // Trigger full backfill
              backfillCount++;
              
              // Phase 1.1.4: Enhanced backfill logging
              console.log(`🔄 [MASSIVE PROVIDER] Triggering backfill for ${stock.ticker} (${stock.record_count} records, expected min: ${expectedMinCount})`);
            }
            
            // Skip if no new data needed (adjustedStart > endDate) (Phase 1: Use EST timezone for comparison)
            if (moment.tz(adjustedStart, 'YYYY-MM-DD', 'America/New_York').isAfter(moment.tz(endDate, 'YYYY-MM-DD', 'America/New_York'))) {
              skippedCount++;
              continue;
            }
            
            // Calculate date range to determine timeout (Phase 1: Use EST timezone for calculation)
            const rangeDays = moment.tz(endDate, 'YYYY-MM-DD', 'America/New_York').diff(moment.tz(adjustedStart, 'YYYY-MM-DD', 'America/New_York'), 'days');
            // Set timeout based on date range:
            // - Small ranges (< 365 days): 2 minutes (120000ms)
            // - Large ranges (≥ 365 days): 5 minutes (300000ms)
            const jobTimeout = rangeDays >= 365 ? 300000 : 120000;
            
            // Add to bulkJobs with adjusted startDate
            bulkJobs.push({
              name: 'massive-daily-data',
              data: {
                stockId: stock.id,
                ticker: stock.ticker,
                startDate: adjustedStart, // Use adjusted date (may be calculated start date for backfill)
                endDate: endDate,
                type: 'daily', // Critical - must match worker handler
                flowId: flowId,
                chunkIndex: chunkIndex,
                stockIndex: chunkStart + i,
                createdAt: new Date().toISOString()
              },
              opts: {
                priority: 1,
                attempts: 3,
                timeout: jobTimeout, // Dynamic timeout based on date range
                backoff: {
                  type: 'exponential',
                  delay: 2000
                },
                removeOnComplete: {
                  age: 86400, // 24 hours
                  count: 1000
                },
                removeOnFail: {
                  age: 604800, // 7 days
                  count: 500
                },
                jobId: `massive-daily-${stock.ticker}-${flowId || Date.now()}`
              }
            });
          }
          
          if (bulkJobs.length === 0) {
            continue;
          }
          
          // Phase 1 Step 7: Verify worker availability before adding bulk jobs
          try {
            const jobs = await addJobWithWorkerVerification('data-ingestion-queue', async () => {
              return await dataIngestionQueue.addBulk(bulkJobs);
            });
            
            const successCount = jobs.filter(job => job && job.id).length;
            const failCount = bulkJobs.length - successCount;
            
            totalJobsCreated += successCount;
            totalJobsFailed += failCount;
            
            // Small delay between chunks to avoid overwhelming the system
            if (chunkIndex < totalChunks - 1) {
              await new Promise(resolve => setTimeout(resolve, 500));
            }
          } catch (queueError) {
            // Phase 2.3: Alert for queue connection failure or job creation failure
            const isQueueError = queueError.message && (
              queueError.message.includes('queue') || 
              queueError.message.includes('Redis') || 
              queueError.message.includes('connection') ||
              queueError.message.includes('ECONNREFUSED')
            );
            
            try {
              if (isQueueError) {
                await alertManager.createAlert({
                  type: 'massive-daily-fetch-queue-failure',
                  category: 'data-ingestion',
                  severity: 'critical',
                  title: 'Massive Daily Fetch - Queue Connection Failed',
                  message: `Cannot connect to data-ingestion-queue. Error: ${queueError.message}. This may indicate Redis connectivity issues.`,
                  context_data: {
                    provider: 'massive-fetch-daily-historical-data',
                    flowId,
                    error: queueError.message,
                    queue: 'data-ingestion-queue',
                    timestamp: new Date().toISOString()
                  },
                  source: 'massive-fetch-daily-historical-data'
                });
              } else {
                await alertManager.createAlert({
                  type: 'massive-daily-fetch-job-creation-failure',
                  category: 'data-ingestion',
                  severity: 'critical',
                  title: 'Massive Daily Fetch - Job Creation Failed',
                  message: `Failed to create data ingestion jobs in data-ingestion-queue. Error: ${queueError.message}. Historical data fetch jobs were not created. Stocks processed: ${chunkIndex * CHUNK_SIZE} of ${stocks.length}.`,
                  context_data: {
                    provider: 'massive-fetch-daily-historical-data',
                    flowId,
                    error: queueError.message,
                    stocksProcessed: chunkIndex * CHUNK_SIZE,
                    totalStocks: stocks.length,
                    chunkIndex,
                    timestamp: new Date().toISOString()
                  },
                  source: 'massive-fetch-daily-historical-data'
                });
              }
            } catch (alertError) {
              console.error('❌ [MASSIVE PROVIDER] Failed to create job creation/queue alert:', alertError.message);
            }
            
            console.error(`❌ [MASSIVE PROVIDER] Error processing chunk ${chunkIndex + 1}:`, queueError.message);
            totalJobsFailed += chunkStocks.length;
          }
          
        } catch (chunkError) {
          // Phase 2.3: Alert for chunk processing failure
          try {
            await alertManager.createAlert({
              type: 'massive-daily-fetch-chunk-failure',
              category: 'data-ingestion',
              severity: 'critical',
              title: 'Massive Daily Fetch - Chunk Processing Failed',
              message: `Failed to process chunk ${chunkIndex + 1} of ${totalChunks}. Error: ${chunkError.message}. Jobs for ${chunkStocks.length} stocks were not created.`,
              context_data: {
                provider: 'massive-fetch-daily-historical-data',
                flowId,
                chunkIndex: chunkIndex + 1,
                totalChunks,
                stocksInChunk: chunkStocks.length,
                error: chunkError.message,
                timestamp: new Date().toISOString()
              },
              source: 'massive-fetch-daily-historical-data'
            });
          } catch (alertError) {
            console.error('❌ [MASSIVE PROVIDER] Failed to create chunk failure alert:', alertError.message);
          }
          
          console.error(`❌ [MASSIVE PROVIDER] Error processing chunk ${chunkIndex + 1}:`, chunkError.message);
          totalJobsFailed += chunkStocks.length;
        }
      }
      
      const duration = Date.now() - startTime;
      
      // Structured logging for monitoring (Phase 5)
      const summary = {
        event: 'massive_provider_complete',
        success: true,
        flowId: flowId,
        totalStocks: stocks.length,
        totalJobsCreated: totalJobsCreated,
        failedJobs: totalJobsFailed,
        skippedStocks: skippedCount,
        backfillsTriggered: isWeeklyCheck ? backfillCount : 0,
        chunks: totalChunks,
        duration: duration,
        dateRange: `${startDate} to ${endDate}`
      };
      
      if (isWeeklyCheck && backfillCount > 0) {
        summary.completenessCheck = {
          backfillsTriggered: backfillCount,
          expectedMinRecords: expectedMinCount,
          tolerance: TOLERANCE,
          checkDay: checkDay
        };
      }
      
      console.log(JSON.stringify(summary));
      
      // Human-readable summary
      console.log(`✅ [MASSIVE PROVIDER] Complete: ${totalJobsCreated} jobs created, ${skippedCount} skipped, ${duration}ms`);
      if (isWeeklyCheck && backfillCount > 0) {
        console.log(`🔄 [MASSIVE PROVIDER] Weekly check: ${backfillCount} backfills triggered`);
      }
      
      // Phase 1.1.5: Add Alert for Low Data Coverage
      try {
        const coverageQuery = await pool.query(`
          SELECT COUNT(*) as total_records
          FROM daily_massive_stock_history
        `);
        const currentTotalRecords = parseInt(coverageQuery.rows[0].total_records) || 0;
        const highPriorityCount = stocks.length;
        const expectedTotalRecords = highPriorityCount * expectedMinCount;
        const currentCoverage = expectedTotalRecords > 0 
          ? (currentTotalRecords / expectedTotalRecords) * 100 
          : 0;

        if (currentCoverage < 90 && expectedTotalRecords > 0) {
          await alertManager.createAlert({
            type: 'massive-data-coverage-low',
            category: 'data-ingestion',
            severity: 'warning',
            title: 'Massive Data Coverage Below Threshold',
            message: `Data coverage is ${currentCoverage.toFixed(1)}%, below the 90% threshold. Expected: ${expectedTotalRecords.toLocaleString()} records, Actual: ${currentTotalRecords.toLocaleString()} records. Missing: ${(expectedTotalRecords - currentTotalRecords).toLocaleString()} records.`,
            context_data: {
              coverage: currentCoverage,
              expectedRecords: expectedTotalRecords,
              actualRecords: currentTotalRecords,
              missingRecords: expectedTotalRecords - currentTotalRecords,
              highPriorityCount,
              flowId
            },
            source: 'massive-fetch-daily-historical-data'
          });
          
          console.log(`⚠️  [MASSIVE PROVIDER] Data coverage alert: ${currentCoverage.toFixed(1)}% (below 90% threshold)`);
        }
      } catch (coverageError) {
        // Log but don't fail the flow if coverage check fails
        console.warn(`⚠️  [MASSIVE PROVIDER] Failed to check data coverage: ${coverageError.message}`);
      }
      
      return {
        success: true,
        totalJobsCreated: totalJobsCreated,
        failedJobs: totalJobsFailed,
        duration: duration,
        totalStocks: stocks.length,
        chunks: totalChunks,
        flowId: flowId,
        dateRange: `${startDate} to ${endDate}`,
        skippedStocks: skippedCount,
        backfillsTriggered: isWeeklyCheck ? backfillCount : 0
      };
      
    } catch (error) {
      const duration = Date.now() - startTime;
      
      // Structured error logging (Phase 5)
      console.error(JSON.stringify({
        event: 'massive_provider_error',
        success: false,
        flowId: flowId,
        error: error.message,
        duration: duration,
        stack: error.stack
      }));
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 0,
        duration: duration,
        error: error.message,
        flowId: flowId
      };
    }
  }
};

// Backwards compatibility: export createJobsForAllStocks as an alias to createJobs
// This satisfies worker orchestrator imports expecting createJobsForAllStocks
module.exports.createJobsForAllStocks = module.exports.createJobs;
