/**
 * Shared Monitoring Utilities Module
 * Phase 1.2: Class-based MonitoringRegistry for centralized monitoring
 * 
 * This module provides a centralized registry for queues, workers, and monitoring utilities.
 * It prevents accidental multiple Queue/Worker instantiations and makes testing/mocking trivial.
 * 
 * Design Pattern: Singleton registry instance passed to all health-check modules
 */

const { performanceMonitor } = require('../../../utils/performanceMonitor');
const { logger } = require('../../../utils/logger');
// Phase 5.2: Import caching utility for repeatable jobs queries
const { getCachedRepeatableJobs } = require('./repeatableJobsCache');

/**
 * Severity order for status promotion
 */
const SEVERITY_ORDER = {
  healthy: 0,
  warning: 1,
  critical: 2
};

/**
 * Promote severity level (higher severity wins)
 */
function promoteSeverity(current, next) {
  return SEVERITY_ORDER[next] > SEVERITY_ORDER[current] ? next : current;
}

/**
 * Phase 7 monitoring thresholds
 */
const PHASE7_THRESHOLDS = Object.freeze({
  queueDepth: {
    warning: Number(process.env.MONITOR_QUEUE_DEPTH_WARNING || 100),
    critical: Number(process.env.MONITOR_QUEUE_DEPTH_CRITICAL || 250)
  },
  memoryPercentage: {
    warning: Number(process.env.MONITOR_MEMORY_WARNING || 80),
    critical: Number(process.env.MONITOR_MEMORY_CRITICAL || 90)
  },
  cpuPercentage: {
    warning: Number(process.env.MONITOR_CPU_WARNING || 80),
    critical: Number(process.env.MONITOR_CPU_CRITICAL || 90)
  }
});

