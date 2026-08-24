/**
 * Weekly Divergence Report Scheduler
 * 
 * Phase 5 - Feature 5.8: Automatic Shadow-Mode for Every New Strategy
 * 
 * **Purpose:** Schedule and send weekly divergence reports for all active shadow mode comparisons
 * **Why:** Zero-click validation - automatically monitor live vs backtest performance
 * 
 * **Key Features:**
 * - Runs weekly (configurable day/time)
 * - Sends email reports to configured recipients
 * - Includes all active shadow mode comparisons
 * - Can be run manually or scheduled
 * 
 * @module backtester/jobs/weeklyReportScheduler
 */

const { logger } = require('../../utils/logger');
const { sendWeeklyDivergenceReport } = require('../email/weeklyDivergenceReport');

/**
 * Get email recipients from configuration
 * 
 * @returns {Array<string>} Array of email addresses
 */
function getEmailRecipients() {
  // TODO: Load from environment variables or config file
  // For now, return empty array (will be configured later)
  const recipients = process.env.SHADOW_MODE_REPORT_RECIPIENTS
    ? process.env.SHADOW_MODE_REPORT_RECIPIENTS.split(',').map(email => email.trim())
    : [];
  
  if (recipients.length === 0) {
    logger.warn('No email recipients configured for weekly divergence reports');
  }
  
  return recipients;
}

/**
 * Run weekly divergence report
 * 
 * Can be called manually or scheduled via cron job
 * 
 * @returns {Promise<Object>} Report result
 */
async function runWeeklyReport() {
  try {
    logger.info('Starting weekly divergence report', {
      type: 'weekly_report_start',
      timestamp: new Date().toISOString()
    });
    
    const recipients = getEmailRecipients();
    
    if (recipients.length === 0) {
      logger.warn('No email recipients configured - skipping weekly report');
      return {
        sent: false,
        reason: 'No recipients configured',
        recipients: []
      };
    }
    
    const result = await sendWeeklyDivergenceReport(recipients);
    
    logger.info('Weekly divergence report completed', {
      type: 'weekly_report_complete',
      sent: result.sent,
      recipients: result.recipients.length,
      shadowModeCount: result.shadowModeCount,
      exceededThreshold: result.exceededThreshold,
      alerted: result.alerted
    });
    
    return result;
    
  } catch (error) {
    logger.error('Error running weekly divergence report', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Schedule weekly report (if using node-cron or similar)
 * 
 * This function sets up a cron job to run weekly reports
 * Should be called during application startup
 * 
 * @param {Object} options - Scheduling options:
 *   - {string} dayOfWeek - Day of week to run (0-6, Sunday-Saturday)
 *   - {string} hour - Hour to run (0-23)
 *   - {string} minute - Minute to run (0-59)
 * @returns {Function} Cleanup function to stop the scheduler
 */
function scheduleWeeklyReport(options = {}) {
  const {
    dayOfWeek = '1', // Monday
    hour = '9', // 9 AM
    minute = '0' // Top of the hour
  } = options;
  
  try {
    // Check if node-cron is available
    const cron = require('node-cron');
    
    // Schedule: Every Monday at 9:00 AM
    const cronExpression = `${minute} ${hour} * * ${dayOfWeek}`;
    
    logger.info('Scheduling weekly divergence report', {
      cronExpression,
      dayOfWeek,
      hour,
      minute
    });
    
    const task = cron.schedule(cronExpression, async () => {
      try {
        await runWeeklyReport();
      } catch (error) {
        logger.error('Error in scheduled weekly report', {
          error: error.message
        });
      }
    }, {
      scheduled: true,
      timezone: 'America/New_York' // EST timezone
    });
    
    return () => {
      task.stop();
      logger.info('Weekly report scheduler stopped');
    };
    
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') {
      logger.warn('node-cron not installed - weekly report scheduling disabled', {
        error: error.message
      });
      logger.info('To enable scheduling, install node-cron: npm install node-cron');
      return () => {}; // Return no-op cleanup function
    }
    
    logger.error('Error scheduling weekly report', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  runWeeklyReport,
  scheduleWeeklyReport,
  getEmailRecipients
};

