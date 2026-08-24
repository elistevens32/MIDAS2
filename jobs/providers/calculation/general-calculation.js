/**
 * General calculation provider for various calculations
 * Queue: calculation-queue
 * Phase 2.2 - Standardized Provider
 * Phase 2.5 - Alert Implementation
 */

const { calculationQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');

module.exports = {
  jobConfig: {
    name: 'general-calculation',
    description: 'General calculation provider for various calculations',
    queue: 'calculation-queue',
    data: {
      type: 'calculation',
      script: 'general-calculation.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'general-calculation' executed for Flow ${flowId}`);
      
      // Add placeholder job to calculation-queue
      const job = await calculationQueue.add('test-job-general-calculation', {
        flowId,
        provider: 'general-calculation',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'general-calculation' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'general-calculation' failed:`, error);
      
      // Phase 2.5: Alert for job creation failure or queue connection failure
      const isQueueError = error.message && (
        error.message.includes('queue') || 
        error.message.includes('Redis') || 
        error.message.includes('connection') ||
        error.message.includes('ECONNREFUSED')
      );
      
      try {
        if (isQueueError) {
          await alertManager.createAlert({
            type: 'general-calculation-queue-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'General Calculation - Queue Connection Failed',
            message: `Cannot connect to calculation-queue. Error: ${error.message}. This may indicate Redis connectivity issues.`,
            context_data: {
              provider: 'general-calculation',
              flowId,
              error: error.message,
              queue: 'calculation-queue',
              timestamp: new Date().toISOString()
            },
            source: 'general-calculation'
          });
        } else {
          await alertManager.createAlert({
            type: 'general-calculation-job-creation-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'General Calculation - Job Creation Failed',
            message: `Failed to create general calculation job in calculation-queue. Error: ${error.message}. Calculation jobs will not execute.`,
            context_data: {
              provider: 'general-calculation',
              flowId,
              error: error.message,
              stack: error.stack,
              parameters,
              timestamp: new Date().toISOString()
            },
            source: 'general-calculation'
          });
        }
      } catch (alertError) {
        console.error('❌ [GENERAL CALCULATION PROVIDER] Failed to create alert:', alertError.message);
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
