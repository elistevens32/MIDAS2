/**
 * Price level scores calculation provider
 * Queue: calculation-queue
 * Phase 2.2 - Standardized Provider
 * Phase 2.6 - Alert Implementation
 */

const { calculationQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');

module.exports = {
  jobConfig: {
    name: 'price-level-scores-calculation',
    description: 'Price level scores calculation provider',
    queue: 'calculation-queue',
    data: {
      type: 'calculation',
      script: 'price-level-scores-calculation.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'price-level-scores-calculation' executed for Flow ${flowId}`);
      
      // Add placeholder job to calculation-queue
      const job = await calculationQueue.add('test-job-price-level-scores-calculation', {
        flowId,
        provider: 'price-level-scores-calculation',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'price-level-scores-calculation' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'price-level-scores-calculation' failed:`, error);
      
      // Phase 2.6: Alert for job creation failure or queue connection failure
      const isQueueError = error.message && (
        error.message.includes('queue') || 
        error.message.includes('Redis') || 
        error.message.includes('connection') ||
        error.message.includes('ECONNREFUSED')
      );
      
      try {
        if (isQueueError) {
          await alertManager.createAlert({
            type: 'price-level-scores-calculation-queue-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'Price Level Scores Calculation - Queue Connection Failed',
            message: `Cannot connect to calculation-queue. Error: ${error.message}. This may indicate Redis connectivity issues.`,
            context_data: {
              provider: 'price-level-scores-calculation',
              flowId,
              error: error.message,
              queue: 'calculation-queue',
              timestamp: new Date().toISOString()
            },
            source: 'price-level-scores-calculation'
          });
        } else {
          await alertManager.createAlert({
            type: 'price-level-scores-calculation-job-creation-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'Price Level Scores Calculation - Job Creation Failed',
            message: `Failed to create price level scores calculation job in calculation-queue. Error: ${error.message}. Price level scores will not be calculated.`,
            context_data: {
              provider: 'price-level-scores-calculation',
              flowId,
              error: error.message,
              stack: error.stack,
              parameters,
              timestamp: new Date().toISOString()
            },
            source: 'price-level-scores-calculation'
          });
        }
      } catch (alertError) {
        console.error('❌ [PRICE LEVEL SCORES CALCULATION PROVIDER] Failed to create alert:', alertError.message);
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
