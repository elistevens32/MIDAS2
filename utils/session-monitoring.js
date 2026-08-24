/**
 * Session Monitoring Utility
 * Phase 5.2: Post-Deployment Monitoring
 * 
 * Monitors 401 response rates and creates alerts when threshold is exceeded
 */

const { sendAlert } = require('./alerting');
const { logger } = require('./logger');

class SessionMonitoring {
  constructor() {
    // Track 401 responses
    this.total401Responses = 0;
    this.totalRequests = 0;
    this.baseline401Rate = 0.05; // 5% baseline (configurable)
    this.lastAlertTime = 0;
    this.alertCooldown = 60 * 60 * 1000; // 1 hour cooldown
    this.requestWindow = 1000; // Track last 1000 requests
    this.recent401s = [];
    this.recentRequests = [];
  }

  /**
   * Track a request and its response status
   * @param {Object} req - Express request object
   * @param {Object} res - Express response object
   */
  trackRequest(req, res) {
    this.totalRequests++;
    const requestTimestamp = Date.now();

    // Track recent requests (sliding window)
    this.recentRequests.push({
      timestamp: requestTimestamp,
      path: req.path,
      method: req.method
    });

    // Keep only last 1000 requests
    if (this.recentRequests.length > 1000) {
      this.recentRequests.shift();
    }

    // Monitor response status
    const originalJson = res.json;
    const self = this;

    res.json = function(data) {
      // Call original json method
      const result = originalJson.call(this, data);

      // Check if response is 401
      if (res.statusCode === 401) {
        self.total401Responses++;
        self.recent401s.push({
          timestamp: requestTimestamp,
          path: req.path,
          method: req.method,
          ip: req.ip
        });

        // Keep only last 100 401s
        if (self.recent401s.length > 100) {
          self.recent401s.shift();
        }

        // Calculate current 401 rate (using recent window)
        const recentWindowStart = requestTimestamp - (60 * 60 * 1000); // Last hour
        const recent401Count = self.recent401s.filter(
          r => r.timestamp >= recentWindowStart
        ).length;
        const recentRequestCount = self.recentRequests.filter(
          r => r.timestamp >= recentWindowStart
        ).length;

        const current401Rate = recentRequestCount > 0 
          ? recent401Count / recentRequestCount 
          : 0;

        // Check if threshold exceeded
        const threshold = self.baseline401Rate * 1.1; // 10% above baseline
        const now = Date.now();

        if (current401Rate > threshold && (now - self.lastAlertTime) > self.alertCooldown) {
          self.trigger401Alert(current401Rate, recent401Count, recentRequestCount);
          self.lastAlertTime = now;
        }
      }

      return result;
    };
  }

  /**
   * Trigger alert for high 401 rate
   * @param {number} currentRate - Current 401 response rate
   * @param {number} recent401Count - Number of 401s in recent window
   * @param {number} recentRequestCount - Number of requests in recent window
   */
  async trigger401Alert(currentRate, recent401Count, recentRequestCount) {
    try {
      // Get top routes generating 401s
      const route401Counts = {};
      const recentWindowStart = Date.now() - (60 * 60 * 1000);
      
      this.recent401s
        .filter(r => r.timestamp >= recentWindowStart)
        .forEach(r => {
          const key = `${r.method} ${r.path}`;
          route401Counts[key] = (route401Counts[key] || 0) + 1;
        });

      const topRoutes = Object.entries(route401Counts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)
        .map(([route, count]) => ({ route, count }));

      await sendAlert({
        type: 'high_401_rate',
        category: 'security',
        severity: 'warning',
        title: 'High 401 Response Rate Detected',
        message: `401 response rate (${(currentRate * 100).toFixed(2)}%) exceeds baseline threshold (${(this.baseline401Rate * 100).toFixed(2)}%)`,
        context_data: {
          currentRate: currentRate,
          baselineRate: this.baseline401Rate,
          threshold: this.baseline401Rate * 1.1,
          recent401Count,
          recentRequestCount,
          total401Responses: this.total401Responses,
          totalRequests: this.totalRequests,
          topRoutes
        },
        source: 'session-monitoring'
      });

      logger.warn('High 401 rate alert triggered', {
        currentRate,
        baselineRate: this.baseline401Rate,
        recent401Count,
        recentRequestCount
      });
    } catch (error) {
      logger.error('Failed to trigger 401 alert', {
        error: error.message,
        currentRate,
        recent401Count,
        recentRequestCount
      });
    }
  }

  /**
   * Get current statistics
   * @returns {Object} Current monitoring statistics
   */
  getStats() {
    const recentWindowStart = Date.now() - (60 * 60 * 1000);
    const recent401Count = this.recent401s.filter(
      r => r.timestamp >= recentWindowStart
    ).length;
    const recentRequestCount = this.recentRequests.filter(
      r => r.timestamp >= recentWindowStart
    ).length;
    const current401Rate = recentRequestCount > 0 
      ? recent401Count / recentRequestCount 
      : 0;

    return {
      total401Responses: this.total401Responses,
      totalRequests: this.totalRequests,
      overall401Rate: this.totalRequests > 0 
        ? this.total401Responses / this.totalRequests 
        : 0,
      recent401Count,
      recentRequestCount,
      current401Rate,
      baselineRate: this.baseline401Rate,
      threshold: this.baseline401Rate * 1.1,
      lastAlertTime: this.lastAlertTime
    };
  }

  /**
   * Reset statistics (for testing or manual reset)
   */
  reset() {
    this.total401Responses = 0;
    this.totalRequests = 0;
    this.recent401s = [];
    this.recentRequests = [];
    this.lastAlertTime = 0;
    logger.info('Session monitoring statistics reset');
  }
}

// Create singleton instance
const sessionMonitoring = new SessionMonitoring();

module.exports = sessionMonitoring;

