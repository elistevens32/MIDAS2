/**
 * Queue Health Check for Heartbeat Service
 * Phase 1.4: Monitor all BullMQ queues for depth, performance, and health
 * 
 * This check verifies:
 * 1. Queue depth (waiting, active, failed, delayed jobs)
 * 2. Queue state (paused, drained)
 * 3. Queue performance metrics (rates, throughput)
 * 4. SLO compliance
 * 
 * ⚠️ BEST PRACTICE (2025): 
 * - Uses getJobCounts() instead of fetching all jobs (optimized)
 * - Detects paused/drained state to prevent false negatives
 * - Calculates job processing rates for performance monitoring
 */

const { logger } = require('../../../utils/logger');
const { getRegistry } = require('../utils/monitoringUtils');

// Queue health thresholds (configurable via environment variables)
const QUEUE_THRESHOLDS = {
  warning: {
    waiting: Number(process.env.MONITOR_QUEUE_DEPTH_WARNING || 100),
    failed: Number(process.env.MONITOR_QUEUE_FAILED_WARNING || 50)
  },
  critical: {
    waiting: Number(process.env.MONITOR_QUEUE_DEPTH_CRITICAL || 250),
    failed: Number(process.env.MONITOR_QUEUE_FAILED_CRITICAL || 100)
  }
};

// Expected queues (all 9 queues)
const EXPECTED_QUEUES = [
  'basic-queue',
  'data-ingestion-queue',
  'calculation-queue',
  'email-queue',
  'email-failed-queue',
  'data-validation-queue',
  'health-check-queue',
  'trade-queue',
  'flow-scheduler-queue'
];

// Track queue state for rate calculations
const queueStateHistory = new Map(); // Map<queueName, { timestamps: [], completed: [] }>

/**
 * Calculate job processing rate (jobs completed in last 60 seconds)
 * ⚠️ BEST PRACTICE (2025): Rate calculation for performance monitoring
 */
function calculateProcessingRate(queueName, currentCompleted) {
  const now = Date.now();
  const history = queueStateHistory.get(queueName) || { timestamps: [], completed: [] };
  
  // Add current state
  history.timestamps.push(now);
  history.completed.push(currentCompleted);
  
  // Keep only last 2 minutes of history (for 60s rate calculation)
  const twoMinutesAgo = now - 120000;
  const validIndices = history.timestamps
    .map((ts, idx) => ({ ts, idx }))
    .filter(({ ts }) => ts >= twoMinutesAgo)
    .map(({ idx }) => idx);
  
  if (validIndices.length === 0) {
    queueStateHistory.set(queueName, { timestamps: [now], completed: [currentCompleted] });
    return 0; // Not enough data
  }
  
  // Keep only valid history
  history.timestamps = validIndices.map(idx => history.timestamps[idx]);
  history.completed = validIndices.map(idx => history.completed[idx]);
  
  // Calculate rate if we have at least 2 data points
  if (history.timestamps.length < 2) {
    queueStateHistory.set(queueName, history);
    return 0;
  }
  
  // Find data point closest to 60 seconds ago
  const sixtySecondsAgo = now - 60000;
  let closestIdx = 0;
  let closestDiff = Math.abs(history.timestamps[0] - sixtySecondsAgo);
  
  for (let i = 1; i < history.timestamps.length; i++) {
    const diff = Math.abs(history.timestamps[i] - sixtySecondsAgo);
    if (diff < closestDiff) {
      closestDiff = diff;
      closestIdx = i;
    }
  }
  
  const timeDiff = (now - history.timestamps[closestIdx]) / 1000; // seconds
  const completedDiff = currentCompleted - history.completed[closestIdx];
  
  queueStateHistory.set(queueName, history);
  
  if (timeDiff <= 0) {
    return 0;
  }
  
  // Jobs per minute
  return Math.round((completedDiff / timeDiff) * 60);
}

/**
 * Determine queue health status based on thresholds
 */
function determineQueueStatus(queueMetrics) {
  const waiting = queueMetrics.waiting || 0;
  const failed = queueMetrics.failed || 0;
  const paused = queueMetrics.paused || false;
  
  // Paused queues are always a warning (nothing processing)
  if (paused) {
    return {
      status: 'warning',
      reason: 'queue_paused',
      message: 'Queue is paused - no jobs processing'
    };
  }
  
  // Check critical thresholds
  if (waiting >= QUEUE_THRESHOLDS.critical.waiting || failed >= QUEUE_THRESHOLDS.critical.failed) {
    return {
      status: 'critical',
      reason: waiting >= QUEUE_THRESHOLDS.critical.waiting ? 'queue_depth_critical' : 'failed_jobs_critical',
      message: waiting >= QUEUE_THRESHOLDS.critical.waiting
        ? `Queue depth critical: ${waiting} waiting jobs`
        : `Failed jobs critical: ${failed} failed jobs`
    };
  }
  
  // Check warning thresholds
  if (waiting >= QUEUE_THRESHOLDS.warning.waiting || failed >= QUEUE_THRESHOLDS.warning.failed) {
    return {
      status: 'warning',
      reason: waiting >= QUEUE_THRESHOLDS.warning.waiting ? 'queue_depth_warning' : 'failed_jobs_warning',
      message: waiting >= QUEUE_THRESHOLDS.warning.waiting
        ? `Queue depth warning: ${waiting} waiting jobs`
        : `Failed jobs warning: ${failed} failed jobs`
    };
  }
  
  return {
    status: 'healthy',
    reason: 'normal',
    message: 'Queue operating normally'
  };
}

/**
 * Check queue health using MonitoringRegistry
 */
