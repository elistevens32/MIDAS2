/**
 * Massive 20-minute historical data fetch provider
 * Queue: data-ingestion-queue
 * Phase 2.2 - Standardized Provider
 * Phase 2.3 - Alert Implementation
 */

const { dataIngestionQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');

module.exports = {
  jobConfig: {
    name: 'massive-fetch-20-min-historical-data',
    description: 'Massive 20-minute historical data fetch provider',
    queue: 'data-ingestion-queue',
    data: {
      type: 'data-ingestion',
      script: 'massive-fetch-20-min-historical-data.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'massive-fetch-20-min-historical-data' executed for Flow ${flowId}`);
      
      // Add placeholder job to data-ingestion-queue
      const job = await dataIngestionQueue.add('test-job-massive-fetch-20-min-historical-data', {
        flowId,
        provider: 'massive-fetch-20-min-historical-data',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'massive-fetch-20-min-historical-data' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'massive-fetch-20-min-historical-data' failed:`, error);
      
      // Phase 2.3: Alert for job creation failure or queue connection failure
      const isQueueError = error.message && (
        error.message.includes('queue') || 
        error.message.includes('Redis') || 
        error.message.includes('connection') ||
        error.message.includes('ECONNREFUSED')
      );
      
      try {
        if (isQueueError) {
          await alertManager.createAlert({
            type: 'massive-20min-fetch-queue-failure',
            category: 'data-ingestion',
            severity: 'critical',
            title: 'Massive 20-Min Fetch - Queue Connection Failed',
            message: `Cannot connect to data-ingestion-queue. Error: ${error.message}. This may indicate Redis connectivity issues.`,
            context_data: {
              provider: 'massive-fetch-20-min-historical-data',
              flowId,
              error: error.message,
              queue: 'data-ingestion-queue',
              timestamp: new Date().toISOString()
            },
            source: 'massive-fetch-20-min-historical-data'
          });
        } else {
          await alertManager.createAlert({
            type: 'massive-20min-fetch-job-creation-failure',
            category: 'data-ingestion',
            severity: 'critical',
            title: 'Massive 20-Min Fetch - Job Creation Failed',
            message: `Failed to create 20-minute historical data fetch job in data-ingestion-queue. Error: ${error.message}. 20-minute historical data fetch will not execute.`,
            context_data: {
              provider: 'massive-fetch-20-min-historical-data',
              flowId,
              error: error.message,
              stack: error.stack,
              parameters,
              timestamp: new Date().toISOString()
            },
            source: 'massive-fetch-20-min-historical-data'
          });
        }
      } catch (alertError) {
        console.error('❌ [MASSIVE 20MIN PROVIDER] Failed to create alert:', alertError.message);
      }
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message
      };
    }
  }
};
