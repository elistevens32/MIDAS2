/**
 * Phase 5: Performance Monitoring and Optimization
 * 
 * Comprehensive performance monitoring including:
 * - System resource monitoring
 * - Database performance tracking
 * - Memory usage monitoring
 * - Response time tracking
 * - Capacity planning metrics
 */

const os = require('os');
const { logger } = require('./logger');
const fs = require('fs').promises;
const path = require('path');

class PerformanceMonitor {
  constructor() {
    this.metrics = {
      system: {
        cpu: [],
        memory: [],
        loadAverage: [],
        network: []
      },
      database: {
        queries: [],
        responseTimes: [],
        connections: []
      },
      application: {
        responseTimes: [],
        throughput: [],
        errors: []
      },
      queues: {
        // queueName: { total, errors, durations: [], history: [] }
      }
    };
    this.collectionInterval = 60000; // 1 minute
    this.metricsRetention = 100; // Keep last 100 data points
    this.startTime = Date.now();
  }

  /**
   * Collect system metrics
   */
  collectSystemMetrics() {
    try {
      const cpus = os.cpus();
      const totalCpuUsage = cpus.reduce((acc, cpu) => {
        const total = Object.values(cpu.times).reduce((sum, time) => sum + time, 0);
        const idle = cpu.times.idle;
        const usage = 100 - (idle / total) * 100;
        return acc + usage;
      }, 0);
      
      const avgCpuUsage = totalCpuUsage / cpus.length;
      const memInfo = process.memoryUsage();
      const loadAvg = os.loadavg();
      
      const metrics = {
        timestamp: Date.now(),
        cpu: {
          usage: avgCpuUsage.toFixed(2),
          cores: cpus.length,
          speed: cpus[0].speed
        },
        memory: {
          heapUsed: Math.round(memInfo.heapUsed / 1024 / 1024),
          heapTotal: Math.round(memInfo.heapTotal / 1024 / 1024),
          external: Math.round(memInfo.external / 1024 / 1024),
          rss: Math.round(memInfo.rss / 1024 / 1024),
          heapPercentage: Math.round((memInfo.heapUsed / memInfo.heapTotal) * 100)
        },
        loadAverage: {
          '1min': loadAvg[0].toFixed(2),
          '5min': loadAvg[1].toFixed(2),
          '15min': loadAvg[2].toFixed(2)
        },
        uptime: Math.round(process.uptime()),
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version
      };
      
      this.metrics.system.cpu.push(metrics);
      this.metrics.system.memory.push(metrics);
      this.metrics.system.loadAverage.push(metrics);
      
      // Retain only recent metrics
      if (this.metrics.system.cpu.length > this.metricsRetention) {
        this.metrics.system.cpu.shift();
        this.metrics.system.memory.shift();
        this.metrics.system.loadAverage.shift();
      }
      
      return metrics;
    } catch (error) {
      logger.error('Failed to collect system metrics', { error: error.message });
      return null;
    }
  }

  /**
   * Track database query performance
   */
  trackDatabaseQuery(queryName, duration, success) {
    const query = {
      name: queryName,
      duration,
      success,
      timestamp: Date.now()
    };
    
    this.metrics.database.queries.push(query);
    this.metrics.database.responseTimes.push(duration);
    
    // Retain only recent metrics
    if (this.metrics.database.queries.length > this.metricsRetention) {
      this.metrics.database.queries.shift();
    }
    if (this.metrics.database.responseTimes.length > this.metricsRetention) {
      this.metrics.database.responseTimes.shift();
    }
    
    // Log slow queries
    if (duration > 1000) {
      logger.warn('Slow database query detected', {
        query: queryName,
        duration: `${duration}ms`,
        threshold: '1000ms'
      });
    }
  }

