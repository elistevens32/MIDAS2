/**
 * Stock data cleanup provider
 * Queue: health-check-queue
 * Phase 2.2 - Standardized Provider
 */

const { healthCheckQueue } = require('../../queues');

module.exports = {
  jobConfig: {
    name: 'stock-data-cleanup',
    description: 'Stock data cleanup provider',
    queue: 'health-check-queue',
    data: {
      type: 'health-check',
      script: 'stock-data-cleanup.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'stock-data-cleanup' executed for Flow ${flowId}`);
      
      // Add placeholder job to health-check-queue
      const job = await healthCheckQueue.add('test-job-stock-data-cleanup', {
        flowId,
        provider: 'stock-data-cleanup',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'stock-data-cleanup' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'stock-data-cleanup' failed:`, error);
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message
      };
    }
  }
};
