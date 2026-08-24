/**
 * Phase 4.1: Futures Data Ingestion Provider
 * 
 * Automated daily/weekly ingestion provider for Alpha Miner historical data foundation.
 * Keeps data_snapshots continuously up-to-date with zero manual intervention.
 * 
 * **Implementation Pattern:**
 * - Uses existing BullMQ provider pattern (identical to forecast, signal-gen, etc.)
 * - Uses exact same logic as Phase 2 script (via services/polygonDataIngestion.js)
 * - Zero code duplication - single source of truth for Polygon API integration
 * 
 * **Scheduled Jobs:**
 * 1. Daily job - 02:15 EST → updates last 7 days for all symbols/timeframes (1m–daily)
 * 2. Weekly job - Sunday 03:00 EST → full backfill audit + gap repair
 * 
 * **Features:**
 * - Smart incremental updates (checks coverage before downloading)
 * - Resume support (from symbol_processing_state table)
 * - Gap detection and logging
 * - Comprehensive error handling and alerting
 * - Worker health verification before execution
 * 
 * @module jobs/providers/data-ingestion/futuresDataIngestion
 */

const { dataIngestionQueue } = require('../../queues');
const { ensureWorkersHealthy } = require('../../../utils/workerVerification');
const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');
const polygonDataIngestion = require('../../../services/polygonDataIngestion');
const futuresSymbolQueries = require('../../../utils/futuresSymbolQueries');
const dataCoverageAnalysis = require('../../../utils/dataCoverageAnalysis');
const gapFixing = require('../../../utils/gapFixing');
const moment = require('moment-timezone');

// Configuration
const CONFIG = {
  timeframes: ['1m', '5m', '15m', '1h', 'daily'],
  dailyLookbackDays: 7, // Update last 7 days for daily job
  weeklyLookbackYears: 12, // Full audit for 12 years for weekly job
  minCoveragePercent: 90, // Skip if coverage ≥90%
  recentDataThreshold: 7, // Skip if latest bar < 7 days old
  criticalGapThreshold: 5, // Critical gaps >5 bars
  chunkDays: 60 // 60-day chunks for API safety
};

/**
 * Daily job: Incremental updates (last 7 days)
 * Updates last 7 days for all symbols/timeframes
 */
