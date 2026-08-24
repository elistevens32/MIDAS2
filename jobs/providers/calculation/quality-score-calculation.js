/**
 * Quality score calculation provider
 * Queue: calculation-queue
 * Phase 2.2 - Standardized Provider
 * Phase 1 Step 7 - Worker Availability Verification
 * Phase 2.6 - Alert Implementation
 */

const { calculationQueue } = require('../../queues');
const { addJobWithWorkerVerification } = require('../../../utils/workerVerification');
const alertManager = require('../../../services/alerting/alert-manager');

module.exports = {
  jobConfig: {
    name: 'quality-score-calculation',
    description: 'Quality score calculation provider',
    queue: 'calculation-queue',
    data: {
      type: 'calculation',
      script: 'quality-score-calculation.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'quality-score-calculation' executed for Flow ${flowId}`);
      
      // Phase 1 Step 7: Verify worker availability before adding job
      const job = await addJobWithWorkerVerification('calculation-queue', async () => {
        return await calculationQueue.add('test-job-quality-score-calculation', {
          flowId,
          provider: 'quality-score-calculation',
          executedAt: new Date().toISOString(),
          parameters
        });
      });
      
      console.log(`✅ Provider 'quality-score-calculation' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'quality-score-calculation' failed:`, error);
      
      // Phase 2.6: Alert for job creation failure, worker availability failure, or queue connection failure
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
            type: 'quality-score-calculation-queue-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'Quality Score Calculation - Queue Connection Failed',
            message: `Cannot connect to calculation-queue. Error: ${errorMessage}. This may indicate Redis connectivity issues.`,
            context_data: {
              provider: 'quality-score-calculation',
              flowId,
              error: errorMessage,
              queue: 'calculation-queue',
              timestamp: new Date().toISOString()
            },
            source: 'quality-score-calculation'
          });
        } else if (isWorkerError) {
          await alertManager.createAlert({
            type: 'quality-score-calculation-worker-unavailable',
            category: 'calculation',
            severity: 'critical',
            title: 'Quality Score Calculation - Worker Unavailable',
            message: `Calculation worker is not available to process quality score jobs. Error: ${errorMessage}. Quality score calculations cannot start without an active worker.`,
            context_data: {
              provider: 'quality-score-calculation',
              flowId,
              error: errorMessage,
              queue: 'calculation-queue',
              timestamp: new Date().toISOString()
            },
            source: 'quality-score-calculation'
          });
        } else {
          await alertManager.createAlert({
            type: 'quality-score-calculation-job-creation-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'Quality Score Calculation - Job Creation Failed',
            message: `Failed to create quality score calculation job in calculation-queue. Error: ${errorMessage}. Quality score calculations will not execute.`,
            context_data: {
              provider: 'quality-score-calculation',
              flowId,
              error: errorMessage,
              stack: error.stack,
              parameters,
              timestamp: new Date().toISOString()
            },
            source: 'quality-score-calculation'
          });
        }
      } catch (alertError) {
        console.error('❌ [QUALITY SCORE CALCULATION PROVIDER] Failed to create alert:', alertError.message);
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
