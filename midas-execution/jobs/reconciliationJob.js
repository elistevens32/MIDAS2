/**
 * Reconciliation Job
 * Phase 5.2: Periodic Order Reconciliation
 * 
 * Runs order reconciliation every 5 minutes to verify order state matches IBKR account.
 * Handles reconciliation errors and logs reconciliation events.
 * 
 * ⚠️ MANDATORY: Order Reconciliation runs every 5 minutes to verify order state matches IBKR account.
 * This prevents drift between local database and actual IBKR account state.
 * 
 * Usage:
 * - Can be run manually: require('./reconciliationJob').runReconciliation()
 * - Can be scheduled via BullMQ or cron
 * - Automatically handles errors and retries
 */

const { logger } = require('../../utils/logger');
const { reconcileOrders, getLastReconciliationResult } = require('../execution/orderReconciler');
const redis = require('../../config/redisConfig');
const path = require('path');
const fs = require('fs');

// Load execution service configuration
let executionConfig = null;
function loadConfig() {
  if (executionConfig) {
    return executionConfig;
  }

  const configPath = path.join(__dirname, '../config/config.json');
  
  if (!fs.existsSync(configPath)) {
    throw new Error(`Execution Service configuration file not found: ${configPath}`);
  }

  const configData = fs.readFileSync(configPath, 'utf8');
  executionConfig = JSON.parse(configData);
  return executionConfig;
}

// Job state tracking
let isRunning = false;
let lastRunTime = null;
let lastRunResult = null;
let consecutiveFailures = 0;
const MAX_CONSECUTIVE_FAILURES = 5;

// Redis keys
const JOB_STATE_KEY = 'execution:reconciliation:job:state';
const LAST_RUN_KEY = 'execution:reconciliation:job:last_run';
const FAILURE_COUNT_KEY = 'execution:reconciliation:job:consecutive_failures';

/**
 * Load job state from Redis
 * @returns {Promise<Object>} Job state
 */
async function loadJobState() {
  try {
    const [state, lastRun, failures] = await Promise.all([
      redis.get(JOB_STATE_KEY),
      redis.get(LAST_RUN_KEY),
      redis.get(FAILURE_COUNT_KEY)
    ]);
    
    return {
      isRunning: state === 'running',
      lastRunTime: lastRun ? parseInt(lastRun, 10) : null,
      consecutiveFailures: failures ? parseInt(failures, 10) : 0
    };
  } catch (error) {
    logger.error('Error loading job state from Redis:', {
      error: error.message,
      source: 'execution-service-reconciliation-job'
    });
    return {
      isRunning: false,
      lastRunTime: null,
      consecutiveFailures: 0
    };
  }
}

/**
 * Save job state to Redis
 * @param {Object} state - Job state to save
 */
async function saveJobState(state) {
  try {
    await Promise.all([
      redis.set(JOB_STATE_KEY, state.isRunning ? 'running' : 'idle'),
      state.lastRunTime ? redis.set(LAST_RUN_KEY, state.lastRunTime.toString()) : Promise.resolve(),
      redis.set(FAILURE_COUNT_KEY, state.consecutiveFailures.toString())
    ]);
  } catch (error) {
    logger.error('Error saving job state to Redis:', {
      error: error.message,
      source: 'execution-service-reconciliation-job'
    });
  }
}

/**
 * Run reconciliation
 * Main function that runs order reconciliation
 * 
 * @param {Object} options - Reconciliation options
 * @returns {Promise<Object>} Reconciliation result
 */
