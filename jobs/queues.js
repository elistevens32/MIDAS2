const redis = require('../config/redisConfig');
const { logger } = require('../utils/logger');
const { performanceMonitor } = require('../utils/performanceMonitor');
const { createQueue } = require('./queueFactory');

// Basic queue for general purpose jobs (Phase 3: Fixed missing queue)
const basicQueue = createQueue('basic-queue', {
  defaultJobOptions: {
    timeout: 30000 // 30 seconds timeout for basic jobs
  }
}, redis);

// Data ingestion queue for MIDAS data ingestion (Phase 4: Optimized)
const dataIngestionQueue = createQueue('data-ingestion-queue', {
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: 'exponential',
      delay: 3000
    },
    priority: 1 // High priority for data ingestion
  },
  limiter: { max: 150, duration: 60 * 1000 }, // Increased throughput
  settings: {
    stalledInterval: 120000, // 2 minutes - increased to prevent false stalls for API-heavy jobs
    maxStalledCount: 1
  }
}, redis);

// Calculations queue for MIDAS calculations (Phase 4: Optimized)
const calculationQueue = createQueue('calculation-queue', {
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: 'exponential',
      delay: 3000
    },
    priority: 2 // Medium-high priority
  },
  limiter: { max: 200, duration: 60 * 1000 } // Increased for parallel calculations
}, redis);

// Email notification queue (Phase 4: Optimized)
const emailQueue = createQueue('email-queue', {
  defaultJobOptions: {
    removeOnComplete: 500, // Increased for email audit trail
    removeOnFail: 100,
    backoff: {
      type: 'fixed',
      delay: 5000
    },
    timeout: 15000, // 15 seconds timeout for emails
    priority: 5 // Lower priority for emails
  },
  settings: {
    stalledInterval: 60000, // Longer interval for emails
    maxStalledCount: 2
  }
}, redis);

// Email failed queue (Dead-Letter Queue) - Phase 1: DLQ for exhausted email jobs
const emailFailedQueue = createQueue('email-failed-queue', {
  defaultJobOptions: {
    removeOnComplete: false, // Keep completed jobs for manual inspection
    removeOnFail: false, // Keep failed jobs for manual inspection
    attempts: 1, // No retries in DLQ
    backoff: undefined
  },
  limiter: null,
  settings: {
    stalledInterval: 300000, // 5 minutes - longer interval for DLQ
    maxStalledCount: 1
  }
}, redis);

// Health check queue for system monitoring (Phase 4: Optimized)
const healthCheckQueue = createQueue('health-check-queue', {
  defaultJobOptions: {
    removeOnComplete: 50, // Increased for monitoring
    removeOnFail: 25,
    attempts: 2,
    backoff: {
      type: 'fixed',
      delay: 1000
    },
    timeout: 10000, // 10 seconds timeout for health checks
    priority: 1 // High priority for health checks
  },
  limiter: { max: 200, duration: 60 * 1000 }, // Increased for frequent health checks
  settings: {
    stalledInterval: 15000, // Quick detection of stalled health checks
    maxStalledCount: 1
  }
}, redis);

// Data validation queue for Massive validation workloads
const dataValidationQueue = createQueue('data-validation-queue', {
  defaultJobOptions: {
    removeOnComplete: 100,
    removeOnFail: 50,
    attempts: 2,
    backoff: {
      type: 'fixed',
      delay: 2000
    },
    priority: 2
  },
  limiter: { max: 75, duration: 60 * 1000 },
  settings: {
    stalledInterval: 20000,
    maxStalledCount: 1
  }
}, redis);

// Research queue for Alpha Miner research jobs - REMOVED (Phase 3: Alpha Miner Removal)

// Trade queue for trading operations (Phase 4: Optimized)
const tradeQueue = createQueue('trade-queue', {
  defaultJobOptions: {
    removeOnComplete: 200, // Increased for trade audit
    removeOnFail: 100,
    timeout: 30000, // 30 seconds timeout for trades
    priority: 1 // Highest priority for trades
  },
  limiter: { max: 50, duration: 60 * 1000 }, // Conservative for trading
  settings: {
    stalledInterval: 20000, // Quick detection for trades
    maxStalledCount: 1
  }
}, redis);

