/**
 * Worker Recovery Action for Heartbeat Service
 * Phase 1.5: Handle recovery actions when workers fail
 * 
 * ⚠️ BEST PRACTICE (2025): 
 * - Soft restart first (faster, <2s downtime) via API if available
 * - PM2 restart fallback (heavier, 10-20s downtime) with exponential backoff + jitter
 * - 90% of worker stalls recover with a soft restart
 */

const { exec } = require('child_process');
const util = require('util');
const axios = require('axios');
const { logger } = require('../../../utils/logger');
const { getRegistry } = require('../utils/monitoringUtils');

const execPromise = util.promisify(exec);

// Configuration
const WORKER_PM2_PROCESS = process.env.WORKER_PM2_PROCESS || 'midas-workers';
const WORKER_HEALTH_PORT = process.env.WORKER_HEALTH_PORT || 3001;
const SOFT_RESTART_ATTEMPTS = Number(process.env.HEARTBEAT_RECOVERY_SOFT_RESTART_ATTEMPTS || 2);
const BACKOFF_BASE = Number(process.env.HEARTBEAT_RECOVERY_BACKOFF_BASE || 10000); // 10 seconds
const BACKOFF_MAX = Number(process.env.HEARTBEAT_RECOVERY_BACKOFF_MAX || 300000); // 5 minutes
const MAX_ATTEMPTS_PER_HOUR = Number(process.env.HEARTBEAT_RECOVERY_MAX_ATTEMPTS || 3);
const RECOVERY_TIMEOUT = Number(process.env.HEARTBEAT_RECOVERY_TIMEOUT || 60000); // 60 seconds

// Track recovery attempts
const recoveryState = {
  lastAttempt: null,
  attempts: [], // Array of { timestamp, success, method }
  softRestartAttempts: 0,
  pm2RestartAttempts: 0
};

/**
 * Calculate exponential backoff delay with jitter
 * ⚠️ BEST PRACTICE (2025): Exponential + jitter prevents thundering herd
 * @param {number} attempt - Attempt number (0-based)
 * @returns {number} Delay in milliseconds
 */
function calculateBackoffDelay(attempt) {
  const exponentialDelay = BACKOFF_BASE * Math.pow(2, attempt);
  const jitter = Math.floor(Math.random() * 1000); // Random 0-1000ms
  const delay = Math.min(exponentialDelay + jitter, BACKOFF_MAX);
  return delay;
}

/**
 * Check if we should attempt recovery (rate limiting)
 */
function shouldAttemptRecovery() {
  const now = Date.now();
  const oneHourAgo = now - 3600000;
  
  // Filter attempts in last hour
  const recentAttempts = recoveryState.attempts.filter(
    attempt => attempt.timestamp >= oneHourAgo
  );
  
  if (recentAttempts.length >= MAX_ATTEMPTS_PER_HOUR) {
    logger.warn('Worker recovery rate limit reached', {
      type: 'worker_recovery_rate_limit',
      attempts: recentAttempts.length,
      maxAttempts: MAX_ATTEMPTS_PER_HOUR
    });
    return false;
  }
  
  // Check backoff period
  if (recoveryState.lastAttempt) {
    const timeSinceLastAttempt = now - recoveryState.lastAttempt.timestamp;
    const requiredDelay = calculateBackoffDelay(recoveryState.lastAttempt.attemptNumber || 0);
    
    if (timeSinceLastAttempt < requiredDelay) {
      const waitTime = Math.ceil((requiredDelay - timeSinceLastAttempt) / 1000);
      logger.info(`Worker recovery backoff active, wait ${waitTime}s`, {
        type: 'worker_recovery_backoff',
        waitTime,
        timeSinceLastAttempt,
        requiredDelay
      });
      return false;
    }
  }
  
  return true;
}

/**
 * Record recovery attempt
 */
