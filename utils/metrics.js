/**
 * Metrics Collection Utility
 * Phase 3: Refactored to use Node.js built-ins instead of Prometheus
 * Phase 3 Area 6: Enhanced with Phase 2 metrics integration
 * 
 * Collects:
 * - BullMQ queue metrics (waiting, active, delayed, failed, completed)
 * - System metrics (CPU, memory, uptime)
 * - Process metrics (PID, memory usage)
 * - Phase 2 metrics (circuit breaker status, retry counts, performance timing, error rates)
 */

const os = require('os');
const redis = require('../config/redisConfig');
const { 
  dataIngestionQueue, 
  calculationQueue, 
  emailQueue, 
  healthCheckQueue, 
  tradeQueue, 
  flowSchedulerQueue 
} = require('../jobs/queues');
const { getMetricsSummary, getExecutionMetrics } = require('../jobs/providers/email/dailySummaryMetrics');
const { metricsAggregator, EventLoopMonitor } = require('./performance-logging');

const queues = [
  { name: 'data-ingestion-queue', ref: dataIngestionQueue },
  { name: 'calculation-queue', ref: calculationQueue },
  { name: 'email-queue', ref: emailQueue },
  { name: 'health-check-queue', ref: healthCheckQueue },
  { name: 'trade-queue', ref: tradeQueue },
  { name: 'flow-scheduler-queue', ref: flowSchedulerQueue }
];

/**
 * Collect queue metrics from all BullMQ queues
 * @returns {Promise<Object>} Queue metrics object
 */
async function collectQueueMetrics() {
  const queueMetrics = {};
  
  try {
    await Promise.all(queues.map(async ({ name, ref }) => {
      try {
        const counts = await ref.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
        queueMetrics[name] = {
          waiting: counts.waiting || 0,
          active: counts.active || 0,
          delayed: counts.delayed || 0,
          failed: counts.failed || 0,
          completed: counts.completed || 0,
          total: (counts.waiting || 0) + (counts.active || 0) + (counts.delayed || 0) + (counts.failed || 0) + (counts.completed || 0)
        };
      } catch (e) {
        // If queue not available, set zeros
        queueMetrics[name] = {
          waiting: 0,
          active: 0,
          delayed: 0,
          failed: 0,
          completed: 0,
          total: 0
        };
      }
    }));
  } catch (e) {
    // Ignore errors on collection to not break /metrics endpoint
    // Set all queues to zero if collection fails
    queues.forEach(({ name }) => {
      queueMetrics[name] = {
        waiting: 0,
        active: 0,
        delayed: 0,
        failed: 0,
        completed: 0,
        total: 0
      };
    });
  }
  
  return queueMetrics;
}

/**
 * Collect system metrics using Node.js built-ins
 * @returns {Object} System metrics object
 */
// Event loop delay tracking (best practice for bottleneck detection)
let eventLoopDelay = 0;
let eventLoopCheckInterval = null;

function startEventLoopMonitoring() {
  if (eventLoopCheckInterval) return; // Already started
  
  let lastCheck = process.hrtime.bigint();
  eventLoopCheckInterval = setInterval(() => {
    const now = process.hrtime.bigint();
    const delta = Number(now - lastCheck);
    // Expected interval is ~100ms, actual delay is difference
    const expected = 100 * 1e6; // 100ms in nanoseconds
    eventLoopDelay = Math.max(0, delta - expected);
    lastCheck = now;
  }, 100);
  
  // Cleanup on process exit
  process.on('exit', () => {
    if (eventLoopCheckInterval) clearInterval(eventLoopCheckInterval);
  });
}

// Start monitoring on module load
startEventLoopMonitoring();

function collectSystemMetrics() {
  const memUsage = process.memoryUsage();
  const cpuUsage = process.cpuUsage();
  const loadAvg = os.loadavg();
  
  return {
    process: {
      uptime: process.uptime(),
      pid: process.pid,
      version: process.version,
      platform: process.platform,
      arch: process.arch,
      memory: {
        rss: memUsage.rss,
        heapTotal: memUsage.heapTotal,
        heapUsed: memUsage.heapUsed,
        external: memUsage.external,
        arrayBuffers: memUsage.arrayBuffers || 0
      },
      cpu: {
        user: cpuUsage.user,
        system: cpuUsage.system
      },
      eventLoopDelay: eventLoopDelay // Event loop lag in nanoseconds
    },
    system: {
      loadAverage: {
        '1min': loadAvg[0],
        '5min': loadAvg[1],
        '15min': loadAvg[2]
      },
      totalMemory: os.totalmem(),
      freeMemory: os.freemem(),
      usedMemory: os.totalmem() - os.freemem(),
      memoryUsagePercent: ((os.totalmem() - os.freemem()) / os.totalmem() * 100).toFixed(2),
      cpus: os.cpus().length,
      hostname: os.hostname(),
      type: os.type(),
      release: os.release()
    }
  };
}

