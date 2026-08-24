/**
 * Massive 5-Minute Historical Data Fetch Provider - US Index Futures
 * 
 * Phase 0: Multi-Timeframe Data Ingestion for Futures
 * 
 * @module jobs/providers/data-ingestion/massive-fetch-min5-us-index-futures
 * @description
 * This provider creates individual jobs for fetching Massive 5-minute historical data
 * for US Index Futures (ES, NQ, YM, RTY).
 * 
 * @example
 * ```javascript
 * const provider = require('./massive-fetch-min5-us-index-futures');
 * const result = await provider.createJobs({}, 'flow-123');
 * // Creates jobs for all active futures (one per future)
 * ```
 */

const { dataIngestionQueue } = require('../../queues');
const { ensureWorkersHealthy } = require('../../../utils/workerVerification');
const pool = require('../../../config/dbConfig');
const moment = require('moment-timezone');
const alertManager = require('../../../services/alerting/alert-manager');

/**
 * Get active US Index Futures that need 5-minute data processing
 * 
 * @async
 * @function getActiveFuturesForMin5
 * @param {string} endDate - End date in YYYY-MM-DD format
 * @param {string|null} flowId - Flow ID for logging context
 * @returns {Promise<Array<Object>>} Array of future objects
 */
const getActiveFuturesForMin5 = async (endDate, flowId = null) => {
  try {
    const query = `
      SELECT 
        f.id, 
        f.ticker, 
        f.min5_last_date, 
        f.min5_processed,
        (SELECT MAX(trade_date) FROM min5_us_index_futures_history WHERE future_id = f.id) as max_trade_date,
        (SELECT COUNT(*) FROM min5_us_index_futures_history WHERE future_id = f.id) as record_count
      FROM us_index_futures f 
      WHERE f.active = true 
        AND f.high_priority = true
        AND f.min5_processed = false
      ORDER BY f.ticker
    `;
    
    const { rows } = await pool.query(query);
    console.log(`📊 [MASSIVE MIN5 FUTURES PROVIDER] Found ${rows.length} active futures needing 5-minute data processing`);
    
    return rows;
  } catch (error) {
    console.error('❌ [MASSIVE MIN5 FUTURES PROVIDER] Error fetching futures:', error.message);
    throw error;
  }
};

/**
 * Calculate start date (default: 1 year before end date for intraday data)
 */
const calculateStartDate = (endDate) => {
  return moment.tz(endDate, 'YYYY-MM-DD', 'America/New_York')
    .subtract(1, 'year')
    .format('YYYY-MM-DD');
};

module.exports = {
  jobConfig: {
    name: 'massive-fetch-min5-us-index-futures',
    description: 'Massive 5-minute historical data fetch provider for US Index Futures',
    queue: 'data-ingestion-queue',
    data: {
      type: 'data-ingestion',
      script: 'massive-fetch-min5-us-index-futures.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  /**
   * Create jobs for active US Index Futures that need 5-minute data
   */
  createJobs: async function(parameters = {}, flowId = null) {
    const startTime = Date.now();
    
    try {
      // Verify workers are healthy
      await ensureWorkersHealthy({
        minInstances: 1,
        processName: 'midas-workers',
        requireReadinessFile: true
      });
      
      // Calculate end date (current day in EST)
      const endDate = moment().tz('America/New_York').format('YYYY-MM-DD');
      
      // Reset min5_processed flags
      try {
        const resetResult = await pool.query(`
          UPDATE us_index_futures 
          SET min5_processed = false 
          WHERE active = true AND high_priority = true
        `);
        console.log(`🔄 [MASSIVE MIN5 FUTURES PROVIDER] Reset ${resetResult.rowCount} futures (min5_processed = false)`);
      } catch (resetError) {
        console.error('❌ [MASSIVE MIN5 FUTURES PROVIDER] Error resetting flags:', resetError.message);
      }
      
      // Get active futures
      const futures = await getActiveFuturesForMin5(endDate, flowId);
      
      if (!futures || futures.length === 0) {
        return {
          success: true,
          totalJobsCreated: 0,
          failedJobs: 0,
          duration: Date.now() - startTime,
          totalFutures: 0,
          skipped: true,
          skipReason: 'no_futures_needing_processing',
          flowId: flowId
        };
      }
      
      const startDate = calculateStartDate(endDate);
      let totalJobsCreated = 0;
      let totalJobsFailed = 0;
      let skippedCount = 0;
      
      // Create jobs for each future
      const bulkJobs = [];
      
      for (const future of futures) {
        let adjustedStart;
        
        try {
          if (future.max_trade_date) {
            const maxTradeDateStr = moment.tz(future.max_trade_date, 'America/New_York').format('YYYY-MM-DD');
            adjustedStart = moment.tz(maxTradeDateStr, 'YYYY-MM-DD', 'America/New_York')
              .add(1, 'day')
              .format('YYYY-MM-DD');
          } else {
            adjustedStart = startDate;
          }
        } catch (err) {
          adjustedStart = startDate;
        }
        
        // Skip if no new data needed
        if (moment.tz(adjustedStart, 'YYYY-MM-DD', 'America/New_York').isAfter(moment.tz(endDate, 'YYYY-MM-DD', 'America/New_York'))) {
          skippedCount++;
          continue;
        }
        
        // Create job data (type: 'futures-min5' for routing)
        bulkJobs.push({
          name: `massive-futures-min5-${future.ticker}-${adjustedStart}-${endDate}`,
          data: {
            futureId: future.id,
            ticker: future.ticker,
            startDate: adjustedStart,
            endDate: endDate,
            type: 'futures-min5', // Routes to processMassiveTimeframeJob in workers.js
            instrumentType: 'futures',
            usIndexFutureId: future.id, // Distinguish from 'futures' table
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
        totalJobsCreated = jobs.length;
        console.log(`✅ [MASSIVE MIN5 FUTURES PROVIDER] Created ${jobs.length} jobs`);
      }
      
      const duration = Date.now() - startTime;
      
      console.log(`\n✅ [MASSIVE MIN5 FUTURES PROVIDER] Job creation completed:`);
      console.log(`   📊 Total futures: ${futures.length}`);
      console.log(`   ✅ Jobs created: ${totalJobsCreated}`);
      console.log(`   ⏭️  Skipped: ${skippedCount}`);
      
      return {
        success: true,
        totalJobsCreated: totalJobsCreated,
        failedJobs: totalJobsFailed,
        duration: duration,
        totalFutures: futures.length,
        skipped: skippedCount,
        flowId: flowId,
        dateRange: `${startDate} to ${endDate}`
      };
      
    } catch (error) {
      console.error('❌ [MASSIVE MIN5 FUTURES PROVIDER] Error in createJobs:', error);
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 0,
        duration: Date.now() - startTime,
        totalFutures: 0,
        flowId: flowId,
        error: error.message
      };
    }
  }
};

