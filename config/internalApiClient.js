const axios = require('axios');

// Internal API client for making authenticated calls within the application
class InternalApiClient {
  constructor() {
    this.baseURL = process.env.BASE_URL || 'http://localhost:3000';
    this.internalKey = process.env.INTERNAL_API_KEY || require('./authConfig').INTERNAL_API_KEY;
  }

  // Make an authenticated API call
  async makeCall(endpoint, method = 'GET', data = null) {
    try {
      const config = {
        method: method.toLowerCase(),
        url: `${this.baseURL}${endpoint}`,
        headers: {
          'x-internal-key': this.internalKey,
          'Content-Type': 'application/json'
        }
      };

      if (data && method !== 'GET') {
        config.data = data;
      }

      const response = await axios(config);
      return response.data;
    } catch (error) {
      console.error(`❌ Internal API call failed for ${endpoint}:`, error.message);
      throw error;
    }
  }

  // Get processor status
  async getProcessorStatus() {
    return this.makeCall('/api/jobs/processor-status');
  }

  // Phase 2: Get comprehensive health status
  async getComprehensiveHealth() {
    return this.makeCall('/status');
  }

  // Phase 1: Get basic health status (for backward compatibility)
  async getBasicHealth() {
    return this.makeCall('/status?include=live');
  }



  // Attempt recovery
  async attemptRecovery() {
    return this.makeCall('/api/jobs/attempt-recovery', 'POST');
  }

  // Reset recovery attempts
  async resetRecoveryAttempts() {
    return this.makeCall('/api/jobs/reset-recovery-attempts', 'POST');
  }

  // Reset processor
  async resetProcessor() {
    return this.makeCall('/api/jobs/reset-processor', 'POST');
  }

  // Restart job processor (for Heartbeat recovery)
  async restartJobProcessor() {
    return this.makeCall('/api/jobs/processor/restart', 'POST');
  }

  // Recreate category schedules (for Heartbeat recovery)
  async recreateCategorySchedules() {
    return this.makeCall('/api/jobs/processor/recreate-schedules', 'POST');
  }

  // Get queue status for scheduled jobs verification
  async getQueueStatus() {
    return this.makeCall('/api/jobs/queue-statistics');
  }

  // Get comprehensive schedule health status (unified endpoint)
  async getScheduleHealth() {
    return this.makeCall('/api/jobs/schedule-health');
  }
}

module.exports = new InternalApiClient(); 