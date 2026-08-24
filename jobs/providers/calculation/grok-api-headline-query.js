/**
 * Grok API headline query provider
 * Queue: calculation-queue
 * Phase 2.2 - Standardized Provider
 * Phase 2.7 - Alert Implementation
 */

const { calculationQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');

module.exports = {
  jobConfig: {
    name: 'grok-api-headline-query',
    description: 'Grok API headline query provider',
    queue: 'calculation-queue',
    data: {
      type: 'calculation',
      script: 'grok-api-headline-query.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'grok-api-headline-query' executed for Flow ${flowId}`);
      
      // Add placeholder job to calculation-queue
      const job = await calculationQueue.add('test-job-grok-api-headline-query', {
        flowId,
        provider: 'grok-api-headline-query',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'grok-api-headline-query' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'grok-api-headline-query' failed:`, error);
      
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
            type: 'grok-api-headline-queue-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'Grok API Headline Query - Queue Connection Failed',
            message: `Cannot connect to calculation-queue. Error: ${error.message}. This may indicate Redis connectivity issues.`,
            context_data: {
              provider: 'grok-api-headline-query',
              flowId,
              error: error.message,
              queue: 'calculation-queue',
              timestamp: new Date().toISOString()
            },
            source: 'grok-api-headline-query'
          });
        } else {
          await alertManager.createAlert({
            type: 'grok-api-headline-job-creation-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'Grok API Headline Query - Job Creation Failed',
            message: `Failed to create Grok API headline query job in calculation-queue. Error: ${error.message}. Market headline queries will not execute.`,
            context_data: {
              provider: 'grok-api-headline-query',
              flowId,
              error: error.message,
              stack: error.stack,
              parameters,
              timestamp: new Date().toISOString()
            },
            source: 'grok-api-headline-query'
          });
        }
      } catch (alertError) {
        console.error('❌ [GROK API HEADLINE QUERY PROVIDER] Failed to create alert:', alertError.message);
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
