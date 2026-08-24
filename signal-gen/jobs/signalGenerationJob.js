/**
 * Signal Generation Job Handler
 * 
 * BullMQ job processor for signal generation.
 * Processes deployments and generates signals on a repeating schedule.
 * 
 * ⚠️ Phase 4.2: BullMQ Repeating Job Handler
 */

const { Worker } = require('bullmq');
const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');
const { processDeployment, processAllDeployments } = require('../engine');
const configLoader = require('../config/configLoader');
// Phase 9.2: Initialize Prometheus metrics periodic updates
const prometheusMetrics = require('../monitoring/prometheusMetrics');

/**
 * Create and start signal generation worker
 * 
 * @returns {Worker} BullMQ worker instance
 */
function createSignalGenerationWorker() {
  const worker = new Worker(
    'signal-generation-queue',
    async (job) => {
      const startTime = Date.now();
      const { deploymentId, processAll } = job.data;

      try {
        logger.info('Processing signal generation job', {
          jobId: job.id,
          jobName: job.name,
          deploymentId,
          processAll
        });

        let signals = [];

        // Handle both 'process-all-deployments' and 'process-deployment' job names
        // Phase 4.3 creates deployment-specific jobs with name 'process-deployment'
        if (processAll || job.name === 'process-all-deployments') {
          // Process all active deployments
          signals = await processAllDeployments();
        } else if (deploymentId || job.name === 'process-deployment') {
          // Process single deployment (from Phase 4.3 deployment-specific jobs)
          const pool = require('../../config/dbConfig');
          const deploymentIdToUse = deploymentId || job.data.deploymentId;
          
          if (!deploymentIdToUse) {
            throw new Error('Deployment ID is required for process-deployment job');
          }
          
          const result = await pool.query(
            `SELECT * FROM strategy_deployments WHERE id = $1`,
            [deploymentIdToUse]
          );

          if (result.rows.length === 0) {
            throw new Error(`Deployment ${deploymentIdToUse} not found`);
          }

          const deployment = result.rows[0];
          
          // Parse parameters if they're a JSON string
          if (deployment.parameters && typeof deployment.parameters === 'string') {
            try {
              deployment.parameters = JSON.parse(deployment.parameters);
            } catch (error) {
              logger.warn('Failed to parse deployment parameters as JSON', {
                deploymentId: deployment.id,
                error: error.message
              });
              deployment.parameters = {};
            }
          }
          
          const signal = await processDeployment(deployment);
          
          if (signal) {
            signals = [signal];
          }
        } else {
          throw new Error('Either deploymentId or processAll must be provided');
        }

        const duration = Date.now() - startTime;

        logger.info('Signal generation job completed', {
          jobId: job.id,
          deploymentId,
          processAll,
          signalsGenerated: signals.length,
          duration
        });

        return {
          success: true,
          signalsGenerated: signals.length,
          duration
        };

      } catch (error) {
        const duration = Date.now() - startTime;
        
        logger.error('Signal generation job failed', {
          jobId: job.id,
          deploymentId,
          processAll,
          error: error.message,
          stack: error.stack,
          duration
        });

        throw error;
      }
    },
    {
      connection: redis,
      concurrency: 1, // Process one deployment at a time to avoid overload
      limiter: {
        max: 10,
        duration: 60000 // Max 10 jobs per minute
      }
    }
  );

  // Worker event handlers
  worker.on('completed', (job) => {
    logger.debug('Signal generation job completed', {
      jobId: job.id
    });
  });

  worker.on('failed', (job, error) => {
    logger.error('Signal generation job failed', {
      jobId: job.id,
      error: error.message
    });
  });

  worker.on('error', (error) => {
    logger.error('Signal generation worker error', {
      error: error.message,
      stack: error.stack
    });
  });

  // Phase 9.2: Start Prometheus metrics periodic updates
  prometheusMetrics.startPeriodicUpdates();
  logger.info('Prometheus metrics periodic updates started');

  return worker;
}

/**
 * Schedule repeating signal generation jobs
 * 
 * @param {Object} queue - BullMQ queue instance
 * @returns {Promise<void>}
 */
async function scheduleSignalGenerationJobs(queue) {
  try {
    const config = configLoader.loadConfig();
    const schedules = config.deployment.schedules || {};

    // Remove existing timeframe-based repeating jobs only (not deployment-specific jobs)
    // Phase 4.3 creates deployment-specific jobs with ID pattern: signal-gen:${deploymentId}
    // We only want to remove timeframe-based jobs: signal-gen-${timeframe} and signal-gen-frequent
    const repeatableJobs = await queue.getRepeatableJobs();
    for (const job of repeatableJobs) {
      // Only remove timeframe-based jobs, not deployment-specific jobs (Phase 4.3)
      if (job.id && (
        job.id.startsWith('signal-gen-') && !job.id.includes(':') || // signal-gen-5m, signal-gen-15m, etc.
        job.id === 'signal-gen-frequent'
      )) {
        await queue.removeRepeatableByKey(job.key);
        logger.debug('Removed existing timeframe-based job', {
          jobId: job.id
        });
      }
    }

    // Schedule repeating job for each timeframe
    for (const [timeframe, cron] of Object.entries(schedules)) {
      await queue.add(
        'process-all-deployments',
        { processAll: true, timeframe },
        {
          repeat: {
            pattern: cron,
            tz: config.deployment.timezone || 'America/New_York'
          },
          jobId: `signal-gen-${timeframe}`,
          removeOnComplete: true,
          removeOnFail: false
        }
      );

      logger.info('Scheduled signal generation job', {
        timeframe,
        cron,
        timezone: config.deployment.timezone
      });
    }

    // Also add a more frequent job (every 30 seconds) for high-frequency timeframes
    await queue.add(
      'process-all-deployments',
      { processAll: true, timeframe: 'all' },
      {
        repeat: {
          every: 30000 // 30 seconds
        },
        jobId: 'signal-gen-frequent',
        removeOnComplete: true,
        removeOnFail: false
      }
    );

    logger.info('Signal generation jobs scheduled', {
      timeframeJobs: Object.keys(schedules).length,
      frequentJob: true
    });

  } catch (error) {
    logger.error('Error scheduling signal generation jobs', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  createSignalGenerationWorker,
  scheduleSignalGenerationJobs
};

