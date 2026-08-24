const fs = require('fs');
const path = require('path');
const { basicQueue, dataIngestionQueue, calculationQueue, emailQueue, healthCheckQueue } = require('../jobs/queues');

/**
 * Queue Monitoring and Alerting System for MIDAS
 * Provides comprehensive monitoring, health checks, and alerting
 */

class QueueMonitor {
  constructor() {
    this.metrics = {
      totalJobs: 0,
      completedJobs: 0,
      failedJobs: 0,
      averageProcessingTime: 0,
      queueHealth: {},
      lastUpdated: null
    };
    
    this.alertThresholds = {
      maxFailedJobs: 100,
      maxWaitingJobs: 1000,
      maxProcessingTime: 300000, // 5 minutes
      maxStuckJobs: 10
    };
    
    this.alertHistory = [];
    this.monitoringInterval = null;
    this.isMonitoring = false;
    
    // Ensure logs directory exists
    this.ensureLogsDirectory();
  }

  /**
   * Ensure logs directory exists
   */
  ensureLogsDirectory() {
    const logsDir = path.join(__dirname, '..', 'logs');
    if (!fs.existsSync(logsDir)) {
      fs.mkdirSync(logsDir, { recursive: true });
    }
  }

  /**
   * Start monitoring
   */
  startMonitoring(intervalMs = 60000) { // Default: 1 minute
    if (this.isMonitoring) {
      console.log('⚠️  Queue monitoring is already running');
      return;
    }

    console.log(`🔍 Starting queue monitoring (interval: ${intervalMs}ms)`);
    this.isMonitoring = true;

    this.monitoringInterval = setInterval(async () => {
      try {
        await this.collectMetrics();
        await this.checkForAlerts();
        await this.logMetrics();
      } catch (error) {
        console.error('❌ Queue monitoring error:', error);
        await this.logError('Queue monitoring error', error);
      }
    }, intervalMs);

    // Initial metrics collection
    this.collectMetrics().catch(error => {
      console.error('❌ Initial metrics collection failed:', error);
    });
  }

  /**
   * Stop monitoring
   */
  stopMonitoring() {
    if (this.monitoringInterval) {
      clearInterval(this.monitoringInterval);
      this.monitoringInterval = null;
    }
    this.isMonitoring = false;
    console.log('🛑 Queue monitoring stopped');
  }

  /**
   * Collect metrics from all queues
   */
  async collectMetrics() {
    const queues = [
      { name: 'basic-queue', queue: basicQueue },
      { name: 'data-ingestion-queue', queue: dataIngestionQueue },
      { name: 'calculation-queue', queue: calculationQueue },
      { name: 'email-queue', queue: emailQueue },
      { name: 'health-check-queue', queue: healthCheckQueue }
    ];

    const queueMetrics = {};
    let totalJobs = 0;
    let completedJobs = 0;
    let failedJobs = 0;
    let totalProcessingTime = 0;
    let processingTimeCount = 0;

    for (const { name, queue } of queues) {
      try {
        const counts = await queue.getJobCounts();
        const completed = await queue.getJobs(['completed'], 0, 100);
        const active = await queue.getJobs(['active'], 0, 100);
        const failed = await queue.getJobs(['failed'], 0, 100);

        // Calculate processing times
        const processingTimes = completed.map(job => 
          job.processedOn - job.timestamp
        ).filter(time => time > 0);

        const averageProcessingTime = processingTimes.length > 0 
          ? processingTimes.reduce((a, b) => a + b, 0) / processingTimes.length 
          : 0;

        // Check for stuck jobs (active for more than 5 minutes)
        const now = Date.now();
        const stuckJobs = active.filter(job => 
          now - job.timestamp > this.alertThresholds.maxProcessingTime
        );

        queueMetrics[name] = {
          counts,
          averageProcessingTime,
          stuckJobs: stuckJobs.length,
          health: this.calculateQueueHealth(counts, stuckJobs.length),
          timestamp: new Date().toISOString()
        };

        // Aggregate totals
        totalJobs += counts.waiting + counts.active + counts.completed + counts.failed;
        completedJobs += counts.completed;
        failedJobs += counts.failed;
        totalProcessingTime += averageProcessingTime * processingTimes.length;
        processingTimeCount += processingTimes.length;

      } catch (error) {
        console.error(`❌ Failed to collect metrics for ${name}:`, error);
        queueMetrics[name] = {
          error: error.message,
          health: 'unhealthy',
          timestamp: new Date().toISOString()
        };
      }
    }

    // Update global metrics
    this.metrics = {
      totalJobs,
      completedJobs,
      failedJobs,
      averageProcessingTime: processingTimeCount > 0 ? totalProcessingTime / processingTimeCount : 0,
      queueHealth: queueMetrics,
      lastUpdated: new Date().toISOString()
    };

    return this.metrics;
  }

