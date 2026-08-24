/**
 * Option OHLC calculation provider
 * Queue: calculation-queue
 * Phase 2.2 - Standardized Provider
 * Phase 2.5 - Alert Implementation
 */

const { calculationQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');

module.exports = {
  jobConfig: {
    name: 'option-ohlc-calculation',
    description: 'Option OHLC calculation provider',
    queue: 'calculation-queue',
    data: {
      type: 'calculation',
      script: 'option-ohlc-calculation.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'option-ohlc-calculation' executed for Flow ${flowId}`);
      
      // Add placeholder job to calculation-queue
      const job = await calculationQueue.add('test-job-option-ohlc-calculation', {
        flowId,
        provider: 'option-ohlc-calculation',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'option-ohlc-calculation' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'option-ohlc-calculation' failed:`, error);
      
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
            type: 'option-ohlc-calculation-queue-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'Option OHLC Calculation - Queue Connection Failed',
            message: `Cannot connect to calculation-queue. Error: ${error.message}. This may indicate Redis connectivity issues.`,
            context_data: {
              provider: 'option-ohlc-calculation',
              flowId,
              error: error.message,
              queue: 'calculation-queue',
              timestamp: new Date().toISOString()
            },
            source: 'option-ohlc-calculation'
          });
        } else {
          await alertManager.createAlert({
            type: 'option-ohlc-calculation-job-creation-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'Option OHLC Calculation - Job Creation Failed',
            message: `Failed to create option OHLC calculation job in calculation-queue. Error: ${error.message}. Option OHLC data will not be calculated.`,
            context_data: {
              provider: 'option-ohlc-calculation',
              flowId,
              error: error.message,
              stack: error.stack,
              parameters,
              timestamp: new Date().toISOString()
            },
            source: 'option-ohlc-calculation'
          });
        }
      } catch (alertError) {
        console.error('❌ [OPTION OHLC CALCULATION PROVIDER] Failed to create alert:', alertError.message);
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
