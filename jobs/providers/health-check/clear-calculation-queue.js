/**
 * Clear calculation queue provider
 * Queue: health-check-queue
 * Phase 2.2 - Standardized Provider
 */

const { healthCheckQueue } = require('../../queues');

module.exports = {
  jobConfig: {
    name: 'clear-calculation-queue',
    description: 'Clear calculation queue provider',
    queue: 'health-check-queue',
    data: {
      type: 'health-check',
      script: 'clear-calculation-queue.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'clear-calculation-queue' executed for Flow ${flowId}`);
      
      // Add placeholder job to health-check-queue
      const job = await healthCheckQueue.add('test-job-clear-calculation-queue', {
        flowId,
        provider: 'clear-calculation-queue',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'clear-calculation-queue' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'clear-calculation-queue' failed:`, error);
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message
      };
    }
  }
};
