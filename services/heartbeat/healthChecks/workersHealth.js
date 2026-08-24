/**
 * Worker Health Check for Heartbeat Service
 * Phase 1.3: Monitor worker health with polling and event-driven detection
 * 
 * This check verifies:
 * 1. Worker processes are running (PM2 check)
 * 2. Workers are responsive (API check if available)
 * 3. Worker instances are healthy (via MonitoringRegistry if registered)
 * 
 * ⚠️ BEST PRACTICE (2025): Combines polling with BullMQ native event listeners
 * for sub-second detection of worker failures instead of up to 30s delay.
 */

const { exec } = require('child_process');
const util = require('util');
const axios = require('axios');
const { logger } = require('../../../utils/logger');
const { getRegistry } = require('../utils/monitoringUtils');

const execPromise = util.promisify(exec);

// Worker process name in PM2
const WORKER_PM2_PROCESS = process.env.WORKER_PM2_PROCESS || 'midas-workers';

// Expected workers (for validation)
const EXPECTED_WORKERS = [
  { key: 'flowScheduler', label: 'Flow Scheduler Worker', queue: 'flow-scheduler-queue' },
  { key: 'dataIngestion', label: 'Data Ingestion Worker', queue: 'data-ingestion-queue' },
  { key: 'calculation', label: 'Calculation Worker', queue: 'calculation-queue' },
  { key: 'email', label: 'Email Worker', queue: 'email-queue' },
  { key: 'healthCheck', label: 'Health Check Worker', queue: 'health-check-queue' },
  { key: 'dataValidation', label: 'Data Validation Worker', queue: 'data-validation-queue' },
  { key: 'trade', label: 'Trade Worker', queue: 'trade-queue' }
];

// Event listener state (for BullMQ native events)
let eventListenersAttached = false;
const workerEventState = new Map(); // Track worker events

/**
 * Attach BullMQ native event listeners to workers
 * ⚠️ BEST PRACTICE (2025): Register native events for sub-second detection
 */
function attachWorkerEventListeners(registry) {
  if (eventListenersAttached) {
    return; // Already attached
  }

  const workers = registry.getWorkers();
  
  for (const [workerName, { worker, label, queue }] of workers) {
    if (!worker || typeof worker.on !== 'function') {
      continue;
    }

    // Initialize event state
    workerEventState.set(workerName, {
      label,
      queue,
      lastEvent: null,
      lastEventTime: null,
      paused: false,
      error: null,
      stalled: false
    });

    // Listen for worker paused
    worker.on('paused', () => {
      const state = workerEventState.get(workerName);
      if (state) {
        state.paused = true;
        state.lastEvent = 'paused';
        state.lastEventTime = new Date().toISOString();
      }
      logger.warn(`Worker paused: ${label}`, {
        type: 'worker_health_paused',
        worker: workerName,
        label,
        queue
      });
    });

    // Listen for worker resumed
    worker.on('resumed', () => {
      const state = workerEventState.get(workerName);
      if (state) {
        state.paused = false;
        state.lastEvent = 'resumed';
        state.lastEventTime = new Date().toISOString();
      }
      logger.info(`Worker resumed: ${label}`, {
        type: 'worker_health_resumed',
        worker: workerName,
        label,
        queue
      });
    });

    // Listen for worker errors
    worker.on('error', (error) => {
      const state = workerEventState.get(workerName);
      if (state) {
        state.error = error.message;
        state.lastEvent = 'error';
        state.lastEventTime = new Date().toISOString();
      }
      logger.error(`Worker error: ${label}`, {
        type: 'worker_health_error',
        worker: workerName,
        label,
        queue,
        error: error.message
      });
    });

    // Listen for stalled jobs (indicates worker may be stuck)
    worker.on('stalled', (jobId) => {
      const state = workerEventState.get(workerName);
      if (state) {
        state.stalled = true;
        state.lastEvent = 'stalled';
        state.lastEventTime = new Date().toISOString();
      }
      logger.warn(`Worker stalled job detected: ${label}`, {
        type: 'worker_health_stalled',
        worker: workerName,
        label,
        queue,
        jobId
      });
    });

    logger.debug(`Event listeners attached to worker: ${label}`, {
      type: 'worker_health_listeners_attached',
      worker: workerName
    });
  }

  eventListenersAttached = true;
  logger.info('Worker event listeners attached', {
    type: 'worker_health_listeners_initialized',
    workerCount: workers.size
  });
}