// Phase 3: Trade signal queue for executing trade signals from Run Engine
const tradeSignalQueue = createQueue('trade-signal-queue', {
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    priority: 5, // High priority for trade signals
    timeout: 60000 // 60 seconds timeout for signal processing
  },
  limiter: { max: 10, duration: 60 * 1000 }, // Max 10 signals per minute
  settings: {
    stalledInterval: 30000, // 30 seconds for signal processing
    maxStalledCount: 1
  }
}, redis);

// Phase 4.2: Signal generation queue for Signal Generator
const signalGenerationQueue = createQueue('signal-generation-queue', {
  defaultJobOptions: {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    priority: 4, // High priority for signal generation
    timeout: 120000 // 2 minutes timeout for signal generation
  },
  limiter: { max: 20, duration: 60 * 1000 }, // Max 20 jobs per minute
  settings: {
    stalledInterval: 60000, // 1 minute for signal generation
    maxStalledCount: 2
  }
}, redis);

// Phase 4.2.1: Max holding time watchdog queue (CRITICAL FIX)
const maxHoldingTimeWatchdogQueue = createQueue('max-holding-time-watchdog', {
  defaultJobOptions: {
    attempts: 1, // Don't retry watchdog checks
    priority: 10, // Highest priority - safety critical
    timeout: 60000 // 1 minute timeout
  },
  limiter: { max: 2, duration: 60 * 1000 }, // Max 2 checks per minute (safety limit)
  settings: {
    stalledInterval: 30000, // 30 seconds for watchdog
    maxStalledCount: 1
  }
}, redis);

// Phase 10.3: Signal quality monitoring queue
const signalQualityMonitoringQueue = createQueue('signal-quality-monitoring', {
  defaultJobOptions: {
    attempts: 2, // Retry once if monitoring job fails
    priority: 5, // Medium priority
    timeout: 300000 // 5 minutes timeout (calculates metrics for all deployments)
  },
  limiter: { max: 2, duration: 60 * 60 * 1000 }, // Max 2 jobs per hour (safety limit)
  settings: {
    stalledInterval: 600000, // 10 minutes for monitoring jobs
    maxStalledCount: 1
  }
}, redis);

// Phase 5.2: OrderIntent queue for Trade Manager → Execution Service
// High priority critical path queue for enriched order intents
const orderIntentQueue = createQueue('order-intent-queue', {
  defaultJobOptions: {
    attempts: 3, // Retry up to 3 times for order intents
    backoff: {
      type: 'exponential',
      delay: 1000 // Start with 1 second delay
    },
    priority: 0, // Highest priority (0 = highest in BullMQ)
    timeout: 30000, // 30 seconds timeout for order intent processing
    removeOnComplete: { count: 500, age: 86400 }, // Keep last 500 completed jobs for 24 hours (audit trail)
    removeOnFail: { count: 200, age: 86400 } // Keep last 200 failed jobs for 24 hours
  },
  limiter: { max: 100, duration: 60 * 1000 }, // Max 100 order intents per minute (high throughput)
  settings: {
    stalledInterval: 15000, // 15 seconds - quick detection of stalled order intents
    maxStalledCount: 1 // Fail fast on stalls
  }
}, redis);

// Flow scheduler queue for scheduled flow execution (Phase 4: Optimized)
const flowSchedulerQueue = createQueue('flow-scheduler-queue', {
  defaultJobOptions: {
    priority: 2 // Medium-high priority for flows
  },
  limiter: { max: 100, duration: 60 * 1000 } // Increased for flow processing
}, redis);

// Phase 2-B: Bulk ingest queue for 20-year historical data ingestion (Alpha Miner Research)
// Handles bulk ingestion of 2005-2025 bar data (100-200 GB) using BullMQ + Redis queues
const bulkIngestQueue = createQueue('bulk-ingest-queue', {
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: 'exponential',
      delay: 3000
    },
    removeOnComplete: {
      count: 10000, // Keep last 10k completed jobs for audit
      age: 604800   // Remove after 7 days
    },
    removeOnFail: {
      count: 5000   // Keep failed jobs for debugging
    },
    priority: 1,    // High priority for bulk ingestion
    timeout: 600000 // 10 minutes timeout for bulk ingestion jobs
  },
  limiter: { max: 10, duration: 60 * 1000 }, // 10 jobs per minute (rate limit Polygon API)
  settings: {
    stalledInterval: 300000, // 5 minutes
    maxStalledCount: 2
  }
}, redis);

