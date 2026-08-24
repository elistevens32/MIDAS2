/**
 * Weekly summary report email provider
 * Queue: email-queue
 * Phase 2.4 - Alert Monitoring Implementation
 */

const { emailQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');
const moment = require('moment-timezone');

module.exports = {
  jobConfig: {
    name: 'weekly-summary-report',
    description: 'Weekly summary report email provider',
    queue: 'email-queue',
    data: {
      type: 'email',
      script: 'weekly-summary-report.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    const timestamp = moment.tz('America/New_York').toISOString();
    
    try {
      console.log(`🚀 Provider 'weekly-summary-report' executed for Flow ${flowId}`);
      
      // Add placeholder job to email-queue
      const job = await emailQueue.add('test-job-weekly-summary-report', {
        flowId,
        provider: 'weekly-summary-report',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'weekly-summary-report' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'weekly-summary-report' failed:`, error);
      
      // Determine if it's a queue connection failure or job creation failure
      const isQueueError = error.message && (
        error.message.includes('ECONNREFUSED') ||
        error.message.includes('Redis') ||
        error.message.includes('queue') ||
        error.message.includes('connection')
      );
      
      if (isQueueError) {
        // Queue connection failure
        await alertManager.createAlert({
          type: 'weekly-summary-email-queue-failure',
          category: 'queue',
          severity: 'critical',
          title: 'Weekly Summary Report - Queue Connection Failed',
          message: `Cannot connect to email-queue. Error: ${error.message}. This may indicate Redis connectivity issues.`,
          context_data: {
            provider: 'weekly-summary-report',
            flowId,
            error: error.message,
            queue: 'email-queue',
            timestamp
          },
          source: 'weekly-summary-report'
        });
      } else {
        // Job creation failure
        await alertManager.createAlert({
          type: 'weekly-summary-email-job-creation-failure',
          category: 'job-creation',
          severity: 'critical',
          title: 'Weekly Summary Report - Job Creation Failed',
          message: `Failed to create weekly summary report email job in email-queue. Error: ${error.message}. Weekly summary email will not be sent.`,
          context_data: {
            provider: 'weekly-summary-report',
            flowId,
            error: error.message,
            stack: error.stack,
            parameters,
            timestamp
          },
          source: 'weekly-summary-report'
        });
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
