/**
 * Massive 5-Minute Historical Data Fetch Provider
 * 
 * Phase 0.2: Multi-Timeframe Data Ingestion
 * 
 * @module jobs/providers/data-ingestion/massive-fetch-min5-historical-data
 * @description
 * This provider creates individual jobs for fetching Massive 5-minute historical data.
 * It processes all top 50 volume stocks by creating one job per stock, enabling
 * parallel processing and individual error isolation.
 * 
 * **Priority:** ⭐ HIGHEST PRIORITY - Start here for multi-timeframe data ingestion
 * 
 * @example
 * ```javascript
 * const provider = require('./massive-fetch-min5-historical-data');
 * const result = await provider.createJobs({}, 'flow-123');
 * // Creates jobs for top 50 stocks (one per stock)
 * ```
 */

const { dataIngestionQueue } = require('../../queues');
const { addJobWithWorkerVerification, ensureWorkersHealthy } = require('../../../utils/workerVerification');
const pool = require('../../../config/dbConfig');
const moment = require('moment-timezone');
const alertManager = require('../../../services/alerting/alert-manager');

const CHUNK_SIZE = 500; // Process stocks in chunks to optimize Redis/BullMQ performance

/**
 * Get top 50 stocks that need 5-minute data processing
 * 
 * Returns stocks where top_50 = true and min5_processed = false.
 * 
 * @async
 * @function getTop50StocksForMin5
 * @param {string} endDate - End date in YYYY-MM-DD format
 * @param {string|null} flowId - Flow ID for logging context
 * @returns {Promise<Array<Object>>} Array of stock objects with properties:
 *   - {string} id - Stock UUID
 *   - {string} ticker - Stock ticker symbol
 *   - {Date|null} min5_last_date - Last date processed (or null)
 *   - {boolean} min5_processed - Whether stock has been processed
 *   - {Date|null} max_trade_date - Maximum trade_date from min5_massive_stock_history (or null)
 *   - {number} record_count - Count of records in min5_massive_stock_history
 * @throws {Error} If database query fails
 */
const getTop50StocksForMin5 = async (endDate, flowId = null) => {
  try {
    const query = `
      SELECT 
        sd.id, 
        sd.ticker, 
        sd.min5_last_date, 
        sd.min5_processed,
        (SELECT MAX(trade_date) FROM min5_massive_stock_history WHERE stock_id = sd.id) as max_trade_date,
        (SELECT COUNT(*) FROM min5_massive_stock_history WHERE stock_id = sd.id) as record_count
      FROM stock_data sd 
      WHERE sd.top_50 = true 
        AND sd.min5_processed = false
      ORDER BY sd.ticker
    `;
    
    const { rows } = await pool.query(query);
    console.log(`📊 [MASSIVE MIN5 PROVIDER] Found ${rows.length} top 50 stocks needing 5-minute data processing`);
    
    return rows;
  } catch (error) {
    console.error('❌ [MASSIVE MIN5 PROVIDER] Error fetching top 50 stocks:', error.message);
    
    // Alert for database query failure
    try {
      await alertManager.createAlert({
        type: 'massive-min5-fetch-stock-query-failure',
        category: 'data-ingestion',
        severity: 'critical',
        title: 'Massive 5-Minute Fetch - Stock Query Failed',
        message: `Failed to query top 50 stocks from database. Error: ${error.message}. Cannot determine which stocks need data fetching.`,
        context_data: {
          provider: 'massive-fetch-min5-historical-data',
          flowId,
          error: error.message,
          stack: error.stack,
          timestamp: new Date().toISOString()
        },
        source: 'massive-fetch-min5-historical-data'
      });
    } catch (alertError) {
      console.error('❌ [MASSIVE MIN5 PROVIDER] Failed to create stock query alert:', alertError.message);
    }
    
    throw error;
  }
};

/**
 * Calculate start date (default: 1 year before end date for intraday data)
 * 
 * @param {string} endDate - End date in YYYY-MM-DD format
 * @returns {string} Start date in YYYY-MM-DD format
 */
const calculateStartDate = (endDate) => {
  return moment.tz(endDate, 'YYYY-MM-DD', 'America/New_York')
    .subtract(1, 'year')
    .format('YYYY-MM-DD');
};

