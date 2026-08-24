/**
 * Current trade position email notification provider
 * Queue: email-queue
 * Phase 2.2 - Alert Monitoring Implementation
 */

const { emailQueue } = require('../../queues');
const alertManager = require('../../../services/alerting/alert-manager');
const moment = require('moment-timezone');

module.exports = {
  jobConfig: {
    name: 'current-trade-position-email',
    description: 'Current trade position email notification provider',
    queue: 'email-queue',
    data: {
      type: 'email',
      script: 'current-trade-position-email.js'
    },
    options: {
      priority: 2,
      attempts: 3
    }
  },
  
  createJobs: async function(parameters = {}, flowId = null) {
    const timestamp = moment.tz('America/New_York').toISOString();
    
    try {
      console.log(`🚀 Provider 'current-trade-position-email' executed for Flow ${flowId}`);
      
      // Add placeholder job to email-queue
      const job = await emailQueue.add('test-job-current-trade-position-email', {
        flowId,
        provider: 'current-trade-position-email',
        executedAt: new Date().toISOString(),
        parameters
      });
      
      console.log(`✅ Provider 'current-trade-position-email' created job: ${job.id}`);
      
      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration: 0,
        jobs: [job]
      };
      
    } catch (error) {
      console.error(`❌ Provider 'current-trade-position-email' failed:`, error);
      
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
          type: 'trade-position-email-queue-failure',
          category: 'queue',
          severity: 'critical',
          title: 'Current Trade Position Email - Queue Connection Failed',
          message: `Cannot connect to email-queue. Error: ${error.message}. This may indicate Redis connectivity issues.`,
          context_data: {
            provider: 'current-trade-position-email',
            flowId,
            error: error.message,
            queue: 'email-queue',
            timestamp
          },
          source: 'current-trade-position-email'
        });
      } else {
        // Job creation failure
        await alertManager.createAlert({
          type: 'trade-position-email-job-failure',
          category: 'job-creation',
          severity: 'critical',
          title: 'Current Trade Position Email - Job Creation Failed',
          message: `Failed to create email job for current trade position notification. Error: ${error.message}. Email notification will not be sent.`,
          context_data: {
            provider: 'current-trade-position-email',
            flowId,
            error: error.message,
            stack: error.stack,
            parameters,
            timestamp
          },
          source: 'current-trade-position-email'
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