// Phase 2-B: Parquet load queue for loading parquet files into PostgreSQL
// Processes parquet files created by bulk ingest worker and loads them into data_snapshots table
const parquetLoadQueue = createQueue('parquet-load-queue', {
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000
    },
    removeOnComplete: {
      count: 5000,
      age: 259200  // Remove after 3 days
    },
    priority: 2,     // Medium-high priority
    timeout: 300000  // 5 minutes timeout for parquet load jobs
  },
  limiter: { max: 20, duration: 60 * 1000 }, // 20 jobs per minute (PostgreSQL COPY is fast)
  settings: {
    stalledInterval: 180000, // 3 minutes
    maxStalledCount: 1
  }
}, redis);

// Phase 4: Performance monitoring functions
async function getAllQueueMetrics() {
  const queues = [
    { name: 'basic-queue', queue: basicQueue },
    { name: 'data-ingestion-queue', queue: dataIngestionQueue },
    { name: 'calculation-queue', queue: calculationQueue },
    { name: 'email-queue', queue: emailQueue },
    { name: 'data-validation-queue', queue: dataValidationQueue },
    { name: 'health-check-queue', queue: healthCheckQueue },
    // { name: 'research-queue', queue: researchQueue }, // REMOVED (Phase 3: Alpha Miner Removal)
    { name: 'trade-queue', queue: tradeQueue },
    { name: 'trade-signal-queue', queue: tradeSignalQueue },
    { name: 'order-intent-queue', queue: orderIntentQueue }, // Phase 5.2: OrderIntent queue
    { name: 'flow-scheduler-queue', queue: flowSchedulerQueue },
    { name: 'bulk-ingest-queue', queue: bulkIngestQueue }, // Phase 2-B: Bulk ingest queue
    { name: 'parquet-load-queue', queue: parquetLoadQueue } // Phase 2-B: Parquet load queue
  ];

  const metrics = {};
  
  for (const { name, queue } of queues) {
    try {
      const counts = await queue.getJobCounts();
      const isPaused = await queue.isPaused();
      const repeatableJobs = await queue.getRepeatableJobs();
      
      metrics[name] = {
        waiting: counts.waiting,
        active: counts.active,
        completed: counts.completed,
        failed: counts.failed,
        delayed: counts.delayed,
        paused: isPaused,
        repeatableJobs: repeatableJobs.length,
        timestamp: new Date().toISOString()
      };
    } catch (error) {
      logger.error(`Failed to get metrics for queue ${name}`, { error: error.message });
      metrics[name] = { error: error.message };
    }
  }
  
  return metrics;
}

async function getQueuePerformanceMetrics() {
  const baseMetrics = await getAllQueueMetrics();
  const queueStats = performanceMonitor.getQueueMetrics();
  
  // Combine metrics
  const result = {};
  for (const [queueName, metrics] of Object.entries(baseMetrics)) {
    const stats = queueStats[queueName] || {
      totalJobs: 0,
      errors: 0,
      errorRate: 0,
      avgDuration: 0,
      jobsPerMinute: 0
    };

    result[queueName] = {
      ...metrics,
      performance: {
        errorRate: stats.errorRate,
        totalJobs: stats.totalJobs,
        errors: stats.errors
      },
      throughput: {
        avgDuration: stats.avgDuration,
        jobsPerMinute: stats.jobsPerMinute
      }
    };
  }
  
  return result;
}

async function getPerformanceSnapshot() {
  const [queues, systemSummary, capacity] = await Promise.all([
    getQueuePerformanceMetrics(),
    Promise.resolve(performanceMonitor.getSummary()),
    Promise.resolve(performanceMonitor.getCapacityMetrics())
  ]);

  return {
    timestamp: new Date().toISOString(),
    queues,
    system: systemSummary,
    capacity
  };
}

// Phase 4: SLO monitoring and alerting
class SLOMonitor {
  constructor() {
    this.thresholds = {
      errorRate: 5, // 5% error rate threshold
      avgProcessingTime: 30000, // 30 seconds average processing time
      queueDepth: 100, // 100 jobs waiting threshold
      jobsPerMinute: 10 // Minimum 10 jobs per minute
    };
  }