  /**
   * Calculate queue health status
   */
  calculateQueueHealth(counts, stuckJobs) {
    if (counts.failed > this.alertThresholds.maxFailedJobs) {
      return 'critical';
    }
    if (counts.waiting > this.alertThresholds.maxWaitingJobs) {
      return 'warning';
    }
    if (stuckJobs > this.alertThresholds.maxStuckJobs) {
      return 'warning';
    }
    return 'healthy';
  }

  /**
   * Check for alert conditions
   */
  async checkForAlerts() {
    const alerts = [];

    for (const [queueName, metrics] of Object.entries(this.metrics.queueHealth)) {
      if (metrics.error) {
        alerts.push({
          type: 'error',
          queue: queueName,
          message: `Queue error: ${metrics.error}`,
          severity: 'critical',
          timestamp: new Date().toISOString()
        });
        continue;
      }

      // Check failed jobs threshold
      if (metrics.counts.failed > this.alertThresholds.maxFailedJobs) {
        alerts.push({
          type: 'failed_jobs',
          queue: queueName,
          message: `High number of failed jobs: ${metrics.counts.failed}`,
          severity: 'critical',
          value: metrics.counts.failed,
          threshold: this.alertThresholds.maxFailedJobs,
          timestamp: new Date().toISOString()
        });
      }

      // Check waiting jobs threshold
      if (metrics.counts.waiting > this.alertThresholds.maxWaitingJobs) {
        alerts.push({
          type: 'waiting_jobs',
          queue: queueName,
          message: `High number of waiting jobs: ${metrics.counts.waiting}`,
          severity: 'warning',
          value: metrics.counts.waiting,
          threshold: this.alertThresholds.maxWaitingJobs,
          timestamp: new Date().toISOString()
        });
      }

      // Check stuck jobs
      if (metrics.stuckJobs > this.alertThresholds.maxStuckJobs) {
        alerts.push({
          type: 'stuck_jobs',
          queue: queueName,
          message: `High number of stuck jobs: ${metrics.stuckJobs}`,
          severity: 'warning',
          value: metrics.stuckJobs,
          threshold: this.alertThresholds.maxStuckJobs,
          timestamp: new Date().toISOString()
        });
      }

      // Check processing time
      if (metrics.averageProcessingTime > this.alertThresholds.maxProcessingTime) {
        alerts.push({
          type: 'slow_processing',
          queue: queueName,
          message: `Slow job processing: ${Math.round(metrics.averageProcessingTime)}ms average`,
          severity: 'warning',
          value: metrics.averageProcessingTime,
          threshold: this.alertThresholds.maxProcessingTime,
          timestamp: new Date().toISOString()
        });
      }
    }

    // Process alerts
    for (const alert of alerts) {
      await this.processAlert(alert);
    }

    return alerts;
  }

  /**
   * Process an alert
   */
  async processAlert(alert) {
    // Check if this alert was recently sent (avoid spam)
    const recentAlert = this.alertHistory.find(a => 
      a.type === alert.type && 
      a.queue === alert.queue &&
      Date.now() - new Date(a.timestamp).getTime() < 300000 // 5 minutes
    );

    if (recentAlert) {
      return; // Skip duplicate alert
    }

    // Add to alert history
    this.alertHistory.push(alert);
    
    // Keep only last 100 alerts
    if (this.alertHistory.length > 100) {
      this.alertHistory = this.alertHistory.slice(-100);
    }

    // Log alert
    console.log(`🚨 ALERT [${alert.severity.toUpperCase()}] ${alert.queue}: ${alert.message}`);
    
    // Log to file
    await this.logAlert(alert);
    
    // Send critical alerts immediately
    if (alert.severity === 'critical') {
      await this.sendCriticalAlert(alert);
    }
  }

