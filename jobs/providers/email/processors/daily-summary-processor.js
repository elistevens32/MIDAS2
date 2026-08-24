/**
 * Daily Summary Email Processor
 * 
 * Processes daily summary email jobs. Extends EmailProcessorBase and implements
 * the process() method to handle daily summary email generation and sending.
 */

const EmailProcessorBase = require('./EmailProcessorBase');
const { logger } = require('../../../../utils/logger');
const {
  getDailyFlowExecutions,
  getDailyFailedJobs,
  aggregateSummaryData,
  attachSupplementalMetrics
} = require('../dailySummaryData');

class DailySummaryProcessor extends EmailProcessorBase {
  constructor() {
    super();
    this.emailType = 'daily-summary-email';
  }

  /**
   * Process daily summary email job
   * 
   * @param {Object} jobData - Job data containing:
   *   - {string} emailType - Email type identifier
   *   - {string} flowId - Flow ID that triggered this job
   *   - {string} date - Optional date (defaults to today)
   *   - {Object} parameters - Optional parameters
   * @returns {Promise<Object>} Processing result
   */
  async process(jobData) {
    const startTime = Date.now();
    const correlationId = logger.generateCorrelationId();
    logger.setCorrelationId(correlationId);

    try {
      logger.info('Processing daily summary email job', {
        type: 'daily_summary_processor_start',
        emailType: this.emailType,
        flowId: jobData.flowId,
        date: jobData.date,
        correlationId
      });

      // 1. Get target date (default to today if not provided)
      const targetDate = jobData.date ? new Date(jobData.date) : new Date();

      // 2. Get daily flow executions
      logger.info('Retrieving daily flow executions', {
        type: 'data_retrieval',
        step: 'flow_executions',
        flowId: jobData.flowId
      });

      let flowExecutions = [];
      try {
        flowExecutions = await getDailyFlowExecutions(targetDate);
        logger.info('Daily flow executions retrieved', {
          type: 'data_retrieval_success',
          step: 'flow_executions',
          count: flowExecutions.length,
          flowId: jobData.flowId
        });
      } catch (error) {
        logger.error('Failed to retrieve daily flow executions', {
          type: 'data_retrieval_error',
          step: 'flow_executions',
          error: error.message,
          flowId: jobData.flowId,
          correlationId
        });
        // Continue with empty array - graceful degradation
        flowExecutions = [];
      }

      // 3. Get failed jobs
      logger.info('Retrieving daily failed jobs', {
        type: 'data_retrieval',
        step: 'failed_jobs',
        flowId: jobData.flowId
      });

      let failedJobs = [];
      try {
        failedJobs = await getDailyFailedJobs(targetDate);
        logger.info('Daily failed jobs retrieved', {
          type: 'data_retrieval_success',
          step: 'failed_jobs',
          count: failedJobs.length,
          flowId: jobData.flowId
        });
      } catch (error) {
        logger.error('Failed to retrieve daily failed jobs', {
          type: 'data_retrieval_error',
          step: 'failed_jobs',
          error: error.message,
          flowId: jobData.flowId,
          correlationId
        });
        // Continue with empty array - graceful degradation
        failedJobs = [];
      }

      // 4. Aggregate summary data
      logger.info('Aggregating summary data', {
        type: 'data_processing',
        step: 'aggregation',
        flowId: jobData.flowId,
        flowCount: flowExecutions.length,
        failedJobCount: failedJobs.length
      });

      let summaryData;
      try {
        summaryData = aggregateSummaryData(flowExecutions, failedJobs);
        logger.info('Summary data aggregated successfully', {
          type: 'data_processing_success',
          step: 'aggregation',
          totals: {
            flows: summaryData.totals.flows,
            jobsCreated: summaryData.totals.jobsCreated,
            jobsCompleted: summaryData.totals.jobsCompleted,
            jobsFailed: summaryData.totals.jobsFailed
          },
          flowId: jobData.flowId
        });
      } catch (error) {
        logger.error('Failed to aggregate summary data', {
          type: 'data_processing_error',
          step: 'aggregation',
          error: error.message,
          flowId: jobData.flowId,
          correlationId
        });
        throw error; // Aggregation failure is critical - fail the job
      }

      try {
        summaryData = await attachSupplementalMetrics(summaryData);
        logger.info('Supplemental metrics attached successfully', {
          type: 'data_processing_success',
          step: 'supplemental_metrics',
          flowId: jobData.flowId
        });
      } catch (error) {
        logger.warn('Failed to attach supplemental metrics (continuing with base summary)', {
          type: 'data_processing_warning',
          step: 'supplemental_metrics',
          error: error.message,
          flowId: jobData.flowId,
          correlationId
        });
      }

      // 5. Render email content
      logger.info('Rendering email content', {
        type: 'email_render',
        step: 'rendering',
        flowId: jobData.flowId
      });

      const emailContent = await this.renderEmail(this.emailType, summaryData);

      // 6. Generate subject
      const date = new Date().toLocaleDateString('en-US', {
        timeZone: 'America/New_York',
        dateStyle: 'long'
      });
      const subject = `MIDAS Daily Summary - ${date}`;

      // 7. Send email
      logger.info('Sending daily summary email', {
        type: 'email_send',
        step: 'sending',
        flowId: jobData.flowId
      });

      const emailResult = await this.sendEmail(this.emailType, subject, emailContent);
      const duration = Date.now() - startTime;

      // 8. Build result object
      const result = {
        success: emailResult.success,
        emailSent: emailResult.success,
        skipped: emailResult.skipped || false,
        messageId: emailResult.messageId,
        duration,
        emailType: this.emailType,
        flowId: jobData.flowId,
        summary: {
          flows: summaryData.totals.flows,
          jobsCreated: summaryData.totals.jobsCreated,
          jobsCompleted: summaryData.totals.jobsCompleted,
          jobsFailed: summaryData.totals.jobsFailed,
          failedJobsCount: summaryData.failedJobsCount
        },
        correlationId
      };

      // 9. Track metrics
      await this.trackMetrics(result, {
        retryAttempts: jobData.retryAttempts
      });

      // 10. Check for alerts
      await this.checkAlerts(result, {
        timeout: 120000 // 2 minutes timeout
      });

      if (emailResult.success) {
        logger.info('Daily summary email processed successfully', {
          type: 'daily_summary_processor_success',
          messageId: emailResult.messageId,
          duration,
          flowId: jobData.flowId,
          summary: result.summary
        });
      } else if (emailResult.skipped) {
        logger.warn('Daily summary email skipped', {
          type: 'daily_summary_processor_skipped',
          reason: emailResult.message,
          duration,
          flowId: jobData.flowId
        });
      }

      return result;

    } catch (error) {
      const duration = Date.now() - startTime;

      // Phase 3.1.4: Enhanced error handling for connection errors
      const isConnectionError = (
        (error.code && (
          error.code === 'ECONNREFUSED' ||
          error.code === 'ETIMEDOUT' ||
          error.code === 'ENOTFOUND' ||
          error.code === 'EHOSTUNREACH'
        )) ||
        (error.message && (
          error.message.includes('ECONNREFUSED') ||
          error.message.includes('ETIMEDOUT') ||
          error.message.includes('connection') ||
          error.message.includes('connect')
        ))
      );

      // Handle error with categorization
      const errorInfo = this.categorizeError(error);

      // Phase 3.1.4: Create specific alert for connection errors with enhanced diagnostics
      if (isConnectionError) {
        try {
          const alertManager = require('../../../../services/alerting/alert-manager');
          const { getConnectionPoolState } = require('../../../../config/email/emailConfig');
          
          // Get enhanced diagnostics
          const poolState = getConnectionPoolState();
          
          await alertManager.createAlert({
            type: 'daily-summary-email-connection-error',
            category: 'email',
            severity: 'critical',
            title: 'Daily Summary Email - SMTP Connection Error',
            message: `Failed to send daily summary email due to SMTP connection error. Error: ${error.message} (Code: ${error.code || 'N/A'}, Response: ${error.responseCode || 'N/A'}). This may indicate SMTP server is down, network issues, or configuration problems.`,
            context_data: {
              provider: 'daily-summary-email',
              flowId: jobData.flowId,
              correlationId,
              error: error.message,
              errorCode: error.code,
              responseCode: error.responseCode,
              errorType: errorInfo.errorType,
              connectionSubcategory: errorInfo.connectionSubcategory,
              smtpHost: process.env.SMTP_HOST,
              smtpPort: process.env.SMTP_PORT,
              // Enhanced diagnostics
              poolState: {
                lastHealthCheck: poolState.lastHealthCheck,
                consecutiveFailures: poolState.consecutiveHealthCheckFailures,
                poolEnabled: poolState.poolEnabled,
                pool: poolState.pool
              },
              diagnosticSuggestion: errorInfo.diagnosticSuggestion,
              timestamp: new Date().toISOString()
            },
            source: 'daily-summary-email'
          });
        } catch (alertError) {
          logger.warn('Failed to create connection error alert', {
            type: 'alert_creation_error',
            error: alertError.message
          });
        }
      }

      // Build error result
      const result = {
        success: false,
        emailSent: false,
        duration,
        emailType: this.emailType,
        flowId: jobData.flowId,
        error: error.message,
        errorCategory: errorInfo.category,
        errorType: errorInfo.errorType,
        isRetryable: errorInfo.isRetryable,
        isConnectionError,
        correlationId
      };

      // Track metrics for failure
      await this.trackMetrics(result, {
        retryAttempts: jobData.retryAttempts
      });

      // Check for alerts
      await this.checkAlerts(result, {
        timeout: 120000
      });

      // Get enhanced diagnostics for logging
      const { getConnectionPoolState } = require('../../../../config/email/emailConfig');
      const poolState = getConnectionPoolState();
      
      logger.error('Daily summary email processing failed', {
        type: 'daily_summary_processor_error',
        error: error.message,
        errorCode: error.code,
        responseCode: error.responseCode,
        errorCategory: errorInfo.category,
        errorType: errorInfo.errorType,
        connectionSubcategory: errorInfo.connectionSubcategory,
        isConnectionError,
        duration,
        flowId: jobData.flowId,
        correlationId,
        // Enhanced diagnostics
        poolState: {
          lastHealthCheck: poolState.lastHealthCheck,
          consecutiveFailures: poolState.consecutiveHealthCheckFailures,
          poolEnabled: poolState.poolEnabled,
          pool: poolState.pool
        },
        diagnosticSuggestion: errorInfo.diagnosticSuggestion,
        host: errorInfo.host,
        port: errorInfo.port
      });

      // Re-throw error so worker can handle retry logic
      throw error;

    } finally {
      // Clear correlation ID after execution
      logger.setCorrelationId(null);
    }
  }
}

module.exports = DailySummaryProcessor;

