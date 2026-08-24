/**
 * Performance Logging Utility
 * Phase 3 Area 6: Advanced Monitoring
 * 
 * Enhanced performance logging utilities building on Phase 2 work.
 * Provides:
 * - Granular timing metrics
 * - Database query performance logging
 * - Redis query performance logging
 * - Event loop monitoring
 * - Performance metrics aggregation
 */

const { performance } = require('perf_hooks');
const { logger } = require('./logger');
const os = require('os');

/**
 * Performance timer for tracking operation durations
 */
class PerformanceTimer {
  constructor(operationName, context = {}) {
    this.operationName = operationName;
    this.context = context;
    this.startTime = performance.now();
    this.marks = [];
  }

  /**
   * Mark a checkpoint in the operation
   * @param {string} markName - Name of the checkpoint
   * @param {Object} additionalContext - Additional context data
   */
  mark(markName, additionalContext = {}) {
    const markTime = performance.now();
    const elapsed = markTime - this.startTime;
    const lastMark = this.marks.length > 0 ? this.marks[this.marks.length - 1] : null;
    const sinceLastMark = lastMark ? markTime - (this.startTime + lastMark.elapsed) : elapsed;

    this.marks.push({
      name: markName,
      elapsed,
      sinceLastMark,
      timestamp: markTime,
      ...additionalContext
    });

    return this;
  }

  /**
   * End the timer and log results
   * @param {Object} additionalContext - Additional context data
   * @returns {Object} Performance summary
   */
  end(additionalContext = {}) {
    const endTime = performance.now();
    const totalDuration = endTime - this.startTime;

    const summary = {
      operation: this.operationName,
      duration: totalDuration,
      durationSeconds: (totalDuration / 1000).toFixed(3),
      marks: this.marks,
      context: { ...this.context, ...additionalContext },
      timestamp: new Date().toISOString()
    };

    // Log performance data
    logger.info('Performance timer completed', {
      type: 'performance_timer',
      ...summary
    });

    return summary;
  }
}

/**
 * Database query performance logger
 * Phase 3 Area 6: Enhanced from Phase 2 Step 6
 */
class DatabaseQueryLogger {
  /**
   * Log database query performance
   * @param {string} queryName - Name/identifier of the query
   * @param {number} duration - Query duration in milliseconds
   * @param {boolean} success - Whether query succeeded
   * @param {Object} context - Additional context (rowCount, query, etc.)
   */
  static logQuery(queryName, duration, success = true, context = {}) {
    const queryLog = {
      type: 'database_query_performance',
      operation: queryName,
      duration,
      durationSeconds: (duration / 1000).toFixed(3),
      success,
      optimal: duration < 1000, // < 1 second is optimal
      slow: duration > 5000, // > 5 seconds is slow
      ...context,
      timestamp: new Date().toISOString()
    };

    if (duration > 5000) {
      logger.warn('Slow database query detected', queryLog);
    } else if (duration > 1000) {
      logger.info('Database query performance', queryLog);
    } else {
      logger.debug('Database query executed', queryLog);
    }

    return queryLog;
  }

  /**
   * Wrap a database query with performance logging
   * @param {string} queryName - Name/identifier of the query
   * @param {Function} queryFn - Async function that executes the query
   * @param {Object} context - Additional context
   * @returns {Promise<*>} Query result
   */
  static async withLogging(queryName, queryFn, context = {}) {
    const startTime = performance.now();
    try {
      const result = await queryFn();
      const duration = performance.now() - startTime;
      
      const logContext = {
        ...context,
        rowCount: result?.rowCount || result?.rows?.length || 0
      };
      
      this.logQuery(queryName, duration, true, logContext);
      return result;
    } catch (error) {
      const duration = performance.now() - startTime;
      this.logQuery(queryName, duration, false, { ...context, error: error.message });
      throw error;
    }
  }
}

/**
 * Redis query performance logger
 * Phase 3 Area 6: Enhanced from Phase 2 Step 7
 */
class RedisQueryLogger {
  /**
   * Log Redis query performance
   * @param {string} operation - Redis operation name
   * @param {number} duration - Operation duration in milliseconds
   * @param {boolean} success - Whether operation succeeded
   * @param {Object} context - Additional context
   */
  static logQuery(operation, duration, success = true, context = {}) {
    const queryLog = {
      type: 'redis_query_performance',
      operation,
      duration,
      durationSeconds: (duration / 1000).toFixed(3),
      success,
      optimal: duration < 10, // < 10ms is optimal for Redis
      slow: duration > 100, // > 100ms is slow for Redis
      ...context,
      timestamp: new Date().toISOString()
    };

    if (duration > 100) {
      logger.warn('Slow Redis query detected', queryLog);
    } else if (duration > 10) {
      logger.info('Redis query performance', queryLog);
    } else {
      logger.debug('Redis query executed', queryLog);
    }

    return queryLog;
  }

