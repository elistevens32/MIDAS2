/**
 * Email Processor Base Class
 * 
 * Abstract base class for all email processors. Provides common functionality
 * for email processing, error handling, metrics tracking, and alerting.
 * 
 * Specific processors should extend this class and implement the abstract
 * `process()` method.
 */

const { logger } = require('../../../../utils/logger');
const { sendEmail, renderEmailContent } = require('../../../../config/email/emailService');
const { trackExecutionMetrics, checkAndAlert } = require('../dailySummaryMetrics');

class EmailProcessorBase {
  constructor() {
    this.emailType = null; // Should be set by subclasses
  }

  /**
   * Abstract method - must be implemented by subclasses
   * Processes the email job and returns the result
   * 
   * @param {Object} jobData - Job data from the queue
   * @returns {Promise<Object>} Processing result
   */
  async process(jobData) {
    throw new Error('process() method must be implemented by subclass');
  }

  /**
   * Phase 3: Render email content using template
   * 
   * @param {string} emailType - Email type identifier
   * @param {Object} data - Data to render in template
   * @returns {Promise<string>} Rendered HTML content
   */
  async renderEmail(emailType, data) {
    try {
      logger.debug('Rendering email content', {
        type: 'email_render_start',
        emailType,
        dataKeys: Object.keys(data || {})
      });

      // Phase 3: Use renderEmailContent() which now uses template mapping
      const htmlContent = await renderEmailContent(emailType, data);
      
      logger.debug('Email content rendered successfully', {
        type: 'email_render_success',
        emailType,
        htmlLength: htmlContent.length
      });

      return htmlContent;
    } catch (error) {
      logger.error('Error rendering email content', {
        type: 'email_render_error',
        emailType,
        error: error.message,
        stack: error.stack
      });
      throw error;
    }
  }

  /**
   * Send email using email service
   * 
   * @param {string} emailType - Email type identifier
   * @param {string} subject - Email subject
   * @param {string} html - HTML email content
   * @returns {Promise<Object>} Email sending result
   */
  async sendEmail(emailType, subject, html) {
    try {
      logger.info('Sending email', {
        type: 'email_send_start',
        emailType,
        subject
      });

      const result = await sendEmail({
        emailType,
        subject,
        html
      });

      logger.info('Email sent successfully', {
        type: 'email_send_success',
        emailType,
        messageId: result.messageId
      });

      return result;
    } catch (error) {
      logger.error('Error sending email', {
        type: 'email_send_error',
        emailType,
        error: error.message,
        stack: error.stack
      });
      throw error;
    }
  }

  /**
   * Track execution metrics
   * 
   * @param {Object} result - Execution result
   * @param {Object} options - Additional options (retryAttempts, etc.)
   */
  async trackMetrics(result, options = {}) {
    try {
      await trackExecutionMetrics(result, options);
    } catch (error) {
      logger.warn('Failed to track metrics', {
        type: 'metrics_tracking_error',
        error: error.message
      });
      // Don't throw - metrics tracking failure shouldn't break execution
    }
  }

  /**
   * Check for alerts and trigger if necessary
   * 
   * @param {Object} result - Execution result
   * @param {Object} options - Additional options (timeout, etc.)
   */
  async checkAlerts(result, options = {}) {
    try {
      await checkAndAlert(result, options);
    } catch (error) {
      logger.warn('Failed to check alerts', {
        type: 'alert_check_error',
        error: error.message
      });
      // Don't throw - alerting failure shouldn't break execution
    }
  }

  /**
   * Categorize error for retry logic
   * 
   * @param {Error} error - Error to categorize
   * @returns {Object} Error categorization with category, isRetryable, etc.
   */
  categorizeError(error) {
    const errorCode = error.code || error.responseCode || 'unknown';
    const responseCode = error.responseCode;
    const errorMessage = error.message?.toLowerCase() || '';

    // Network/connection errors (transient - more retries)
    if (
      error.code === 'ECONNREFUSED' ||
      error.code === 'ETIMEDOUT' ||
      error.code === 'ENOTFOUND' ||
      error.code === 'ECONNRESET' ||
      errorMessage.includes('timeout') ||
      errorMessage.includes('connection')
    ) {
      return {
        category: 'transient',
        errorType: 'network',
        isRetryable: true,
        retryLimit: 5, // More retries for transient errors
        errorCode,
        responseCode
      };
    }

    // Authentication errors (permanent - fewer retries)
    if (
      responseCode === 535 ||
      responseCode === 534 ||
      error.code === 'EAUTH' ||
      errorMessage.includes('authentication') ||
      errorMessage.includes('unauthorized')
    ) {
      return {
        category: 'permanent',
        errorType: 'authentication',
        isRetryable: false, // Don't retry auth errors
        retryLimit: 1,
        errorCode,
        responseCode
      };
    }

    // Rate limit errors (transient - retry with backoff)
    if (
      responseCode === 421 ||
      responseCode === 450 ||
      responseCode === 452 ||
      errorMessage.includes('rate limit')
    ) {
      return {
        category: 'transient',
        errorType: 'rate_limit',
        isRetryable: true,
        retryLimit: 3,
        errorCode,
        responseCode
      };
    }

    // Validation errors (permanent - fewer retries)
    if (
      responseCode === 550 ||
      responseCode === 551 ||
      responseCode === 552 ||
      responseCode === 553 ||
      errorMessage.includes('invalid') ||
      errorMessage.includes('validation')
    ) {
      return {
        category: 'permanent',
        errorType: 'validation',
        isRetryable: false,
        retryLimit: 1,
        errorCode,
        responseCode
      };
    }

    // Server errors (transient - more retries)
    if (responseCode >= 500 && responseCode < 600) {
      return {
        category: 'transient',
        errorType: 'server',
        isRetryable: true,
        retryLimit: 5,
        errorCode,
        responseCode
      };
    }

    // Database errors (transient - more retries)
    if (
      error.code?.startsWith('23') ||
      errorMessage.includes('database') ||
      errorMessage.includes('sql')
    ) {
      return {
        category: 'transient',
        errorType: 'database',
        isRetryable: true,
        retryLimit: 3,
        errorCode,
        responseCode
      };
    }

    // Unknown errors (default to transient with moderate retries)
    return {
      category: 'transient',
      errorType: 'unknown',
      isRetryable: true,
      retryLimit: 3,
      errorCode,
      responseCode
    };
  }

  /**
   * Handle error with categorization and logging
   * 
   * @param {Error} error - Error to handle
   * @param {Object} job - BullMQ job instance (optional)
   * @returns {Object} Error metadata for retry decision-making
   */
  handleError(error, job = null) {
    const errorInfo = this.categorizeError(error);

    // Set job failedReason if job is provided
    if (job) {
      job.failedReason = `${errorInfo.errorType}: ${error.message}`;
    }

    logger.error('Email processing error', {
      type: 'email_processing_error',
      emailType: this.emailType,
      errorCategory: errorInfo.category,
      errorType: errorInfo.errorType,
      isRetryable: errorInfo.isRetryable,
      retryLimit: errorInfo.retryLimit,
      error: error.message,
      errorCode: errorInfo.errorCode,
      responseCode: errorInfo.responseCode,
      stack: error.stack,
      jobId: job?.id
    });

    return errorInfo;
  }
}

module.exports = EmailProcessorBase;