async function runReconciliation(options = {}) {
  const startTime = Date.now();
  const config = loadConfig();
  const reconciliationConfig = config.reconciliation || {};
  
  // Check if reconciliation is enabled
  if (reconciliationConfig.enabled === false) {
    logger.debug('Order reconciliation is disabled in configuration', {
      source: 'execution-service-reconciliation-job'
    });
    return {
      success: false,
      reason: 'DISABLED',
      duration: Date.now() - startTime
    };
  }
  
  // Check if already running
  const currentState = await loadJobState();
  if (currentState.isRunning) {
    logger.warn('Reconciliation job already running, skipping', {
      source: 'execution-service-reconciliation-job'
    });
    return {
      success: false,
      reason: 'ALREADY_RUNNING',
      duration: Date.now() - startTime
    };
  }
  
  // Check if we've exceeded max consecutive failures
  if (currentState.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
    logger.error('Reconciliation job has exceeded max consecutive failures, pausing', {
      consecutiveFailures: currentState.consecutiveFailures,
      maxFailures: MAX_CONSECUTIVE_FAILURES,
      source: 'execution-service-reconciliation-job'
    });
    
    // Send alert (if alerting system is available)
    try {
      const { sendAlert } = require('../../utils/alerting');
      await sendAlert({
        type: 'reconciliation-job-failed',
        category: 'trading',
        severity: 'critical',
        title: 'Order Reconciliation Job Failed',
        message: `Reconciliation job has failed ${currentState.consecutiveFailures} consecutive times. Manual intervention required.`,
        source: 'execution-service-reconciliation-job',
        context_data: {
          consecutiveFailures: currentState.consecutiveFailures,
          maxFailures: MAX_CONSECUTIVE_FAILURES,
          lastRunTime: currentState.lastRunTime
        }
      });
    } catch (error) {
      logger.warn('Failed to send alert for reconciliation job failure:', {
        error: error.message,
        source: 'execution-service-reconciliation-job'
      });
    }
    
    return {
      success: false,
      reason: 'MAX_FAILURES_EXCEEDED',
      consecutiveFailures: currentState.consecutiveFailures,
      duration: Date.now() - startTime
    };
  }
  
  // Set running state
  isRunning = true;
  await saveJobState({
    isRunning: true,
    lastRunTime: currentState.lastRunTime,
    consecutiveFailures: currentState.consecutiveFailures
  });
  
  try {
    logger.info('Starting reconciliation job', {
      source: 'execution-service-reconciliation-job'
    });
    
    // Run reconciliation
    // Phase 5.2: Reconcile ALL open orders by default
    const reconciliationOptions = {
      ...options,
      reconcileAllOpenOrders: options.reconcileAllOpenOrders !== false // Default: true
    };
    const result = await reconcileOrders(reconciliationOptions);
    
    const duration = Date.now() - startTime;
    lastRunTime = Date.now();
    lastRunResult = result;
    
    // Update state
    if (result.reconciled) {
      consecutiveFailures = 0;
      await saveJobState({
        isRunning: false,
        lastRunTime: lastRunTime,
        consecutiveFailures: 0
      });
      
      logger.info('Reconciliation job completed successfully', {
        duration,
        stats: result.stats,
        discrepanciesCount: result.discrepancies?.length || 0,
        source: 'execution-service-reconciliation-job'
      });
      
      // Log reconciliation event if configured
      if (config.logging?.logReconciliation) {
        logger.info('Reconciliation event logged', {
          reconciled: true,
          stats: result.stats,
          discrepanciesCount: result.discrepancies?.length || 0,
          source: 'execution-service-reconciliation-job'
        });
      }
      
      return {
        success: true,
        reconciled: true,
        stats: result.stats,
        discrepanciesCount: result.discrepancies?.length || 0,
        duration
      };
    } else {
      // Reconciliation failed
      consecutiveFailures = currentState.consecutiveFailures + 1;
      await saveJobState({
        isRunning: false,
        lastRunTime: lastRunTime,
        consecutiveFailures
      });
      
      logger.error('Reconciliation job failed', {
        error: result.error,
        consecutiveFailures,
        duration,
        source: 'execution-service-reconciliation-job'
      });
      
      return {
        success: false,
        error: result.error,
        consecutiveFailures,
        duration
      };
    }
    
  } catch (error) {
    const duration = Date.now() - startTime;
    consecutiveFailures = currentState.consecutiveFailures + 1;
    lastRunTime = Date.now();
    
    await saveJobState({
      isRunning: false,
      lastRunTime,
      consecutiveFailures
    });
    
    logger.error('Error running reconciliation job:', {
      error: error.message,
      stack: error.stack,
      consecutiveFailures,
      duration,
      source: 'execution-service-reconciliation-job'
    });
    
    // Send alert if this is a critical failure
    if (consecutiveFailures >= 3) {
      try {
        const { sendAlert } = require('../../utils/alerting');
        await sendAlert({
          type: 'reconciliation-job-error',
          category: 'trading',
          severity: consecutiveFailures >= MAX_CONSECUTIVE_FAILURES ? 'critical' : 'warning',
          title: 'Order Reconciliation Job Error',
          message: `Reconciliation job failed: ${error.message}. Consecutive failures: ${consecutiveFailures}`,
          source: 'execution-service-reconciliation-job',
          context_data: {
            error: error.message,
            consecutiveFailures,
            maxFailures: MAX_CONSECUTIVE_FAILURES
          }
        });
      } catch (alertError) {
        logger.warn('Failed to send alert for reconciliation job error:', {
          error: alertError.message,
          source: 'execution-service-reconciliation-job'
        });
      }
    }
    
    return {
      success: false,
      error: error.message,
      consecutiveFailures,
      duration
    };
  } finally {
    isRunning = false;
  }
}

