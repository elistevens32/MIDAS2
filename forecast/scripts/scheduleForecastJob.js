/**
 * Schedule Staggered Forecast Update Jobs
 * 
 * CRITICAL FIX #1: Creates staggered BullMQ repeating jobs per timeframe.
 * Only recalculates when new bar is complete (prevents wasted CPU).
 * 
 * Staggered schedules:
 * - 5min: every 60 seconds
 * - 15min: every 5 minutes
 * - 1hour: every 15 minutes
 * - daily: every 4 hours
 * 
 * Note: The engine itself checks if new bar is complete before recalculating,
 * so these schedules are maximum frequencies - actual recalculation happens
 * only when new bars complete.
 */

const { calculationQueue } = require('../../jobs/queues');
const { logger } = require('../../utils/logger');
const { getDefaultInstruments } = require('../config/configLoader');

// Staggered schedules per timeframe
const TIMEFRAME_SCHEDULES = {
  '5min': { every: 60000 },      // Every 60 seconds
  '15min': { every: 300000 },   // Every 5 minutes
  '1hour': { every: 900000 },   // Every 15 minutes
  'daily': { every: 14400000 }  // Every 4 hours
};

/**
 * Schedule staggered forecast update jobs per timeframe
 */
async function scheduleForecastJobs() {
  try {
    logger.info('📊 Scheduling staggered forecast update jobs...');
    
    // Remove existing repeatable jobs if they exist
    const existingJobs = await calculationQueue.getRepeatableJobs();

    // Get instruments (roots) from config
    const symbols = getDefaultInstruments();

    for (const symbol of symbols) {
      for (const [timeframe, schedule] of Object.entries(TIMEFRAME_SCHEDULES)) {
        const jobId = `forecast-update-${symbol}-${timeframe}`;
        const existingJob = existingJobs.find(job => job.id === jobId);
        
        if (existingJob) {
          await calculationQueue.removeRepeatableByKey(existingJob.key);
          logger.info(`Removed existing forecast update job for ${symbol}/${timeframe}`);
        }

        // Add staggered repeating job for this symbol/timeframe
        await calculationQueue.add(
          'forecast-update',
          {
            type: 'forecast-update',
            symbol,
            timeframe,
            description: `Update forecasts for ${symbol} ${timeframe}`
          },
          {
            repeat: {
              every: schedule.every,
              tz: 'America/New_York' // EST timezone per MIDAS standards
            },
            jobId,
            priority: 3, // Medium priority
            attempts: 3,
            backoff: {
              type: 'exponential',
              delay: 5000
            },
            removeOnComplete: 100,
            removeOnFail: 50
          }
        );

        logger.info(`✅ Scheduled forecast update job for ${symbol} ${timeframe} (every ${schedule.every / 1000} seconds)`);
      }
    }

    logger.info('✅ Scheduled all staggered forecast update jobs');
  } catch (error) {
    logger.error('❌ Failed to schedule forecast update jobs:', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Remove all forecast update jobs (useful for cleanup/testing)
 */
async function removeForecastJobs() {
  try {
    logger.info('🗑️  Removing forecast update jobs...');
    
    const existingJobs = await calculationQueue.getRepeatableJobs();
    const forecastJobs = existingJobs.filter(job => job.id && job.id.startsWith('forecast-update-'));
    
    for (const job of forecastJobs) {
      await calculationQueue.removeRepeatableByKey(job.key);
      logger.info(`Removed forecast update job: ${job.id}`);
    }
    
    logger.info(`✅ Removed ${forecastJobs.length} forecast update jobs`);
  } catch (error) {
    logger.error('❌ Failed to remove forecast update jobs:', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  scheduleForecastJobs,
  removeForecastJobs
};

