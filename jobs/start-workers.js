#!/usr/bin/env node
/**
 * Unified Worker Startup Script
 * Phase 2.1-2.6: Simplified worker process - workers are pure background job processors
 *
 * This script starts all BullMQ workers for job processing.
 * All monitoring and recovery has been consolidated into the heartbeat service (port 4000).
 * Workers are pure background processes - they connect directly to Redis for job processing.
 *
 * Usage:
 *   node jobs/start-workers.js
 *
 * Or with PM2:
 *   pm2 start jobs/start-workers.js --name "midas-workers"
 *
 * Phase 2.1 Changes:
 * - Removed Express health monitoring server (port 3001)
 * - Removed health endpoint routes (/health, /metrics, /api/workers/status)
 * - Added startup readiness file (/tmp/midas-workers-ready) for heartbeat monitoring
 * - Added worker error handlers for logging
 * - Workers are now pure background processes with no port binding
 *
 * Phase 2.2 Changes:
 * - Removed worker state monitoring loop
 * - Removed PM2 restart logic from workers
 * - Removed worker state tracking (workerStateMap, workerRestartState, workerMonitorState)
 * - Removed monitoring functions (evaluateMonitoringSummary, collectWorkerStatusSnapshot, etc.)
 * - Removed alert sending for worker failures
 * - All monitoring and recovery now handled by heartbeat service
 *
 * Phase 2.3 Changes:
 * - Removed unused monitoring dependencies (path, redis direct import)
 * - Removed queue instances import (no longer needed for monitoring)
 * - Removed queueEventsMap and QueueEvents shutdown code
 * - Removed queues array (no longer needed)
 * - Cleaned up all monitoring-related imports and data structures
 *
 * Phase 2.4 Changes:
 * - Simplified worker registry (removed queue name from worker metadata)
 * - Removed START_MODE and isMinimalMode flags (no longer needed)
 * - Consolidated startup sequence into async startWorkers() function
 * - Streamlined initialization flow and logging
 * - Simplified worker array structure
 *
 * Phase 2.6 Changes:
 * - Removed redundant console.log statements (using logger only)
 * - Simplified shutdown logging (removed verbose console output)
 * - Streamlined startup logging
 * - Reduced logging verbosity while maintaining essential information
 * - Focused logging on core worker functionality
 */

// Phase 2.1: Health monitoring server removed - functionality consolidated into heartbeat service
// const express = require('express');
// const helmet = require('helmet');
// const rateLimit = require('express-rate-limit');
// Phase 2.3: path removed - no longer needed (was used for log paths in monitoring)
const path = require('path');
const fs = require('fs').promises;

// ============================================================================
// SINGLETON PATTERN & PROCESS GUARD - PREVENT MULTIPLE INSTANCES
// ============================================================================
// Phase: Worker Process Spawn Fix - Prevent multiple executions of start-workers.js
// This prevents the issue where start-workers.js is executed multiple times,
// creating duplicate Worker instances and accumulating hundreds of processes.

