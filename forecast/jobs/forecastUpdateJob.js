/**
 * Forecast Update Job Processor
 * 
 * BullMQ job processor for forecast updates.
 * Processes jobs from calculation-queue with type 'forecast-update'.
 * 
 * CRITICAL FIX #1: Staggered calculations per timeframe
 * - Only recalculates when new bar is complete
 * - Uses lastCalculatedAt timestamp in Redis to track completion
 * - Prevents wasted CPU on incomplete bars
 */

const { updateAllForecasts } = require('../engine');
const { logger } = require('../../utils/logger');

/**
 * Process forecast update job
 * @param {Object} job - BullMQ job object
 * @returns {Promise<Object>} Job result
 */
async function processForecastUpdateJob(job) {
  const startTime = Date.now();
  const targetSymbol = job.data?.symbol || null;
  const targetTimeframe = job.data?.timeframe || null;
  
  try {
    logger.info('Starting forecast update job', {
      jobId: job.id,
      jobName: job.name,
      timeframe: targetTimeframe || job.data?.timeframe || 'all',
      symbol: targetSymbol || 'all',
      type: 'forecast_update_start'
    });
    
    // Update job progress
    await job.updateProgress(10);
    
    // Call the main forecast update function with optional filters
    const results = await updateAllForecasts({
      symbol: targetSymbol,
      timeframe: targetTimeframe
    });
    
    const duration = Date.now() - startTime;
    
    // Update job progress to completion
    await job.updateProgress(100);
    
    logger.info('Forecast update job completed', {
      jobId: job.id,
      duration,
      updated: results.updated,
      failed: results.failed,
      skipped: results.skipped,
      regimeChanges: results.regimeChanges.length,
      type: 'forecast_update_complete'
    });
    
    return {
      success: true,
      ...results,
      duration,
      jobId: job.id,
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    
    logger.error('Forecast update job failed', {
      jobId: job.id,
      error: error.message,
      stack: error.stack,
      duration,
      attemptsMade: job.attemptsMade,
      type: 'forecast_update_failed'
    });
    
    // Let BullMQ handle retries based on job configuration
    throw error;
  }
}

module.exports = {
  processForecastUpdateJob
};

