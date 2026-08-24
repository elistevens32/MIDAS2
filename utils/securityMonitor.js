/**
 * Phase 4: Security Monitoring and Alerting
 * 
 * Monitors security events, tracks suspicious activities,
 * and generates alerts for critical security issues.
 */

const { logger } = require('./logger');
const fs = require('fs').promises;
const path = require('path');

class SecurityMonitor {
  constructor() {
    this.logFile = path.join(__dirname, '../logs/security-alerts.log');
    this.events = [];
    this.alertThresholds = {
      suspiciousRequests: 10, // per minute
      failedAuthentications: 5, // per 5 minutes
      rateLimitHits: 20, // per minute
      inputValidationFailures: 15, // per minute
      suspiciousPatterns: 5 // per minute
    };
    this.counters = new Map();
    this.alertCallbacks = [];
  }

  /**
   * Initialize security monitoring
   */
  async init() {
    try {
      // Ensure log file exists
      await fs.appendFile(this.logFile, '', { flag: 'a' });
      logger.info('Security monitor initialized');
    } catch (error) {
      logger.error('Failed to initialize security monitor', { error: error.message });
    }
  }

  /**
   * Track security event
   */
  async trackEvent(event) {
    const timestamp = new Date().toISOString();
    const logEntry = {
      timestamp,
      ...event
    };

    this.events.push(logEntry);
    this.events = this.events.slice(-1000); // Keep last 1000 events

    // Increment counter
    const counterKey = `${event.type}:${timestamp.substring(0, 16)}`; // Minute-level granularity
    const count = (this.counters.get(counterKey) || 0) + 1;
    this.counters.set(counterKey, count);

    // Log event
    await this.logEvent(logEntry);

    // Check for alerts
    await this.checkAlerts(event.type, count);

    return logEntry;
  }

  /**
   * Log security event to file
   */
  async logEvent(event) {
    try {
      const logEntry = JSON.stringify(event) + '\n';
      await fs.appendFile(this.logFile, logEntry);
    } catch (error) {
      logger.error('Failed to log security event', { error: error.message });
    }
  }

  /**
   * Check if any alerts should be triggered
   */
  async checkAlerts(eventType, count) {
    let threshold;
    
    switch (eventType) {
      case 'suspicious_request':
        threshold = this.alertThresholds.suspiciousRequests;
        break;
      case 'failed_authentication':
        threshold = this.alertThresholds.failedAuthentications;
        break;
      case 'rate_limit_hit':
        threshold = this.alertThresholds.rateLimitHits;
        break;
      case 'input_validation_failure':
        threshold = this.alertThresholds.inputValidationFailures;
        break;
      case 'suspicious_pattern':
        threshold = this.alertThresholds.suspiciousPatterns;
        break;
      default:
        return;
    }

    if (count >= threshold) {
      await this.triggerAlert({
        type: eventType,
        severity: 'high',
        count,
        threshold,
        message: `High frequency of ${eventType} detected: ${count} occurrences`
      });
    }
  }

  /**
   * Trigger security alert
   */
  async triggerAlert(alert) {
    const alertEntry = {
      ...alert,
      timestamp: new Date().toISOString(),
      source: 'security-monitor'
    };

    logger.warn('Security alert triggered', alertEntry);
    await this.logEvent({ type: 'security_alert', ...alertEntry });

    // Call registered alert callbacks
    for (const callback of this.alertCallbacks) {
      try {
        await callback(alertEntry);
      } catch (error) {
        logger.error('Alert callback failed', { error: error.message });
      }
    }
  }

  /**
   * Register alert callback
   */
  registerAlertCallback(callback) {
    this.alertCallbacks.push(callback);
    return this.alertCallbacks.length - 1; // Return callback index
  }

  /**
   * Get recent security events
   */
  getRecentEvents(limit = 50) {
    return this.events.slice(-limit);
  }

  /**
   * Get event statistics
   */
  getStatistics() {
    const stats = {
      totalEvents: this.events.length,
      byType: {},
      bySeverity: {},
      recent: this.events.slice(-100)
    };

    for (const event of this.events) {
      stats.byType[event.type] = (stats.byType[event.type] || 0) + 1;
      if (event.severity) {
        stats.bySeverity[event.severity] = (stats.bySeverity[event.severity] || 0) + 1;
      }
    }

    return stats;
  }

  /**
   * Clean old events and counters
   */
  cleanup() {
    const oneHourAgo = Date.now() - (60 * 60 * 1000);
    
    // Clean old counters
    for (const [key] of this.counters) {
      const timestamp = parseInt(key.split(':')[1]);
      if (timestamp < oneHourAgo) {
        this.counters.delete(key);
      }
    }

    // Keep only last 1000 events
    if (this.events.length > 1000) {
      this.events = this.events.slice(-1000);
    }
  }
}

// Singleton instance
const securityMonitor = new SecurityMonitor();
securityMonitor.init();

module.exports = { SecurityMonitor, securityMonitor };