async function daily() {
  const startTime = Date.now();
  const executionId = `daily-${moment.tz('America/New_York').format('YYYY-MM-DD-HHmmss')}`;
  
  logger.info('🚀 Starting daily futures data ingestion', {
    type: 'futures_ingestion_daily_start',
    executionId,
    timestamp: moment.tz('America/New_York').toISOString()
  });

  try {
    // Verify workers are healthy
    try {
      await ensureWorkersHealthy({
        minInstances: 1,
        processName: 'midas-workers',
        requireReadinessFile: true
      });
    } catch (workerError) {
      const errorMessage = `Workers are not healthy. Cannot execute daily ingestion. ${workerError.message}`;
      logger.error(errorMessage, {
        type: 'futures_ingestion_worker_unavailable',
        executionId,
        error: workerError.message
      });

      await alertManager.createAlert({
        type: 'futures-ingestion-worker-unavailable',
        category: 'data-ingestion',
        severity: 'critical',
        title: 'Futures Data Ingestion - Workers Not Available',
        message: errorMessage,
        context_data: {
          provider: 'futuresDataIngestion',
          executionId,
          jobType: 'daily',
          error: workerError.message,
          timestamp: new Date().toISOString()
        },
        source: 'futuresDataIngestion'
      });

      throw new Error(errorMessage);
    }

    // Calculate date range (last 7 days)
    const endDate = moment.tz('America/New_York').endOf('day');
    const startDate = endDate.clone().subtract(CONFIG.dailyLookbackDays, 'days').startOf('day');

    logger.info(`📅 Daily ingestion date range: ${startDate.format('YYYY-MM-DD')} to ${endDate.format('YYYY-MM-DD')}`, {
      type: 'futures_ingestion_date_range',
      executionId,
      startDate: startDate.format('YYYY-MM-DD'),
      endDate: endDate.format('YYYY-MM-DD')
    });

    // Get active futures symbols
    const symbols = await futuresSymbolQueries.getActiveFuturesSymbols({ activeOnly: true });
    
    if (!symbols || symbols.length === 0) {
      logger.warn('No active futures symbols found for daily ingestion', {
        type: 'futures_ingestion_no_symbols',
        executionId
      });

      return {
        success: true,
        executionId,
        totalBarsInserted: 0,
        totalBarsSkipped: 0,
        totalErrors: 0,
        symbolsProcessed: 0,
        symbolsSkipped: 0,
        duration: Date.now() - startTime,
        skipped: true,
        skipReason: 'no_symbols'
      };
    }

    logger.info(`📊 Found ${symbols.length} active futures symbols`, {
      type: 'futures_ingestion_symbols_found',
      executionId,
      symbolCount: symbols.length
    });

    // Process each symbol/timeframe combination
    let totalBarsInserted = 0;
    let totalBarsSkipped = 0;
    let totalErrors = 0;
    let symbolsProcessed = 0;
    let symbolsSkipped = 0;
    const errors = [];

    for (const symbolData of symbols) {
      const { symbol, polygonTicker } = symbolData;

      if (!polygonTicker) {
        logger.warn(`Skipping ${symbol}: missing polygon_ticker`, {
          type: 'futures_ingestion_skip_missing_ticker',
          executionId,
          symbol
        });
        symbolsSkipped++;
        continue;
      }

      for (const timeframe of CONFIG.timeframes) {
        try {
          // Smart check: Skip if already has recent data
          const recentData = await dataCoverageAnalysis.hasRecentData(
            symbol,
            timeframe,
            CONFIG.recentDataThreshold
          );

          if (recentData.hasRecent) {
            logger.debug(`Skipping ${symbol}/${timeframe}: recent data exists (${recentData.daysOld} days old)`, {
              type: 'futures_ingestion_skip_recent',
              executionId,
              symbol,
              timeframe,
              daysOld: recentData.daysOld
            });
            symbolsSkipped++;
            continue;
          }

          // Check coverage
          const coverage = await dataCoverageAnalysis.calculateCoverage(
            symbol,
            timeframe,
            startDate,
            endDate
          );

          if (coverage.coverage >= CONFIG.minCoveragePercent) {
            logger.debug(`Skipping ${symbol}/${timeframe}: coverage ${coverage.coverage.toFixed(2)}% ≥ ${CONFIG.minCoveragePercent}%`, {
              type: 'futures_ingestion_skip_coverage',
              executionId,
              symbol,
              timeframe,
              coverage: coverage.coverage
            });
            symbolsSkipped++;
            continue;
          }

          // Fetch and store bars
          logger.info(`🔄 Processing ${symbol}/${timeframe}...`, {
            type: 'futures_ingestion_processing',
            executionId,
            symbol,
            timeframe,
            polygonTicker,
            startDate: startDate.format('YYYY-MM-DD'),
            endDate: endDate.format('YYYY-MM-DD')
          });

          const result = await polygonDataIngestion.fetchAndStoreBars(
            symbol,
            polygonTicker,
            timeframe,
            startDate,
            endDate,
            {
              chunkDays: CONFIG.chunkDays,
              resume: true // Resume from last successful timestamp
            }
          );

          totalBarsInserted += result.totalInserted;
          totalBarsSkipped += result.totalSkipped;
          totalErrors += result.totalErrors;
          symbolsProcessed++;

          logger.info(`✅ Completed ${symbol}/${timeframe}: ${result.totalInserted} inserted, ${result.totalSkipped} skipped`, {
            type: 'futures_ingestion_complete',
            executionId,
            symbol,
            timeframe,
            inserted: result.totalInserted,
            skipped: result.totalSkipped,
            errors: result.totalErrors
          });

          // Small delay between symbol/timeframe combinations
          await new Promise(resolve => setTimeout(resolve, 500));
        } catch (error) {
          totalErrors++;
          errors.push({
            symbol,
            timeframe,
            error: error.message
          });

          logger.error(`❌ Error processing ${symbol}/${timeframe}: ${error.message}`, {
            type: 'futures_ingestion_error',
            executionId,
            symbol,
            timeframe,
            error: error.message,
            stack: error.stack
          });
        }
      }
    }

    const duration = Date.now() - startTime;
    const summary = {
      success: totalErrors === 0,
      executionId,
      totalBarsInserted,
      totalBarsSkipped,
      totalErrors,
      symbolsProcessed,
      symbolsSkipped,
      duration,
      errors: errors.length > 0 ? errors : undefined
    };

    logger.info(`✅ Daily futures data ingestion completed: ${totalBarsInserted.toLocaleString()} bars inserted across ${symbolsProcessed} combinations`, {
      type: 'futures_ingestion_daily_complete',
      ...summary
    });

    // Create alert if errors occurred
    if (totalErrors > 0) {
      await alertManager.createAlert({
        type: 'futures-ingestion-daily-errors',
        category: 'data-ingestion',
        severity: totalErrors > 5 ? 'critical' : 'warning',
        title: 'Futures Data Ingestion - Daily Job Errors',
        message: `Daily ingestion completed with ${totalErrors} error(s). ${totalBarsInserted.toLocaleString()} bars inserted, ${symbolsProcessed} combinations processed.`,
        context_data: {
          provider: 'futuresDataIngestion',
          executionId,
          jobType: 'daily',
          ...summary
        },
        source: 'futuresDataIngestion'
      });
    }

    return summary;
  } catch (error) {
    logger.error(`❌ Fatal error in daily futures data ingestion: ${error.message}`, {
      type: 'futures_ingestion_daily_fatal_error',
      executionId,
      error: error.message,
      stack: error.stack
    });

    await alertManager.createAlert({
      type: 'futures-ingestion-daily-fatal-error',
      category: 'data-ingestion',
      severity: 'critical',
      title: 'Futures Data Ingestion - Daily Job Fatal Error',
      message: `Daily ingestion failed: ${error.message}`,
      context_data: {
        provider: 'futuresDataIngestion',
        executionId,
        jobType: 'daily',
        error: error.message,
        stack: error.stack,
        timestamp: new Date().toISOString()
      },
      source: 'futuresDataIngestion'
    });

    throw error;
  }
}

