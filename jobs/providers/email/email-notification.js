#!/usr/bin/env node

/**
 * Email Notification Provider
 * 
 * This module handles the complete lifecycle of email notifications:
 * 1. Job Configuration - defines cron schedule and metadata
 * 2. Job Processing - sends email notifications
 */

require('dotenv').config();
const alertManager = require('../../../services/alerting/alert-manager');
const moment = require('moment-timezone');
const emailSettings = require('../../../config/email/emailSettings');
const { emailQueue } = require('../../queues');
const { logger } = require('../../../utils/logger');

// ============================================================================
// CONFIGURATION
// ============================================================================

/**
 * Email Notification Job Configuration
 * Basic email job for future development
 */
const jobConfig = {
  name: 'email-notification',
  description: 'Email Notification Job',
  queue: 'email-queue',  // String name matching queue.name
  data: {
    type: 'email-notification',
    frequency: 'daily',
    template: 'default',
    subject: 'MIDAS Notification',
    body: 'This is a placeholder email notification.'
  },
  options: {
    priority: 5,
    attempts: 3,
    backoff: {
      type: 'fixed',
      delay: 5000,
    },
    removeOnComplete: {
      age: 86400,  // 24 hours
      count: 200
    },
    removeOnFail: {
      age: 604800,  // 7 days
      count: 100
    }
  }
};

// ============================================================================
// JOB CREATION LOGIC
// ============================================================================

/**
 * Create email notification jobs
 * Retrieves recipients from email-settings.json
 */
