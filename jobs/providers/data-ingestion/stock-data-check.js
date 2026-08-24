/**
 * Stock data validation and check provider
 * Queue: data-ingestion-queue
 * Phase 2.2 - Standardized Provider
 * Phase 1 Step 7 - Worker Availability Verification
 * Phase 2.3 - Alert Implementation
 */

const { dataIngestionQueue } = require('../../queues');
const { addJobWithWorkerVerification } = require('../../../utils/workerVerification');
const alertManager = require('../../../services/alerting/alert-manager');

module.exports = {
  jobConfig: {
    name: 'stock-data-check',
    description: 'Stock data validation and check provider',
    queue: 'data-ingestion-queue',
    data: {
      type: 'data-ingestion',
      script: 'stock-data-check.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'stock-data-check' executed for Flow ${flowId}`);
      
      // Phase 1 Step 7: Verify worker availability before adding job
      const job = await addJobWithWorkerVerification('data-ingestion-queue', async () => {
        return await dataIngestionQueue.add('test-job-stock-data-check', {
          flowId,
          provider: 'stock-data-check',
          executedAt: new Date().toISOString(),
          parameters
        });
      });
      
      console.log(`✅ Provider 'stock-data-check' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'stock-data-check' failed:`, error);
      
      // Phase 2.3: Alert for job creation failure, worker availability failure, or queue connection failure
      const errorMessage = error.message || String(error);
      const isQueueError = errorMessage && (
        errorMessage.includes('queue') || 
        errorMessage.includes('Redis') || 
        errorMessage.includes('connection') ||
        errorMessage.includes('ECONNREFUSED')
      );
      const isWorkerError = errorMessage && (
        errorMessage.includes('worker') ||
        errorMessage.includes('unavailable') ||
        errorMessage.includes('not available') ||
        errorMessage.includes('no active worker')
      );
      
      try {
        if (isQueueError) {
          await alertManager.createAlert({
            type: 'stock-data-check-queue-failure',
            category: 'data-ingestion',
            severity: 'critical',
            title: 'Stock Data Check - Queue Connection Failed',
            message: `Cannot connect to data-ingestion-queue. Error: ${errorMessage}. This may indicate Redis connectivity issues.`,
            context_data: {
              provider: 'stock-data-check',
              flowId,
              error: errorMessage,
              queue: 'data-ingestion-queue',
              timestamp: new Date().toISOString()
            },
            source: 'stock-data-check'
          });
        } else if (isWorkerError) {
          await alertManager.createAlert({
            type: 'stock-data-check-worker-unavailable',
            category: 'data-ingestion',
            severity: 'critical',
            title: 'Stock Data Check - Worker Unavailable',
            message: `Data ingestion worker is not available to process stock data check jobs. Error: ${errorMessage}. Stock data check cannot start without an active worker.`,
            context_data: {
              provider: 'stock-data-check',
              flowId,
              error: errorMessage,
              queue: 'data-ingestion-queue',
              timestamp: new Date().toISOString()
            },
            source: 'stock-data-check'
          });
        } else {
          await alertManager.createAlert({
            type: 'stock-data-check-job-creation-failure',
            category: 'data-ingestion',
            severity: 'critical',
            title: 'Stock Data Check - Job Creation Failed',
            message: `Failed to create stock data validation job in data-ingestion-queue. Error: ${errorMessage}. Stock data health check will not execute.`,
            context_data: {
              provider: 'stock-data-check',
              flowId,
              error: errorMessage,
              stack: error.stack,
              parameters,
              timestamp: new Date().toISOString()
            },
            source: 'stock-data-check'
          });
        }
      } catch (alertError) {
        console.error('❌ [STOCK DATA CHECK PROVIDER] Failed to create alert:', alertError.message);
      }
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: errorMessage
      };
    }
  }
};
