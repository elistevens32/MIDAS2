/**
 * Phase 3.1: Shadow Mode Monitoring Cron Job
 * 
 * Runs hourly to update shadow mode comparisons and check for threshold violations
 * Schedule: Every hour at :00 minutes (e.g., 1:00, 2:00, 3:00)
 */

const { monitorShadowMode } = require('../backtester/jobs/shadowModeMonitor');
const { logger } = require('../utils/logger');
const pool = require('../config/dbConfig');

/**
 * Main job function
 */
async function main() {
  try {
    logger.info('Starting shadow mode monitoring cron job', {
      type: 'shadow_mode_cron_start',
      timestamp: new Date().toISOString()
    });

    const result = await monitorShadowMode();

    logger.info('Shadow mode monitoring cron job completed', {
      type: 'shadow_mode_cron_complete',
      processed: result.processed,
      alerted: result.alerted,
      timestamp: new Date().toISOString()
    });

    return result;
  } catch (error) {
    logger.error('Shadow mode monitoring cron job failed', {
      type: 'shadow_mode_cron_error',
      error: error.message,
      stack: error.stack,
      timestamp: new Date().toISOString()
    });
    throw error;
  } finally {
    // Don't close pool - it's shared
  }
}

// Guard to prevent auto-execution on import
if (require.main === module) {
  main()
    .then(() => {
      logger.info('Shadow mode monitoring cron job finished successfully');
      process.exit(0);
    })
    .catch((error) => {
      logger.error('Shadow mode monitoring cron job failed', error);
      process.exit(1);
    });
}

module.exports = { main };

