/**
 * Clear trade queue provider
 * Queue: health-check-queue
 * Phase 2.2 - Standardized Provider
 */

const { healthCheckQueue } = require('../../queues');

module.exports = {
  jobConfig: {
    name: 'clear-trade-queue',
    description: 'Clear trade queue provider',
    queue: 'health-check-queue',
    data: {
      type: 'health-check',
      script: 'clear-trade-queue.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'clear-trade-queue' executed for Flow ${flowId}`);
      
      // Add placeholder job to health-check-queue
      const job = await healthCheckQueue.add('test-job-clear-trade-queue', {
        flowId,
        provider: 'clear-trade-queue',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'clear-trade-queue' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'clear-trade-queue' failed:`, error);
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message
      };
    }
  }
};
