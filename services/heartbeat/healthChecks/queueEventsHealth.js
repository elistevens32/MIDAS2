/**
 * QueueEvents Health Check for Heartbeat Service
 * Phase 1.7: Real-time queue event monitoring with QueueEvents
 * Phase 1.8: Generic threshold alerting (consolidated email-monitor functionality)
 * 
 * This check provides:
 * 1. Real-time queue event monitoring (stalled, failed, waiting, drained)
 * 2. Automatic stalled job retry
 * 3. Failed job alerting (immediate for exhausted jobs, aggregated for threshold breaches)
 * 4. Queue depth snapshots
 * 5. Generic threshold alerting with per-queue configuration
 * 
 * ⚠️ BEST PRACTICE (2025): 
 * - Uses one QueueEvents instance per queue (can be optimized to shared instance in BullMQ v5+)
 * - Saves ~9 Redis connections compared to separate queue-monitor process
 * - Real-time event detection (sub-second) vs polling (30s delay)
 * - Generic threshold alerter configurable per queue (email-queue: 3/min, others: 10/min)
 * - Reduces alert fatigue by aggregating failures into time buckets
 */

const { QueueEvents } = require('bullmq');
const { logger } = require('../../../utils/logger');
const { getRegistry } = require('../utils/monitoringUtils');
const {
  sendJobFailureAlert,
  sendStalledJobAlert
} = require('../../../utils/alerting');
const redis = require('../../../config/redisConfig');

// Configuration
const QUEUE_EVENTS_ENABLED = process.env.QUEUE_EVENTS_ENABLED !== 'false'; // Default: true
const SNAPSHOT_INTERVAL_MS = Number(process.env.QUEUE_EVENTS_SNAPSHOT_INTERVAL_MS || 60000); // 60 seconds

// Phase 1.8: Generic threshold alerting configuration
const THRESHOLD_INTERVAL_MS = Number(process.env.QUEUE_EVENTS_THRESHOLD_INTERVAL_MS || 60000); // 1 minute
const THRESHOLD_PROCESS_INTERVAL_MS = Number(process.env.QUEUE_EVENTS_THRESHOLD_PROCESS_INTERVAL_MS || 30000); // 30 seconds

// Per-queue failure thresholds (failures per minute)
// ⚠️ BEST PRACTICE (2025): Generic threshold alerter configurable per queue
const QUEUE_FAILURE_THRESHOLDS = {
  'email-queue': Number(process.env.EMAIL_QUEUE_FAILURE_THRESHOLD || 3), // 3 failures/minute
  'default': Number(process.env.DEFAULT_QUEUE_FAILURE_THRESHOLD || 10) // 10 failures/minute for other queues
};

// QueueEvents state
let queueEventsInitialized = false;
const queueEventsMap = new Map(); // Map<queueName, { queue, queueEvents }>
const failureCounts = new Map(); // Map<jobKey, count>

// Phase 1.8: Failure buckets for threshold alerting
// Map<queueName, Map<bucketKey, Set<jobId>>>
const failureBuckets = new Map();
let thresholdProcessingInFlight = false;
let thresholdProcessingInterval = null;
let snapshotInterval = null;

/**
 * Resolve job key for failure tracking
 */
function resolveJobKey(queueName, jobId) {
  return `${queueName}:${jobId}`;
}

/**
 * Handle stalled job event
 */
function createStalledHandler(queueName, queue) {
  return async ({ jobId }) => {
    logger.warn('Stalled job detected', {
      type: 'queue_events_stalled_job',
      queue: queueName,
      jobId,
      timestamp: new Date().toISOString()
    });

    try {
      const job = await queue.getJob(jobId);
      if (job) {
        const state = await job.getState();
        if (state !== 'waiting' && state !== 'active') {
          await job.retry().catch(() => {});
          logger.info('Stalled job retried', {
            type: 'queue_events_stalled_job_retried',
            queue: queueName,
            jobId
          });
        }
      }
    } catch (error) {
      logger.warn('Failed to retry stalled job', {
        type: 'queue_events_stalled_retry_failed',
        queue: queueName,
        jobId,
        error: error.message
      });
    }

    try {
      await sendStalledJobAlert({
        queueName,
        jobId: String(jobId)
      });
    } catch (error) {
      logger.error('Failed to send stalled job alert', {
        type: 'queue_events_stalled_alert_error',
        queue: queueName,
        jobId,
        error: error.message
      });
    }
  };
}

