/**
 * Email Notification Processor
 * 
 * Processes email notification jobs. Extends EmailProcessorBase and implements
 * the process() method to handle general email notification generation and sending.
 */

const EmailProcessorBase = require('./EmailProcessorBase');
const { logger } = require('../../../../utils/logger');
const emailSettings = require('../../../../config/email/emailSettings');

class EmailNotificationProcessor extends EmailProcessorBase {
  constructor() {
    super();
    this.emailType = 'email-notification';
  }

  /**
   * Process email notification job
   * 
   * @param {Object} jobData - Job data containing:
   *   - {string} emailType - Email type identifier
   *   - {string} flowId - Flow ID that triggered this job
   *   - {Array<string>} recipients - Email recipients (optional, will use email-settings.json if not provided)
   *   - {string} subject - Email subject
   *   - {string} template - Email template name (optional)
   *   - {string} body - Email body text (optional)
   *   - {Object} parameters - Additional parameters for template rendering
   * @returns {Promise<Object>} Processing result
   */
  async process(jobData) {
    const startTime = Date.now();
    const correlationId = logger.generateCorrelationId();
    logger.setCorrelationId(correlationId);

    try {
      logger.info('Processing email notification job', {
        type: 'email_notification_processor_start',
        emailType: this.emailType,
        flowId: jobData.flowId,
        correlationId
      });

      // 1. Get recipients from jobData, email-settings.json, or environment
      let recipients = jobData.recipients || [];
      
      // If recipients are empty, try to get from email-settings.json
      if (!recipients || recipients.length === 0) {
        recipients = emailSettings.getRecipients(this.emailType) || [];
        logger.info('Retrieved recipients from email-settings.json', {
          type: 'recipients_retrieved',
          recipientCount: recipients.length,
          emailType: this.emailType
        });
      }
      
      // Fallback to EMAIL_TO env var if still empty
      if (!recipients || recipients.length === 0) {
        recipients = process.env.EMAIL_TO ? process.env.EMAIL_TO.split(',').map(r => r.trim()) : [];
        if (recipients.length > 0) {
          logger.info('Retrieved recipients from EMAIL_TO environment variable', {
            type: 'recipients_retrieved_env',
            recipientCount: recipients.length
          });
        }
      }

      // 2. Validate recipients
      if (!recipients || recipients.length === 0 || !Array.isArray(recipients)) {
        const error = new Error('No recipients configured for email notification');
        logger.error('Email notification validation failed', {
          type: 'email_notification_validation_error',
          emailType: this.emailType,
          flowId: jobData.flowId,
          correlationId,
          error: error.message
        });
        throw error;
      }

      // 3. Get email subject
      const subject = jobData.subject || 'MIDAS Notification';

      // 4. Get template from email-settings.json or jobData
      const template = emailSettings.getTemplate(this.emailType) || jobData.template || 'default';

      // 5. Prepare email data for rendering
      const emailData = {
        subject,
        body: jobData.body || 'This is a notification from MIDAS.',
        flowId: jobData.flowId,
        timestamp: new Date().toISOString(),
        ...jobData.parameters
      };

      // 6. Render email content
      logger.info('Rendering email content', {
        type: 'email_render_start',
        emailType: this.emailType,
        template
      });

      let htmlContent;
      try {
        htmlContent = await this.renderEmail(this.emailType, emailData);
      } catch (renderError) {
        // If template rendering fails, create a simple HTML email from body text
        logger.warn('Template rendering failed, using fallback HTML', {
          type: 'email_render_fallback',
          emailType: this.emailType,
          error: renderError.message
        });
        
        htmlContent = `
          <html>
            <body>
              <h2>${subject}</h2>
              <p>${emailData.body}</p>
              ${jobData.flowId ? `<p><small>Flow ID: ${jobData.flowId}</small></p>` : ''}
              <p><small>Sent: ${new Date().toLocaleString()}</small></p>
            </body>
          </html>
        `;
      }

      // 7. Send email
      logger.info('Sending email notification', {
        type: 'email_send_start',
        emailType: this.emailType,
        recipientCount: recipients.length,
        subject
      });

      const emailResult = await this.sendEmail(this.emailType, subject, htmlContent);

      // 8. Track metrics
      const result = {
        success: true,
        emailType: this.emailType,
        flowId: jobData.flowId,
        recipients,
        recipientCount: recipients.length,
        subject,
        messageId: emailResult.messageId,
        timestamp: new Date().toISOString(),
        duration: Date.now() - startTime,
        correlationId
      };

      await this.trackMetrics(result);

      logger.info('Email notification processed successfully', {
        type: 'email_notification_processor_success',
        emailType: this.emailType,
        flowId: jobData.flowId,
        recipientCount: recipients.length,
        duration: result.duration,
        correlationId
      });

      return result;

    } catch (error) {
      const duration = Date.now() - startTime;
      const errorInfo = this.handleError(error);

      logger.error('Email notification processing failed', {
        type: 'email_notification_processor_error',
        emailType: this.emailType,
        flowId: jobData.flowId,
        error: error.message,
        errorCategory: errorInfo.category,
        errorType: errorInfo.errorType,
        duration,
        correlationId
      });

      // Return error result for tracking
      const errorResult = {
        success: false,
        emailType: this.emailType,
        flowId: jobData.flowId,
        error: error.message,
        errorCategory: errorInfo.category,
        errorType: errorInfo.errorType,
        timestamp: new Date().toISOString(),
        duration,
        correlationId
      };

      await this.trackMetrics(errorResult);

      throw error;
    } finally {
      // Clear correlation ID after execution
      logger.setCorrelationId(null);
    }
  }
}

module.exports = EmailNotificationProcessor;