function recordRecoveryAttempt(success, method, attemptNumber = 0) {
  const now = Date.now();
  recoveryState.lastAttempt = {
    timestamp: now,
    success,
    method,
    attemptNumber
  };
  recoveryState.attempts.push({
    timestamp: now,
    success,
    method
  });
  
  // Keep only last 24 hours of attempts
  const oneDayAgo = now - 86400000;
  recoveryState.attempts = recoveryState.attempts.filter(
    attempt => attempt.timestamp >= oneDayAgo
  );
}

/**
 * Attempt soft restart via workers API (if available)
 * ⚠️ BEST PRACTICE (2025): Soft restart is faster (<2s) than PM2 restart (10-20s)
 */
async function attemptSoftRestart() {
  try {
    logger.info('Attempting soft restart via workers API...', {
      type: 'worker_recovery_soft_restart_attempt'
    });
    
    // Try to call workers API for soft restart
    // Note: This endpoint may not exist yet - that's OK, we'll fall back to PM2
    const response = await axios.post(
      `http://localhost:${WORKER_HEALTH_PORT}/api/workers/restart`,
      { method: 'soft' },
      {
        timeout: 5000,
        validateStatus: (status) => status < 500
      }
    );
    
    if (response && response.status === 200 && response.data && response.data.success) {
      logger.info('Soft restart successful via API', {
        type: 'worker_recovery_soft_restart_success',
        method: 'api'
      });
      return {
        success: true,
        method: 'soft-restart-api',
        message: 'Soft restart successful via workers API'
      };
    }
    
    return {
      success: false,
      method: 'soft-restart-api',
      message: 'Soft restart API unavailable or failed',
      error: response?.data?.message || 'API endpoint not available'
    };
    
  } catch (error) {
    // API unavailable - this is expected if endpoint doesn't exist
    logger.debug('Soft restart API unavailable, will fall back to PM2', {
      type: 'worker_recovery_soft_restart_api_unavailable',
      error: error.message
    });
    return {
      success: false,
      method: 'soft-restart-api',
      message: 'Soft restart API unavailable',
      error: error.message
    };
  }
}

/**
 * Attempt PM2 restart with exponential backoff
 */
async function attemptPm2Restart(attemptNumber = 0) {
  try {
    // Check if PM2 environment is available
    if (typeof process.env.pm_id === 'undefined') {
      logger.warn('PM2 environment not detected, skipping PM2 restart', {
        type: 'worker_recovery_pm2_unavailable'
      });
      return {
        success: false,
        method: 'pm2-restart',
        message: 'PM2 environment not detected',
        skipped: true
      };
    }
    
    logger.info(`Attempting PM2 restart (attempt ${attemptNumber + 1})...`, {
      type: 'worker_recovery_pm2_restart_attempt',
      attempt: attemptNumber + 1,
      process: WORKER_PM2_PROCESS
    });
    
    const { stdout, stderr } = await execPromise(
      `pm2 restart ${WORKER_PM2_PROCESS} --update-env`,
      { timeout: RECOVERY_TIMEOUT }
    );
    
    if (stderr && !stderr.includes('restarted')) {
      logger.error('PM2 restart stderr:', {
        type: 'worker_recovery_pm2_restart_stderr',
        stderr
      });
      return {
        success: false,
        method: 'pm2-restart',
        message: `PM2 restart failed: ${stderr}`,
        error: stderr
      };
    }
    
    logger.info('PM2 restart command executed successfully', {
      type: 'worker_recovery_pm2_restart_success',
      stdout: stdout?.trim(),
      attempt: attemptNumber + 1
    });
    
    return {
      success: true,
      method: 'pm2-restart',
      message: 'PM2 restart command executed successfully',
      stdout: stdout?.trim()
    };
    
  } catch (error) {
    logger.error('PM2 restart error', {
      type: 'worker_recovery_pm2_restart_error',
      error: error.message,
      attempt: attemptNumber + 1
    });
    return {
      success: false,
      method: 'pm2-restart',
      message: `PM2 restart error: ${error.message}`,
      error: error.message
    };
  }
}