  /**
   * Track application response time
   */
  trackResponseTime(endpoint, duration, statusCode) {
    const response = {
      endpoint,
      duration,
      statusCode,
      timestamp: Date.now()
    };
    
    this.metrics.application.responseTimes.push(response);
    
    // Retain only recent metrics
    if (this.metrics.application.responseTimes.length > this.metricsRetention) {
      this.metrics.application.responseTimes.shift();
    }
    
    // Track throughput
    if (!this.metrics.application.throughput.some(t => t.endpoint === endpoint)) {
      this.metrics.application.throughput.push({
        endpoint,
        requests: 1,
        avgDuration: duration
      });
    } else {
      const endpointStats = this.metrics.application.throughput.find(t => t.endpoint === endpoint);
      endpointStats.requests++;
      endpointStats.avgDuration = (endpointStats.avgDuration + duration) / 2;
    }
    
    // Log slow responses
    if (duration > 2000) {
      logger.warn('Slow response detected', {
        endpoint,
        duration: `${duration}ms`,
        threshold: '2000ms'
      });
    }
  }

  recordQueueJob(queueName, duration = 0, success = true) {
    if (!queueName) {
      return;
    }

    if (!this.metrics.queues[queueName]) {
      this.metrics.queues[queueName] = {
        total: 0,
        errors: 0,
        durations: [],
        history: []
      };
    }

    const queueMetrics = this.metrics.queues[queueName];
    queueMetrics.total += 1;
    if (!success) {
      queueMetrics.errors += 1;
    }

    if (typeof duration === 'number' && !Number.isNaN(duration) && duration >= 0) {
      queueMetrics.durations.push(duration);
      if (queueMetrics.durations.length > this.metricsRetention) {
        queueMetrics.durations.shift();
      }
    }

    queueMetrics.history.push({ timestamp: Date.now(), success });
    if (queueMetrics.history.length > this.metricsRetention) {
      queueMetrics.history.shift();
    }
  }

  getQueueMetrics() {
    const snapshot = {};
    const now = Date.now();
    const MIN_SAMPLE_SIZE = 15; // Minimum jobs required for reliable error rate calculation

    for (const [queueName, data] of Object.entries(this.metrics.queues)) {
      const recentHistory = data.history.filter(entry => now - entry.timestamp <= 60_000);
      const jobsPerMinute = recentHistory.length;
      const avgDuration = data.durations.length > 0
        ? data.durations.reduce((sum, value) => sum + value, 0) / data.durations.length
        : 0;

      // Only calculate error rate if we have enough samples to be statistically meaningful
      // This prevents false positives from low-volume queues (e.g., 1 failed out of 1 total = 100%)
      const errorRate = data.total >= MIN_SAMPLE_SIZE
        ? (data.errors / data.total) * 100
        : 0;

      snapshot[queueName] = {
        totalJobs: data.total,
        errors: data.errors,
        errorRate,
        hasMinimumSample: data.total >= MIN_SAMPLE_SIZE,
        avgDuration: Math.round(avgDuration),
        jobsPerMinute,
        lastUpdated: data.history.length > 0 ? data.history[data.history.length - 1].timestamp : null
      };
    }

    return snapshot;
  }

  /**
   * Track errors
   */
  trackError(endpoint, errorType, details = {}) {
    this.metrics.application.errors.push({
      endpoint,
      errorType,
      details,
      timestamp: Date.now()
    });
    
    // Retain only recent errors
    if (this.metrics.application.errors.length > this.metricsRetention) {
      this.metrics.application.errors.shift();
    }
  }

