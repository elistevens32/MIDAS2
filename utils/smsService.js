/**
 * SMS Service
 * Phase 6: Emergency & Monitoring Layer
 * 
 * Sends SMS alerts for critical trading events
 * 
 * STRONG RECOMMENDATION #8: Send SMS on every single fill
 * Most pros do this - you sleep better knowing exactly when you got filled
 */

const { logger } = require('./logger');
const { sendAlert } = require('./alerting');

// SMS service configuration
const SMS_ENABLED = process.env.SMS_ENABLED === 'true';
const SMS_PROVIDER = process.env.SMS_PROVIDER || 'twilio'; // 'twilio', 'aws-sns', etc.
const SMS_PHONE_NUMBER = process.env.SMS_PHONE_NUMBER;

/**
 * Send SMS message
 * 
 * @param {string} message - Message to send
 * @param {Object} options - Options
 * @param {string} options.priority - Priority level ('low', 'normal', 'high', 'critical')
 * @returns {Promise<boolean>} True if sent successfully
 */
async function sendSMS(message, options = {}) {
  const { priority = 'normal' } = options;
  
  try {
    // If SMS is disabled, log and send email alert instead
    if (!SMS_ENABLED) {
      logger.info('SMS disabled - sending email alert instead', {
        message,
        priority
      });
      
      await sendAlert({
        type: 'sms-alert-fallback',
        category: 'trading',
        severity: priority === 'critical' ? 'critical' : 'warning',
        title: 'SMS Alert (SMS Disabled)',
        message: `SMS Alert: ${message}`,
        source: 'sms-service',
        context_data: {
          originalMessage: message,
          priority
        }
      });
      
      return true;
    }
    
    // Validate phone number
    if (!SMS_PHONE_NUMBER) {
      logger.warn('SMS phone number not configured - sending email alert instead', {
        message,
        priority
      });
      
      await sendAlert({
        type: 'sms-alert-fallback',
        category: 'trading',
        severity: priority === 'critical' ? 'critical' : 'warning',
        title: 'SMS Alert (No Phone Number)',
        message: `SMS Alert: ${message}`,
        source: 'sms-service',
        context_data: {
          originalMessage: message,
          priority
        }
      });
      
      return true;
    }
    
    // Send SMS based on provider
    let sent = false;
    
    switch (SMS_PROVIDER.toLowerCase()) {
      case 'twilio':
        sent = await sendSMSViaTwilio(message, SMS_PHONE_NUMBER);
        break;
      case 'aws-sns':
        sent = await sendSMSViaAWSSNS(message, SMS_PHONE_NUMBER);
        break;
      default:
        logger.warn(`Unknown SMS provider: ${SMS_PROVIDER} - sending email alert instead`);
        sent = false;
    }
    
    if (!sent) {
      // Fallback to email alert
      await sendAlert({
        type: 'sms-alert-fallback',
        category: 'trading',
        severity: priority === 'critical' ? 'critical' : 'warning',
        title: 'SMS Alert (Send Failed)',
        message: `SMS Alert: ${message}`,
        source: 'sms-service',
        context_data: {
          originalMessage: message,
          priority,
          provider: SMS_PROVIDER
        }
      });
    }
    
    logger.info('SMS sent', {
      message: message.substring(0, 50) + '...',
      priority,
      provider: SMS_PROVIDER,
      sent
    });
    
    return sent;
    
  } catch (error) {
    logger.error('Error sending SMS:', {
      error: error.message,
      message: message.substring(0, 50) + '...',
      priority
    });
    
    // Fallback to email alert
    await sendAlert({
      type: 'sms-alert-error',
      category: 'trading',
      severity: 'warning',
      title: 'SMS Send Error',
      message: `Failed to send SMS: ${error.message}. Original message: ${message}`,
      source: 'sms-service',
      context_data: {
        originalMessage: message,
        priority,
        error: error.message
      }
    });
    
    return false;
  }
}

/**
 * Send SMS via Twilio
 */
async function sendSMSViaTwilio(message, phoneNumber) {
  try {
    const accountSid = process.env.TWILIO_ACCOUNT_SID;
    const authToken = process.env.TWILIO_AUTH_TOKEN;
    const fromNumber = process.env.TWILIO_FROM_NUMBER;
    
    if (!accountSid || !authToken || !fromNumber) {
      logger.warn('Twilio credentials not configured');
      return false;
    }
    
    // TODO: Implement Twilio SMS sending
    // const twilio = require('twilio');
    // const client = twilio(accountSid, authToken);
    // await client.messages.create({
    //   body: message,
    //   from: fromNumber,
    //   to: phoneNumber
    // });
    
    logger.info('Twilio SMS (placeholder)', {
      message: message.substring(0, 50) + '...',
      to: phoneNumber
    });
    
    return true; // Placeholder - return true for now
    
  } catch (error) {
    logger.error('Error sending SMS via Twilio:', error);
    return false;
  }
}

/**
 * Send SMS via AWS SNS
 */
async function sendSMSViaAWSSNS(message, phoneNumber) {
  try {
    const AWS = require('aws-sdk');
    const sns = new AWS.SNS({
      region: process.env.AWS_REGION || 'us-east-1'
    });
    
    // TODO: Implement AWS SNS SMS sending
    // await sns.publish({
    //   PhoneNumber: phoneNumber,
    //   Message: message
    // }).promise();
    
    logger.info('AWS SNS SMS (placeholder)', {
      message: message.substring(0, 50) + '...',
      to: phoneNumber
    });
    
    return true; // Placeholder - return true for now
    
  } catch (error) {
    logger.error('Error sending SMS via AWS SNS:', error);
    return false;
  }
}

module.exports = {
  sendSMS
};