/**
 * Verify workers are healthy after recovery
 */
async function verifyWorkersHealthy(timeout = 30000) {
  const startTime = Date.now();
  const maxWait = timeout;
  const checkInterval = 2000; // Check every 2 seconds
  
  while (Date.now() - startTime < maxWait) {
    try {
      // Try API check first
      const response = await axios.get(
        `http://localhost:${WORKER_HEALTH_PORT}/api/workers/status`,
        { timeout: 3000, validateStatus: () => true }
      );
      
      if (response && response.data && response.data.overallStatus === 'healthy') {
        logger.info('Workers verified healthy after recovery', {
          type: 'worker_recovery_verification_success',
          method: 'api',
          waitTime: Date.now() - startTime
        });
        return {
          success: true,
          method: 'api',
          waitTime: Date.now() - startTime
        };
      }
      
      // Fall back to PM2 check
      const { stdout } = await execPromise('pm2 jlist');
      const pm2Processes = JSON.parse(stdout);
      const workerProcesses = pm2Processes.filter(proc => 
        proc.name === WORKER_PM2_PROCESS || proc.name?.startsWith(`${WORKER_PM2_PROCESS}-`)
      );
      
      if (workerProcesses.length > 0) {
        const allOnline = workerProcesses.every(proc => 
          proc.pm2_env?.status === 'online'
        );
        
        if (allOnline) {
          logger.info('Workers verified healthy after recovery (PM2 check)', {
            type: 'worker_recovery_verification_success',
            method: 'pm2',
            waitTime: Date.now() - startTime
          });
          return {
            success: true,
            method: 'pm2',
            waitTime: Date.now() - startTime
          };
        }
      }
      
    } catch (error) {
      // Continue checking
    }
    
    // Wait before next check
    await new Promise(resolve => setTimeout(resolve, checkInterval));
  }
  
  logger.warn('Workers verification timeout', {
    type: 'worker_recovery_verification_timeout',
    timeout
  });
  return {
    success: false,
    method: 'timeout',
    message: 'Workers verification timeout',
    timeout
  };
}

/**
 * Main worker recovery function
 * ⚠️ BEST PRACTICE (2025): Soft restart first, then PM2 restart with backoff
 */