  /**
   * Get current metrics summary
   */
  getSummary() {
    const systemMetrics = this.metrics.system.memory[this.metrics.system.memory.length - 1] || {};
    const dbQueries = this.metrics.database.queries.slice(-50);
    const appResponses = this.metrics.application.responseTimes.slice(-50);
    
    const avgDbResponseTime = this.metrics.database.responseTimes.length > 0
      ? this.metrics.database.responseTimes.reduce((sum, time) => sum + time, 0) / this.metrics.database.responseTimes.length
      : 0;
    
    const avgAppResponseTime = appResponses.length > 0
      ? appResponses.reduce((sum, r) => sum + r.duration, 0) / appResponses.length
      : 0;
    
    const dbSuccessRate = dbQueries.length > 0
      ? (dbQueries.filter(q => q.success).length / dbQueries.length) * 100
      : 100;
    
    const appSuccessRate = appResponses.length > 0
      ? (appResponses.filter(r => r.statusCode < 400).length / appResponses.length) * 100
      : 100;
    
    return {
      timestamp: new Date().toISOString(),
      uptime: Math.round(process.uptime()),
      system: systemMetrics,
      database: {
        queries: dbQueries.length,
        avgResponseTime: Math.round(avgDbResponseTime),
        successRate: Math.round(dbSuccessRate),
        slowQueries: dbQueries.filter(q => q.duration > 1000).length
      },
      application: {
        requests: appResponses.length,
        avgResponseTime: Math.round(avgAppResponseTime),
        successRate: Math.round(appSuccessRate),
        slowResponses: appResponses.filter(r => r.duration > 2000).length,
        errors: this.metrics.application.errors.slice(-10).length
      }
    };
  }

  /**
   * Get capacity metrics
   */
  getCapacityMetrics() {
    const systemMetrics = this.metrics.system.memory[this.metrics.system.memory.length - 1] || {};
    const dbQueries = this.metrics.database.queries.slice(-100);
    const appResponses = this.metrics.application.responseTimes.slice(-100);
    
    return {
      timestamp: new Date().toISOString(),
      memory: {
        used: systemMetrics.memory?.heapUsed || 0,
        total: systemMetrics.memory?.heapTotal || 0,
        percentage: systemMetrics.memory?.heapPercentage || 0,
        threshold: 80 // 80% memory usage threshold
      },
      cpu: {
        usage: systemMetrics.cpu?.usage || 0,
        threshold: 90 // 90% CPU usage threshold
      },
      database: {
        recentQueries: dbQueries.length,
        avgResponseTime: dbQueries.length > 0
          ? dbQueries.reduce((sum, q) => sum + q.duration, 0) / dbQueries.length
          : 0
      },
      application: {
        recentRequests: appResponses.length,
        avgResponseTime: appResponses.length > 0
          ? appResponses.reduce((sum, r) => sum + r.duration, 0) / appResponses.length
          : 0
      }
    };
  }

  /**
   * Start metrics collection
   */
  start() {
    this.collectSystemMetrics(); // Collect immediately
    
    this.intervalId = setInterval(() => {
      this.collectSystemMetrics();
    }, this.collectionInterval);
    
    logger.info('Performance monitor started', {
      interval: `${this.collectionInterval}ms`,
      retention: this.metricsRetention
    });
  }

  /**
   * Stop metrics collection
   */
  stop() {
    if (this.intervalId) {
      clearInterval(this.intervalId);
      logger.info('Performance monitor stopped');
    }
  }

  /**
   * Get historical metrics
   */
  getHistoricalMetrics(hours = 1) {
    const cutoffTime = Date.now() - (hours * 60 * 60 * 1000);
    
    return {
      system: {
        cpu: this.metrics.system.cpu.filter(m => m.timestamp > cutoffTime),
        memory: this.metrics.system.memory.filter(m => m.timestamp > cutoffTime),
        loadAverage: this.metrics.system.loadAverage.filter(m => m.timestamp > cutoffTime)
      },
      database: {
        queries: this.metrics.database.queries.filter(q => q.timestamp > cutoffTime),
        responseTimes: this.metrics.database.responseTimes
      },
      application: {
        responseTimes: this.metrics.application.responseTimes.filter(r => r.timestamp > cutoffTime),
        errors: this.metrics.application.errors.filter(e => e.timestamp > cutoffTime)
      }
    };
  }
}

// Singleton instance
const performanceMonitor = new PerformanceMonitor();
performanceMonitor.start(); // Start automatic collection

module.exports = { PerformanceMonitor, performanceMonitor };