/**
 * SLO Monitor for queue performance thresholds
 */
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
      
      if (hasMinimumSample && queueMetrics.performance?.errorRate > this.thresholds.errorRate) {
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
      if (queueMetrics.throughput?.avgDuration > this.thresholds.avgProcessingTime) {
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
      if (queueMetrics.throughput?.jobsPerMinute < this.thresholds.jobsPerMinute && queueMetrics.waiting > 0) {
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

/**
 * Monitoring Registry
 * 
 * Centralized registry for queues, workers, and QueueEvents instances.
 * Prevents duplicate instantiations and provides clean shutdown.
 */
class MonitoringRegistry {
  constructor() {
    this.queues = new Map(); // Map<queueName, queueInstance>
    this.workers = new Map(); // Map<workerName, { worker, label, queue }>
    this.queueEvents = null; // Shared QueueEvents instance (for Phase 1.7)
    this.sloMonitor = new SLOMonitor();
    this.initialized = false;
  }

  /**
   * Register a queue instance
   * @param {string} name - Queue name
   * @param {Queue} queue - BullMQ Queue instance
   */
  registerQueue(name, queue) {
    if (this.queues.has(name)) {
      logger.warn(`Queue ${name} already registered, skipping duplicate registration`, {
        type: 'monitoring_registry_duplicate_queue',
        queue: name
      });
      return;
    }
    
    this.queues.set(name, queue);
    logger.debug(`Registered queue: ${name}`, {
      type: 'monitoring_registry_queue_registered',
      queue: name
    });
  }

  /**
   * Register multiple queues at once
   * @param {Array<{name: string, queue: Queue}>} queueDescriptors - Array of queue descriptors
   */
  registerQueues(queueDescriptors) {
    for (const { name, queue } of queueDescriptors) {
      this.registerQueue(name, queue);
    }
  }

  /**
   * Register a worker instance
   * @param {string} name - Worker name/key
   * @param {Worker} worker - BullMQ Worker instance
   * @param {string} label - Human-readable label
   * @param {string} queueName - Associated queue name
   */
  registerWorker(name, worker, label, queueName) {
    if (this.workers.has(name)) {
      logger.warn(`Worker ${name} already registered, skipping duplicate registration`, {
        type: 'monitoring_registry_duplicate_worker',
        worker: name
      });
      return;
    }
    
    this.workers.set(name, {
      worker,
      label: label || name,
      queue: queueName
    });
    
    logger.debug(`Registered worker: ${name}`, {
      type: 'monitoring_registry_worker_registered',
      worker: name,
      label,
      queue: queueName
    });
  }

  /**
   * Register multiple workers at once
   * @param {Array<{key: string, worker: Worker, label: string, queue: string}>} workerDescriptors - Array of worker descriptors
   */
  registerWorkers(workerDescriptors) {
    for (const { key, worker, label, queue } of workerDescriptors) {
      this.registerWorker(key, worker, label, queue);
    }
  }

  /**
   * Set shared QueueEvents instance (for Phase 1.7)
   * @param {QueueEvents} queueEvents - Shared QueueEvents instance
   */
  setQueueEvents(queueEvents) {
    if (this.queueEvents && this.queueEvents !== queueEvents) {
      logger.warn('QueueEvents instance already set, replacing with new instance', {
        type: 'monitoring_registry_queue_events_replaced'
      });
    }
    this.queueEvents = queueEvents;
  }

  /**
   * Get all queue metrics using getJobCounts() (optimized)
   * Phase 5.1: Parallelized queue metric collection for better performance
   * @returns {Promise<Object>} Queue metrics object
   */
  async getAllQueueMetrics() {
    const metrics = {};
    
    // Phase 5.1: Parallelize queue metric collection for better performance
    // Process all queues concurrently instead of sequentially
    const queuePromises = Array.from(this.queues.entries()).map(async ([name, queue]) => {
      try {
        // Phase 5.1: Parallelize individual queue operations
        // Phase 5.2: Use cached repeatable jobs query for better performance
        // getJobCounts(), isPaused(), and getCachedRepeatableJobs() can run concurrently
        const [counts, isPaused, repeatableJobs] = await Promise.all([
          queue.getJobCounts(),
          queue.isPaused(),
          getCachedRepeatableJobs(queue, name)
        ]);
        
        return {
          name,
          metrics: {
            waiting: counts.waiting,
            active: counts.active,
            completed: counts.completed,
            failed: counts.failed,
            delayed: counts.delayed,
            paused: isPaused,
            repeatableJobs: repeatableJobs.length,
            timestamp: new Date().toISOString()
          }
        };
      } catch (error) {
        logger.error(`Failed to get metrics for queue ${name}`, {
          type: 'monitoring_registry_queue_metrics_error',
          queue: name,
          error: error.message
        });
        return {
          name,
          metrics: { error: error.message }
        };
      }
    });
    
    // Wait for all queue metrics to be collected in parallel
    const results = await Promise.all(queuePromises);
    
    // Build metrics object from results
    for (const { name, metrics: queueMetrics } of results) {
      metrics[name] = queueMetrics;
    }
    
    return metrics;
  }

  /**
   * Get queue performance metrics (combines queue metrics with performance monitor data)
   * @returns {Promise<Object>} Queue performance metrics object
   */
  async getQueuePerformanceMetrics() {
    const baseMetrics = await this.getAllQueueMetrics();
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

  /**
   * Get comprehensive performance snapshot
   * @returns {Promise<Object>} Performance snapshot object
   */
  async getPerformanceSnapshot() {
    const [queues, systemSummary, capacity] = await Promise.all([
      this.getQueuePerformanceMetrics(),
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

  /**
   * Collect worker status snapshot
   * @returns {Object} Worker status snapshot
   */
  collectWorkerStatusSnapshot() {
    const snapshot = {};
    
    for (const [key, { worker, label, queue }] of this.workers) {
      try {
        snapshot[key] = {
          label,
          queue,
          running: worker.isRunning()
        };
      } catch (error) {
        snapshot[key] = {
          label,
          queue,
          running: false,
          error: error.message
        };
      }
    }
    
    return snapshot;
  }

  /**
   * Evaluate monitoring summary and generate alerts
   * @param {Object} params - Evaluation parameters
   * @param {Object} params.queueMetrics - Queue metrics from getAllQueueMetrics()
   * @param {Object} params.workerStatus - Worker status from collectWorkerStatusSnapshot()
   * @param {Object} params.capacity - Capacity metrics from getPerformanceSnapshot()
   * @param {Array} params.sloAlerts - SLO alerts from sloMonitor.checkSLOs()
   * @returns {Object} Evaluation result with overallStatus and summaryAlerts
   */
  evaluateMonitoringSummary({ queueMetrics, workerStatus, capacity, sloAlerts }) {
    const summaryAlerts = [];
    let overall = 'healthy';

    // Check queue depths
    for (const [queueName, metrics] of Object.entries(queueMetrics)) {
      const waiting = Number(metrics.waiting ?? -1);
      if (Number.isFinite(waiting) && waiting >= 0) {
        if (waiting >= PHASE7_THRESHOLDS.queueDepth.critical) {
          overall = promoteSeverity(overall, 'critical');
          summaryAlerts.push({
            type: 'queue_depth',
            queue: queueName,
            level: 'critical',
            value: waiting,
            threshold: PHASE7_THRESHOLDS.queueDepth.critical
          });
        } else if (waiting >= PHASE7_THRESHOLDS.queueDepth.warning) {
          overall = promoteSeverity(overall, 'warning');
          summaryAlerts.push({
            type: 'queue_depth',
            queue: queueName,
            level: 'warning',
            value: waiting,
            threshold: PHASE7_THRESHOLDS.queueDepth.warning
          });
        }
      }
    }

    // Check worker availability
    const workerEntries = Object.values(workerStatus);
    if (workerEntries.some(entry => entry.running === false)) {
      overall = promoteSeverity(overall, 'critical');
      summaryAlerts.push({
        type: 'worker_unavailable',
        level: 'critical',
        workers: workerEntries.filter(entry => entry.running === false).map(entry => entry.label)
      });
    }

    // Check memory usage
    const memoryUsage = Number(capacity?.memory?.percentage);
    if (Number.isFinite(memoryUsage)) {
      if (memoryUsage >= PHASE7_THRESHOLDS.memoryPercentage.critical) {
        overall = promoteSeverity(overall, 'critical');
        summaryAlerts.push({
          type: 'memory_usage',
          level: 'critical',
          value: memoryUsage,
          threshold: PHASE7_THRESHOLDS.memoryPercentage.critical
        });
      } else if (memoryUsage >= PHASE7_THRESHOLDS.memoryPercentage.warning) {
        overall = promoteSeverity(overall, 'warning');
        summaryAlerts.push({
          type: 'memory_usage',
          level: 'warning',
          value: memoryUsage,
          threshold: PHASE7_THRESHOLDS.memoryPercentage.warning
        });
      }
    }

    // Check CPU usage
    const cpuUsage = Number(capacity?.cpu?.usage);
    if (Number.isFinite(cpuUsage)) {
      if (cpuUsage >= PHASE7_THRESHOLDS.cpuPercentage.critical) {
        overall = promoteSeverity(overall, 'critical');
        summaryAlerts.push({
          type: 'cpu_usage',
          level: 'critical',
          value: cpuUsage,
          threshold: PHASE7_THRESHOLDS.cpuPercentage.critical
        });
      } else if (cpuUsage >= PHASE7_THRESHOLDS.cpuPercentage.warning) {
        overall = promoteSeverity(overall, 'warning');
        summaryAlerts.push({
          type: 'cpu_usage',
          level: 'warning',
          value: cpuUsage,
          threshold: PHASE7_THRESHOLDS.cpuPercentage.warning
        });
      }
    }

    // Check SLO alerts
    if (Array.isArray(sloAlerts) && sloAlerts.length > 0) {
      for (const alert of sloAlerts) {
        const severity = alert.severity === 'high' ? 'critical' : 'warning';
        overall = promoteSeverity(overall, severity);
        summaryAlerts.push({
          type: `slo_${alert.type}`,
          level: severity,
          queue: alert.queue,
          value: alert.value,
          threshold: alert.threshold
        });
      }
    }

    return {
      overallStatus: overall,
      summaryAlerts
    };
  }

  /**
   * Get SLO monitor instance
   * @returns {SLOMonitor} SLO monitor instance
   */
  getSLOMonitor() {
    return this.sloMonitor;
  }

  /**
   * Get monitoring thresholds
   * @returns {Object} Monitoring thresholds
   */
  getThresholds() {
    return PHASE7_THRESHOLDS;
  }

  /**
   * Get all registered queues
   * @returns {Map} Map of registered queues
   */
  getQueues() {
    return this.queues;
  }

  /**
   * Get all registered workers
   * @returns {Map} Map of registered workers
   */
  getWorkers() {
    return this.workers;
  }

  /**
   * Get shared QueueEvents instance
   * @returns {QueueEvents|null} Shared QueueEvents instance or null
   */
  getQueueEvents() {
    return this.queueEvents;
  }

  /**
   * Check if registry is initialized
   * @returns {boolean} True if initialized
   */
  isInitialized() {
    return this.initialized;
  }

  /**
   * Mark registry as initialized
   */
  markInitialized() {
    this.initialized = true;
  }

  /**
   * Cleanup and shutdown all registered resources
   * @returns {Promise<Object>} Shutdown results
   */
  async shutdown() {
    const results = {
      queues: { closed: 0, errors: 0 },
      workers: { closed: 0, errors: 0 },
      queueEvents: { closed: false, error: null }
    };

    logger.info('Shutting down monitoring registry...', {
      type: 'monitoring_registry_shutdown_start',
      queueCount: this.queues.size,
      workerCount: this.workers.size
    });

    // Close QueueEvents if set
    if (this.queueEvents) {
      try {
        await this.queueEvents.close();
        results.queueEvents.closed = true;
        logger.info('QueueEvents closed successfully', {
          type: 'monitoring_registry_queue_events_closed'
        });
      } catch (error) {
        results.queueEvents.error = error.message;
        logger.error('Error closing QueueEvents', {
          type: 'monitoring_registry_queue_events_close_error',
          error: error.message
        });
      }
      this.queueEvents = null;
    }

    // Note: We don't close queues or workers here as they may be used elsewhere
    // The registry just tracks them, it doesn't own them
    // Actual cleanup should be handled by the owning process

    this.queues.clear();
    this.workers.clear();
    this.initialized = false;

    logger.info('Monitoring registry shutdown complete', {
      type: 'monitoring_registry_shutdown_complete',
      results
    });

    return results;
  }
}

// Export singleton instance (recommended usage)
let registryInstance = null;

/**
 * Get or create the singleton MonitoringRegistry instance
 * @returns {MonitoringRegistry} Singleton registry instance
 */
function getRegistry() {
  if (!registryInstance) {
    registryInstance = new MonitoringRegistry();
  }
  return registryInstance;
}

/**
 * Reset the singleton instance (useful for testing)
 */
function resetRegistry() {
  if (registryInstance) {
    registryInstance.shutdown().catch(error => {
      logger.error('Error during registry reset', {
        type: 'monitoring_registry_reset_error',
        error: error.message
      });
    });
  }
  registryInstance = null;
}

module.exports = {
  MonitoringRegistry,
  getRegistry,
  resetRegistry,
  SLOMonitor,
  PHASE7_THRESHOLDS,
  promoteSeverity,
  SEVERITY_ORDER
};

