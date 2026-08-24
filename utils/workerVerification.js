/**
 * Worker Verification Utility
 * Phase 1, Step 7: Worker Availability Verification
 * Phase 6.1: Enhanced worker verification with PM2 and readiness file checks
 * 
 * Provides worker availability verification before job creation to ensure
 * jobs are only added when workers are available to process them.
 */

const redis = require('../config/redisConfig');
const { logger } = require('./logger');
const { exec } = require('child_process');
const util = require('util');
const execPromise = util.promisify(exec);
const fs = require('fs').promises;
const path = require('path');

/**
 * Verify worker is available for a given queue using Redis directly
 * (Faster than HTTP, avoids network hops)
 * @param {string} queueName - Name of the queue
 * @returns {Promise<boolean>} - True if worker is available
 */
async function isWorkerAvailable(queueName) {
  try {
    // Use Redis directly to check for active workers (faster than HTTP)
    const { Queue } = require('bullmq');
    const queue = new Queue(queueName, { connection: redis });
    
    try {
      const workers = await queue.getWorkers();
      const hasActiveWorkers = workers && workers.length > 0;
      
      await queue.close(); // Clean up connection
      
      return hasActiveWorkers;
      
    } catch (error) {
      logger.warn(`Worker availability check failed for ${queueName}:`, error.message);
      return false; // Fail closed - assume worker unavailable
    }
    
  } catch (error) {
    logger.warn(`Worker availability check failed for ${queueName}:`, error.message);
    return false; // Fail closed - assume worker unavailable
  }
}

/**
 * Verify worker availability before adding job (soft check - log but don't block)
 * BullMQ jobs persist in Redis even if workers are down - they'll process on restart
 * @param {string} queueName - Name of the queue
 * @param {Function} addJobFn - Function to add job to queue
 * @returns {Promise<Object>} - Job addition result
 */
async function addJobWithWorkerVerification(queueName, addJobFn) {
  const isAvailable = await isWorkerAvailable(queueName);
  
  if (!isAvailable) {
    logger.warn(`⚠️  Worker not available for ${queueName}, job will be queued but not processed immediately`, {
      type: 'worker_unavailable',
      queue: queueName,
      timestamp: new Date().toISOString(),
      note: 'Job will be processed when worker comes online'
    });
    
    // Optional: Trigger PM2 restart attempt (as fallback)
    try {
      await execPromise(`pm2 restart midas-workers --update-env`);
      logger.info(`Attempted PM2 restart for workers after detecting unavailability`);
    } catch (error) {
      logger.warn(`Failed to restart workers via PM2:`, error.message);
      // Don't throw - this is a fallback, not critical
    }
  }
  
  // Always add job - BullMQ queues are resilient by design
  return await addJobFn();
}

/**
 * Verify workers are running via PM2
 * Phase 6.1: Check if midas-workers process is running and online in PM2
 * @param {string} processName - PM2 process name (default: 'midas-workers')
 * @returns {Promise<boolean>} - True if workers are running via PM2
 */
async function verifyWorkersRunning(processName = 'midas-workers') {
  try {
    const { stdout } = await execPromise('pm2 jlist');
    const processes = JSON.parse(stdout);
    const workerProcess = processes.find(p => p.name === processName);
    
    if (!workerProcess) {
      logger.error(`❌ Worker process "${processName}" not found in PM2`);
      return false;
    }
    
    if (workerProcess.pm2_env?.status !== 'online') {
      logger.error(`❌ Worker process status: ${workerProcess.pm2_env?.status} (expected: online)`);
      return false;
    }
    
    logger.info(`✅ Workers are running via PM2 (${processName})`);
    return true;
  } catch (error) {
    logger.error(`❌ Failed to verify workers via PM2: ${error.message}`);
    return false;
  }
}

/**
 * Check if worker readiness file exists
 * Phase 6.1: Workers create a readiness file after initialization (Phase 2.1)
 * @param {string} readinessFile - Path to readiness file (default: '/tmp/midas-workers-ready')
 * @returns {Promise<boolean>} - True if readiness file exists
 */
async function checkWorkerReadinessFile(readinessFile = '/tmp/midas-workers-ready') {
  try {
    await fs.access(readinessFile);
    return true;
  } catch {
    return false;
  }
}

/**
 * Get worker instance count from PM2
 * Phase 6.1: Count how many worker instances are running
 * @param {string} processName - PM2 process name (default: 'midas-workers')
 * @returns {Promise<number>} - Number of online worker instances
 */
async function getWorkerInstanceCount(processName = 'midas-workers') {
  try {
    const { stdout } = await execPromise('pm2 jlist');
    const processes = JSON.parse(stdout);
    const workerProcesses = processes.filter(p => 
      p.name === processName || p.name?.startsWith(`${processName}-`)
    );
    
    const onlineCount = workerProcesses.filter(p => 
      p.pm2_env?.status === 'online'
    ).length;
    
    return onlineCount;
  } catch (error) {
    logger.error(`❌ Failed to get worker instance count: ${error.message}`);
    return 0;
  }
}

/**
 * Ensure workers are healthy before job creation
 * Phase 6.1: Comprehensive worker health check that throws if workers are not ready
 * ⚠️ BEST PRACTICE (2025): Every provider should call this before creating jobs
 * 
 * @param {Object} options - Options object
 * @param {number} options.minInstances - Minimum number of worker instances required (default: 1)
 * @param {string} options.processName - PM2 process name (default: 'midas-workers')
 * @param {string} options.readinessFile - Path to readiness file (default: '/tmp/midas-workers-ready')
 * @param {boolean} options.requireReadinessFile - Whether to require readiness file (default: true)
 * @throws {Error} If workers are not healthy
 */
async function ensureWorkersHealthy(options = {}) {
  const {
    minInstances = 1,
    processName = 'midas-workers',
    readinessFile = '/tmp/midas-workers-ready',
    requireReadinessFile = true
  } = options;
  
  // Check 1: Verify workers are running via PM2
  const isRunning = await verifyWorkersRunning(processName);
  if (!isRunning) {
    throw new Error(
      `Workers are not running via PM2. Please start workers with: ` +
      `pm2 start scripts/pm2/ecosystem.config.js --only ${processName}`
    );
  }
  
  // Check 2: Verify minimum instance count
  const instanceCount = await getWorkerInstanceCount(processName);
  if (instanceCount < minInstances) {
    throw new Error(
      `Insufficient worker instances: ${instanceCount} running, ${minInstances} required. ` +
      `Please start more worker instances with: ` +
      `pm2 scale ${processName} ${minInstances}`
    );
  }
  
  // Check 3: Verify readiness file exists (if required)
  if (requireReadinessFile) {
    const readinessFileExists = await checkWorkerReadinessFile(readinessFile);
    if (!readinessFileExists) {
      throw new Error(
        `Worker readiness file not found: ${readinessFile}. ` +
        `Workers may not be fully initialized. Please check worker logs: ` +
        `pm2 logs ${processName}`
      );
    }
  }
  
  logger.info(`✅ Workers are healthy: ${instanceCount} instance(s) running, readiness file present`);
  return {
    healthy: true,
    instanceCount,
    processName,
    readinessFileExists: requireReadinessFile ? await checkWorkerReadinessFile(readinessFile) : null
  };
}

module.exports = {
  isWorkerAvailable,
  addJobWithWorkerVerification,
  verifyWorkersRunning,
  checkWorkerReadinessFile,
  getWorkerInstanceCount,
  ensureWorkersHealthy
};









