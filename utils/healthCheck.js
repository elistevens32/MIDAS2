const redis = require('../config/redisConfig');
const { basicQueue, dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue } = require('../jobs/queues');
const { queueMonitor } = require('./queueMonitor');

/**
 * Comprehensive Health Check System for MIDAS
 * Provides system-wide health monitoring and reporting
 */

class HealthCheck {
  constructor() {
    this.checks = {
      redis: this.checkRedis.bind(this),
      queues: this.checkQueues.bind(this),
      system: this.checkSystem.bind(this),
      workers: this.checkWorkers.bind(this)
    };
    
    this.healthStatus = {
      overall: 'unknown',
      checks: {},
      timestamp: null,
      uptime: process.uptime()
    };
  }

  /**
   * Perform all health checks
   */
  async performHealthChecks() {
    const startTime = Date.now();
    const results = {};

    // Run all checks in parallel
    const checkPromises = Object.entries(this.checks).map(async ([name, checkFn]) => {
      try {
        const result = await checkFn();
        return { name, result, success: true };
      } catch (error) {
        return { 
          name, 
          result: { 
            status: 'unhealthy', 
            error: error.message,
            timestamp: new Date().toISOString()
          }, 
          success: false 
        };
      }
    });

    const checkResults = await Promise.all(checkPromises);

    // Process results
    for (const { name, result, success } of checkResults) {
      results[name] = {
        ...result,
        success,
        duration: Date.now() - startTime,
        timestamp: new Date().toISOString()
      };
    }

    // Determine overall health
    const overallHealth = this.determineOverallHealth(results);

    this.healthStatus = {
      overall: overallHealth,
      checks: results,
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      responseTime: Date.now() - startTime
    };

    return this.healthStatus;
  }

  /**
   * Check Redis connection and health
   */
  async checkRedis() {
    const startTime = Date.now();
    
    try {
      // Test basic connectivity
      const pong = await redis.ping();
      if (pong !== 'PONG') {
        throw new Error('Redis ping failed');
      }

      // Test basic operations
      await redis.set('health:check', 'ok', 'EX', 10);
      const value = await redis.get('health:check');
      if (value !== 'ok') {
        throw new Error('Redis read/write test failed');
      }

      // Get Redis info
      const info = await redis.info('memory');
      const memoryInfo = this.parseRedisInfo(info);

      return {
        status: 'healthy',
        responseTime: Date.now() - startTime,
        memory: memoryInfo,
        timestamp: new Date().toISOString()
      };

    } catch (error) {
      return {
        status: 'unhealthy',
        error: error.message,
        responseTime: Date.now() - startTime,
        timestamp: new Date().toISOString()
      };
    }
  }