module.exports = {
  jobConfig: {
    name: 'massive-fetch-min5-historical-data',
    description: 'Massive 5-minute historical data fetch provider',
    queue: 'data-ingestion-queue',
    data: {
      type: 'data-ingestion',
      script: 'massive-fetch-min5-historical-data.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  /**
   * Create jobs for top 50 stocks that need 5-minute data
   * 
   * **Processing Flow:**
   * 1. Verify workers are healthy
   * 2. Reset min5_processed flags: Reset all top 50 stocks to allow processing
   * 3. Get top 50 stocks: Query stocks with top_50 = true and min5_processed = false
   * 4. Date range adjustment: Adjust startDate per stock based on existing data
   * 5. Job creation: Create jobs only for stocks needing updates, in chunks of 500
   * 
   * **Job Structure**: Each job has type 'min5' which routes to processMassiveTimeframeJob in workers.js
   * **Date Range**: Adjusted per stock based on MAX(trade_date), or calculated start date (1 year before end date)
   * 
   * @async
   * @function createJobs
   * @param {Object} [parameters={}] - Flow parameters (currently unused, reserved for future use)
   * @param {string|null} [flowId=null] - Flow ID for tracking job creation
   * @returns {Promise<Object>} Job creation results
   */
  createJobs: async function(parameters = {}, flowId = null) {
    const startTime = Date.now();
    
    try {
      // Verify workers are healthy before creating jobs
      try {
        await ensureWorkersHealthy({
          minInstances: 1,
          processName: 'midas-workers',
          requireReadinessFile: true
        });
      } catch (workerError) {
        const errorMessage = `Workers are not healthy. Cannot create jobs. ${workerError.message}`;
        console.error(`❌ [MASSIVE MIN5 PROVIDER] ${errorMessage}`);
        
        // Create alert for worker unavailability
        try {
          await alertManager.createAlert({
            type: 'massive-min5-fetch-worker-unavailable',
            category: 'data-ingestion',
            severity: 'critical',
            title: 'Massive 5-Minute Fetch - Workers Not Available',
            message: errorMessage,
            context_data: {
              provider: 'massive-fetch-min5-historical-data',
              flowId,
              error: workerError.message,
              timestamp: new Date().toISOString()
            },
            source: 'massive-fetch-min5-historical-data'
          });
        } catch (alertError) {
          console.error('❌ [MASSIVE MIN5 PROVIDER] Failed to create worker unavailability alert:', alertError.message);
        }
        
        throw new Error(errorMessage);
      }
      
      // Calculate end date (current day in EST)
      const endDate = moment().tz('America/New_York').format('YYYY-MM-DD');
      
      // Step 1: Reset min5_processed flags to allow processing
      try {
        const resetResult = await pool.query(`
          UPDATE stock_data 
          SET min5_processed = false 
          WHERE top_50 = true
        `);
        
        console.log(`🔄 [MASSIVE MIN5 PROVIDER] Reset ${resetResult.rowCount} stocks (min5_processed = false)`);
      } catch (resetError) {
        console.error('❌ [MASSIVE MIN5 PROVIDER] Error resetting min5_processed flags:', resetError.message);
        // Continue with job creation even if reset fails (fail-open approach)
      }
      
      // Step 2: Get top 50 stocks that need processing
      const stocks = await getTop50StocksForMin5(endDate, flowId);
      
      if (!stocks || stocks.length === 0) {
        // Alert for zero stocks found
        try {
          await alertManager.createAlert({
            type: 'massive-min5-fetch-zero-stocks',
            category: 'data-ingestion',
            severity: 'warning',
            title: 'Massive 5-Minute Fetch - No Stocks Found',
            message: 'No top 50 stocks found that need 5-minute historical data fetching. This may indicate all stocks are up-to-date or a database query issue.',
            context_data: {
              provider: 'massive-fetch-min5-historical-data',
              flowId,
              totalStocks: 0,
              timestamp: new Date().toISOString()
            },
            source: 'massive-fetch-min5-historical-data'
          });
        } catch (alertError) {
          console.error('❌ [MASSIVE MIN5 PROVIDER] Failed to create zero stocks alert:', alertError.message);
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
      
      // Calculate start date (1 year before end date for intraday data)
      const startDate = calculateStartDate(endDate);
      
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
          // Prepare bulk job data with optimized date ranges
          const bulkJobs = [];
          
          for (let i = 0; i < chunkStocks.length; i++) {
            const stock = chunkStocks[i];
            let adjustedStart;
            
            // Handle date calculation with error handling and timezone consistency
            try {
              if (stock.max_trade_date) {
                // Format max_trade_date and add 1 day (use EST timezone)
                const maxTradeDateStr = moment.tz(stock.max_trade_date, 'America/New_York').format('YYYY-MM-DD');
                adjustedStart = moment.tz(maxTradeDateStr, 'YYYY-MM-DD', 'America/New_York')
                  .add(1, 'day')
                  .format('YYYY-MM-DD');
              } else {
                // No existing data, use calculated start date (1 year before end date)
                adjustedStart = startDate;
              }
            } catch (err) {
              console.warn(`⚠️  [MASSIVE MIN5 PROVIDER] Invalid max_trade_date for ${stock.ticker}: ${err.message}. Falling back to calculated start date.`);
              adjustedStart = startDate;
            }
            
            // Skip if no new data needed (adjustedStart > endDate)
            if (moment.tz(adjustedStart, 'YYYY-MM-DD', 'America/New_York').isAfter(moment.tz(endDate, 'YYYY-MM-DD', 'America/New_York'))) {
              skippedCount++;
              continue;
            }
            
            // Create job data
            bulkJobs.push({
              name: `massive-min5-${stock.ticker}-${adjustedStart}-${endDate}`,
              data: {
                stockId: stock.id,
                ticker: stock.ticker,
                startDate: adjustedStart,
                endDate: endDate,
                type: 'min5', // Routes to processMassiveTimeframeJob in workers.js
                flowId: flowId
              },
              opts: {
                priority: 2,
                attempts: 3,
                backoff: {
                  type: 'exponential',
                  delay: 2000
                }
              }
            });
          }
          
          // Add jobs in bulk
          if (bulkJobs.length > 0) {
            const jobs = await dataIngestionQueue.addBulk(bulkJobs);
            totalJobsCreated += jobs.length;
            console.log(`✅ [MASSIVE MIN5 PROVIDER] Created ${jobs.length} jobs in chunk ${chunkIndex + 1}/${totalChunks}`);
          }
          
        } catch (chunkError) {
          console.error(`❌ [MASSIVE MIN5 PROVIDER] Error creating jobs in chunk ${chunkIndex + 1}:`, chunkError.message);
          totalJobsFailed += chunkStocks.length;
        }
      }
      
      const duration = Date.now() - startTime;
      
      console.log(`\n✅ [MASSIVE MIN5 PROVIDER] Job creation completed:`);
      console.log(`   📊 Total stocks: ${stocks.length}`);
      console.log(`   ✅ Jobs created: ${totalJobsCreated}`);
      console.log(`   ⏭️  Skipped: ${skippedCount}`);
      console.log(`   ❌ Failed: ${totalJobsFailed}`);
      console.log(`   ⏱️  Duration: ${duration}ms`);
      
      return {
        success: true,
        totalJobsCreated: totalJobsCreated,
        failedJobs: totalJobsFailed,
        duration: duration,
        totalStocks: stocks.length,
        chunks: totalChunks,
        skipped: skippedCount,
        flowId: flowId,
        dateRange: `${startDate} to ${endDate}`
      };
      
    } catch (error) {
      console.error('❌ [MASSIVE MIN5 PROVIDER] Error in createJobs:', error);
      
      // Create alert for job creation failure
      try {
        await alertManager.createAlert({
          type: 'massive-min5-fetch-job-creation-failure',
          category: 'data-ingestion',
          severity: 'critical',
          title: 'Massive 5-Minute Fetch - Job Creation Failed',
          message: `Failed to create jobs for 5-minute data fetching. Error: ${error.message}`,
          context_data: {
            provider: 'massive-fetch-min5-historical-data',
            flowId,
            error: error.message,
            stack: error.stack,
            timestamp: new Date().toISOString()
          },
          source: 'massive-fetch-min5-historical-data'
        });
      } catch (alertError) {
        console.error('❌ [MASSIVE MIN5 PROVIDER] Failed to create job creation failure alert:', alertError.message);
      }
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 0,
        duration: Date.now() - startTime,
        totalStocks: 0,
        chunks: 0,
        flowId: flowId,
        error: error.message
      };
    }
  }
};

