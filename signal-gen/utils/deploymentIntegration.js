/**
 * Deployment Integration Utilities
 * 
 * Helper functions for integrating Signal Generator with deployment system.
 * Handles cache warm-up, snapshot assignment, and job scheduling.
 */

const configLoader = require('../config/configLoader');
const { getActiveSnapshot } = require('./dataLoader');
const { getCachedBars } = require('../cache');
const { processDeployment } = require('../engine');
const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');
const { signalGenerationQueue } = require('../../jobs/queues');

/**
 * Warm up cache for deployment (TIER-2 FIX #9)
 * 
 * ⚠️ MANDATORY: Immediate warm-up — non-negotiable
 * - Loads bars from config.cache.warmupBars (default: 1000 bars)
 * - Pre-calculates indicators
 * - Runs strategy once → generates any immediate signal
 * - **No cold-start missed trades**
 * 
 * @param {Object} deployment - Deployment object
 * @returns {Promise<Object>} Warm-up result
 */
async function warmupCacheForDeployment(deployment) {
  try {
    const config = configLoader.loadConfig();
    const warmupBars = config.cache.warmupBars || 1000;

    logger.info('Warming up cache for deployment', {
      deploymentId: deployment.id,
      symbol: deployment.symbol,
      timeframe: deployment.timeframe,
      warmupBars
    });

    // Load bars from snapshot (will cache automatically)
    const bars = await getCachedBars(
      deployment.symbol,
      deployment.timeframe,
      warmupBars
    );

    if (!bars || bars.length === 0) {
      throw new Error(`No bars available for cache warm-up: ${deployment.symbol} ${deployment.timeframe}`);
    }

    logger.info('Cache warm-up completed', {
      deploymentId: deployment.id,
      barsLoaded: bars.length,
      warmupBars
    });

    // Optional: Pre-run strategy once to generate immediate signal if applicable
    // This ensures no cold-start missed trades
    try {
      const signal = await processDeployment(deployment);
      if (signal) {
        logger.info('Immediate signal generated during warm-up', {
          deploymentId: deployment.id,
          signalType: signal.direction
        });
      }
    } catch (signalError) {
      // Don't fail warm-up if signal generation fails
      logger.warn('Signal generation during warm-up failed (non-critical)', {
        deploymentId: deployment.id,
        error: signalError.message
      });
    }

    return {
      success: true,
      barsLoaded: bars.length,
      warmupBars
    };

  } catch (error) {
    logger.error('Cache warm-up failed', {
      deploymentId: deployment.id,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Get or create snapshot for deployment (TIER-1 FIX #2)
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<number>} Snapshot ID
 */
async function getSnapshotForDeployment(symbol, timeframe) {
  try {
    // Get active snapshot for symbol/timeframe
    const snapshot = await getActiveSnapshot(symbol, timeframe);

    if (!snapshot) {
      throw new Error(
        `No snapshot found for ${symbol} ${timeframe}. ` +
        `A data snapshot must exist before deploying a strategy. ` +
        `Create a snapshot using Run Engine first.`
      );
    }

    logger.info('Snapshot assigned to deployment', {
      symbol,
      timeframe,
      snapshotId: snapshot.id,
      barCount: snapshot.bar_count
    });

    return snapshot.id;

  } catch (error) {
    logger.error('Error getting snapshot for deployment', {
      symbol,
      timeframe,
      error: error.message
    });
    throw error;
  }
}

/**
 * Create repeating BullMQ job for deployment
 * 
 * @param {Object} deployment - Deployment object
 * @returns {Promise<string>} Job ID
 */
async function createDeploymentJob(deployment) {
  try {
    const config = configLoader.loadConfig();
    const schedules = config.deployment.schedules || {};
    const timezone = config.deployment.timezone || 'America/New_York';
    const timeframe = deployment.timeframe || '5m';

    // Get cron pattern for timeframe (default to 5m if not found)
    const cronPattern = schedules[timeframe] || schedules['5m'] || '*/5 * * * *';
    const jobId = `signal-gen:${deployment.id}`;

    // Remove existing job if it exists
    try {
      const existingJobs = await signalGenerationQueue.getRepeatableJobs();
      for (const job of existingJobs) {
        if (job.id === jobId) {
          await signalGenerationQueue.removeRepeatableByKey(job.key);
        }
      }
    } catch (error) {
      // Ignore errors when removing non-existent jobs
    }

    // Create repeating job for this deployment
    await signalGenerationQueue.add(
      'process-deployment',
      {
        deploymentId: deployment.id,
        processAll: false
      },
      {
        repeat: {
          pattern: cronPattern,
          tz: timezone
        },
        jobId,
        removeOnComplete: true,
        removeOnFail: false
      }
    );

    logger.info('Deployment job created', {
      deploymentId: deployment.id,
      jobId,
      cronPattern,
      timezone,
      timeframe
    });

    return jobId;

  } catch (error) {
    logger.error('Error creating deployment job', {
      deploymentId: deployment.id,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Pause deployment job
 * 
 * @param {number} deploymentId - Deployment ID
 * @returns {Promise<void>}
 */
async function pauseDeploymentJob(deploymentId) {
  try {
    const jobId = `signal-gen:${deploymentId}`;
    const repeatableJobs = await signalGenerationQueue.getRepeatableJobs();
    
    for (const job of repeatableJobs) {
      if (job.id === jobId) {
        await signalGenerationQueue.removeRepeatableByKey(job.key);
        logger.info('Deployment job paused', {
          deploymentId,
          jobId
        });
        return;
      }
    }

    logger.warn('Deployment job not found for pausing', {
      deploymentId,
      jobId
    });

  } catch (error) {
    logger.error('Error pausing deployment job', {
      deploymentId,
      error: error.message
    });
    throw error;
  }
}

/**
 * Remove deployment job
 * 
 * @param {number} deploymentId - Deployment ID
 * @returns {Promise<void>}
 */
async function removeDeploymentJob(deploymentId) {
  try {
    const jobId = `signal-gen:${deploymentId}`;
    const repeatableJobs = await signalGenerationQueue.getRepeatableJobs();
    
    for (const job of repeatableJobs) {
      if (job.id === jobId) {
        await signalGenerationQueue.removeRepeatableByKey(job.key);
        logger.info('Deployment job removed', {
          deploymentId,
          jobId
        });
        return;
      }
    }

    logger.warn('Deployment job not found for removal', {
      deploymentId,
      jobId
    });

  } catch (error) {
    logger.error('Error removing deployment job', {
      deploymentId,
      error: error.message
    });
    throw error;
  }
}

/**
 * Initialize deployment for Signal Generator
 * 
 * This function performs all Signal Generator initialization steps:
 * 1. Get snapshot_id (TIER-1 FIX #2)
 * 2. Warm up cache (TIER-2 FIX #9)
 * 3. Initialize position state (TIER-1 FIX #3)
 * 4. Create repeating BullMQ job
 * 
 * @param {Object} deployment - Deployment object
 * @returns {Promise<Object>} Initialization result
 */
async function initializeDeploymentForSignalGen(deployment) {
  try {
    logger.info('Initializing deployment for Signal Generator', {
      deploymentId: deployment.id,
      symbol: deployment.symbol,
      timeframe: deployment.timeframe
    });

    // Step 1: Get snapshot_id (TIER-1 FIX #2)
    const snapshotId = await getSnapshotForDeployment(
      deployment.symbol,
      deployment.timeframe
    );

    // Step 2: Update deployment with snapshot_id and initialize position state
    await pool.query(
      `UPDATE strategy_deployments 
       SET snapshot_id = $1,
           current_position = 'flat',
           entry_bar_index = NULL,
           bars_since_entry = 0,
           updated_at = NOW()
       WHERE id = $2`,
      [snapshotId, deployment.id]
    );

    // Step 3: Warm up cache (TIER-2 FIX #9)
    // Get updated deployment with snapshot_id
    const updatedDeploymentResult = await pool.query(
      `SELECT * FROM strategy_deployments WHERE id = $1`,
      [deployment.id]
    );
    const updatedDeployment = updatedDeploymentResult.rows[0];

    const warmupResult = await warmupCacheForDeployment(updatedDeployment);

    // Step 4: Create repeating BullMQ job
    const jobId = await createDeploymentJob(updatedDeployment);

    // Step 5: Store job ID in deployment record
    await pool.query(
      `UPDATE strategy_deployments 
       SET bullmq_job_id = $1, updated_at = NOW()
       WHERE id = $2`,
      [jobId, deployment.id]
    );

    logger.info('Deployment initialized for Signal Generator', {
      deploymentId: deployment.id,
      snapshotId,
      jobId,
      warmupBars: warmupResult.barsLoaded
    });

    return {
      success: true,
      snapshotId,
      jobId,
      warmupResult
    };

  } catch (error) {
    logger.error('Error initializing deployment for Signal Generator', {
      deploymentId: deployment.id,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  warmupCacheForDeployment,
  getSnapshotForDeployment,
  createDeploymentJob,
  pauseDeploymentJob,
  removeDeploymentJob,
  initializeDeploymentForSignalGen
};

