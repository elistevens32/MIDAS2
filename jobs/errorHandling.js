const fs = require('fs');
const path = require('path');

/**
 * MIDAS Enhanced Error Handling and Monitoring
 * 
 * This module provides comprehensive error handling, monitoring,
 * and alerting capabilities for the MIDAS job system.
 */

class ErrorHandler {
  constructor() {
    this.errorCounts = new Map();
    this.alertThresholds = {
      errorRate: 0.1, // 10% error rate threshold
      consecutiveFailures: 5,
      criticalErrors: 1,
    };
    this.alertCooldown = 300000; // 5 minutes
    this.lastAlerts = new Map();
  }

  /**
   * Handle job failure with enhanced error tracking
   */
  async handleJobFailure(job, error, context = {}) {
    const errorInfo = {
      jobId: job.id,
      jobName: job.name,
      queueName: job.queue.name,
      error: {
        message: error.message,
        stack: error.stack,
        name: error.name,
      },
      attempts: job.attemptsMade,
      maxAttempts: job.opts.attempts,
      timestamp: new Date().toISOString(),
      context,
    };

    // Log error
    await this.logError(errorInfo);

    // Update error counts
    this.updateErrorCounts(job.queue.name, job.name);

    // Check for alerts
    await this.checkForAlerts(job, error, errorInfo);

    // Determine if job should be retried
    const shouldRetry = this.shouldRetryJob(job, error);

    return {
      shouldRetry,
      errorInfo,
      alertSent: await this.checkForAlerts(job, error, errorInfo),
    };
  }

  /**
   * Handle worker error
   */
  async handleWorkerError(worker, error, context = {}) {
    const errorInfo = {
      workerName: worker.name,
      queueName: worker.name,
      error: {
        message: error.message,
        stack: error.stack,
        name: error.name,
      },
      timestamp: new Date().toISOString(),
      context,
    };

    // Log error
    await this.logError(errorInfo);

    // Check for critical alerts
    if (this.isCriticalError(error)) {
      await this.sendCriticalAlert('Worker Error', errorInfo);
    }

    return errorInfo;
  }

  /**
   * Handle queue error
   */
  async handleQueueError(queue, error, context = {}) {
    const errorInfo = {
      queueName: queue.name,
      error: {
        message: error.message,
        stack: error.stack,
        name: error.name,
      },
      timestamp: new Date().toISOString(),
      context,
    };

    // Log error
    await this.logError(errorInfo);

    // Check for critical alerts
    if (this.isCriticalError(error)) {
      await this.sendCriticalAlert('Queue Error', errorInfo);
    }

    return errorInfo;
  }

  /**
   * Log error to file
   */
  async logError(errorInfo) {
    try {
      const logDir = path.join(__dirname, '..', 'logs');
      if (!fs.existsSync(logDir)) {
        fs.mkdirSync(logDir, { recursive: true });
      }

      const logFile = path.join(logDir, 'job-errors.log');
      const logEntry = JSON.stringify(errorInfo) + '\n';
      
      fs.appendFileSync(logFile, logEntry);
      
      console.error(`❌ Job error logged: ${errorInfo.jobName || errorInfo.workerName || errorInfo.queueName}`);
      
    } catch (logError) {
      console.error('Failed to log error:', logError.message);
    }
  }

  /**
   * Update error counts for monitoring
   */
  updateErrorCounts(queueName, jobName) {
    const key = `${queueName}:${jobName}`;
    const current = this.errorCounts.get(key) || { count: 0, lastError: null };
    
    this.errorCounts.set(key, {
      count: current.count + 1,
      lastError: new Date().toISOString(),
    });
  }

  /**
   * Check if job should be retried
   */
  shouldRetryJob(job, error) {
    // Don't retry on certain error types
    if (this.isNonRetryableError(error)) {
      return false;
    }

    // Don't retry if max attempts reached
    if (job.attemptsMade >= job.opts.attempts) {
      return false;
    }

    // Don't retry on validation errors
    if (error.name === 'ValidationError') {
      return false;
    }

    // Don't retry on authentication errors
    if (error.name === 'AuthenticationError') {
      return false;
    }

    return true;
  }

  /**
   * Check if error is non-retryable
   */
  isNonRetryableError(error) {
    const nonRetryableErrors = [
      'ValidationError',
      'AuthenticationError',
      'AuthorizationError',
      'NotFoundError',
      'BadRequestError',
    ];

    return nonRetryableErrors.includes(error.name);
  }

  /**
   * Check if error is critical
   */
  isCriticalError(error) {
    const criticalErrors = [
      'DatabaseConnectionError',
      'RedisConnectionError',
      'OutOfMemoryError',
      'SystemError',
    ];

    return criticalErrors.includes(error.name) || 
           error.message.includes('connection') ||
           error.message.includes('timeout');
  }