  /**
   * Wrap a Redis operation with performance logging
   * @param {string} operation - Operation name
   * @param {Function} operationFn - Async function that executes the operation
   * @param {Object} context - Additional context
   * @returns {Promise<*>} Operation result
   */
  static async withLogging(operation, operationFn, context = {}) {
    const startTime = performance.now();
    try {
      const result = await operationFn();
      const duration = performance.now() - startTime;
      this.logQuery(operation, duration, true, context);
      return result;
    } catch (error) {
      const duration = performance.now() - startTime;
      this.logQuery(operation, duration, false, { ...context, error: error.message });
      throw error;
    }
  }
}

/**
 * Event loop monitor
 * Phase 3 Area 6: Event loop latency monitoring
 */
class EventLoopMonitor {
  constructor() {
    this.measurements = [];
    this.maxMeasurements = 100;
    this.isMonitoring = false;
    this.monitorInterval = null;
  }

  /**
   * Start monitoring event loop latency
   * @param {number} intervalMs - Measurement interval in milliseconds (default: 100ms)
   */
  start(intervalMs = 100) {
    if (this.isMonitoring) {
      return;
    }

    this.isMonitoring = true;
    let lastCheck = process.hrtime.bigint();

    this.monitorInterval = setInterval(() => {
      const now = process.hrtime.bigint();
      const delta = Number(now - lastCheck);
      const expected = intervalMs * 1e6; // Convert to nanoseconds
      const delay = Math.max(0, delta - expected);
      const delayMs = delay / 1e6;

      this.measurements.push({
        delay: delayMs,
        timestamp: Date.now()
      });

      // Keep only recent measurements
      if (this.measurements.length > this.maxMeasurements) {
        this.measurements.shift();
      }

      // Log if delay is high
      if (delayMs > 10) {
        logger.warn('High event loop delay detected', {
          type: 'event_loop_delay',
          delayMs: delayMs.toFixed(2),
          delayUs: (delayMs * 1000).toFixed(2),
          threshold: 10
        });
      }

      lastCheck = now;
    }, intervalMs);
  }

  /**
   * Stop monitoring
   */
  stop() {
    if (this.monitorInterval) {
      clearInterval(this.monitorInterval);
      this.monitorInterval = null;
    }
    this.isMonitoring = false;
  }

  /**
   * Get current event loop delay (one-time measurement)
   * @returns {Promise<number>} Delay in milliseconds
   */
  static async measureDelay() {
    const start = process.hrtime.bigint();
    await new Promise(resolve => setImmediate(resolve));
    const end = process.hrtime.bigint();
    return Number(end - start) / 1e6; // Convert to milliseconds
  }

  /**
   * Get statistics from measurements
   * @returns {Object} Statistics object
   */
  getStatistics() {
    if (this.measurements.length === 0) {
      return {
        count: 0,
        average: 0,
        max: 0,
        min: 0,
        p95: 0,
        p99: 0
      };
    }

    const delays = this.measurements.map(m => m.delay).sort((a, b) => a - b);
    const sum = delays.reduce((a, b) => a + b, 0);
    const average = sum / delays.length;
    const max = delays[delays.length - 1];
    const min = delays[0];
    const p95Index = Math.floor(delays.length * 0.95);
    const p99Index = Math.floor(delays.length * 0.99);

    return {
      count: this.measurements.length,
      average: parseFloat(average.toFixed(3)),
      max: parseFloat(max.toFixed(3)),
      min: parseFloat(min.toFixed(3)),
      p95: parseFloat(delays[p95Index].toFixed(3)),
      p99: parseFloat(delays[p99Index || delays.length - 1].toFixed(3))
    };
  }
}

/**
 * Performance metrics aggregator
 * Phase 3 Area 6: Aggregate performance metrics from logs
 */
class PerformanceMetricsAggregator {
  constructor() {
    this.metrics = {
      database: {
        queries: [],
        averageDuration: 0,
        slowQueries: 0,
        totalQueries: 0
      },
      redis: {
        operations: [],
        averageDuration: 0,
        slowOperations: 0,
        totalOperations: 0
      },
      eventLoop: {
        measurements: [],
        averageDelay: 0,
        maxDelay: 0
      }
    };
    this.maxRetention = 1000; // Keep last 1000 entries
  }

