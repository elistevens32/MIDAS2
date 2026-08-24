/**
 * Backtest Expiry Scheduler
 * 
 * Phase 5 - Feature 5.11: Backtest Auto-Expiry (90-Day Rule)
 * 
 * **Purpose:** Schedule daily job to auto-expire backtests older than 90 days
 * **Why:** Market participants and liquidity change → 90-day old backtest is stale
 * 
 * **Key Features:**
 * - Runs daily to check and expire old backtests
 * - Updates status: ACTIVE → EXPIRED
 * - Can be run manually or scheduled
 * 
 * @module backtester/jobs/backtestExpiryScheduler
 */

const { logger } = require('../../utils/logger');
const { autoExpireBacktests } = require('../expiry/backtestExpiry');

/**
 * Run backtest expiry check
 * 
 * Can be called manually or scheduled via cron job
 * 
 * @returns {Promise<Object>} Expiry result
 */
async function runExpiryCheck() {
  try {
    logger.info('Starting backtest expiry check', {
      type: 'expiry_check_start',
      timestamp: new Date().toISOString()
    });
    
    const result = await autoExpireBacktests();
    
    logger.info('Backtest expiry check completed', {
      type: 'expiry_check_complete',
      expired: result.expired,
      skipped: result.skipped,
      errors: result.errors.length
    });
    
    return result;
    
  } catch (error) {
    logger.error('Error running backtest expiry check', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Schedule daily expiry check (if using node-cron or similar)
 * 
 * This function sets up a cron job to run daily expiry checks
 * Should be called during application startup
 * 
 * @param {Object} options - Scheduling options:
 *   - {string} hour - Hour to run (0-23, default: '2')
 *   - {string} minute - Minute to run (0-59, default: '0')
 * @returns {Function} Cleanup function to stop the scheduler
 */
function scheduleExpiryCheck(options = {}) {
  const {
    hour = '2', // 2 AM
    minute = '0' // Top of the hour
  } = options;
  
  try {
    // Check if node-cron is available
    const cron = require('node-cron');
    
    // Schedule: Daily at 2:00 AM EST
    const cronExpression = `${minute} ${hour} * * *`;
    
    logger.info('Scheduling daily backtest expiry check', {
      cronExpression,
      hour,
      minute
    });
    
    const task = cron.schedule(cronExpression, async () => {
      try {
        await runExpiryCheck();
      } catch (error) {
        logger.error('Error in scheduled expiry check', {
          error: error.message
        });
      }
    }, {
      scheduled: true,
      timezone: 'America/New_York' // EST timezone
    });
    
    return () => {
      task.stop();
      logger.info('Backtest expiry scheduler stopped');
    };
    
  } catch (error) {
    if (error.code === 'MODULE_NOT_FOUND') {
      logger.warn('node-cron not installed - expiry scheduling disabled', {
        error: error.message
      });
      logger.info('To enable scheduling, install node-cron: npm install node-cron');
      return () => {}; // Return no-op cleanup function
    }
    
    logger.error('Error scheduling expiry check', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  runExpiryCheck,
  scheduleExpiryCheck
};