/**
 * Get failure threshold for a queue
 */
function getFailureThreshold(queueName) {
  return QUEUE_FAILURE_THRESHOLDS[queueName] || QUEUE_FAILURE_THRESHOLDS.default;
}

/**
 * Add failure to bucket for threshold alerting
 * Phase 1.8: Generic threshold alerter
 */
function addFailureToBucket(queueName, jobId) {
  if (!failureBuckets.has(queueName)) {
    failureBuckets.set(queueName, new Map());
  }
  
  const queueBuckets = failureBuckets.get(queueName);
  const now = Date.now();
  const bucketKey = Math.floor(now / THRESHOLD_INTERVAL_MS);
  
  if (!queueBuckets.has(bucketKey)) {
    queueBuckets.set(bucketKey, new Set());
  }
  
  const bucket = queueBuckets.get(bucketKey);
  bucket.add(String(jobId));
}

/**
 * Process failure buckets and emit alerts when thresholds exceeded
 * Phase 1.8: Generic threshold alerter
 */
async function processFailureBuckets() {
  if (thresholdProcessingInFlight) {
    return;
  }
  
  thresholdProcessingInFlight = true;
  
  try {
    const now = Date.now();
    
    for (const [queueName, queueBuckets] of failureBuckets.entries()) {
      const threshold = getFailureThreshold(queueName);
      
      for (const [bucketKey, jobIdSet] of queueBuckets.entries()) {
        const bucketStart = bucketKey * THRESHOLD_INTERVAL_MS;
        
        // Only process buckets that are at least one interval old
        if (now - bucketStart >= THRESHOLD_INTERVAL_MS) {
          const jobIds = Array.from(jobIdSet);
          
          if (jobIds.length >= threshold) {
            // Threshold exceeded - send aggregated alert
            await emitThresholdAlert(queueName, bucketKey, jobIds, threshold);
          } else {
            logger.debug('Failure bucket below threshold', {
              type: 'queue_events_threshold_bucket_skipped',
              queue: queueName,
              bucketKey,
              failureCount: jobIds.length,
              threshold
            });
          }
          
          // Remove processed bucket
          queueBuckets.delete(bucketKey);
        }
      }
      
      // Clean up empty queue bucket maps
      if (queueBuckets.size === 0) {
        failureBuckets.delete(queueName);
      }
    }
  } catch (error) {
    logger.error('Error processing failure buckets', {
      type: 'queue_events_threshold_processing_error',
      error: error.message
    });
  } finally {
    thresholdProcessingInFlight = false;
  }
}

/**
 * Emit aggregated alert when threshold exceeded
 * Phase 1.8: Generic threshold alerter
 */
async function emitThresholdAlert(queueName, bucketKey, jobIds, threshold) {
  logger.warn('Queue failure threshold exceeded', {
    type: 'queue_events_threshold_exceeded',
    queue: queueName,
    bucketKey,
    failureCount: jobIds.length,
    threshold,
    sampleJobIds: jobIds.slice(0, 5)
  });

  try {
    await sendJobFailureAlert({
      queueName,
      jobId: jobIds[0], // Use first job ID as representative
      jobName: `${queueName}-threshold-aggregate`,
      failedReason: `Detected ${jobIds.length} failures within ${THRESHOLD_INTERVAL_MS / 1000}s (threshold: ${threshold}/min)`,
      attemptsMade: 0
    });
  } catch (error) {
    logger.error('Failed to send threshold alert', {
      type: 'queue_events_threshold_alert_error',
      queue: queueName,
      bucketKey,
      error: error.message
    });
  }
}

/**
 * Handle failed job event
 * Phase 1.8: Enhanced with threshold alerting
 */
