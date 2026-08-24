/**
 * Signal Quality Monitoring Job
 * 
 * Phase 10.3: Monitoring & Self-Detection
 * 
 * BullMQ repeating job that:
 * - Calculates quality metrics for all active deployments
 * - Detects anomalies
 * - Sends alerts if anomalies detected
 * - Stores metrics in database
 * 
 * Runs every hour to monitor signal generation health
 */

const { Worker } = require('bullmq');
const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');
const configLoader = require('../config/configLoader');
const { logger } = require('../../utils/logger');
const { calculateSignalQuality, detectAnomalies } = require('../monitoring/qualityMetrics');
const { sendAlert } = require('../../utils/alerting');

/**
 * Calculate and store quality metrics for all active deployments
 * 
 * @returns {Promise<Object>} Summary of metrics calculated
 */
async function calculateMetricsForAllDeployments() {
  try {
    const config = configLoader.loadConfig();
    const timeWindows = config.monitoring?.qualityMetricsWindows || ['1h', '24h', '7d'];
    
    // Get all active deployments
    const deploymentsResult = await pool.query(
      `SELECT id, symbol, timeframe, strategy_id 
       FROM strategy_deployments 
       WHERE active = true 
       AND (status IS NULL OR status = 'active')
       ORDER BY id ASC`,
      []
    );

    const deployments = deploymentsResult.rows;
    logger.info('Calculating quality metrics for deployments', {
      deploymentCount: deployments.length,
      timeWindows
    });

    const results = {
      deploymentsProcessed: 0,
      metricsStored: 0,
      anomaliesDetected: 0,
      errors: 0
    };

    // Calculate metrics for each deployment and each time window
    for (const deployment of deployments) {
      try {
        for (const timeWindow of timeWindows) {
          try {
            // Calculate quality metrics
            const metrics = await calculateSignalQuality(deployment.id, timeWindow);
            
            // Detect anomalies
            const anomalies = detectAnomalies(metrics);
            
            // Store metrics in database
            await pool.query(
              `INSERT INTO signal_quality_metrics (
                deployment_id, time_window, signals_generated, signals_filled,
                fill_rate, avg_confidence, win_rate, anomaly_flags, calculated_at
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [
                deployment.id,
                timeWindow,
                metrics.signalsGenerated,
                metrics.signalsFilled,
                metrics.fillRate,
                metrics.avgConfidence,
                metrics.winRate,
                JSON.stringify(anomalies),
                metrics.calculatedAt
              ]
            );

            results.metricsStored++;

            // Send alerts if anomalies detected
            if (anomalies.hasAnomalies) {
              results.anomaliesDetected++;
              
              // Determine severity based on anomaly count
              const severity = anomalies.anomalyCount >= 3 ? 'critical' : 'warning';
              
              // Build anomaly details
              const anomalyDetails = [];
              if (anomalies.tooManySignals) {
                anomalyDetails.push('Too many signals (spam)');
              }
              if (anomalies.tooFewSignals) {
                anomalyDetails.push('Too few signals (broken)');
              }
              if (anomalies.noSignals) {
                anomalyDetails.push('No signals generated');
              }
              if (anomalies.lowFillRate) {
                anomalyDetails.push('Low fill rate');
              }
              if (anomalies.decliningConfidence) {
                anomalyDetails.push('Declining confidence');
              }

              // Send alert
              await sendAlert({
                type: 'signal-quality-anomaly',
                category: 'signal-generation',
                severity,
                title: `Signal Quality Anomaly: Deployment ${deployment.id}`,
                message: `Deployment ${deployment.id} (${deployment.symbol} ${deployment.timeframe}) has ${anomalies.anomalyCount} anomaly(ies) in ${timeWindow} window: ${anomalyDetails.join(', ')}`,
                source: 'signal-quality-monitoring',
                context_data: {
                  deploymentId: deployment.id,
                  symbol: deployment.symbol,
                  timeframe: deployment.timeframe,
                  timeWindow,
                  metrics: {
                    signalsGenerated: metrics.signalsGenerated,
                    signalsFilled: metrics.signalsFilled,
                    fillRate: metrics.fillRate,
                    avgConfidence: metrics.avgConfidence,
                    signalRate: metrics.signalRate
                  },
                  anomalies
                },
                correlation_id: `signal-quality-${deployment.id}-${timeWindow}`
              });

              logger.warn('Signal quality anomaly detected', {
                deploymentId: deployment.id,
                symbol: deployment.symbol,
                timeframe: deployment.timeframe,
                timeWindow,
                anomalies
              });
            }

          } catch (error) {
            results.errors++;
            logger.error('Error calculating metrics for deployment/timeWindow', {
              deploymentId: deployment.id,
              timeWindow,
              error: error.message,
              stack: error.stack
            });
            // Continue with next deployment/timeWindow
          }
        }

        results.deploymentsProcessed++;

      } catch (error) {
        results.errors++;
        logger.error('Error processing deployment for monitoring', {
          deploymentId: deployment.id,
          error: error.message,
          stack: error.stack
        });
        // Continue with next deployment
      }
    }

    logger.info('Quality metrics calculation completed', results);

    return results;

  } catch (error) {
    logger.error('Error calculating metrics for all deployments', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Create and start signal quality monitoring worker
 * 
 * @returns {Worker} BullMQ worker instance
 */
function createMonitoringWorker() {
  const worker = new Worker(
    'signal-quality-monitoring',
    async (job) => {
      const startTime = Date.now();

      try {
        logger.info('Processing signal quality monitoring job', {
          jobId: job.id,
          jobName: job.name
        });

        const results = await calculateMetricsForAllDeployments();

        const duration = Date.now() - startTime;

        logger.info('Signal quality monitoring job completed', {
          jobId: job.id,
          results,
          duration
        });

        return {
          success: true,
          ...results,
          duration
        };

      } catch (error) {
        const duration = Date.now() - startTime;

        logger.error('Signal quality monitoring job failed', {
          jobId: job.id,
          error: error.message,
          stack: error.stack,
          duration
        });

        throw error;
      }
    },
    {
      connection: redis,
      concurrency: 1, // Process one monitoring run at a time
      limiter: {
        max: 2,
        duration: 60 * 60 * 1000 // Max 2 jobs per hour (safety limit)
      }
    }
  );

  // Worker event handlers
  worker.on('completed', (job) => {
    logger.debug('Signal quality monitoring job completed', {
      jobId: job.id
    });
  });

  worker.on('failed', (job, error) => {
    logger.error('Signal quality monitoring job failed', {
      jobId: job.id,
      error: error.message
    });
  });

  worker.on('error', (error) => {
    logger.error('Signal quality monitoring worker error', {
      error: error.message,
      stack: error.stack
    });
  });

  return worker;
}

/**
 * Schedule repeating signal quality monitoring job
 * 
 * Runs every hour to monitor signal generation health
 * 
 * @param {Object} queue - BullMQ queue instance
 * @returns {Promise<void>}
 */
async function scheduleMonitoringJob(queue) {
  try {
    const config = configLoader.loadConfig();
    const timezone = config.deployment?.timezone || 'America/New_York';

    // Remove existing repeating jobs
    const repeatableJobs = await queue.getRepeatableJobs();
    for (const job of repeatableJobs) {
      if (job.id === 'signal-quality-monitoring') {
        await queue.removeRepeatableByKey(job.key);
        logger.debug('Removed existing monitoring job', {
          jobId: job.id
        });
      }
    }

    // Schedule repeating job: runs every hour
    await queue.add(
      'calculate-quality-metrics',
      {},
      {
        repeat: {
          pattern: '0 * * * *', // Every hour at minute 0
          tz: timezone
        },
        jobId: 'signal-quality-monitoring',
        removeOnComplete: true,
        removeOnFail: false
      }
    );

    logger.info('Signal quality monitoring job scheduled', {
      schedule: 'hourly',
      timezone
    });

  } catch (error) {
    logger.error('Error scheduling signal quality monitoring job', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  createMonitoringWorker,
  scheduleMonitoringJob,
  calculateMetricsForAllDeployments
};