  /**
   * Log metrics to file
   */
  async logMetrics() {
    const logEntry = {
      timestamp: new Date().toISOString(),
      metrics: this.metrics
    };

    const logFile = path.join(__dirname, '..', 'logs', 'queue-metrics.log');
    fs.appendFileSync(logFile, JSON.stringify(logEntry) + '\n');
  }

  /**
   * Log alert to file
   */
  async logAlert(alert) {
    const logFile = path.join(__dirname, '..', 'logs', 'queue-alerts.log');
    fs.appendFileSync(logFile, JSON.stringify(alert) + '\n');
  }

  /**
   * Log error to file
   */
  async logError(message, error) {
    const logEntry = {
      timestamp: new Date().toISOString(),
      level: 'ERROR',
      message,
      error: error.message,
      stack: error.stack
    };

    const logFile = path.join(__dirname, '..', 'logs', 'queue-errors.log');
    fs.appendFileSync(logFile, JSON.stringify(logEntry) + '\n');
  }

  /**
   * Send critical alert
   */
  async sendCriticalAlert(alert) {
    try {
      // Log to critical alerts file
      const logEntry = {
        timestamp: new Date().toISOString(),
        level: 'CRITICAL',
        alert
      };

      const logFile = path.join(__dirname, '..', 'logs', 'critical-alerts.log');
      fs.appendFileSync(logFile, JSON.stringify(logEntry) + '\n');

      // TODO: Implement actual alerting (email, Slack, etc.)
      console.error(`🚨 CRITICAL ALERT: ${alert.message}`);
      console.error(`📊 Queue: ${alert.queue}, Type: ${alert.type}`);
      
    } catch (error) {
      console.error('❌ Failed to send critical alert:', error);
    }
  }

  /**
   * Get current metrics
   */
  getMetrics() {
    return this.metrics;
  }

  /**
   * Get alert history
   */
  getAlertHistory(limit = 50) {
    return this.alertHistory.slice(-limit);
  }

  /**
   * Update alert thresholds
   */
  updateThresholds(newThresholds) {
    this.alertThresholds = { ...this.alertThresholds, ...newThresholds };
    console.log('📊 Alert thresholds updated:', this.alertThresholds);
  }

  /**
   * Get queue health summary
   */
  getHealthSummary() {
    const queues = Object.keys(this.metrics.queueHealth);
    const healthy = queues.filter(q => this.metrics.queueHealth[q].health === 'healthy').length;
    const warning = queues.filter(q => this.metrics.queueHealth[q].health === 'warning').length;
    const critical = queues.filter(q => this.metrics.queueHealth[q].health === 'critical').length;

    return {
      total: queues.length,
      healthy,
      warning,
      critical,
      overall: critical > 0 ? 'critical' : warning > 0 ? 'warning' : 'healthy',
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Cleanup old jobs from queues
   */
  async cleanupOldJobs() {
    const queues = [
      { name: 'basic-queue', queue: basicQueue },
      { name: 'data-ingestion-queue', queue: dataIngestionQueue },
      { name: 'calculation-queue', queue: calculationQueue },
      { name: 'email-queue', queue: emailQueue },
      { name: 'health-check-queue', queue: healthCheckQueue }
    ];

    const cleanupResults = {};

    for (const { name, queue } of queues) {
      try {
        // Clean up completed jobs older than 7 days
        const completed = await queue.getJobs(['completed'], 0, -1);
        const sevenDaysAgo = Date.now() - (7 * 24 * 60 * 60 * 1000);
        
        const oldJobs = completed.filter(job => job.timestamp < sevenDaysAgo);
        
        for (const job of oldJobs) {
          await job.remove();
        }
        
        cleanupResults[name] = {
          cleaned: oldJobs.length,
          timestamp: new Date().toISOString()
        };
        
        console.log(`🧹 Cleaned up ${oldJobs.length} old completed jobs from ${name}`);
        
      } catch (error) {
        cleanupResults[name] = {
          error: error.message,
          timestamp: new Date().toISOString()
        };
        console.error(`❌ Cleanup failed for ${name}:`, error);
      }
    }

    return cleanupResults;
  }
}

// Export singleton instance
const queueMonitor = new QueueMonitor();

module.exports = {
  QueueMonitor,
  queueMonitor
};
