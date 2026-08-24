/**
 * Massive 5-Minute Historical Data Fetch Provider - Major ETFs
 * 
 * Phase 0: Multi-Timeframe Data Ingestion for ETFs
 * 
 * @module jobs/providers/data-ingestion/massive-fetch-min5-major-etfs
 * @description
 * This provider creates individual jobs for fetching Massive 5-minute historical data
 * for Major ETFs (SPY, QQQ, IWM).
 * 
 * @example
 * ```javascript
 * const provider = require('./massive-fetch-min5-major-etfs');
 * const result = await provider.createJobs({}, 'flow-123');
 * // Creates jobs for all active ETFs (one per ETF)
 * ```
 */

const { dataIngestionQueue } = require('../../queues');
const { ensureWorkersHealthy } = require('../../../utils/workerVerification');
const pool = require('../../../config/dbConfig');
const moment = require('moment-timezone');
const alertManager = require('../../../services/alerting/alert-manager');

/**
 * Get active Major ETFs that need 5-minute data processing
 * 
 * @async
 * @function getActiveEtfsForMin5
 * @param {string} endDate - End date in YYYY-MM-DD format
 * @param {string|null} flowId - Flow ID for logging context
 * @returns {Promise<Array<Object>>} Array of ETF objects
 */
const getActiveEtfsForMin5 = async (endDate, flowId = null) => {
  try {
    const query = `
      SELECT 
        e.id, 
        e.ticker, 
        e.min5_last_date, 
        e.min5_processed,
        (SELECT MAX(trade_date) FROM min5_major_etfs_history WHERE etf_id = e.id) as max_trade_date,
        (SELECT COUNT(*) FROM min5_major_etfs_history WHERE etf_id = e.id) as record_count
      FROM major_etfs e 
      WHERE e.active = true 
        AND e.high_priority = true
        AND e.min5_processed = false
      ORDER BY e.ticker
    `;
    
    const { rows } = await pool.query(query);
    console.log(`📊 [MASSIVE MIN5 ETFS PROVIDER] Found ${rows.length} active ETFs needing 5-minute data processing`);
    
    return rows;
  } catch (error) {
    console.error('❌ [MASSIVE MIN5 ETFS PROVIDER] Error fetching ETFs:', error.message);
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
    name: 'massive-fetch-min5-major-etfs',
    description: 'Massive 5-minute historical data fetch provider for Major ETFs',
    queue: 'data-ingestion-queue',
    data: {
      type: 'data-ingestion',
      script: 'massive-fetch-min5-major-etfs.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  /**
   * Create jobs for active Major ETFs that need 5-minute data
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
          UPDATE major_etfs 
          SET min5_processed = false 
          WHERE active = true AND high_priority = true
        `);
        console.log(`🔄 [MASSIVE MIN5 ETFS PROVIDER] Reset ${resetResult.rowCount} ETFs (min5_processed = false)`);
      } catch (resetError) {
        console.error('❌ [MASSIVE MIN5 ETFS PROVIDER] Error resetting flags:', resetError.message);
      }
      
      // Get active ETFs
      const etfs = await getActiveEtfsForMin5(endDate, flowId);
      
      if (!etfs || etfs.length === 0) {
        return {
          success: true,
          totalJobsCreated: 0,
          failedJobs: 0,
          duration: Date.now() - startTime,
          totalEtfs: 0,
          skipped: true,
          skipReason: 'no_etfs_needing_processing',
          flowId: flowId
        };
      }
      
      const startDate = calculateStartDate(endDate);
      let totalJobsCreated = 0;
      let totalJobsFailed = 0;
      let skippedCount = 0;
      
      // Create jobs for each ETF
      const bulkJobs = [];
      
      for (const etf of etfs) {
        let adjustedStart;
        
        try {
          if (etf.max_trade_date) {
            const maxTradeDateStr = moment.tz(etf.max_trade_date, 'America/New_York').format('YYYY-MM-DD');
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
        
        // Create job data (type: 'etfs-min5' for routing)
        bulkJobs.push({
          name: `massive-etfs-min5-${etf.ticker}-${adjustedStart}-${endDate}`,
          data: {
            etfId: etf.id,
            ticker: etf.ticker,
            startDate: adjustedStart,
            endDate: endDate,
            type: 'etfs-min5', // Routes to processMassiveTimeframeJob in workers.js
            instrumentType: 'etfs',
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
        console.log(`✅ [MASSIVE MIN5 ETFS PROVIDER] Created ${jobs.length} jobs`);
      }
      
      const duration = Date.now() - startTime;
      
      console.log(`\n✅ [MASSIVE MIN5 ETFS PROVIDER] Job creation completed:`);
      console.log(`   📊 Total ETFs: ${etfs.length}`);
      console.log(`   ✅ Jobs created: ${totalJobsCreated}`);
      console.log(`   ⏭️  Skipped: ${skippedCount}`);
      
      return {
        success: true,
        totalJobsCreated: totalJobsCreated,
        failedJobs: totalJobsFailed,
        duration: duration,
        totalEtfs: etfs.length,
        skipped: skippedCount,
        flowId: flowId,
        dateRange: `${startDate} to ${endDate}`
      };
      
    } catch (error) {
      console.error('❌ [MASSIVE MIN5 ETFS PROVIDER] Error in createJobs:', error);
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 0,
        duration: Date.now() - startTime,
        totalEtfs: 0,
        flowId: flowId,
        error: error.message
      };
    }
  }
};