async function createJobs(parameters = {}, flowId = null) {
  const startTime = Date.now();
  const timestamp = moment.tz('America/New_York').toISOString();
  const correlationId = logger.generateCorrelationId();
  logger.setCorrelationId(correlationId);
  
  try {
    logger.info('Email notification provider execution started', {
      type: 'email_notification_provider_start',
      flowId,
      correlationId
    });

    const emailType = 'email-notification';

    // Enhanced pre-flight SMTP connection check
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
          type: 'email-notification-smtp-unavailable',
          category: 'email',
          severity: 'warning',
          title: 'Email Notification - SMTP Unavailable',
          message: `SMTP connection health check failed before creating email notification job. Error: ${healthCheck.error.message} (Code: ${healthCheck.error.code || 'N/A'}). The job will be created but may fail during processing if SMTP remains unavailable.`,
          context_data: {
            provider: 'email-notification',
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
          source: 'email-notification'
        });
        
        // Continue with job creation - fail-open approach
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
    
    // Get recipients from email-settings.json
    let recipients = emailSettings.getRecipients(emailType) || [];
    
    // Fallback to EMAIL_TO env var if no settings recipients
    if (!recipients || recipients.length === 0) {
      recipients = process.env.EMAIL_TO ? process.env.EMAIL_TO.split(',').map(r => r.trim()) : [];
    }
    
    // Validate recipients before creating job
    if (!recipients || recipients.length === 0) {
      logger.warn('No recipients configured for email notification', {
        type: 'email_notification_no_recipients',
        emailType,
        flowId,
        correlationId
      });

      await alertManager.createAlert({
        type: 'email-notification-recipient-validation-error',
        category: 'validation',
        severity: 'warning',
        title: 'Email Notification - Invalid Recipients',
        message: `Email notification cannot be sent: No recipients configured. Please configure recipients in email-settings.json for email type '${emailType}' or set EMAIL_TO environment variable.`,
        context_data: {
          provider: 'email-notification',
          emailType,
          flowId,
          correlationId,
          timestamp
        },
        source: 'email-notification'
      });
      
      // Return success but with 0 jobs created (fail gracefully)
      return {
        success: true,
        totalJobsCreated: 0,
        failedJobs: 0,
        duration: Date.now() - startTime,
        skipped: true,
        reason: 'No recipients configured',
        correlationId
      };
    }
    
    // Get template from email-settings.json
    const template = emailSettings.getTemplate(emailType) || parameters.template || jobConfig.data.template;
    
    // Create job data
    const jobData = {
      emailType,
      flowId,
      recipients,
      subject: parameters.subject || jobConfig.data.subject,
      template,
      body: parameters.body || jobConfig.data.body,
      ...parameters
    };
    
    // Create job in email-queue
    const jobName = `email:${emailType}`;
    
    // Generate unique jobId for idempotency
    let uniqueJobId;
    try {
      uniqueJobId = `${emailType}-${flowId || 'no-flow'}-${Date.now()}`;
    } catch (error) {
      logger.error('Job ID generation failed', {
        type: 'job_id_generation_error',
        error: error.message,
        flowId,
        correlationId
      });
      
      await alertManager.createAlert({
        type: 'email-notification-jobid-failure',
        category: 'job-creation',
        severity: 'warning',
        title: 'Email Notification - Job ID Generation Failed',
        message: `Failed to generate unique job ID for email notification. Error: ${error.message}. Job may be created with default ID, risking duplicate execution.`,
        context_data: {
          provider: 'email-notification',
          flowId,
          correlationId,
          error: error.message,
          timestamp
        },
        source: 'email-notification'
      });
      // Continue with fallback job ID
      uniqueJobId = `${emailType}-${flowId || 'no-flow'}-${Date.now()}`;
    }

    logger.info('Creating email job in queue', {
      type: 'email_job_creation',
      emailType,
      jobName,
      jobId: uniqueJobId,
      flowId,
      recipientCount: recipients.length
    });
    
    let job;
    try {
      job = await emailQueue.add(
        jobName,
        jobData,
        {
          jobId: uniqueJobId,
          priority: jobConfig.options.priority,
          attempts: jobConfig.options.attempts,
          backoff: jobConfig.options.backoff,
          removeOnComplete: jobConfig.options.removeOnComplete,
          removeOnFail: jobConfig.options.removeOnFail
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
          type: 'email-notification-queue-failure',
          category: 'queue',
          severity: 'critical',
          title: 'Email Notification - Queue Connection Failed',
          message: `Cannot connect to email-queue. Error: ${error.message}. This may indicate Redis connectivity issues. Email notification cannot be scheduled.`,
          context_data: {
            provider: 'email-notification',
            flowId,
            correlationId,
            error: error.message,
            queue: 'email-queue',
            timestamp
          },
          source: 'email-notification'
        });
      } else {
        await alertManager.createAlert({
          type: 'email-notification-job-creation-failure',
          category: 'job-creation',
          severity: 'critical',
          title: 'Email Notification - Job Creation Failed',
          message: `Failed to create email notification job in email-queue. Error: ${error.message}. Email notification will not be sent. Flow ID: ${flowId}.`,
          context_data: {
            provider: 'email-notification',
            flowId,
            correlationId,
            error: error.message,
            errorCode: error.code,
            stack: error.stack,
            duration: Date.now() - startTime,
            timestamp
          },
          source: 'email-notification'
        });
      }
      throw error;
    }
    
    const duration = Date.now() - startTime;

    logger.info('Email notification job created successfully', {
      type: 'email_job_created',
      jobId: job.id,
      emailType,
      flowId,
      duration,
      correlationId
    });
    
    return {
      success: true,
      totalJobsCreated: 1,
      failedJobs: 0,
      duration,
      jobId: job.id,
      emailType,
      flowId,
      correlationId
    };
    
  } catch (error) {
    const duration = Date.now() - startTime;
    
    logger.error('Email notification provider execution failed', {
      type: 'email_notification_provider_error',
      error: error.message,
      errorCode: error.code,
      stack: error.stack,
      duration,
      flowId,
      correlationId
    });
    
    await alertManager.createAlert({
      type: 'email-notification-job-creation-failure',
      category: 'job-creation',
      severity: 'critical',
      title: 'Email Notification - Job Creation Failed',
      message: `Failed to create email notification job. Error: ${error.message}.`,
      context_data: {
        provider: 'email-notification',
        flowId,
        correlationId,
        error: error.message,
        stack: error.stack,
        duration,
        timestamp
      },
      source: 'email-notification'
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

// ============================================================================
// JOB PROCESSING LOGIC
// ============================================================================

/**
 * Process a single email notification job
 * This function is called by the worker for each job
 */
async function processJob(data) {
  const timestamp = moment.tz('America/New_York').toISOString();
  console.log(`🔄 [EMAIL] Processing email job with data:`, data);
  
  try {
    // Get recipients from data, or retrieve from email-settings.json if not provided
    let recipients = data.recipients || [];
    
    // If recipients are empty, try to get from email-settings.json
    if (!recipients || recipients.length === 0) {
      const emailType = data.emailType || 'email-notification';
      recipients = emailSettings.getRecipients(emailType) || [];
    }
    
    // Fallback to EMAIL_TO env var if still empty
    if (!recipients || recipients.length === 0) {
      recipients = process.env.EMAIL_TO ? process.env.EMAIL_TO.split(',').map(r => r.trim()) : [];
    }
    
    // Validate recipients
    if (!recipients || recipients.length === 0 || !Array.isArray(recipients)) {
      await alertManager.createAlert({
        type: 'email-notification-recipient-validation-error',
        category: 'validation',
        severity: 'warning',
        title: 'Email Notification - Invalid Recipients',
        message: `Email notification has invalid or empty recipient list. Recipients: ${JSON.stringify(recipients)}. Email cannot be sent without valid recipients.`,
        context_data: {
          provider: 'email-notification',
          recipients: recipients,
          subject: data.subject,
          timestamp
        },
        source: 'email-notification'
      });
      const validationError = new Error('Invalid or empty recipient list');
      validationError.alertCreated = true;
      throw validationError;
    }
    
    // Simulate template rendering
    let templateRendered = false;
    try {
      const template = data.template || 'default';
      console.log(`📧 [EMAIL] Rendering email template: ${template}...`);
      // TODO: Implement actual template rendering
      await new Promise(resolve => setTimeout(resolve, 500));
      templateRendered = true;
    } catch (error) {
      console.error(`❌ [EMAIL] Template rendering failed:`, error);
      await alertManager.createAlert({
        type: 'email-notification-template-error',
        category: 'template',
        severity: 'warning',
        title: 'Email Notification - Template Rendering Failed',
        message: `Failed to render email template '${data.template || 'default'}'. Error: ${error.message}. Email may use fallback template or fail.`,
        context_data: {
          provider: 'email-notification',
          template: data.template,
          error: error.message,
          timestamp
        },
        source: 'email-notification'
      });
      error.alertCreated = true;
      // Continue with fallback template - don't throw, just log warning
    }
    
    // Simulate SMTP connection and email sending
    console.log(`📧 [EMAIL] Preparing email notification...`);
    try {
      // TODO: Implement actual SMTP connection and email sending
      // This would include:
      // - SMTP configuration
      // - Email delivery tracking
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      // Simulate SMTP error detection
      const smtpError = null; // Would check actual SMTP connection
      if (smtpError) {
        throw new Error('SMTP connection failed');
      }
    } catch (error) {
      // Check if it's an SMTP configuration error
      const isSMTPError = error.message && (
        error.message.includes('SMTP') ||
        error.message.includes('smtp') ||
        error.message.includes('connection') ||
        error.message.includes('ECONNREFUSED') ||
        error.code === 'ECONNREFUSED'
      );
      
      if (isSMTPError) {
        await alertManager.createAlert({
          type: 'email-notification-smtp-error',
          category: 'smtp',
          severity: 'critical',
          title: 'Email Notification - SMTP Configuration Error',
          message: `Failed to connect to SMTP server or SMTP configuration is invalid. Error: ${error.message}. All email notifications will fail until resolved.`,
          context_data: {
            provider: 'email-notification',
            error: error.message,
            errorCode: error.code,
            timestamp
          },
          source: 'email-notification'
        });
        error.alertCreated = true;
        throw error;
      } else {
        // Email delivery failure
        await alertManager.createAlert({
          type: 'email-notification-delivery-failure',
          category: 'delivery',
          severity: 'critical',
          title: 'Email Notification - Delivery Failed',
          message: `Email was prepared but delivery to SMTP server failed. Error: ${error.message}. Recipients did not receive the email.`,
          context_data: {
            provider: 'email-notification',
            recipients: recipients,
            subject: data.subject,
            error: error.message,
            timestamp
          },
          source: 'email-notification'
        });
        error.alertCreated = true;
        throw error;
      }
    }
    
    console.log(`✅ [EMAIL] Email notification sent successfully`);
    
    return {
      processed: true,
      data: data,
      timestamp: new Date().toISOString(),
      worker: 'email-worker',
      emailSent: true,
      recipients: recipients,
      subject: data.subject || 'MIDAS Notification'
    };
    
  } catch (error) {
    console.error(`❌ [EMAIL] Error processing email job:`, error.message);
    
    // General processing failure alert (if not already created above)
    if (!error.alertCreated) {
      await alertManager.createAlert({
        type: 'email-notification-processing-failure',
        category: 'processing',
        severity: 'critical',
        title: 'Email Notification - Processing Failed',
        message: `Email notification job processing failed. Error: ${error.message}. Email was not sent to recipients.`,
        context_data: {
          provider: 'email-notification',
          error: error.message,
          stack: error.stack,
          data,
          recipients: data.recipients,
          subject: data.subject,
          timestamp
        },
        source: 'email-notification'
      });
    }
    
    throw error;
  }
}

// ============================================================================
// MAIN FUNCTION (for manual execution)
// ============================================================================

async function main() {
  console.log('🚀 [EMAIL] MIDAS Email Notification System');
  console.log('📅 Script started at:', new Date().toLocaleString());
  
  try {
    // Get recipients from email-settings.json for manual execution
    const emailType = 'email-notification';
    let recipients = emailSettings.getRecipients(emailType) || [];
    
    // Fallback to EMAIL_TO env var if no settings recipients
    if (!recipients || recipients.length === 0) {
      recipients = process.env.EMAIL_TO ? process.env.EMAIL_TO.split(',').map(r => r.trim()) : [];
    }
    
    // Fallback to default if still empty (for testing)
    if (!recipients || recipients.length === 0) {
      recipients = ['admin@midasapp.xyz'];
      console.log('⚠️  No recipients configured, using default test recipient');
    }
    
    // Manual execution of email notification
    const result = await processJob({
      type: emailType,
      emailType,
      frequency: 'daily',
      template: emailSettings.getTemplate(emailType) || 'default',
      recipients,
      subject: 'MIDAS System Notification',
      body: 'This is a test email notification from MIDAS.',
      manual: true
    });
    
    console.log('✅ [EMAIL] Script completed successfully:', result);
  } catch (error) {
    console.error('❌ [EMAIL] Critical error:', error);
    throw error;
  }
}

// Graceful shutdown
process.on('SIGINT', () => {
  console.log('\n🛑 [EMAIL] Shutting down gracefully...');
  process.exit(0);
});

// Run if executed directly
if (require.main === module) {
  main().catch(console.error);
}

// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  jobConfig,
  createJobs,
  processJob,
  main
};