/**
 * Check worker process via PM2
 */
async function checkWorkerProcessPM2() {
  try {
    const { stdout, stderr } = await execPromise('pm2 jlist');
    
    if (stderr) {
      return {
        healthy: false,
        message: `PM2 error: ${stderr}`,
        error: stderr,
        method: 'pm2'
      };
    }
    
    const pm2Processes = JSON.parse(stdout);
    
    // Check for midas-workers process (may have multiple instances)
    const workerProcesses = pm2Processes.filter(proc => 
      proc.name === WORKER_PM2_PROCESS || proc.name?.startsWith(`${WORKER_PM2_PROCESS}-`)
    );
    
    if (workerProcesses.length === 0) {
      return {
        healthy: false,
        message: `Worker process '${WORKER_PM2_PROCESS}' not found in PM2`,
        method: 'pm2',
        processes: pm2Processes.map(p => ({ name: p.name, status: p.pm2_env?.status }))
      };
    }
    
    // Check if all worker instances are online
    const offlineProcesses = workerProcesses.filter(proc => 
      proc.pm2_env?.status !== 'online'
    );
    
    if (offlineProcesses.length > 0) {
      return {
        healthy: false,
        message: `${offlineProcesses.length} worker process(es) not online`,
        method: 'pm2',
        totalInstances: workerProcesses.length,
        offlineInstances: offlineProcesses.length,
        offlineProcesses: offlineProcesses.map(p => ({
          name: p.name,
          status: p.pm2_env?.status,
          restarts: p.pm2_env?.restart_time
        }))
      };
    }
    
    // All worker instances are online
    return {
      healthy: true,
      message: `All ${workerProcesses.length} worker process(es) online`,
      method: 'pm2',
      totalInstances: workerProcesses.length,
      processes: workerProcesses.map(p => ({
        name: p.name,
        status: p.pm2_env?.status,
        uptime: p.pm2_env?.pm_uptime,
        restarts: p.pm2_env?.restart_time,
        memory: p.monit?.memory,
        cpu: p.monit?.cpu
      }))
    };
    
  } catch (error) {
    return {
      healthy: false,
      message: `PM2 check failed: ${error.message}`,
      error: error.message,
      method: 'pm2'
    };
  }
}

/**
 * Check worker health via API (if workers expose health endpoint)
 */
async function checkWorkerHealthAPI() {
  try {
    // Try to call workers health endpoint (port 3001)
    const workerHealthPort = process.env.WORKER_HEALTH_PORT || 3001;
    const response = await axios.get(`http://localhost:${workerHealthPort}/api/workers/status`, {
      timeout: 5000,
      validateStatus: (status) => status < 500 // Don't throw on 4xx, only 5xx
    });
    
    if (response && response.data && response.data.workers) {
      const workers = response.data.workers;
      const workerStatuses = Object.values(workers);
      const allRunning = workerStatuses.every(w => w.running === true);
      const stoppedWorkers = workerStatuses.filter(w => w.running === false);
      
      return {
        healthy: allRunning,
        message: allRunning 
          ? `All ${workerStatuses.length} workers healthy via API`
          : `${stoppedWorkers.length} worker(s) not running`,
        method: 'api',
        totalWorkers: workerStatuses.length,
        runningWorkers: workerStatuses.filter(w => w.running === true).length,
        stoppedWorkers: stoppedWorkers.length,
        workers: workers,
        overallStatus: response.data.overallStatus
      };
    }
    
    return {
      healthy: false,
      message: 'Invalid API response format',
      method: 'api'
    };
    
  } catch (error) {
    // API check failed - this is expected if workers don't expose health endpoint
    return {
      healthy: null, // null means check unavailable, not unhealthy
      message: `API check unavailable: ${error.message}`,
      error: error.message,
      method: 'api'
    };
  }
}

/**
 * Check worker health via MonitoringRegistry (if workers are registered)
 */