// Generate unique instance ID - use WORKER_INSTANCE_ID from env if available (for PM2 multi-instance)
const workerInstanceId = process.env.WORKER_INSTANCE_ID || 'default';
const instanceId = `workers-${workerInstanceId}-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;

// Global process guard to prevent multiple instances
// Note: This guard is per-process, so multiple PM2 instances can run safely
if (global.__MIDAS_WORKERS_START_INSTANCE) {
  console.error('🚨 CRITICAL: start-workers.js already running, exiting to prevent duplicate instances...');
  console.error('💡 This indicates a configuration issue. Check PM2 settings and process management.');
  console.error('💡 Instance ID:', global.__MIDAS_WORKERS_START_INSTANCE_ID);
  process.exit(1);
}
global.__MIDAS_WORKERS_START_INSTANCE = true;
global.__MIDAS_WORKERS_START_INSTANCE_ID = instanceId;

// PID file lock for additional protection - unique per worker instance
const pidFile = path.join(__dirname, `.workers-${workerInstanceId}.pid`);

// Async helper to check if file exists
async function fileExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

// Async PID file initialization
async function initializePidFile() {
  try {
    // Check for existing PID file
    if (await fileExists(pidFile)) {
      try {
        const existingPidContent = await fs.readFile(pidFile, 'utf8');
        const existingPid = parseInt(existingPidContent.trim());
        
        // Skip check if it's the current process (shouldn't happen, but handle gracefully)
        if (existingPid === process.pid) {
          console.log('🔒 PID file already contains current PID, continuing...');
          return; // Already have the lock
        }
        
        // Check if the process is still running
        try {
          process.kill(existingPid, 0); // Signal 0 just checks if process exists
          
          // Process exists - check if we're PM2 managed
          // PM2 handles process lifecycle, so we can be more lenient during restarts
          const isPm2Managed = !!process.env.PM2_HOME || process.env.pm_id !== undefined;
          
          if (isPm2Managed) {
            // Under PM2 management - this is likely a restart scenario
            // PM2 will handle killing the old process, so we can safely overwrite the PID file
            // But wait a moment to give the old process time to shut down gracefully
            console.log(`⏳ Existing process ${existingPid} found (PM2 restart detected). Waiting for graceful shutdown...`);
            
            // Wait up to 5 seconds for the old process to finish
            let waited = 0;
            const maxWait = 5000;
            const checkInterval = 500;
            
            while (waited < maxWait) {
              await new Promise(resolve => setTimeout(resolve, checkInterval));
              waited += checkInterval;
              
              try {
                process.kill(existingPid, 0);
                // Still running, continue waiting
              } catch (error) {
                // Process finished
                console.log(`✅ Old process ${existingPid} finished after ${waited}ms`);
                break;
              }
            }
            
            // Remove the PID file (old process finished or we're taking over)
            await fs.unlink(pidFile);
            console.log('🧹 PID file cleared for new process');
          } else {
            // Not PM2 managed - strict check to prevent duplicate instances
            console.error('🚨 CRITICAL: Another start-workers instance is already running (PID:', existingPid, ')');
            console.error('💡 This indicates a stale PID file or duplicate process. Exiting to prevent conflicts.');
            process.exit(1);
          }
        } catch (error) {
          // Process doesn't exist, remove stale PID file
          console.log('🧹 Removing stale PID file (process', existingPid, 'no longer exists)');
          await fs.unlink(pidFile);
        }
      } catch (error) {
        console.log('⚠️ Could not read PID file, removing it:', error.message);
        await fs.unlink(pidFile);
      }
    }

    // Write current PID to file
    await fs.writeFile(pidFile, process.pid.toString());
    console.log('🔒 PID lock acquired:', process.pid, '| Instance ID:', instanceId);
  } catch (error) {
    console.error('❌ Failed to create PID file:', error.message);
    process.exit(1);
  }
}

// Async cleanup function for graceful shutdown
async function cleanup() {
  try {
    if (await fileExists(pidFile)) {
      await fs.unlink(pidFile);
      console.log('🧹 PID file cleaned up');
    }
    global.__MIDAS_WORKERS_START_INSTANCE = false;
    global.__MIDAS_WORKERS_START_INSTANCE_ID = null;
    console.log('✅ Process guard released');
  } catch (error) {
    console.error('⚠️ Error during cleanup:', error.message);
  }
}

// Register cleanup handlers
process.on('SIGTERM', async () => {
  console.log('🛑 SIGTERM received, cleaning up...');
  await cleanup();
  // Shutdown manager will handle worker cleanup
  shutdownManager.initiateShutdown('SIGTERM');
});

process.on('SIGINT', async () => {
  console.log('🛑 SIGINT received, cleaning up...');
  await cleanup();
  // Shutdown manager will handle worker cleanup
  shutdownManager.initiateShutdown('SIGINT');
});

process.on('uncaughtException', async (error) => {
  console.error('❌ Uncaught Exception:', error);
  await cleanup();
  shutdownManager.initiateShutdown('uncaughtException');
});

process.on('unhandledRejection', async (reason, promise) => {
  console.error('❌ Unhandled Rejection at:', promise, 'reason:', reason);
  await cleanup();
  shutdownManager.initiateShutdown('unhandledRejection');
});
// Phase 2.2: exec and util removed - no longer needed for PM2 restart logic
// const { exec } = require('child_process');
// const util = require('util');
// Phase 2.3: redis removed - workers connect via queue/worker instances, not direct redis import
// const redis = require('../config/redisConfig');
const { logger } = require('../utils/logger');
// Phase 2.2: Alerting functions removed - monitoring handled by heartbeat service
// const {
//   sendWorkerHealthAlert,
//   sendWorkerStateTransitionAlert
// } = require('../utils/alerting');
const { gracefulShutdown: shutdownManager } = require('../utils/gracefulShutdown');
const { safeRedisQuit } = require('../utils/redisHelper');

const {
  flowSchedulerWorker,
  dataIngestionWorker,
  calculationWorker,
  emailWorker,
  healthCheckWorker,
  dataValidationWorker,
  tradeWorker,
  signalWorker,
  signalGenerationWorker,
  maxHoldingTimeWatchdogWorker,
  signalQualityMonitoringWorker,
  orderIntentWorker,
  polygonBulkIngestWorker, // Phase 2-B: Polygon bulk ingest worker
  loadParquetToPostgresWorker // Phase 2-B: Parquet load worker
} = require('./workers');

// Phase 2.3: Queue instances removed - no longer needed for monitoring
// Workers connect to queues via worker instances, not direct queue imports
// const {
//   flowSchedulerQueue,
//   dataIngestionQueue,
//   calculationQueue,
//   emailQueue,
//   dataValidationQueue,
//   healthCheckQueue,
//   tradeQueue,
//   basicQueue
// } = require('./queues');

// Phase 2.2: execPromise removed - no longer needed for PM2 restart logic
// const execPromise = util.promisify(exec);

// Phase 2.4: Simplified configuration - removed monitoring-related flags
const readinessTimeoutMs = Number(process.env.WORKER_READINESS_TIMEOUT_MS || 15000);
const autoExitMs = Number(process.env.WORKER_AUTO_EXIT_MS || 0);

// Phase 2.1: Startup readiness file path (for heartbeat service to monitor)
const READINESS_FILE_PATH = process.env.WORKER_READINESS_FILE || '/tmp/midas-workers-ready';

// Phase 2.3: Monitoring-related data structures removed
// - queueEventsMap removed (QueueEvents monitoring handled by heartbeat)
// - queues array removed (no longer needed for monitoring)
// All monitoring is now handled by the heartbeat service

// Phase 2.4: Simplified worker registry - only essential information needed
const workers = [
  { key: 'flowScheduler', label: 'Flow Scheduler Worker', worker: flowSchedulerWorker },
  { key: 'dataIngestion', label: 'Data Ingestion Worker', worker: dataIngestionWorker },
  { key: 'calculation', label: 'Calculation Worker', worker: calculationWorker },
  { key: 'email', label: 'Email Worker', worker: emailWorker },
  { key: 'healthCheck', label: 'Health Check Worker', worker: healthCheckWorker },
  { key: 'dataValidation', label: 'Data Validation Worker', worker: dataValidationWorker },
  { key: 'trade', label: 'Trade Worker', worker: tradeWorker },
  { key: 'signal', label: 'Trade Signal Worker', worker: signalWorker },
  { key: 'signalGeneration', label: 'Signal Generation Worker', worker: signalGenerationWorker },
  { key: 'maxHoldingTimeWatchdog', label: 'Max Holding Time Watchdog Worker', worker: maxHoldingTimeWatchdogWorker },
  { key: 'signalQualityMonitoring', label: 'Signal Quality Monitoring Worker', worker: signalQualityMonitoringWorker },
  { key: 'orderIntent', label: 'OrderIntent Worker', worker: orderIntentWorker },
  { key: 'polygonBulkIngest', label: 'Polygon Bulk Ingest Worker', worker: polygonBulkIngestWorker }, // Phase 2-B
  { key: 'loadParquetToPostgres', label: 'Parquet Load Worker', worker: loadParquetToPostgresWorker } // Phase 2-B
];

/**
 * Phase 2.1: Create startup readiness file
 * Heartbeat service monitors this file to confirm workers are actually ready
 */
function createReadinessFile() {
  try {
    // Create the readiness file with current timestamp
    const readinessData = {
      pid: process.pid,
      timestamp: new Date().toISOString(),
      workers: workers.map(({ key, label }) => ({ key, label }))
    };
    
    fs.writeFileSync(READINESS_FILE_PATH, JSON.stringify(readinessData, null, 2));
    logger.info('Worker readiness file created', {
      type: 'worker_readiness_file_created',
      path: READINESS_FILE_PATH,
      pid: process.pid
    });
  } catch (error) {
    logger.error('Failed to create readiness file', {
      type: 'worker_readiness_file_error',
      path: READINESS_FILE_PATH,
      error: error.message
    });
  }
}

/**
 * Phase 2.1: Remove startup readiness file on shutdown
 */
function removeReadinessFile() {
  try {
    if (fs.existsSync(READINESS_FILE_PATH)) {
      fs.unlinkSync(READINESS_FILE_PATH);
      logger.info('Worker readiness file removed', {
        type: 'worker_readiness_file_removed',
        path: READINESS_FILE_PATH
      });
    }
  } catch (error) {
    logger.warn('Failed to remove readiness file', {
      type: 'worker_readiness_file_remove_error',
      path: READINESS_FILE_PATH,
      error: error.message
    });
  }
}

/**
 * Phase 2.1: Add worker error handlers for logging
 * Even after moving monitoring to heartbeat, we still need visibility
 */
function attachWorkerErrorHandlers() {
  workers.forEach(({ key, label, worker }) => {
    // Handle worker errors
    worker.on('error', (error) => {
      logger.error('Worker error detected', {
        type: 'worker_error',
        worker: key,
        label: label,
        error: error.message,
        stack: error.stack,
        timestamp: new Date().toISOString()
      });
    });

    // Handle stalled jobs
    worker.on('stalled', (jobId) => {
      logger.warn('Worker detected stalled job', {
        type: 'worker_stalled_job',
        worker: key,
        label: label,
        jobId: jobId,
        timestamp: new Date().toISOString()
      });
    });
  });
  
  // Error handlers attached - errors will be logged as they occur
}

const waitForWorkerReadiness = () => {
  const readinessPromises = workers.map(({ key, label, worker }) => {
    const readiness = worker.waitUntilReady();
    if (Number.isFinite(readinessTimeoutMs) && readinessTimeoutMs > 0) {
      return Promise.race([
        readiness,
        new Promise((_, reject) => {
          setTimeout(() => {
            reject(new Error(`Worker ${label || key} readiness timed out after ${readinessTimeoutMs}ms`));
          }, readinessTimeoutMs);
        })
      ]);
    }
    return readiness;
  });

  return Promise.all(readinessPromises);
};

// Phase 2.4: Simplified initialization - all monitoring removed
// Workers are pure background job processors focused solely on job processing

shutdownManager.registerShutdownHandler('workerShutdownSequence', async () => {
  const shutdownResults = {
    workers: { success: 0, failed: 0 },
    flowManager: { success: false, error: null },
    redis: { success: false, skipped: false, error: null }
  };

  // Phase 2.3: QueueEvents shutdown removed - QueueEvents monitoring handled by heartbeat service

  logger.info('Shutting down workers...', { type: 'workers_shutdown_start' });
  const workersArray = [
    { name: 'flowSchedulerWorker', worker: flowSchedulerWorker },
    { name: 'dataIngestionWorker', worker: dataIngestionWorker },
    { name: 'calculationWorker', worker: calculationWorker },
    { name: 'emailWorker', worker: emailWorker },
    { name: 'healthCheckWorker', worker: healthCheckWorker },
    { name: 'dataValidationWorker', worker: dataValidationWorker },
    { name: 'tradeWorker', worker: tradeWorker },
    { name: 'signalWorker', worker: signalWorker },
    { name: 'signalGenerationWorker', worker: signalGenerationWorker },
    { name: 'maxHoldingTimeWatchdogWorker', worker: maxHoldingTimeWatchdogWorker },
    { name: 'signalQualityMonitoringWorker', worker: signalQualityMonitoringWorker },
    { name: 'orderIntentWorker', worker: orderIntentWorker },
    { name: 'polygonBulkIngestWorker', worker: polygonBulkIngestWorker }, // Phase 2-B
    { name: 'loadParquetToPostgresWorker', worker: loadParquetToPostgresWorker } // Phase 2-B
  ];

  for (const { name, worker } of workersArray) {
    try {
      if (worker && typeof worker.close === 'function') {
        await worker.close();
        shutdownResults.workers.success++;
        // Worker closed successfully
      }
    } catch (error) {
      shutdownResults.workers.failed++;
      logger.error(`Error closing worker: ${name}`, {
        type: 'worker_close_error',
        worker: name,
        error: error.message
      });
    }
  }
  logger.info('Workers shutdown complete', {
    type: 'workers_shutdown_complete',
    success: shutdownResults.workers.success,
    failed: shutdownResults.workers.failed
  });

  logger.info('Closing FlowManager...', { type: 'flow_manager_shutdown_start' });
  try {
    const { flowManager } = require('./flows');
    if (flowManager && typeof flowManager.gracefulShutdown === 'function') {
      await flowManager.gracefulShutdown();
      shutdownResults.flowManager.success = true;
      logger.info('FlowManager closed', { type: 'flow_manager_closed', success: true });
    }
  } catch (error) {
    shutdownResults.flowManager.error = error.message;
    logger.error('Error closing FlowManager:', {
      type: 'flow_manager_close_error',
      error: error.message
    });
  }
  logger.info('FlowManager shutdown complete', {
    type: 'flow_manager_shutdown_complete',
    success: shutdownResults.flowManager.success
  });

  logger.info('Closing Redis connection...', { type: 'redis_shutdown_start' });
  try {
    const result = await safeRedisQuit();
    if (result.skipped) {
      shutdownResults.redis.skipped = true;
      logger.info('Redis connection already closed', {
        type: 'redis_closed',
        status: 'skipped'
      });
    } else {
      shutdownResults.redis.success = true;
      logger.info('Redis connection closed', {
        type: 'redis_closed',
        status: 'success'
      });
    }
  } catch (error) {
    shutdownResults.redis.error = error.message;
    logger.error('Error closing Redis connection', {
      type: 'redis_close_error',
      error: error.message
    });
  }

  // Phase 2.1: Health server shutdown removed - no HTTP server to close
  // Workers are pure background processes with no port binding
}, 30000);

// Phase 2.1: Health server startup removed
// Workers no longer run an HTTP server - monitoring is handled by heartbeat service

// Phase 2.6: Simplified worker startup sequence with streamlined logging
async function startWorkers() {
  logger.info('Starting BullMQ workers', {
    type: 'workers_starting',
    workerCount: workers.length
  });

  // Attach error handlers for logging
  attachWorkerErrorHandlers();

  try {
    // Wait for all workers to be ready
    await waitForWorkerReadiness();
    
    logger.info('All workers ready', {
      type: 'worker_readiness_complete',
      workerCount: workers.length
    });
    
    // Create readiness file for heartbeat service
    createReadinessFile();
    
    // Register cleanup handler to remove readiness file on shutdown
    shutdownManager.registerShutdownHandler('workerReadinessFile', () => {
      removeReadinessFile();
    });

    // Phase 2.2: Data Cache Pre-Warming
    // Pre-warm common datasets to ensure first jobs get cache hits instead of DB queries
    if (process.env.REDIS_CACHE_WARMING_ENABLED !== 'false') {
      const { warmDataCache, getCacheWarmingConfig } = require('../shared/data/cacheWarmer');
      
      // Warm cache asynchronously (don't block worker startup)
      Promise.resolve().then(() => {
        const config = getCacheWarmingConfig();
        if (config.enabled) {
          warmDataCache(config.datasets)
            .then(results => {
              logger.info('Data cache pre-warming completed', {
                type: 'cache_warming_complete',
                ...results
              });
            })
            .catch(error => {
              logger.warn('Data cache pre-warming failed (non-critical)', {
                type: 'cache_warming_failed',
                error: error.message
              });
              // Don't fail worker startup if cache warming fails
            });
        }
      }).catch(error => {
        logger.warn('Cache warming config error (non-critical)', {
          type: 'cache_warming_config_error',
          error: error.message
        });
      });
    }

    // Send ready signal to PM2 if available
    if (typeof process.send === 'function') {
      process.send('ready');
    }

    // Auto-exit timer if configured
    if (autoExitMs > 0) {
      logger.info('Auto-exit timer armed for worker process', {
        type: 'worker_auto_exit_scheduled',
        delayMs: autoExitMs
      });
      setTimeout(() => {
        shutdownManager.initiateShutdown('auto-exit');
      }, autoExitMs).unref();
    }
  } catch (error) {
    logger.error('Worker readiness failed', {
      type: 'worker_readiness_failed',
      error: error.message
    });
    process.exitCode = 1;
    shutdownManager.initiateShutdown('worker_readiness_failed');
  }
}

// Phase 4.2: Schedule signal generation jobs
async function scheduleSignalGeneration() {
  try {
    const { scheduleSignalGenerationJobs } = require('../signal-gen/jobs/signalGenerationJob');
    const { signalGenerationQueue } = require('./queues');
    
    await scheduleSignalGenerationJobs(signalGenerationQueue);
    logger.info('Signal generation jobs scheduled', {
      type: 'signal_generation_scheduled'
    });
  } catch (error) {
    logger.error('Failed to schedule signal generation jobs', {
      type: 'signal_generation_schedule_error',
      error: error.message
    });
    // Don't fail startup - jobs can be scheduled manually later
  }
}

// Phase 4.2.1: Schedule max holding time watchdog job (CRITICAL FIX)
async function scheduleMaxHoldingTimeWatchdog() {
  try {
    const { scheduleMaxHoldingTimeWatchdog } = require('../signal-gen/jobs/maxHoldingTimeWatchdog');
    const { maxHoldingTimeWatchdogQueue } = require('./queues');
    
    await scheduleMaxHoldingTimeWatchdog(maxHoldingTimeWatchdogQueue);
    logger.info('Max holding time watchdog scheduled', {
      type: 'max_holding_time_watchdog_scheduled'
    });
  } catch (error) {
    logger.error('Failed to schedule max holding time watchdog', {
      type: 'max_holding_time_watchdog_schedule_error',
      error: error.message
    });
    // CRITICAL: This is a safety feature - log error but don't fail startup
    // The watchdog will be scheduled on next restart
  }
}

// Phase 10.3: Schedule signal quality monitoring job
async function scheduleSignalQualityMonitoring() {
  try {
    const { scheduleMonitoringJob } = require('../signal-gen/jobs/monitoringJob');
    const { signalQualityMonitoringQueue } = require('./queues');
    
    await scheduleMonitoringJob(signalQualityMonitoringQueue);
    logger.info('Signal quality monitoring job scheduled', {
      type: 'signal_quality_monitoring_scheduled'
    });
  } catch (error) {
    logger.error('Failed to schedule signal quality monitoring job', {
      type: 'signal_quality_monitoring_schedule_error',
      error: error.message
    });
    // Log error but don't fail startup - monitoring will be scheduled on next restart
  }
}

// Start workers
(async () => {
  try {
    // Initialize PID file lock
    await initializePidFile();
    
    // Start workers
    await startWorkers();
    
    // Schedule signal generation jobs after workers are ready
    await scheduleSignalGeneration();
    // Schedule max holding time watchdog (CRITICAL FIX)
    await scheduleMaxHoldingTimeWatchdog();
    // Phase 10.3: Schedule signal quality monitoring job
    await scheduleSignalQualityMonitoring();
  } catch (error) {
    console.error('❌ Failed to start workers:', error);
    await cleanup();
    process.exit(1);
  }
})();