/**
 * Weekly job: Full audit + gap repair
 * Performs full backfill audit for all symbols/timeframes and fixes gaps
 */
async function weekly() {
  const startTime = Date.now();
  const executionId = `weekly-${moment.tz('America/New_York').format('YYYY-MM-DD-HHmmss')}`;
  
  logger.info('🚀 Starting weekly futures data audit and gap repair', {
    type: 'futures_ingestion_weekly_start',
    executionId,
    timestamp: moment.tz('America/New_York').toISOString()
  });

  try {
    // Verify workers are healthy
    try {
      await ensureWorkersHealthy({
        minInstances: 1,
        processName: 'midas-workers',
        requireReadinessFile: true
      });
    } catch (workerError) {
      const errorMessage = `Workers are not healthy. Cannot execute weekly audit. ${workerError.message}`;
      logger.error(errorMessage, {
        type: 'futures_ingestion_worker_unavailable',
        executionId,
        error: workerError.message
      });

      await alertManager.createAlert({
        type: 'futures-ingestion-worker-unavailable',
        category: 'data-ingestion',
        severity: 'critical',
        title: 'Futures Data Ingestion - Workers Not Available',
        message: errorMessage,
        context_data: {
          provider: 'futuresDataIngestion',
          executionId,
          jobType: 'weekly',
          error: workerError.message,
          timestamp: new Date().toISOString()
        },
        source: 'futuresDataIngestion'
      });

      throw new Error(errorMessage);
    }

    // Calculate date range (12 years back)
    const endDate = moment.tz('America/New_York').endOf('day');
    const startDate = endDate.clone().subtract(CONFIG.weeklyLookbackYears, 'years').startOf('day');

    logger.info(`📅 Weekly audit date range: ${startDate.format('YYYY-MM-DD')} to ${endDate.format('YYYY-MM-DD')}`, {
      type: 'futures_ingestion_date_range',
      executionId,
      startDate: startDate.format('YYYY-MM-DD'),
      endDate: endDate.format('YYYY-MM-DD')
    });

    // Get active futures symbols
    const symbols = await futuresSymbolQueries.getActiveFuturesSymbols({ activeOnly: true });
    
    if (!symbols || symbols.length === 0) {
      logger.warn('No active futures symbols found for weekly audit', {
        type: 'futures_ingestion_no_symbols',
        executionId
      });

      return {
        success: true,
        executionId,
        totalBarsInserted: 0,
        gapsFixed: 0,
        symbolsAudited: 0,
        duration: Date.now() - startTime,
        skipped: true,
        skipReason: 'no_symbols'
      };
    }

    logger.info(`📊 Auditing ${symbols.length} active futures symbols`, {
      type: 'futures_ingestion_symbols_found',
      executionId,
      symbolCount: symbols.length
    });

    // Process each symbol/timeframe combination
    let totalBarsInserted = 0;
    let totalGapsFixed = 0;
    let symbolsAudited = 0;
    let totalErrors = 0;
    const errors = [];

    for (const symbolData of symbols) {
      const { symbol, polygonTicker } = symbolData;

      if (!polygonTicker) {
        logger.warn(`Skipping ${symbol}: missing polygon_ticker`, {
          type: 'futures_ingestion_skip_missing_ticker',
          executionId,
          symbol
        });
        continue;
      }

      for (const timeframe of CONFIG.timeframes) {
        try {
          logger.info(`🔍 Auditing ${symbol}/${timeframe}...`, {
            type: 'futures_ingestion_auditing',
            executionId,
            symbol,
            timeframe
          });

          // Detect gaps
          const gapAnalysis = await dataCoverageAnalysis.detectGaps(
            symbol,
            timeframe,
            startDate,
            endDate,
            CONFIG.criticalGapThreshold
          );

          // Fix gaps if found
          if (gapAnalysis.hasCriticalGaps) {
            logger.info(`🔧 Fixing ${gapAnalysis.criticalGaps.length} critical gaps for ${symbol}/${timeframe}...`, {
              type: 'futures_ingestion_gap_fixing',
              executionId,
              symbol,
              timeframe,
              gapCount: gapAnalysis.criticalGaps.length
            });

            const fixResults = await gapFixing.fixGaps(
              symbol,
              polygonTicker,
              timeframe,
              startDate,
              endDate,
              {
                minGapPercent: 1.0,
                maxGapsToFix: 50,
                criticalGapThreshold: CONFIG.criticalGapThreshold,
                verbose: false
              }
            );

            totalGapsFixed += fixResults.gapsFixed;
            totalBarsInserted += fixResults.barsInserted;

            logger.info(`✅ Fixed ${fixResults.gapsFixed} gaps for ${symbol}/${timeframe}: ${fixResults.barsInserted} bars inserted`, {
              type: 'futures_ingestion_gap_fixed',
              executionId,
              symbol,
              timeframe,
              gapsFixed: fixResults.gapsFixed,
              barsInserted: fixResults.barsInserted
            });
          } else {
            logger.debug(`✅ No critical gaps found for ${symbol}/${timeframe}`, {
              type: 'futures_ingestion_no_gaps',
              executionId,
              symbol,
              timeframe
            });
          }

          symbolsAudited++;

          // Small delay between symbol/timeframe combinations
          await new Promise(resolve => setTimeout(resolve, 500));
        } catch (error) {
          totalErrors++;
          errors.push({
            symbol,
            timeframe,
            error: error.message
          });

          logger.error(`❌ Error auditing ${symbol}/${timeframe}: ${error.message}`, {
            type: 'futures_ingestion_audit_error',
            executionId,
            symbol,
            timeframe,
            error: error.message,
            stack: error.stack
          });
        }
      }
    }

    const duration = Date.now() - startTime;
    const summary = {
      success: totalErrors === 0,
      executionId,
      totalBarsInserted,
      gapsFixed: totalGapsFixed,
      symbolsAudited,
      totalErrors,
      duration,
      errors: errors.length > 0 ? errors : undefined
    };

    logger.info(`✅ Weekly futures data audit completed: ${totalGapsFixed} gaps fixed, ${totalBarsInserted.toLocaleString()} bars inserted across ${symbolsAudited} combinations`, {
      type: 'futures_ingestion_weekly_complete',
      ...summary
    });

    // Create alert if errors occurred
    if (totalErrors > 0) {
      await alertManager.createAlert({
        type: 'futures-ingestion-weekly-errors',
        category: 'data-ingestion',
        severity: totalErrors > 5 ? 'critical' : 'warning',
        title: 'Futures Data Ingestion - Weekly Audit Errors',
        message: `Weekly audit completed with ${totalErrors} error(s). ${totalGapsFixed} gaps fixed, ${totalBarsInserted.toLocaleString()} bars inserted.`,
        context_data: {
          provider: 'futuresDataIngestion',
          executionId,
          jobType: 'weekly',
          ...summary
        },
        source: 'futuresDataIngestion'
      });
    }

    return summary;
  } catch (error) {
    logger.error(`❌ Fatal error in weekly futures data audit: ${error.message}`, {
      type: 'futures_ingestion_weekly_fatal_error',
      executionId,
      error: error.message,
      stack: error.stack
    });

    await alertManager.createAlert({
      type: 'futures-ingestion-weekly-fatal-error',
      category: 'data-ingestion',
      severity: 'critical',
      title: 'Futures Data Ingestion - Weekly Audit Fatal Error',
      message: `Weekly audit failed: ${error.message}`,
      context_data: {
        provider: 'futuresDataIngestion',
        executionId,
        jobType: 'weekly',
        error: error.message,
        stack: error.stack,
        timestamp: new Date().toISOString()
      },
      source: 'futuresDataIngestion'
    });

    throw error;
  }
}