/**
 * Get reconciliation job status
 * @returns {Promise<Object>} Job status
 */
async function getJobStatus() {
  try {
    const state = await loadJobState();
    const lastResult = await getLastReconciliationResult();
    
    return {
      isRunning: state.isRunning,
      lastRunTime: state.lastRunTime,
      consecutiveFailures: state.consecutiveFailures,
      maxFailures: MAX_CONSECUTIVE_FAILURES,
      lastResult,
      enabled: loadConfig().reconciliation?.enabled !== false
    };
  } catch (error) {
    logger.error('Error getting reconciliation job status:', {
      error: error.message,
      source: 'execution-service-reconciliation-job'
    });
    return {
      isRunning: false,
      lastRunTime: null,
      consecutiveFailures: 0,
      maxFailures: MAX_CONSECUTIVE_FAILURES,
      lastResult: null,
      enabled: false,
      error: error.message
    };
  }
}

/**
 * Reset failure count
 * Useful for manual recovery after fixing issues
 */
async function resetFailureCount() {
  try {
    consecutiveFailures = 0;
    await saveJobState({
      isRunning: false,
      lastRunTime: lastRunTime,
      consecutiveFailures: 0
    });
    
    logger.info('Reconciliation job failure count reset', {
      source: 'execution-service-reconciliation-job'
    });
    
    return true;
  } catch (error) {
    logger.error('Error resetting failure count:', {
      error: error.message,
      source: 'execution-service-reconciliation-job'
    });
    return false;
  }
}

/**
 * Schedule reconciliation job
 * Sets up periodic reconciliation using setInterval
 * 
 * @param {Object} options - Scheduling options
 * @returns {NodeJS.Timeout} Interval ID
 */
function scheduleReconciliation(options = {}) {
  const config = loadConfig();
  const reconciliationConfig = config.reconciliation || {};
  
  if (reconciliationConfig.enabled === false) {
    logger.info('Reconciliation job scheduling skipped (disabled in config)', {
      source: 'execution-service-reconciliation-job'
    });
    return null;
  }
  
  const intervalSeconds = options.intervalSeconds || reconciliationConfig.intervalSeconds || 300; // Default 5 minutes
  const intervalMs = intervalSeconds * 1000;
  
  logger.info('Scheduling reconciliation job', {
    intervalSeconds,
    intervalMs,
    source: 'execution-service-reconciliation-job'
  });
  
  // Run immediately on startup (after a short delay to allow system to initialize)
  setTimeout(() => {
    runReconciliation().catch(error => {
      logger.error('Error in initial reconciliation run:', {
        error: error.message,
        source: 'execution-service-reconciliation-job'
      });
    });
  }, 10000); // 10 second delay
  
  // Schedule periodic runs
  const intervalId = setInterval(() => {
    runReconciliation().catch(error => {
      logger.error('Error in scheduled reconciliation run:', {
        error: error.message,
        source: 'execution-service-reconciliation-job'
      });
    });
  }, intervalMs);
  
  logger.info('Reconciliation job scheduled successfully', {
    intervalSeconds,
    source: 'execution-service-reconciliation-job'
  });
  
  return intervalId;
}

module.exports = {
  runReconciliation,
  getJobStatus,
  resetFailureCount,
  scheduleReconciliation
};