async function recoverWorkers(failureCount = 1) {
  try {
    logger.info('Starting worker recovery...', {
      type: 'worker_recovery_start',
      failureCount
    });
    
    // Check if we should attempt recovery (rate limiting)
    if (!shouldAttemptRecovery()) {
      return {
        success: false,
        message: 'Recovery rate limit reached or backoff active',
        skipped: true,
        data: {
          lastAttempt: recoveryState.lastAttempt,
          recentAttempts: recoveryState.attempts.filter(
            a => a.timestamp >= Date.now() - 3600000
          ).length
        }
      };
    }
    
    const recoveryActions = [];
    let recoverySuccess = false;
    let recoveryMethod = null;
    
    // Step 1: Attempt soft restart (up to SOFT_RESTART_ATTEMPTS times)
    for (let attempt = 0; attempt < SOFT_RESTART_ATTEMPTS; attempt++) {
      recoveryState.softRestartAttempts++;
      const softRestartResult = await attemptSoftRestart();
      recoveryActions.push({
        attempt: attempt + 1,
        method: 'soft-restart',
        ...softRestartResult
      });
      
      if (softRestartResult.success) {
        // Wait a moment for workers to restart
        await new Promise(resolve => setTimeout(resolve, 2000));
        
        // Verify workers are healthy
        const verification = await verifyWorkersHealthy(30000);
        if (verification.success) {
          recoverySuccess = true;
          recoveryMethod = 'soft-restart';
          recordRecoveryAttempt(true, 'soft-restart', attempt);
          break;
        } else {
          logger.warn('Soft restart succeeded but workers not healthy', {
            type: 'worker_recovery_soft_restart_verification_failed',
            attempt: attempt + 1
          });
        }
      }
    }
    
    // Step 2: If soft restart failed, attempt PM2 restart
    if (!recoverySuccess) {
      logger.info('Soft restart failed, attempting PM2 restart...', {
        type: 'worker_recovery_pm2_fallback'
      });
      
      const attemptNumber = recoveryState.pm2RestartAttempts;
      recoveryState.pm2RestartAttempts++;
      
      const pm2Result = await attemptPm2Restart(attemptNumber);
      recoveryActions.push({
        attempt: attemptNumber + 1,
        method: 'pm2-restart',
        ...pm2Result
      });
      
      if (pm2Result.success) {
        // Wait for PM2 restart to complete (longer wait)
        await new Promise(resolve => setTimeout(resolve, 5000));
        
        // Verify workers are healthy
        const verification = await verifyWorkersHealthy(60000);
        if (verification.success) {
          recoverySuccess = true;
          recoveryMethod = 'pm2-restart';
          recordRecoveryAttempt(true, 'pm2-restart', attemptNumber);
        } else {
          recordRecoveryAttempt(false, 'pm2-restart', attemptNumber);
        }
      } else {
        recordRecoveryAttempt(false, 'pm2-restart', attemptNumber);
      }
    }
    
    // Build response
    const response = {
      success: recoverySuccess,
      message: recoverySuccess
        ? `Worker recovery successful via ${recoveryMethod}`
        : 'Worker recovery failed after all attempts',
      method: recoveryMethod,
      actions: recoveryActions,
      data: {
        softRestartAttempts: recoveryState.softRestartAttempts,
        pm2RestartAttempts: recoveryState.pm2RestartAttempts,
        totalAttempts: recoveryState.attempts.length
      },
      timestamp: new Date().toISOString()
    };
    
    if (recoverySuccess) {
      logger.info('Worker recovery completed successfully', {
        type: 'worker_recovery_success',
        method: recoveryMethod,
        actions: recoveryActions.length
      });
    } else {
      logger.error('Worker recovery failed', {
        type: 'worker_recovery_failed',
        actions: recoveryActions.length
      });
    }
    
    return response;
    
  } catch (error) {
    logger.error('Worker recovery error', {
      type: 'worker_recovery_error',
      error: error.message,
      stack: error.stack
    });
    
    return {
      success: false,
      message: `Worker recovery error: ${error.message}`,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

/**
 * Get recovery statistics
 */
function getRecoveryStats() {
  const now = Date.now();
  const oneHourAgo = now - 3600000;
  const oneDayAgo = now - 86400000;
  
  const recentAttempts = recoveryState.attempts.filter(
    a => a.timestamp >= oneHourAgo
  );
  const dailyAttempts = recoveryState.attempts.filter(
    a => a.timestamp >= oneDayAgo
  );
  
  return {
    lastAttempt: recoveryState.lastAttempt,
    recentAttempts: recentAttempts.length,
    dailyAttempts: dailyAttempts.length,
    totalAttempts: recoveryState.attempts.length,
    softRestartAttempts: recoveryState.softRestartAttempts,
    pm2RestartAttempts: recoveryState.pm2RestartAttempts,
    successRate: recoveryState.attempts.length > 0
      ? recoveryState.attempts.filter(a => a.success).length / recoveryState.attempts.length
      : 0
  };
}

/**
 * Reset recovery state (for testing)
 */
function resetRecoveryState() {
  recoveryState.lastAttempt = null;
  recoveryState.attempts = [];
  recoveryState.softRestartAttempts = 0;
  recoveryState.pm2RestartAttempts = 0;
}

module.exports = recoverWorkers;

// Export additional functions for testing/debugging
module.exports.getRecoveryStats = getRecoveryStats;
module.exports.resetRecoveryState = resetRecoveryState;
module.exports.shouldAttemptRecovery = shouldAttemptRecovery;
module.exports.calculateBackoffDelay = calculateBackoffDelay;

