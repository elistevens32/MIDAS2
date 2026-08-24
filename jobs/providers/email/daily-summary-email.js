/**
 * Daily summary email provider
 * Queue: email-queue
 * 
 * Phase 2: Refactored to use standard pattern
 * - Creates job in email-queue
 * - Worker processes job via DailySummaryProcessor
 * - Data retrieval and email sending handled by processor
 */

const { emailQueue } = require('../../queues');
const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');
const moment = require('moment-timezone');

// Phase 2: Priority mapping for email types
const priorityMap = {
  'daily-summary-email': 5, // Low priority (default for summaries)
  'weekly-summary-report': 5, // Low priority
  'current-trade-position-email': 3, // Medium priority
  // Alert emails would be: 1 (high priority)
};

// Phase 2: Get global queue configuration
function getQueueOptions(emailType) {
  // Use priority from priorityMap, default to 3 (medium)
  const priority = priorityMap[emailType] || 3;
  
  // Use global queue defaults from emailQueue configuration
  // These are already set in queues.js, but we can override per-job if needed
  return {
    priority,
    // Other options use queue defaults:
    // - attempts: 3 (from emailQueue.defaultJobOptions)
    // - backoff: { type: 'fixed', delay: 5000 } (from emailQueue.defaultJobOptions)
    // - timeout: 15000 (from emailQueue.defaultJobOptions)
    // - removeOnComplete: 500 (from emailQueue.defaultJobOptions)
    // - removeOnFail: 100 (from emailQueue.defaultJobOptions)
  };
}