  /**
   * Add database query metric
   * @param {Object} queryMetric - Query performance metric
   */
  addDatabaseQuery(queryMetric) {
    this.metrics.database.queries.push(queryMetric);
    if (this.metrics.database.queries.length > this.maxRetention) {
      this.metrics.database.queries.shift();
    }

    // Update aggregates
    this.metrics.database.totalQueries++;
    if (queryMetric.duration > 1000) {
      this.metrics.database.slowQueries++;
    }

    const totalDuration = this.metrics.database.queries.reduce((sum, q) => sum + q.duration, 0);
    this.metrics.database.averageDuration = totalDuration / this.metrics.database.queries.length;
  }

  /**
   * Add Redis operation metric
   * @param {Object} operationMetric - Redis operation performance metric
   */
  addRedisOperation(operationMetric) {
    this.metrics.redis.operations.push(operationMetric);
    if (this.metrics.redis.operations.length > this.maxRetention) {
      this.metrics.redis.operations.shift();
    }

    // Update aggregates
    this.metrics.redis.totalOperations++;
    if (operationMetric.duration > 10) {
      this.metrics.redis.slowOperations++;
    }

    const totalDuration = this.metrics.redis.operations.reduce((sum, op) => sum + op.duration, 0);
    this.metrics.redis.averageDuration = totalDuration / this.metrics.redis.operations.length;
  }

  /**
   * Get aggregated metrics
   * @param {Object} options - Options for aggregation
   * @returns {Object} Aggregated metrics
   */
  getAggregatedMetrics(options = {}) {
    const { timeWindow } = options;
    const now = Date.now();
    const cutoff = timeWindow ? now - timeWindow : 0;

    // Filter by time window if provided
    const recentDbQueries = timeWindow
      ? this.metrics.database.queries.filter(q => new Date(q.timestamp).getTime() > cutoff)
      : this.metrics.database.queries;

    const recentRedisOps = timeWindow
      ? this.metrics.redis.operations.filter(op => new Date(op.timestamp).getTime() > cutoff)
      : this.metrics.redis.operations;

    // Calculate statistics
    const dbStats = this.calculateStats(recentDbQueries);
    const redisStats = this.calculateStats(recentRedisOps);

    return {
      database: {
        ...dbStats,
        slowQueryRate: recentDbQueries.length > 0
          ? (recentDbQueries.filter(q => q.duration > 1000).length / recentDbQueries.length) * 100
          : 0
      },
      redis: {
        ...redisStats,
        slowOperationRate: recentRedisOps.length > 0
          ? (recentRedisOps.filter(op => op.duration > 10).length / recentRedisOps.length) * 100
          : 0
      },
      system: {
        loadAverage: os.loadavg(),
        uptime: process.uptime(),
        memory: process.memoryUsage()
      }
    };
  }

  /**
   * Calculate statistics from metrics array
   * @param {Array} metrics - Array of metric objects with duration property
   * @returns {Object} Statistics object
   */
  calculateStats(metrics) {
    if (metrics.length === 0) {
      return {
        count: 0,
        average: 0,
        min: 0,
        max: 0,
        p50: 0,
        p95: 0,
        p99: 0
      };
    }

    const durations = metrics.map(m => m.duration).sort((a, b) => a - b);
    const sum = durations.reduce((a, b) => a + b, 0);
    const average = sum / durations.length;
    const min = durations[0];
    const max = durations[durations.length - 1];
    const p50Index = Math.floor(durations.length * 0.5);
    const p95Index = Math.floor(durations.length * 0.95);
    const p99Index = Math.floor(durations.length * 0.99);

    return {
      count: metrics.length,
      average: parseFloat(average.toFixed(2)),
      min: parseFloat(min.toFixed(2)),
      max: parseFloat(max.toFixed(2)),
      p50: parseFloat(durations[p50Index].toFixed(2)),
      p95: parseFloat(durations[p95Index].toFixed(2)),
      p99: parseFloat(durations[p99Index || durations.length - 1].toFixed(2))
    };
  }

  /**
   * Clear all metrics
   */
  clear() {
    this.metrics = {
      database: {
        queries: [],
        averageDuration: 0,
        slowQueries: 0,
        totalQueries: 0
      },
      redis: {
        operations: [],
        averageDuration: 0,
        slowOperations: 0,
        totalOperations: 0
      },
      eventLoop: {
        measurements: [],
        averageDelay: 0,
        maxDelay: 0
      }
    };
  }
}

// Create singleton instance
const metricsAggregator = new PerformanceMetricsAggregator();

module.exports = {
  PerformanceTimer,
  DatabaseQueryLogger,
  RedisQueryLogger,
  EventLoopMonitor,
  PerformanceMetricsAggregator,
  metricsAggregator // Singleton instance for easy access
};