function checkWorkerHealthRegistry(registry) {
  const workers = registry.getWorkers();
  
  if (workers.size === 0) {
    return {
      healthy: null, // null means check unavailable
      message: 'No workers registered in MonitoringRegistry',
      method: 'registry'
    };
  }
  
  const workerStatuses = [];
  let allRunning = true;
  
  for (const [workerName, { worker, label, queue }] of workers) {
    try {
      const isRunning = worker.isRunning();
      const eventState = workerEventState.get(workerName);
      
      workerStatuses.push({
        name: workerName,
        label,
        queue,
        running: isRunning,
        paused: eventState?.paused || false,
        error: eventState?.error || null,
        lastEvent: eventState?.lastEvent || null,
        lastEventTime: eventState?.lastEventTime || null
      });
      
      if (!isRunning || eventState?.error) {
        allRunning = false;
      }
      
    } catch (error) {
      workerStatuses.push({
        name: workerName,
        label,
        queue,
        running: false,
        error: error.message
      });
      allRunning = false;
    }
  }
  
  return {
    healthy: allRunning,
    message: allRunning 
      ? `All ${workers.size} registered workers healthy`
      : 'Some registered workers not healthy',
    method: 'registry',
    totalWorkers: workers.size,
    workers: workerStatuses
  };
}

/**
 * Main worker health check function
 * Combines PM2, API, and Registry checks
 */
async function checkWorkers() {
  try {
    const registry = getRegistry();
    
    // Attach event listeners if workers are registered
    if (registry.getWorkers().size > 0 && !eventListenersAttached) {
      attachWorkerEventListeners(registry);
    }
    
    // Run checks in parallel
    const [pm2Check, apiCheck, registryCheck] = await Promise.all([
      checkWorkerProcessPM2(),
      checkWorkerHealthAPI(),
      Promise.resolve(checkWorkerHealthRegistry(registry))
    ]);
    
    // Determine overall health
    // Priority: Registry > API > PM2
    let overallHealthy = false;
    let primaryMethod = 'pm2';
    let primaryMessage = '';
    let primaryData = {};
    
    if (registryCheck.healthy !== null) {
      // Registry check available - use it as primary
      overallHealthy = registryCheck.healthy;
      primaryMethod = 'registry';
      primaryMessage = registryCheck.message;
      primaryData = registryCheck;
    } else if (apiCheck.healthy !== null) {
      // API check available - use it as primary
      overallHealthy = apiCheck.healthy;
      primaryMethod = 'api';
      primaryMessage = apiCheck.message;
      primaryData = apiCheck;
    } else {
      // Fall back to PM2 check
      overallHealthy = pm2Check.healthy;
      primaryMethod = 'pm2';
      primaryMessage = pm2Check.message;
      primaryData = pm2Check;
    }
    
    // Build comprehensive response
    const response = {
      healthy: overallHealthy,
      message: primaryMessage,
      data: {
        method: primaryMethod,
        checks: {
          pm2: pm2Check,
          api: apiCheck,
          registry: registryCheck
        },
        expectedWorkers: EXPECTED_WORKERS.length,
        eventListenersAttached
      },
      timestamp: new Date().toISOString()
    };
    
    // Add worker details if available
    if (primaryData.workers) {
      response.data.workers = primaryData.workers;
    }
    
    // Log if unhealthy
    if (!overallHealthy) {
      logger.warn('Worker health check failed', {
        type: 'worker_health_check_failed',
        method: primaryMethod,
        message: primaryMessage,
        checks: {
          pm2: pm2Check.healthy,
          api: apiCheck.healthy,
          registry: registryCheck.healthy
        }
      });
    }
    
    return response;
    
  } catch (error) {
    logger.error('Worker health check error', {
      type: 'worker_health_check_error',
      error: error.message,
      stack: error.stack
    });
    
    return {
      healthy: false,
      message: `Worker health check error: ${error.message}`,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

/**
 * Get worker event state (for debugging/monitoring)
 */
function getWorkerEventState() {
  return Array.from(workerEventState.entries()).map(([name, state]) => ({
    name,
    ...state
  }));
}

/**
 * Reset event listeners (for testing)
 */
function resetEventListeners() {
  eventListenersAttached = false;
  workerEventState.clear();
}

module.exports = checkWorkers;

// Export additional functions for testing/debugging
module.exports.getWorkerEventState = getWorkerEventState;
module.exports.resetEventListeners = resetEventListeners;
module.exports.attachWorkerEventListeners = attachWorkerEventListeners;