module.exports = {
  jobConfig: {
    name: 'daily-summary-email',
    description: 'Daily summary email provider',
    queue: 'email-queue',
    data: {
      type: 'email',
      script: 'daily-summary-email.js'
    },
    options: {
      priority: 5, // Low priority (updated to match priorityMap)
      attempts: 3,
      timeout: 120000  // 120 seconds (2 minutes) - will be handled by worker
    }
  },
  
  /**
   * Phase 2: Simplified createJobs() - only creates job in email-queue
   * All data retrieval, aggregation, and email sending is handled by the worker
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
      logger.info('Daily summary email provider execution started', {
        type: 'daily_summary_email_provider_start',
        flowId,
        correlationId
      });

      // Phase 3.1.3: Enhanced pre-flight SMTP connection check
      try {
        const { checkConnectionHealth, getConnectionPoolState } = require('../../../config/email/emailConfig');
        
        // Enhanced health check with actual connection verification
        const healthCheck = await checkConnectionHealth();
        const poolState = getConnectionPoolState();
        
        if (!healthCheck.healthy) {
          logger.warn('SMTP connection health check failed before job creation', {
            type: 'smtp_preflight_check_failed',
            flowId,
            correlationId,
            error: healthCheck.error.message,
            errorCode: healthCheck.error.code,
            consecutiveFailures: healthCheck.consecutiveFailures,
            poolState
          });
          
          await alertManager.createAlert({
            type: 'daily-summary-email-smtp-unavailable',
            category: 'email',
            severity: 'warning',
            title: 'Daily Summary Email - SMTP Unavailable',
            message: `SMTP connection health check failed before creating daily summary email job. Error: ${healthCheck.error.message} (Code: ${healthCheck.error.code || 'N/A'}). The job will be created but may fail during processing if SMTP remains unavailable.`,
            context_data: {
              provider: 'daily-summary-email',
              flowId,
              correlationId,
              smtpHost: process.env.SMTP_HOST,
              smtpPort: process.env.SMTP_PORT,
              error: healthCheck.error.message,
              errorCode: healthCheck.error.code,
              responseCode: healthCheck.error.responseCode,
              consecutiveFailures: healthCheck.consecutiveFailures,
              poolState,
              timestamp
            },
            source: 'daily-summary-email'
          });
          
          // Continue with job creation - fail-open approach
          // Job will be created but will fail during processing if SMTP is still unavailable
        } else {
          logger.info('SMTP connection health check passed', {
            type: 'smtp_preflight_check_success',
            flowId,
            correlationId,
            duration: healthCheck.duration,
            poolState: healthCheck.poolState
          });
        }
      } catch (smtpCheckError) {
        // If health check fails to load or execute, log but don't block job creation
        logger.warn('SMTP pre-flight check error, continuing with job creation', {
          type: 'smtp_preflight_check_script_error',
          error: smtpCheckError.message,
          flowId,
          correlationId,
          stack: smtpCheckError.stack,
          note: 'Job will be created but SMTP availability is unknown'
        });
        // Continue with job creation - fail-open approach
      }

      // Phase 2: Email type identifier
      const emailType = 'daily-summary-email';
      
      // Phase 2: Get target date (optional, defaults to today in worker)
      const date = parameters.date || null; // null = use today in worker
      
      // Phase 2: Job data structure
      const jobData = {
        emailType,
        flowId,
        date, // Optional - worker will default to today if not provided
        parameters
      };

      // Phase 2: Job naming convention - prefixed with 'email:'
      const jobName = `email:${emailType}`;

      // Phase 2: Generate unique jobId for idempotency
      // Format: emailType-flowId-date (or emailType-flowId if no date)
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
        
        await alertManager.createAlert({
          type: 'daily-summary-email-jobid-failure',
          category: 'job-creation',
          severity: 'warning',
          title: 'Daily Summary Email - Job ID Generation Failed',
          message: `Failed to generate unique job ID for daily summary email. Error: ${error.message}. Job may be created with default ID, risking duplicate execution.`,
          context_data: {
            provider: 'daily-summary-email',
            flowId,
            correlationId,
            error: error.message,
            date: dateStr || date,
            timestamp
          },
          source: 'daily-summary-email'
        });
        // Continue with fallback job ID
        uniqueJobId = `${emailType}-${flowId || 'no-flow'}-${Date.now()}`;
      }

      // Phase 2: Get queue options (priority, etc.)
      const queueOptions = getQueueOptions(emailType);

      logger.info('Creating email job in queue', {
        type: 'email_job_creation',
        emailType,
        jobName,
        jobId: uniqueJobId,
        flowId,
        date: dateStr,
        priority: queueOptions.priority
      });

      // Phase 2: Create job in email-queue
      let job;
      try {
        job = await emailQueue.add(
          jobName,
          jobData,
          {
            jobId: uniqueJobId,
            ...queueOptions,
            // Use global queue defaults for other options
            removeOnComplete: emailQueue.defaultJobOptions.removeOnComplete,
            removeOnFail: emailQueue.defaultJobOptions.removeOnFail,
            attempts: emailQueue.defaultJobOptions.attempts,
            backoff: emailQueue.defaultJobOptions.backoff,
            timeout: emailQueue.defaultJobOptions.timeout
          }
        );
      } catch (error) {
        // Determine if it's a queue connection failure or job creation failure
        const isQueueError = error.message && (
          error.message.includes('ECONNREFUSED') ||
          error.message.includes('Redis') ||
          error.message.includes('queue') ||
          error.message.includes('connection')
        );
        
        if (isQueueError) {
          await alertManager.createAlert({
            type: 'daily-summary-email-queue-failure',
            category: 'queue',
            severity: 'critical',
            title: 'Daily Summary Email - Queue Connection Failed',
            message: `Cannot connect to email-queue. Error: ${error.message}. This may indicate Redis connectivity issues. Daily summary email cannot be scheduled.`,
            context_data: {
              provider: 'daily-summary-email',
              flowId,
              correlationId,
              error: error.message,
              queue: 'email-queue',
              timestamp
            },
            source: 'daily-summary-email'
          });
        } else {
          await alertManager.createAlert({
            type: 'daily-summary-email-job-creation-failure',
            category: 'job-creation',
            severity: 'critical',
            title: 'Daily Summary Email - Job Creation Failed',
            message: `Failed to create daily summary email job in email-queue. Error: ${error.message}. Daily summary email will not be sent. Flow ID: ${flowId}.`,
            context_data: {
              provider: 'daily-summary-email',
              flowId,
              correlationId,
              error: error.message,
              errorCode: error.code,
              stack: error.stack,
              duration: Date.now() - startTime,
              timestamp
            },
            source: 'daily-summary-email'
          });
        }
        throw error;
      }

      const duration = Date.now() - startTime;

      logger.info('Daily summary email job created successfully', {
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
      
      logger.error('Daily summary email provider execution failed', {
        type: 'daily_summary_email_provider_error',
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
      // Clear correlation ID after execution
      logger.setCorrelationId(null);
    }
  }
};