/**
 * Phase 3 Area 6: Collect Phase 2 metrics (circuit breaker, retries, performance)
 * @returns {Promise<Object>} Phase 2 metrics object
 */
async function collectPhase2Metrics() {
  const phase2Metrics = {
    retries: {},
    performance: {},
    errorRates: {},
    dailySummary: null
  };

  try {
    // Get daily summary email metrics
    try {
      const today = new Date().toISOString().split('T')[0];
      const dailySummaryMetrics = await getExecutionMetrics(today, today);
      phase2Metrics.dailySummary = {
        date: today,
        successRate: dailySummaryMetrics.successRate || 0,
        totalExecutions: dailySummaryMetrics.totalExecutions || 0,
        successfulExecutions: dailySummaryMetrics.successfulExecutions || 0,
        failedExecutions: dailySummaryMetrics.failedExecutions || 0,
        averageDuration: dailySummaryMetrics.averageDuration || 0,
        consecutiveFailures: dailySummaryMetrics.consecutiveFailures || 0
      };
    } catch (error) {
      // Ignore errors - daily summary metrics may not be available
      phase2Metrics.dailySummary = { error: 'Not available' };
    }

    // Get aggregated performance metrics
    const aggregatedMetrics = metricsAggregator.getAggregatedMetrics({
      timeWindow: 3600000 // Last hour
    });
    
    // Measure event loop delay
    let eventLoopDelay = 0;
    try {
      eventLoopDelay = await EventLoopMonitor.measureDelay();
    } catch (error) {
      // Ignore errors
    }

    phase2Metrics.performance = {
      database: aggregatedMetrics.database,
      redis: aggregatedMetrics.redis,
      eventLoop: eventLoopDelay
    };

    // Calculate error rates from queue metrics
    const queueMetrics = await collectQueueMetrics();
    let totalJobs = 0;
    let totalFailed = 0;
    
    Object.values(queueMetrics).forEach(queue => {
      totalJobs += queue.total || 0;
      totalFailed += queue.failed || 0;
    });

    phase2Metrics.errorRates = {
      overall: totalJobs > 0 ? (totalFailed / totalJobs) * 100 : 0,
      totalJobs,
      totalFailed,
      byQueue: {}
    };

    Object.entries(queueMetrics).forEach(([queueName, queue]) => {
      const queueTotal = queue.total || 0;
      phase2Metrics.errorRates.byQueue[queueName] = {
        errorRate: queueTotal > 0 ? ((queue.failed || 0) / queueTotal) * 100 : 0,
        failed: queue.failed || 0,
        total: queueTotal
      };
    });

  } catch (error) {
    // Don't break metrics collection if Phase 2 metrics fail
    phase2Metrics.error = error.message;
  }

  return phase2Metrics;
}

/**
 * Collect all metrics (queues + system + Phase 2 metrics)
 * Phase 3 Area 6: Enhanced with Phase 2 metrics
 * @returns {Promise<Object>} Complete metrics object
 */
async function getAllMetrics() {
  const [queueMetrics, systemMetrics, phase2Metrics] = await Promise.all([
    collectQueueMetrics(),
    Promise.resolve(collectSystemMetrics()),
    collectPhase2Metrics()
  ]);
  
  // Get version information for easier auditing during incidents
  const packageJson = require('../package.json');
  const bullmqVersion = require('bullmq/package.json').version;
  
  return {
    queues: queueMetrics,
    system: systemMetrics,
    phase2: phase2Metrics, // Phase 3 Area 6: Phase 2 metrics integration
    version: {
      node: process.version,
      app: packageJson.version || 'unknown',
      bullmq: bullmqVersion,
      platform: process.platform,
      arch: process.arch
    },
    timestamp: new Date().toISOString(),
    timestampUnix: Date.now()
  };
}

module.exports = {
  collectQueueMetrics,
  collectSystemMetrics,
  getAllMetrics
};
