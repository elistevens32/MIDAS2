/**
 * Weekly portfolio analysis provider
 * Queue: calculation-queue
 * Phase 2.2 - Standardized Provider
 * Phase 2.6 - Alert Implementation
 */

const { calculationQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');

module.exports = {
  jobConfig: {
    name: 'weekly-portfolio-analysis',
    description: 'Weekly portfolio analysis provider',
    queue: 'calculation-queue',
    data: {
      type: 'calculation',
      script: 'weekly-portfolio-analysis.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    try {
      console.log(`🚀 Provider 'weekly-portfolio-analysis' executed for Flow ${flowId}`);
      
      // Add placeholder job to calculation-queue
      const job = await calculationQueue.add('test-job-weekly-portfolio-analysis', {
        flowId,
        provider: 'weekly-portfolio-analysis',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'weekly-portfolio-analysis' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'weekly-portfolio-analysis' failed:`, error);
      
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
            type: 'weekly-portfolio-analysis-queue-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'Weekly Portfolio Analysis - Queue Connection Failed',
            message: `Cannot connect to calculation-queue. Error: ${error.message}. This may indicate Redis connectivity issues.`,
            context_data: {
              provider: 'weekly-portfolio-analysis',
              flowId,
              error: error.message,
              queue: 'calculation-queue',
              timestamp: new Date().toISOString()
            },
            source: 'weekly-portfolio-analysis'
          });
        } else {
          await alertManager.createAlert({
            type: 'weekly-portfolio-analysis-job-creation-failure',
            category: 'calculation',
            severity: 'critical',
            title: 'Weekly Portfolio Analysis - Job Creation Failed',
            message: `Failed to create weekly portfolio analysis job in calculation-queue. Error: ${error.message}. Weekly portfolio analysis will not execute.`,
            context_data: {
              provider: 'weekly-portfolio-analysis',
              flowId,
              error: error.message,
              stack: error.stack,
              parameters,
              timestamp: new Date().toISOString()
            },
            source: 'weekly-portfolio-analysis'
          });
        }
      } catch (alertError) {
        console.error('❌ [WEEKLY PORTFOLIO ANALYSIS PROVIDER] Failed to create alert:', alertError.message);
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