/**
 * Create jobs function (for flow-based execution)
 * Creates jobs in BullMQ queue for flow management system
 */
async function createJobs(parameters = {}, flowId = null) {
  const startTime = Date.now();
  
  try {
    // Verify workers are healthy
    await ensureWorkersHealthy({
      minInstances: 1,
      processName: 'midas-workers',
      requireReadinessFile: true
    });

    // Determine job type from parameters or default to daily
    const jobType = parameters.jobType || 'daily';
    
    // Create job in queue
    const job = await dataIngestionQueue.add('futures-data-ingestion', {
      flowId,
      provider: 'futuresDataIngestion',
      jobType,
      executedAt: new Date().toISOString(),
      parameters
    }, {
      priority: 2,
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 2000
      }
    });

    logger.info(`✅ Created futures data ingestion job: ${job.id} (type: ${jobType})`, {
      type: 'futures_ingestion_job_created',
      flowId,
      jobId: job.id,
      jobType
    });

    return {
      success: true,
      totalJobsCreated: 1,
      failedJobs: 0,
      duration: Date.now() - startTime,
      flowId,
      jobs: [job]
    };
  } catch (error) {
    logger.error(`❌ Failed to create futures data ingestion job: ${error.message}`, {
      type: 'futures_ingestion_job_creation_error',
      flowId,
      error: error.message,
      stack: error.stack
    });

    return {
      success: false,
      totalJobsCreated: 0,
      failedJobs: 1,
      duration: Date.now() - startTime,
      flowId,
      error: error.message
    };
  }
}

module.exports = {
  jobConfig: {
    name: 'futuresDataIngestion',
    description: 'Automated futures data ingestion for Alpha Miner',
    queue: 'data-ingestion-queue',
    data: {
      type: 'data-ingestion',
      script: 'futuresDataIngestion.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  daily,
  weekly,
  createJobs
};

