/**
 * Daily Regime Summary Email Provider
 * Phase 4.3: Daily Regime Summary
 * 
 * Queue: email-queue
 * 
 * Creates a job that generates and sends a daily summary of regime detection
 * across all symbols and timeframes, showing regime distribution and changes.
 */

const { emailQueue } = require('../../queues');
const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');
const moment = require('moment-timezone');

// Priority mapping
const priorityMap = {
  'daily-regime-summary': 5, // Low priority (summary email)
};

// Get queue options
function getQueueOptions(emailType) {
  const priority = priorityMap[emailType] || 3;
  
  return {
    priority,
  };
}

module.exports = {
  jobConfig: {
    name: 'daily-regime-summary',
    description: 'Daily regime summary email provider',
    queue: 'email-queue',
    data: {
      type: 'email',
      script: 'daily-regime-summary.js'
    },
    options: {
      priority: 5,
      attempts: 3,
      timeout: 120000  // 120 seconds (2 minutes)
    }
  },
  
  /**
   * Create job for daily regime summary email
   * 
   * @param {Object} parameters - Optional parameters (e.g., { date: '2025-11-06' })
   * @param {string} flowId - Flow ID that triggered this provider
   * @returns {Promise<Object>} Result with success, totalJobsCreated, jobId
   */
  createJobs: async function(parameters = {}, flowId = null) {
    const startTime = Date.now();
    const timestamp = moment.tz('America/New_York').toISOString();
    const correlationId = logger.generateCorrelationId();
    logger.setCorrelationId(correlationId);
    
    try {
      logger.info('Daily regime summary email provider execution started', {
        type: 'daily_regime_summary_provider_start',
        flowId,
        correlationId
      });

      const emailType = 'daily-regime-summary';
      
      // Get target date (optional, defaults to today in worker)
      const date = parameters.date || null;
      
      // Job data structure
      const jobData = {
        emailType,
        flowId,
        date,
        parameters
      };

      // Job naming convention
      const jobName = `email:${emailType}`;

      // Generate unique jobId for idempotency
      let uniqueJobId;
      let dateStr;
      try {
        dateStr = date || new Date().toISOString().split('T')[0];
        uniqueJobId = `${emailType}-${flowId || 'no-flow'}-${dateStr}`;
      } catch (error) {
        logger.error('Job ID generation failed', {
          type: 'job_id_generation_error',
          error: error.message,
          flowId,
          correlationId
        });
        uniqueJobId = `${emailType}-${flowId || 'no-flow'}-${Date.now()}`;
      }

      // Get queue options
      const queueOptions = getQueueOptions(emailType);

      logger.info('Creating regime summary email job in queue', {
        type: 'email_job_creation',
        emailType,
        jobName,
        jobId: uniqueJobId,
        flowId,
        date: dateStr,
        priority: queueOptions.priority
      });

      // Create job in email-queue
      let job;
      try {
        job = await emailQueue.add(
          jobName,
          jobData,
          {
            jobId: uniqueJobId,
            ...queueOptions,
            removeOnComplete: emailQueue.defaultJobOptions.removeOnComplete,
            removeOnFail: emailQueue.defaultJobOptions.removeOnFail,
            attempts: emailQueue.defaultJobOptions.attempts,
            backoff: emailQueue.defaultJobOptions.backoff,
            timeout: emailQueue.defaultJobOptions.timeout
          }
        );
      } catch (error) {
        const isQueueError = error.message && (
          error.message.includes('ECONNREFUSED') ||
          error.message.includes('Redis') ||
          error.message.includes('queue') ||
          error.message.includes('connection')
        );
        
        if (isQueueError) {
          await alertManager.createAlert({
            type: 'daily-regime-summary-queue-failure',
            category: 'queue',
            severity: 'critical',
            title: 'Daily Regime Summary - Queue Connection Failed',
            message: `Cannot connect to email-queue. Error: ${error.message}. Daily regime summary email cannot be scheduled.`,
            context_data: {
              provider: 'daily-regime-summary',
              flowId,
              correlationId,
              error: error.message,
              queue: 'email-queue',
              timestamp
            },
            source: 'daily-regime-summary'
          });
        } else {
          await alertManager.createAlert({
            type: 'daily-regime-summary-job-creation-failure',
            category: 'job-creation',
            severity: 'critical',
            title: 'Daily Regime Summary - Job Creation Failed',
            message: `Failed to create daily regime summary email job. Error: ${error.message}.`,
            context_data: {
              provider: 'daily-regime-summary',
              flowId,
              correlationId,
              error: error.message,
              timestamp
            },
            source: 'daily-regime-summary'
          });
        }
        throw error;
      }

      const duration = Date.now() - startTime;

      logger.info('Daily regime summary email job created successfully', {
        type: 'email_job_created',
        jobId: job.id,
        emailType,
        flowId,
        duration
      });

      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration,
        jobId: job.id,
        emailType,
        flowId
      };

    } catch (error) {
      const duration = Date.now() - startTime;
      
      logger.error('Daily regime summary email provider execution failed', {
        type: 'daily_regime_summary_provider_error',
        error: error.message,
        errorCode: error.code,
        stack: error.stack,
        duration,
        flowId,
        correlationId
      });
      
      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        duration,
        error: error.message,
        correlationId
      };
    } finally {
      logger.setCorrelationId(null);
    }
  }
};