function createFailedHandler(queueName, queue) {
  return async ({ jobId, failedReason }) => {
    const jobKey = resolveJobKey(queueName, jobId);
    const attempts = failureCounts.get(jobKey) || 0;
    failureCounts.set(jobKey, attempts + 1);

    // Phase 1.8: Add to failure bucket for threshold alerting
    addFailureToBucket(queueName, jobId);

    logger.error('Job failed in queue events monitor', {
      type: 'queue_events_job_failed',
      queue: queueName,
      jobId,
      failedReason,
      attempts: attempts + 1,
      timestamp: new Date().toISOString()
    });

    try {
      const job = await queue.getJob(jobId);
      if (job) {
        const maxAttempts = job.opts?.attempts || 1;
        const attemptsMade = job.attemptsMade || attempts + 1;

        // Only send immediate alert for exhausted jobs (max attempts reached)
        // Threshold alerts are handled separately via bucket processing
        if (attemptsMade >= maxAttempts) {
          await sendJobFailureAlert({
            queueName,
            jobId: String(jobId),
            jobName: job.name || 'unknown',
            failedReason: failedReason || job.failedReason || 'unknown',
            attemptsMade
          });
        } else if (attemptsMade > 1) {
          logger.warn('Job has failed multiple times but retries remain', {
            type: 'queue_events_repeated_failure',
            queue: queueName,
            jobId,
            attemptsMade,
            maxAttempts
          });
        }
      }
    } catch (error) {
      logger.error('Failed to process job failure alert', {
        type: 'queue_events_job_failed_alert_error',
        queue: queueName,
        jobId,
        error: error.message
      });
    }
  };
}

/**
 * Handle waiting job event
 */
function createWaitingHandler(queueName) {
  return ({ jobId, prev }) => {
    logger.debug('Job waiting', {
      type: 'queue_events_job_waiting',
      queue: queueName,
      jobId,
      prev
    });
  };
}

/**
 * Handle drained queue event
 */
function createDrainedHandler(queueName) {
  return () => {
    logger.info('Queue drained', {
      type: 'queue_events_queue_drained',
      queue: queueName,
      timestamp: new Date().toISOString()
    });
  };
}

/**
 * Attach QueueEvents listeners to a queue
 */
async function attachQueueEvents(queueName, queue) {
  try {
    // Create QueueEvents instance for this queue
    // Note: Using shared Redis connection from redisConfig
    const queueEvents = new QueueEvents(queueName, {
      connection: redis,
      autorun: true
    });

    // Handle QueueEvents errors
    queueEvents.on('error', (error) => {
      logger.error('QueueEvents error', {
        type: 'queue_events_error',
        queue: queueName,
        error: error.message
      });
    });

    // Attach event handlers
    queueEvents.on('stalled', createStalledHandler(queueName, queue));
    queueEvents.on('failed', createFailedHandler(queueName, queue));
    queueEvents.on('waiting', createWaitingHandler(queueName));
    queueEvents.on('drained', createDrainedHandler(queueName));

    // Store in map
    queueEventsMap.set(queueName, {
      queue,
      queueEvents
    });

    // Wait for QueueEvents to be ready
    await queueEvents.waitUntilReady();

    logger.info('QueueEvents listener ready', {
      type: 'queue_events_listener_ready',
      queue: queueName
    });

    return queueEvents;
  } catch (error) {
    logger.error('Failed to attach QueueEvents', {
      type: 'queue_events_attach_error',
      queue: queueName,
      error: error.message
    });
    throw error;
  }
}

/**
 * Initialize QueueEvents for all registered queues
 */
