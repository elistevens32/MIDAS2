/**
 * Top stock identification provider
 * Queue: trade-queue
 * Phase 2.2 - Standardized Provider
 * Phase 2.7 - Alert Implementation
 */

const { tradeQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');

module.exports = {
  jobConfig: {
    name: 'top-stock-identify',
    description: 'Top stock identification provider',
    queue: 'trade-queue',
    data: {
      type: 'trade',
      script: 'top-stock-identify.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'top-stock-identify' executed for Flow ${flowId}`);
      
      // Add placeholder job to trade-queue
      const job = await tradeQueue.add('test-job-top-stock-identify', {
        flowId,
        provider: 'top-stock-identify',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'top-stock-identify' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'top-stock-identify' failed:`, error);
      
      // Phase 2.7: Alert for job creation failure or queue connection failure
      const isQueueError = error.message && (
        error.message.includes('queue') || 
        error.message.includes('Redis') || 
        error.message.includes('connection') ||
        error.message.includes('ECONNREFUSED')
      );
      
      try {
        if (isQueueError) {
          await alertManager.createAlert({
            type: 'top-stock-identify-queue-failure',
            category: 'trade',
            severity: 'critical',
            title: 'Top Stock Identify - Queue Connection Failed',
            message: `Cannot connect to trade-queue. Error: ${error.message}. This may indicate Redis connectivity issues.`,
            context_data: {
              provider: 'top-stock-identify',
              flowId,
              error: error.message,
              queue: 'trade-queue',
              timestamp: new Date().toISOString()
            },
            source: 'top-stock-identify'
          });
        } else {
          await alertManager.createAlert({
            type: 'top-stock-identify-job-creation-failure',
            category: 'trade',
            severity: 'critical',
            title: 'Top Stock Identify - Job Creation Failed',
            message: `Failed to create top stock identification job in trade-queue. Error: ${error.message}. Top stock identification will not execute.`,
            context_data: {
              provider: 'top-stock-identify',
              flowId,
              error: error.message,
              stack: error.stack,
              parameters,
              timestamp: new Date().toISOString()
            },
            source: 'top-stock-identify'
          });
        }
      } catch (alertError) {
        console.error('❌ [TOP STOCK IDENTIFY PROVIDER] Failed to create alert:', alertError.message);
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