  checkSLOs(metrics) {
    const alerts = [];
    const MIN_SAMPLE_SIZE = 15; // Minimum jobs required for reliable error rate calculation
    
    for (const [queueName, queueMetrics] of Object.entries(metrics)) {
      // Check error rate - only if we have minimum sample size
      // Skip error rate checks for low-volume queues to prevent false positives
      const hasMinimumSample = queueMetrics.performance?.hasMinimumSample !== false 
        && queueMetrics.performance?.totalJobs >= MIN_SAMPLE_SIZE;
      
      if (hasMinimumSample && queueMetrics.performance.errorRate > this.thresholds.errorRate) {
        alerts.push({
          type: 'error_rate',
          queue: queueName,
          value: queueMetrics.performance.errorRate,
          threshold: this.thresholds.errorRate,
          severity: 'high',
          totalJobs: queueMetrics.performance.totalJobs
        });
      }
      
      // Check average processing time
      if (queueMetrics.throughput.avgDuration > this.thresholds.avgProcessingTime) {
        alerts.push({
          type: 'processing_time',
          queue: queueName,
          value: queueMetrics.throughput.avgDuration,
          threshold: this.thresholds.avgProcessingTime,
          severity: 'medium'
        });
      }
      
      // Check queue depth
      if (queueMetrics.waiting > this.thresholds.queueDepth) {
        alerts.push({
          type: 'queue_depth',
          queue: queueName,
          value: queueMetrics.waiting,
          threshold: this.thresholds.queueDepth,
          severity: 'high'
        });
      }
      
      // Check throughput
      if (queueMetrics.throughput.jobsPerMinute < this.thresholds.jobsPerMinute && queueMetrics.waiting > 0) {
        alerts.push({
          type: 'low_throughput',
          queue: queueName,
          value: queueMetrics.throughput.jobsPerMinute,
          threshold: this.thresholds.jobsPerMinute,
          severity: 'medium'
        });
      }
    }
    
    return alerts;
  }
}

const sloMonitor = new SLOMonitor();

// Phase 2b: Setup flow job completion tracking for all queues
// This tracks job completion/failure events to update flow_execution_history in real-time
const { setupFlowJobTracking } = require('./flowJobTracking');

setupFlowJobTracking(basicQueue);
setupFlowJobTracking(dataIngestionQueue);
setupFlowJobTracking(calculationQueue);
setupFlowJobTracking(emailQueue);
setupFlowJobTracking(dataValidationQueue);
setupFlowJobTracking(healthCheckQueue);
setupFlowJobTracking(tradeQueue);
setupFlowJobTracking(tradeSignalQueue);
setupFlowJobTracking(orderIntentQueue); // Phase 5.2: OrderIntent queue tracking
setupFlowJobTracking(flowSchedulerQueue);
setupFlowJobTracking(bulkIngestQueue); // Phase 2-B: Bulk ingest queue tracking
setupFlowJobTracking(parquetLoadQueue); // Phase 2-B: Parquet load queue tracking
// Note: emailFailedQueue is a DLQ and doesn't need flow tracking

// Export all queues and monitoring functions
module.exports = {
  basicQueue,
  dataIngestionQueue,
  calculationQueue,
  emailQueue,
  dataValidationQueue,
  emailFailedQueue, // Phase 1: DLQ for exhausted email jobs
  healthCheckQueue,
  // researchQueue removed (Phase 3: Alpha Miner Removal)
  tradeQueue,
  tradeSignalQueue, // Phase 3: Trade signal queue for executing signals
  signalGenerationQueue, // Phase 4.2: Signal generation queue for Signal Generator
  maxHoldingTimeWatchdogQueue, // Phase 4.2.1: Max holding time watchdog queue (CRITICAL FIX)
  signalQualityMonitoringQueue, // Phase 10.3: Signal quality monitoring queue
  orderIntentQueue, // Phase 5.2: OrderIntent queue for Trade Manager → Execution Service
  flowSchedulerQueue,
  bulkIngestQueue, // Phase 2-B: Bulk ingest queue for 20-year historical data ingestion
  parquetLoadQueue, // Phase 2-B: Parquet load queue for loading parquet files into PostgreSQL
  getAllQueueMetrics,
  getQueuePerformanceMetrics,
  getPerformanceSnapshot,
  sloMonitor
};