async function checkQueues() {
  try {
    const registry = getRegistry();
    const queues = registry.getQueues();
    
    if (queues.size === 0) {
      return {
        healthy: false,
        message: 'No queues registered in MonitoringRegistry',
        data: {
          queues: {},
          overallStatus: 'error',
          alerts: [{
            type: 'no_queues_registered',
            level: 'critical',
            message: 'No queues found in MonitoringRegistry'
          }]
        },
        timestamp: new Date().toISOString()
      };
    }
    
    // Get queue metrics using optimized method
    const queueMetrics = await registry.getAllQueueMetrics();
    
    // Get performance metrics
    const performanceMetrics = await registry.getQueuePerformanceMetrics();
    
    // Get SLO monitor
    const sloMonitor = registry.getSLOMonitor();
    const sloAlerts = sloMonitor.checkSLOs(performanceMetrics);
    
    // Analyze each queue
    const queueStatuses = {};
    const alerts = [];
    let overallStatus = 'healthy';
    
    for (const [queueName, metrics] of Object.entries(queueMetrics)) {
      if (metrics.error) {
        queueStatuses[queueName] = {
          status: 'error',
          error: metrics.error,
          message: `Error checking queue: ${metrics.error}`
        };
        alerts.push({
          type: 'queue_error',
          queue: queueName,
          level: 'critical',
          message: metrics.error
        });
        overallStatus = overallStatus === 'healthy' ? 'critical' : overallStatus;
        continue;
      }
      
      // Calculate processing rate
      const processingRate = calculateProcessingRate(queueName, metrics.completed || 0);
      
      // Get performance data
      const perfData = performanceMetrics[queueName] || {};
      
      // Determine queue status
      const statusInfo = determineQueueStatus(metrics);
      
      // Update overall status (promote to worst status)
      if (statusInfo.status === 'critical') {
        overallStatus = 'critical';
      } else if (statusInfo.status === 'warning' && overallStatus === 'healthy') {
        overallStatus = 'warning';
      }
      
      // Add alert if not healthy
      if (statusInfo.status !== 'healthy') {
        alerts.push({
          type: statusInfo.reason,
          queue: queueName,
          level: statusInfo.status,
          message: statusInfo.message,
          waiting: metrics.waiting,
          failed: metrics.failed,
          paused: metrics.paused
        });
      }
      
      // Build queue status
      queueStatuses[queueName] = {
        status: statusInfo.status,
        message: statusInfo.message,
        counts: {
          waiting: metrics.waiting || 0,
          active: metrics.active || 0,
          completed: metrics.completed || 0,
          failed: metrics.failed || 0,
          delayed: metrics.delayed || 0,
          repeatable: metrics.repeatableJobs || 0
        },
        state: {
          paused: metrics.paused || false,
          timestamp: metrics.timestamp
        },
        performance: {
          processingRate: processingRate, // jobs per minute
          avgDuration: perfData.throughput?.avgDuration || 0,
          errorRate: perfData.performance?.errorRate || 0,
          throughput: perfData.throughput?.jobsPerMinute || 0
        }
      };
    }
    
    // Check for missing expected queues
    const registeredQueueNames = Array.from(queues.keys());
    const missingQueues = EXPECTED_QUEUES.filter(name => !registeredQueueNames.includes(name));
    
    if (missingQueues.length > 0) {
      alerts.push({
        type: 'missing_queues',
        level: 'warning',
        message: `Expected queues not registered: ${missingQueues.join(', ')}`,
        missingQueues
      });
      if (overallStatus === 'healthy') {
        overallStatus = 'warning';
      }
    }
    
    // Add SLO alerts
    for (const sloAlert of sloAlerts) {
      alerts.push({
        type: `slo_${sloAlert.type}`,
        queue: sloAlert.queue,
        level: sloAlert.severity === 'high' ? 'critical' : 'warning',
        message: `SLO breach: ${sloAlert.type}`,
        value: sloAlert.value,
        threshold: sloAlert.threshold
      });
      
      if (sloAlert.severity === 'high') {
        overallStatus = 'critical';
      } else if (overallStatus === 'healthy') {
        overallStatus = 'warning';
      }
    }
    
    // Determine overall health (boolean)
    const healthy = overallStatus === 'healthy';
    
    // Build response
    const response = {
      healthy,
      message: healthy 
        ? `All ${Object.keys(queueStatuses).length} queues healthy`
        : `${alerts.length} alert(s) detected - ${overallStatus} status`,
      data: {
        queues: queueStatuses,
        overallStatus,
        alerts,
        thresholds: QUEUE_THRESHOLDS,
        registeredQueues: registeredQueueNames.length,
        expectedQueues: EXPECTED_QUEUES.length,
        missingQueues: missingQueues.length > 0 ? missingQueues : null
      },
      timestamp: new Date().toISOString()
    };
    
    // Log if unhealthy
    if (!healthy) {
      logger.warn('Queue health check detected issues', {
        type: 'queue_health_check_issues',
        overallStatus,
        alertCount: alerts.length,
        queues: Object.keys(queueStatuses).length
      });
    }
    
    return response;
    
  } catch (error) {
    logger.error('Queue health check error', {
      type: 'queue_health_check_error',
      error: error.message,
      stack: error.stack
    });
    
    return {
      healthy: false,
      message: `Queue health check error: ${error.message}`,
      error: error.message,
      timestamp: new Date().toISOString()
    };
  }
}

/**
 * Reset queue state history (for testing)
 */
function resetQueueStateHistory() {
  queueStateHistory.clear();
}

module.exports = checkQueues;

// Export additional functions for testing/debugging
module.exports.resetQueueStateHistory = resetQueueStateHistory;
module.exports.getQueueStateHistory = () => queueStateHistory;