  /**
   * Check all job queues
   */
  async checkQueues() {
    const startTime = Date.now();
    const queues = [
      { name: 'basic-queue', queue: basicQueue },
      { name: 'data-ingestion-queue', queue: dataIngestionQueue },
      { name: 'calculation-queue', queue: calculationQueue },
      { name: 'email-queue', queue: emailQueue },
      { name: 'health-check-queue', queue: healthCheckQueue }
    ];

    const queueResults = {};

    for (const { name, queue } of queues) {
      try {
        const counts = await queue.getJobCounts();
        const isHealthy = counts.failed < 100 && counts.waiting < 1000;
        
        queueResults[name] = {
          status: isHealthy ? 'healthy' : 'warning',
          counts,
          timestamp: new Date().toISOString()
        };
      } catch (error) {
        queueResults[name] = {
          status: 'unhealthy',
          error: error.message,
          timestamp: new Date().toISOString()
        };
      }
    }

    // Get overall queue health
    const healthyQueues = Object.values(queueResults).filter(q => q.status === 'healthy').length;
    const totalQueues = Object.keys(queueResults).length;
    const overallStatus = healthyQueues === totalQueues ? 'healthy' : 
                         healthyQueues > totalQueues / 2 ? 'warning' : 'unhealthy';

    return {
      status: overallStatus,
      queues: queueResults,
      summary: {
        total: totalQueues,
        healthy: healthyQueues,
        warning: Object.values(queueResults).filter(q => q.status === 'warning').length,
        unhealthy: Object.values(queueResults).filter(q => q.status === 'unhealthy').length
      },
      responseTime: Date.now() - startTime,
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Check system resources
   */
  async checkSystem() {
    const startTime = Date.now();
    
    try {
      const memUsage = process.memoryUsage();
      const cpuUsage = process.cpuUsage();
      
      // Convert to MB
      const memoryMB = {
        rss: Math.round(memUsage.rss / 1024 / 1024),
        heapTotal: Math.round(memUsage.heapTotal / 1024 / 1024),
        heapUsed: Math.round(memUsage.heapUsed / 1024 / 1024),
        external: Math.round(memUsage.external / 1024 / 1024)
      };

      // Check for memory leaks (heap used > 80% of total)
      const memoryUsagePercent = (memoryMB.heapUsed / memoryMB.heapTotal) * 100;
      const memoryStatus = memoryUsagePercent > 80 ? 'warning' : 'healthy';

      // Check uptime
      const uptime = process.uptime();
      const uptimeStatus = uptime > 3600 ? 'healthy' : 'warning'; // Less than 1 hour is warning

      return {
        status: memoryStatus === 'healthy' && uptimeStatus === 'healthy' ? 'healthy' : 'warning',
        memory: memoryMB,
        memoryUsagePercent: Math.round(memoryUsagePercent),
        uptime: uptime,
        cpu: {
          user: cpuUsage.user,
          system: cpuUsage.system
        },
        responseTime: Date.now() - startTime,
        timestamp: new Date().toISOString()
      };

    } catch (error) {
      return {
        status: 'unhealthy',
        error: error.message,
        responseTime: Date.now() - startTime,
        timestamp: new Date().toISOString()
      };
    }
  }

  /**
   * Check worker processes
   */
  async checkWorkers() {
    const startTime = Date.now();
    
    try {
      // Get queue monitor metrics if available
      const metrics = queueMonitor.getMetrics();
      const healthSummary = queueMonitor.getHealthSummary();
      
      // Check for stuck jobs
      const stuckJobs = Object.values(metrics.queueHealth || {})
        .reduce((total, queue) => total + (queue.stuckJobs || 0), 0);

      const workerStatus = stuckJobs > 10 ? 'warning' : 'healthy';

      return {
        status: workerStatus,
        metrics: {
          totalJobs: metrics.totalJobs || 0,
          completedJobs: metrics.completedJobs || 0,
          failedJobs: metrics.failedJobs || 0,
          stuckJobs: stuckJobs
        },
        healthSummary,
        responseTime: Date.now() - startTime,
        timestamp: new Date().toISOString()
      };

    } catch (error) {
      return {
        status: 'unhealthy',
        error: error.message,
        responseTime: Date.now() - startTime,
        timestamp: new Date().toISOString()
      };
    }
  }

  /**
   * Determine overall health status
   */
  determineOverallHealth(checkResults) {
    const statuses = Object.values(checkResults).map(check => check.status);
    
    if (statuses.includes('unhealthy')) {
      return 'unhealthy';
    }
    
    if (statuses.includes('warning')) {
      return 'warning';
    }
    
    return 'healthy';
  }

  /**
   * Parse Redis info output
   */
  parseRedisInfo(info) {
    const lines = info.split('\r\n');
    const memoryInfo = {};
    
    for (const line of lines) {
      if (line.includes(':')) {
        const [key, value] = line.split(':');
        if (key.startsWith('used_memory')) {
          memoryInfo[key] = value;
        }
      }
    }
    
    return memoryInfo;
  }

  /**
   * Get current health status
   */
  getHealthStatus() {
    return this.healthStatus;
  }

  /**
   * Get health status for specific check
   */
  getCheckStatus(checkName) {
    return this.healthStatus.checks[checkName] || null;
  }

  /**
   * Get health summary for dashboard
   */
  getHealthSummary() {
    const checks = this.healthStatus.checks;
    const summary = {
      overall: this.healthStatus.overall,
      timestamp: this.healthStatus.timestamp,
      uptime: this.healthStatus.uptime,
      checks: {}
    };

    for (const [name, check] of Object.entries(checks)) {
      summary.checks[name] = {
        status: check.status,
        success: check.success,
        duration: check.duration
      };
    }

    return summary;
  }

  /**
   * Start periodic health checks
   */
  startPeriodicChecks(intervalMs = 30000) { // Default: 30 seconds
    console.log(`🏥 Starting periodic health checks (interval: ${intervalMs}ms)`);
    
    setInterval(async () => {
      try {
        await this.performHealthChecks();
      } catch (error) {
        console.error('❌ Periodic health check failed:', error);
      }
    }, intervalMs);

    // Initial health check
    this.performHealthChecks().catch(error => {
      console.error('❌ Initial health check failed:', error);
    });
  }
}

// Export singleton instance
const healthCheck = new HealthCheck();

module.exports = {
  HealthCheck,
  healthCheck
};
