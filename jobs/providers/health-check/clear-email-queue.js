/**
 * Clear email queue provider
 * Queue: health-check-queue
 * Phase 2.2 - Standardized Provider
 */

const { healthCheckQueue } = require('../../queues');

module.exports = {
  jobConfig: {
    name: 'clear-email-queue',
    description: 'Clear email queue provider',
    queue: 'health-check-queue',
    data: {
      type: 'health-check',
      script: 'clear-email-queue.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'clear-email-queue' executed for Flow ${flowId}`);
      
      // Add placeholder job to health-check-queue
      const job = await healthCheckQueue.add('test-job-clear-email-queue', {
        flowId,
        provider: 'clear-email-queue',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'clear-email-queue' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'clear-email-queue' failed:`, error);
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message
      };
    }
  }
};
