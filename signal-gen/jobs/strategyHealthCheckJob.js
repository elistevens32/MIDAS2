/**
 * Strategy Health Check Job
 * 
 * Phase 2.2 - Check 5: Dark Forest Health Metrics
 * 
 * Daily job that reads Dark Forest metrics from strategies table and disables
 * decaying strategies (half_life_months < 6 OR toxicity > 0.7).
 * 
 * Runs daily to ensure strategies are disabled within 24 hours of decay detection.
 */

const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');
const { getAllActiveStrategiesWithMetrics, isStrategyDecaying, getDecayThresholds } = require('../../shared/darkforest/darkForestMetricsLoader');

/**
 * Disable a strategy in the database
 * 
 * @param {number} strategyId - Strategy ID
 * @param {string} reason - Reason for disabling
 * @returns {Promise<void>}
 */
async function disableStrategy(strategyId, reason) {
  try {
    await pool.query(
      `UPDATE strategies 
       SET active = false, 
           updated_at = NOW()
       WHERE id = $1`,
      [strategyId]
    );

    // Also set Redis flag for immediate blocking
    await redis.setex(`strategy:health:${strategyId}`, 86400, JSON.stringify({
      status: 'DECAYING',
      reason,
      timestamp: Date.now()
    }));

    logger.warn('Strategy disabled due to Dark Forest decay', {
      strategyId,
      reason
    });
  } catch (error) {
    logger.error('Error disabling strategy', {
      strategyId,
      reason,
      error: error.message
    });
    throw error;
  }
}

/**
 * Disable deployments for a strategy
 * 
 * @param {number} strategyId - Strategy ID
 * @param {string} reason - Reason for disabling
 * @returns {Promise<number>} Number of deployments disabled
 */
async function disableDeploymentsForStrategy(strategyId, reason) {
  try {
    const result = await pool.query(
      `UPDATE strategy_deployments 
       SET status = 'paused',
           pause_reason = $1,
           paused_at = NOW()
       WHERE strategy_id = $2 
         AND status = 'active'`,
      [reason, strategyId]
    );

    const disabledCount = result.rowCount || 0;

    if (disabledCount > 0) {
      logger.info('Deployments disabled for decaying strategy', {
        strategyId,
        disabledCount,
        reason
      });
    }

    return disabledCount;
  } catch (error) {
    logger.error('Error disabling deployments for strategy', {
      strategyId,
      reason,
      error: error.message
    });
    throw error;
  }
}

/**
 * Process strategy health check
 * 
 * Reads all active strategies, checks Dark Forest metrics, and disables
 * decaying strategies.
 * 
 * @returns {Promise<Object>} Health check results
 */
async function processStrategyHealthCheck() {
  const startTime = Date.now();
  const results = {
    totalStrategies: 0,
    healthyStrategies: 0,
    decayingStrategies: 0,
    disabledStrategies: 0,
    disabledDeployments: 0,
    errors: []
  };

  try {
    logger.info('Starting daily strategy health check');

    // Get all active strategies with Dark Forest metrics
    const strategies = await getAllActiveStrategiesWithMetrics();
    results.totalStrategies = strategies.length;

    logger.info('Found active strategies to check', {
      count: strategies.length
    });

    // Check each strategy
    for (const strategy of strategies) {
      try {
        const { decaying, reasons } = isStrategyDecaying(strategy);

        if (decaying) {
          results.decayingStrategies++;
          
          logger.warn('Strategy is decaying', {
            strategyId: strategy.id,
            strategyName: strategy.name,
            halfLifeMonths: strategy.halfLifeMonths,
            toxicity: strategy.toxicity,
            reasons
          });

          // Disable strategy
          const reason = `Dark Forest decay: ${reasons.join('; ')}`;
          await disableStrategy(strategy.id, reason);

          // Disable all deployments for this strategy
          const disabledDeployments = await disableDeploymentsForStrategy(strategy.id, reason);
          results.disabledDeployments += disabledDeployments;
          results.disabledStrategies++;
        } else {
          results.healthyStrategies++;
        }
      } catch (error) {
        logger.error('Error processing strategy health check', {
          strategyId: strategy.id,
          error: error.message
        });
        results.errors.push({
          strategyId: strategy.id,
          error: error.message
        });
      }
    }

    const duration = Date.now() - startTime;

    logger.info('Strategy health check completed', {
      duration,
      ...results
    });

    return {
      ...results,
      duration
    };
  } catch (error) {
    logger.error('Error in strategy health check', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Create and start strategy health check worker
 * 
 * @param {Object} queue - BullMQ queue
 * @returns {Object} Worker instance
 */
function createStrategyHealthCheckWorker(queue) {
  const { Worker } = require('bullmq');
  const worker = new Worker(
    'strategy-health-check',
    async (job) => {
      try {
        logger.info('Processing strategy health check job', {
          jobId: job.id,
          jobName: job.name
        });

        const results = await processStrategyHealthCheck();

        logger.info('Strategy health check job completed', {
          jobId: job.id,
          results
        });

        return results;
      } catch (error) {
        logger.error('Strategy health check job failed', {
          jobId: job.id,
          error: error.message,
          stack: error.stack
        });
        throw error;
      }
    },
    {
      concurrency: 1, // Process one health check at a time
      limiter: {
        max: 1,
        duration: 24 * 60 * 60 * 1000 // Max 1 job per 24 hours (safety limit)
      }
    }
  );

  worker.on('completed', (job) => {
    logger.debug('Strategy health check job completed', {
      jobId: job.id
    });
  });

  worker.on('failed', (job, error) => {
    logger.error('Strategy health check job failed', {
      jobId: job.id,
      error: error.message
    });
  });

  worker.on('error', (error) => {
    logger.error('Strategy health check worker error', {
      error: error.message
    });
  });

  return worker;
}

/**
 * Schedule daily strategy health check job
 * 
 * Runs daily at 02:00 EST to check all active strategies.
 * 
 * @param {Object} queue - BullMQ queue
 * @returns {Promise<void>}
 */
async function scheduleStrategyHealthCheck(queue) {
  try {
    // Remove existing repeating jobs
    const repeatableJobs = await queue.getRepeatableJobs();
    for (const job of repeatableJobs) {
      if (job.id === 'strategy-health-check') {
        await queue.removeRepeatableByKey(job.key);
        logger.debug('Removed existing strategy health check job', {
          jobId: job.id
        });
      }
    }

    // Schedule repeating job: runs daily at 02:00 EST
    await queue.add(
      'strategy-health-check',
      {},
      {
        repeat: {
          pattern: '0 2 * * *', // Daily at 02:00 EST (cron pattern)
          tz: 'America/New_York'
        },
        jobId: 'strategy-health-check'
      }
    );

    logger.info('Strategy health check job scheduled', {
      schedule: 'daily at 02:00 EST'
    });
  } catch (error) {
    logger.error('Error scheduling strategy health check job', {
      error: error.message
    });
    throw error;
  }
}

module.exports = {
  processStrategyHealthCheck,
  createStrategyHealthCheckWorker,
  scheduleStrategyHealthCheck,
  disableStrategy,
  disableDeploymentsForStrategy
};

