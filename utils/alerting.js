/**
 * Alerting Utility
 * Phase 1, Step 10: Alerting and Monitoring Integration
 * 
 * This utility provides a simple interface for sending alerts
 * using the AlertManager service.
 */

const alertManager = require('../services/alerting/alert-manager');
const { logger } = require('./logger');

/**
 * Send an alert using the AlertManager service
 * @param {Object} alertData - Alert data
 * @param {string} alertData.type - Alert type (e.g., 'job_failed_final', 'worker_unhealthy')
 * @param {string} alertData.category - Alert category (default: 'system')
 * @param {string} alertData.severity - Severity level ('info', 'warning', 'critical')
 * @param {string} alertData.title - Short alert title
 * @param {string} alertData.message - Detailed message
 * @param {Object} alertData.context_data - Additional context (optional)
 * @param {string} alertData.source - Source of alert (e.g., 'worker-health-check', 'queue-events')
 * @param {string} alertData.correlation_id - Correlation ID for grouping (optional)
 * @returns {Promise<Object|null>} Created alert or null if alerting fails
 */
async function sendAlert(alertData) {
  try {
    const {
      type,
      category = 'system',
      severity = 'warning',
      title,
      message,
      context_data = {},
      source = 'alerting-utility',
      correlation_id
    } = alertData;

    // Validate required fields
    if (!type || !title || !message) {
      logger.warn('Alert missing required fields', { alertData });
      return null;
    }

    // Create alert using AlertManager
    const alert = await alertManager.createAlert({
      type,
      category,
      severity,
      title,
      message,
      context_data,
      source,
      correlation_id
    });

    logger.info('Alert sent successfully', {
      alertId: alert.id,
      type,
      severity,
      source
    });

    return alert;
  } catch (error) {
    // Don't throw - alerting failures shouldn't break the application
    logger.error('Failed to send alert', {
      error: error.message,
      alertData: {
        type: alertData?.type,
        severity: alertData?.severity,
        source: alertData?.source
      }
    });
    return null;
  }
}

/**
 * Send alert for job final failure (after all retries exhausted)
 * @param {Object} params - Alert parameters
 * @param {string} params.queueName - Queue name
 * @param {string} params.jobId - Job ID
 * @param {string} params.jobName - Job name
 * @param {string} params.failedReason - Failure reason
 * @param {number} params.attemptsMade - Number of attempts made
 * @returns {Promise<Object|null>} Created alert or null
 */
async function sendJobFailureAlert({ queueName, jobId, jobName, failedReason, attemptsMade }) {
  return await sendAlert({
    type: 'job_failed_final',
    category: 'system',
    severity: 'critical',
    title: `Job Failed After ${attemptsMade} Attempt(s)`,
    message: `Job "${jobName}" (ID: ${jobId}) in queue "${queueName}" failed after ${attemptsMade} attempt(s). Reason: ${failedReason}`,
    context_data: {
      queueName,
      jobId,
      jobName,
      failedReason,
      attemptsMade,
      timestamp: new Date().toISOString()
    },
    source: 'queue-events',
    correlation_id: `${queueName}:${jobId}`
  });
}

/**
 * Send alert for worker health check failure
 * @param {Object} params - Alert parameters
 * @param {Object} params.workerStatus - Status of all workers
 * @param {Array} params.stoppedWorkers - Array of stopped worker names
 * @returns {Promise<Object|null>} Created alert or null
 */
async function sendWorkerHealthAlert({ workerStatus, stoppedWorkers }) {
  const stoppedCount = stoppedWorkers.length;
  const totalWorkers = Object.keys(workerStatus).length;
  
  return await sendAlert({
    type: 'worker_unhealthy',
    category: 'system',
    severity: stoppedCount === totalWorkers ? 'critical' : 'warning',
    title: `${stoppedCount} Worker(s) Stopped`,
    message: `Worker health check failed: ${stoppedCount} out of ${totalWorkers} worker(s) are not running. Stopped workers: ${stoppedWorkers.join(', ')}`,
    context_data: {
      workerStatus,
      stoppedWorkers,
      stoppedCount,
      totalWorkers,
      timestamp: new Date().toISOString()
    },
    source: 'worker-health-check',
    correlation_id: `worker-health-${Date.now()}`
  });
}

/**
 * Send alert for stalled job detection
 * @param {Object} params - Alert parameters
 * @param {string} params.queueName - Queue name
 * @param {string} params.jobId - Job ID
 * @returns {Promise<Object|null>} Created alert or null
 */
async function sendStalledJobAlert({ queueName, jobId }) {
  return await sendAlert({
    type: 'job_stalled',
    category: 'system',
    severity: 'warning',
    title: 'Stalled Job Detected',
    message: `Job ${jobId} in queue "${queueName}" has been detected as stalled and may need attention.`,
    context_data: {
      queueName,
      jobId,
      timestamp: new Date().toISOString()
    },
    source: 'queue-events',
    correlation_id: `${queueName}:${jobId}`
  });
}

/**
 * Send alert when a worker changes running state
 * @param {Object} params - Alert parameters
 * @param {string} params.workerKey - Worker identifier key
 * @param {string} params.workerName - Human-friendly worker name
 * @param {boolean} params.previousState - Previous running state
 * @param {boolean} params.currentState - Current running state
 * @param {string} params.pm2Process - PM2 process name
 * @param {Object} params.restart - Restart attempt result
 * @param {Object} params.logs - Relevant log file paths
 * @returns {Promise<Object|null>} Created alert or null
 */
async function sendWorkerStateTransitionAlert({
  workerKey,
  workerName,
  previousState,
  currentState,
  pm2Process,
  restart = {},
  logs = {}
}) {
  const transitionedToRunning = currentState === true;
  const severity = transitionedToRunning ? 'info' : 'critical';
  const transitionLabel = transitionedToRunning ? 'recovered' : 'stopped';

  return await sendAlert({
    type: 'worker_state_transition',
    category: 'system',
    severity,
    title: `Worker ${workerName} ${transitionLabel}`,
    message: `Worker "${workerName}" (${workerKey}) transitioned from ${previousState ? 'running' : 'stopped'} to ${currentState ? 'running' : 'stopped'}.`,
    context_data: {
      workerKey,
      workerName,
      previousState,
      currentState,
      pm2Process,
      restart,
      logs,
      timestamp: new Date().toISOString()
    },
    source: 'worker-state-monitor',
    correlation_id: `worker-transition-${workerKey}-${Date.now()}`
  });
}

module.exports = {
  sendAlert,
  sendJobFailureAlert,
  sendWorkerHealthAlert,
  sendStalledJobAlert,
  sendWorkerStateTransitionAlert
};