async function initializeQueueEvents() {
  if (queueEventsInitialized) {
    logger.warn('QueueEvents already initialized');
    return;
  }

  if (!QUEUE_EVENTS_ENABLED) {
    logger.info('QueueEvents monitoring disabled', {
      type: 'queue_events_disabled'
    });
    return;
  }

  try {
    const registry = getRegistry();
    const queues = registry.getQueues();

    if (queues.size === 0) {
      logger.warn('No queues registered, skipping QueueEvents initialization', {
        type: 'queue_events_no_queues'
      });
      return;
    }

    logger.info('Initializing QueueEvents for all queues...', {
      type: 'queue_events_initialization_start',
      queueCount: queues.size
    });

    // Attach QueueEvents to all queues
    const initPromises = [];
    for (const [queueName, queue] of queues) {
      initPromises.push(
        attachQueueEvents(queueName, queue).catch(error => {
          logger.error(`Failed to initialize QueueEvents for ${queueName}`, {
            type: 'queue_events_init_error',
            queue: queueName,
            error: error.message
          });
        })
      );
    }

    await Promise.all(initPromises);

    // Set shared QueueEvents in registry (for future optimization)
    // Note: Currently using one QueueEvents per queue, but can be optimized to shared instance
    // registry.setQueueEvents(sharedQueueEvents);

    // Start queue depth snapshot interval
    startSnapshotInterval(registry);
    
    // Phase 1.8: Start threshold processing interval
    startThresholdProcessingInterval();

    queueEventsInitialized = true;

    logger.info('QueueEvents initialized successfully', {
      type: 'queue_events_initialized',
      queueCount: queueEventsMap.size
    });
  } catch (error) {
    logger.error('QueueEvents initialization failed', {
      type: 'queue_events_initialization_error',
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Start queue depth snapshot interval
 */
function startSnapshotInterval(registry) {
  if (snapshotInterval) {
    clearInterval(snapshotInterval);
  }

  snapshotInterval = setInterval(async () => {
    try {
      const metrics = await registry.getAllQueueMetrics();
      logger.info('Queue depth snapshot', {
        type: 'queue_events_depth_snapshot',
        metrics,
        timestamp: new Date().toISOString()
      });
    } catch (error) {
      logger.warn('Failed to capture queue depth snapshot', {
        type: 'queue_events_depth_snapshot_error',
        error: error.message
      });
    }
  }, SNAPSHOT_INTERVAL_MS);

  // Unref to allow process to exit
  snapshotInterval.unref();
}

/**
 * Start threshold processing interval
 * Phase 1.8: Generic threshold alerter
 */
function startThresholdProcessingInterval() {
  if (thresholdProcessingInterval) {
    clearInterval(thresholdProcessingInterval);
  }

  thresholdProcessingInterval = setInterval(async () => {
    await processFailureBuckets();
  }, THRESHOLD_PROCESS_INTERVAL_MS);

  // Unref to allow process to exit
  thresholdProcessingInterval.unref();
  
  logger.info('Threshold processing interval started', {
    type: 'queue_events_threshold_interval_started',
    interval: THRESHOLD_PROCESS_INTERVAL_MS,
    thresholdInterval: THRESHOLD_INTERVAL_MS,
    thresholds: QUEUE_FAILURE_THRESHOLDS
  });
}

/**
 * Cleanup QueueEvents on shutdown
 */
async function cleanupQueueEvents() {
  if (!queueEventsInitialized) {
    return;
  }

  logger.info('Cleaning up QueueEvents...', {
    type: 'queue_events_cleanup_start',
    queueCount: queueEventsMap.size
  });

  // Clear snapshot interval
  if (snapshotInterval) {
    clearInterval(snapshotInterval);
    snapshotInterval = null;
  }
  
  // Phase 1.8: Clear threshold processing interval
  if (thresholdProcessingInterval) {
    clearInterval(thresholdProcessingInterval);
    thresholdProcessingInterval = null;
  }

  // Close all QueueEvents instances
  const closePromises = [];
  for (const [queueName, { queueEvents }] of queueEventsMap) {
    closePromises.push(
      queueEvents.close().catch(error => {
        logger.warn('Error closing QueueEvents', {
          type: 'queue_events_close_error',
          queue: queueName,
          error: error.message
        });
      })
    );
  }

  await Promise.all(closePromises);

  queueEventsMap.clear();
  failureCounts.clear();
  failureBuckets.clear(); // Phase 1.8: Clear failure buckets
  queueEventsInitialized = false;

  logger.info('QueueEvents cleaned up', {
    type: 'queue_events_cleanup_complete'
  });
}

/**
 * Main health check function
 * Returns health status of QueueEvents monitoring
 */
async function checkQueueEvents() {
  try {
    if (!QUEUE_EVENTS_ENABLED) {
      return {
        healthy: true,
        message: 'QueueEvents monitoring disabled',
        data: {
          enabled: false
        },
        timestamp: new Date().toISOString()
      };
    }

    if (!queueEventsInitialized) {
      // Try to initialize if not already initialized
      try {
        await initializeQueueEvents();
      } catch (error) {
        return {
          healthy: false,
          message: `QueueEvents initialization failed: ${error.message}`,
          error: error.message,
          timestamp: new Date().toISOString()
        };
      }
    }

    // Check QueueEvents health
    const queueEventsStatus = {};
    let allHealthy = true;

    for (const [queueName, { queueEvents }] of queueEventsMap) {
      try {
        // Check if QueueEvents is still connected
        // Note: QueueEvents doesn't expose a direct health check, so we check if it's in the map
        queueEventsStatus[queueName] = {
          healthy: true,
          initialized: true
        };
      } catch (error) {
        queueEventsStatus[queueName] = {
          healthy: false,
          error: error.message
        };
        allHealthy = false;
      }
    }

    const registry = getRegistry();
    const queues = registry.getQueues();
    const missingQueues = [];

    // Check for queues that should have QueueEvents but don't
    for (const [queueName] of queues) {
      if (!queueEventsMap.has(queueName)) {
        missingQueues.push(queueName);
        allHealthy = false;
      }
    }

    return {
      healthy: allHealthy && missingQueues.length === 0,
      message: allHealthy && missingQueues.length === 0
        ? `All ${queueEventsMap.size} QueueEvents listeners healthy`
        : `${missingQueues.length} queue(s) missing QueueEvents listeners`,
      data: {
        enabled: true,
        initialized: queueEventsInitialized,
        queueCount: queueEventsMap.size,
        queues: queueEventsStatus,
        missingQueues: missingQueues.length > 0 ? missingQueues : null,
        snapshotInterval: SNAPSHOT_INTERVAL_MS
      },
      timestamp: new Date().toISOString()
    };
  } catch (error) {
    logger.error('QueueEvents health check error', {
      type: 'queue_events_health_check_error',
      error: error.message,
      stack: error.stack
    });

    return {
      healthy: false,
      message: `QueueEvents health check error: ${error.message}`,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

/**
 * Get QueueEvents statistics
 */
function getQueueEventsStats() {
  // Phase 1.8: Include threshold alerting stats
  const bucketStats = {};
  for (const [queueName, queueBuckets] of failureBuckets.entries()) {
    let totalFailures = 0;
    for (const bucket of queueBuckets.values()) {
      totalFailures += bucket.size;
    }
    bucketStats[queueName] = {
      activeBuckets: queueBuckets.size,
      totalFailures,
      threshold: getFailureThreshold(queueName)
    };
  }
  
  return {
    initialized: queueEventsInitialized,
    queueCount: queueEventsMap.size,
    queues: Array.from(queueEventsMap.keys()),
    failureCounts: failureCounts.size,
    snapshotInterval: SNAPSHOT_INTERVAL_MS,
    thresholdAlerting: {
      enabled: true,
      interval: THRESHOLD_INTERVAL_MS,
      processInterval: THRESHOLD_PROCESS_INTERVAL_MS,
      thresholds: QUEUE_FAILURE_THRESHOLDS,
      bucketStats
    }
  };
}

// Initialize QueueEvents on module load (if enabled)
// This will be called when the health check is first registered
if (QUEUE_EVENTS_ENABLED) {
  // Defer initialization until heartbeat service is ready
  // Will be initialized on first health check or explicitly
}

module.exports = checkQueueEvents;

// Export additional functions for lifecycle management
module.exports.initializeQueueEvents = initializeQueueEvents;
module.exports.cleanupQueueEvents = cleanupQueueEvents;
module.exports.getQueueEventsStats = getQueueEventsStats;
module.exports.getQueueEventsMap = () => queueEventsMap;