  /**
   * Check for alerts and send if necessary
   */
  async checkForAlerts(job, error, errorInfo) {
    const alertKey = `${job.queue.name}:${job.name}`;
    const now = Date.now();
    const lastAlert = this.lastAlerts.get(alertKey) || 0;

    // Check cooldown period
    if (now - lastAlert < this.alertCooldown) {
      return false;
    }

    let shouldAlert = false;
    let alertType = 'warning';

    // Check for consecutive failures
    const errorCount = this.errorCounts.get(alertKey)?.count || 0;
    if (errorCount >= this.alertThresholds.consecutiveFailures) {
      shouldAlert = true;
      alertType = 'error';
    }

    // Check for critical errors
    if (this.isCriticalError(error)) {
      shouldAlert = true;
      alertType = 'critical';
    }

    // Check for high error rate
    const errorRate = this.calculateErrorRate(job.queue.name);
    if (errorRate >= this.alertThresholds.errorRate) {
      shouldAlert = true;
      alertType = 'warning';
    }

    if (shouldAlert) {
      await this.sendAlert(alertType, `Job Failure Alert`, {
        job: errorInfo,
        errorCount,
        errorRate,
        alertType,
      });

      this.lastAlerts.set(alertKey, now);
      return true;
    }

    return false;
  }

  /**
   * Calculate error rate for a queue
   */
  calculateErrorRate(queueName) {
    const queueErrors = Array.from(this.errorCounts.entries())
      .filter(([key]) => key.startsWith(queueName))
      .reduce((sum, [, data]) => sum + data.count, 0);

    // This is a simplified calculation
    // In a real implementation, you'd track total jobs vs failed jobs
    return queueErrors > 0 ? Math.min(queueErrors / 100, 1) : 0;
  }

  /**
   * Send alert
   */
  async sendAlert(type, title, data) {
    try {
      const alert = {
        type,
        title,
        data,
        timestamp: new Date().toISOString(),
        severity: this.getSeverity(type),
      };

      // Log alert
      await this.logAlert(alert);

      // Send to monitoring service (implement based on your needs)
      await this.sendToMonitoringService(alert);

      console.log(`🚨 Alert sent: ${title} (${type})`);

    } catch (error) {
      console.error('Failed to send alert:', error.message);
    }
  }

  /**
   * Send critical alert
   */
  async sendCriticalAlert(title, data) {
    await this.sendAlert('critical', title, data);
  }

  /**
   * Log alert to file
   */
  async logAlert(alert) {
    try {
      const logDir = path.join(__dirname, '..', 'logs');
      if (!fs.existsSync(logDir)) {
        fs.mkdirSync(logDir, { recursive: true });
      }

      const logFile = path.join(logDir, 'alerts.log');
      const logEntry = JSON.stringify(alert) + '\n';
      
      fs.appendFileSync(logFile, logEntry);
      
    } catch (logError) {
      console.error('Failed to log alert:', logError.message);
    }
  }

  /**
   * Send to monitoring service
   */
  async sendToMonitoringService(alert) {
    // Implement based on your monitoring service
    // Examples: Slack, email, PagerDuty, etc.
    console.log('📊 Sending to monitoring service:', alert.title);
  }

  /**
   * Get severity level
   */
  getSeverity(type) {
    const severityMap = {
      'info': 1,
      'warning': 2,
      'error': 3,
      'critical': 4,
    };

    return severityMap[type] || 1;
  }

  /**
   * Get error statistics
   */
  getErrorStatistics() {
    const stats = {
      totalErrors: 0,
      errorsByQueue: {},
      errorsByJob: {},
      recentErrors: [],
    };

    for (const [key, data] of this.errorCounts) {
      const [queueName, jobName] = key.split(':');
      
      stats.totalErrors += data.count;
      
      if (!stats.errorsByQueue[queueName]) {
        stats.errorsByQueue[queueName] = 0;
      }
      stats.errorsByQueue[queueName] += data.count;
      
      if (!stats.errorsByJob[jobName]) {
        stats.errorsByJob[jobName] = 0;
      }
      stats.errorsByJob[jobName] += data.count;
      
      stats.recentErrors.push({
        key,
        count: data.count,
        lastError: data.lastError,
      });
    }

    // Sort recent errors by last error time
    stats.recentErrors.sort((a, b) => 
      new Date(b.lastError) - new Date(a.lastError)
    );

    return stats;
  }

  /**
   * Clear error counts
   */
  clearErrorCounts() {
    this.errorCounts.clear();
    console.log('🧹 Error counts cleared');
  }

  /**
   * Get error handler status
   */
  getStatus() {
    return {
      errorCounts: this.errorCounts.size,
      alertThresholds: this.alertThresholds,
      lastAlerts: this.lastAlerts.size,
      statistics: this.getErrorStatistics(),
    };
  }
}

// Create singleton instance
const errorHandler = new ErrorHandler();

module.exports = {
  ErrorHandler,
  errorHandler,
};
