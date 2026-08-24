/**
 * Auto Go-Live Job
 * 
 * Phase 2.2 - Check 9: Automatic go-live after warm-up period
 * 
 * Monitors paper deployments and automatically transitions them to live
 * trading after the 63-day warm-up period is completed.
 */

const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');
const { goLive, checkGoLiveStatus } = require('../../shared/workflow/researchToDeployOrchestrator');

/**
 * Check and transition eligible deployments to live
 * 
 * Runs periodically to check if any paper deployments have completed
 * their warm-up period and can be transitioned to live trading.
 */
async function checkAndTransitionToLive() {
  try {
    logger.info('Checking for deployments ready to go live...');
    
    // Find all paper deployments that have completed warm-up
    const query = `
      SELECT 
        sd.id,
        sd.strategy_id,
        sd.trading_mode,
        sd.warmup_until,
        s.name as strategy_name
      FROM strategy_deployments sd
      JOIN strategies s ON sd.strategy_id = s.id
      WHERE sd.trading_mode = 'paper'
        AND sd.warmup_until IS NOT NULL
        AND sd.warmup_until <= CURRENT_DATE
        AND sd.active = true
      ORDER BY sd.warmup_until ASC
    `;
    
    const result = await pool.query(query);
    
    if (result.rows.length === 0) {
      logger.debug('No deployments ready to go live');
      return {
        checked: 0,
        transitioned: 0,
        errors: []
      };
    }
    
    logger.info(`Found ${result.rows.length} deployment(s) ready to go live`);
    
    const errors = [];
    let transitioned = 0;
    
    for (const deployment of result.rows) {
      try {
        // Double-check go-live status
        const status = await checkGoLiveStatus(deployment.id);
        
        if (!status.canGoLive) {
          logger.warn('Deployment not ready to go live (status check)', {
            deploymentId: deployment.id,
            daysRemaining: status.daysRemaining,
            warmupUntil: status.warmupUntil
          });
          continue;
        }
        
        // Transition to live
        const goLiveResult = await goLive(deployment.id);
        
        if (goLiveResult.success) {
          logger.info('Deployment automatically transitioned to live', {
            deploymentId: deployment.id,
            strategyId: deployment.strategy_id,
            strategyName: deployment.strategy_name,
            warmupUntil: deployment.warmup_until
          });
          transitioned++;
        } else {
          logger.warn('Failed to transition deployment to live', {
            deploymentId: deployment.id,
            error: goLiveResult.error
          });
          errors.push({
            deploymentId: deployment.id,
            error: goLiveResult.error
          });
        }
      } catch (error) {
        logger.error('Error transitioning deployment to live', {
          deploymentId: deployment.id,
          error: error.message,
          stack: error.stack
        });
        errors.push({
          deploymentId: deployment.id,
          error: error.message
        });
      }
    }
    
    return {
      checked: result.rows.length,
      transitioned,
      errors
    };
  } catch (error) {
    logger.error('Error checking and transitioning deployments to live', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Run auto go-live job
 * 
 * This function should be called by a cron job or scheduler.
 */
async function runAutoGoLiveJob() {
  try {
    logger.info('Running auto go-live job...');
    const startTime = Date.now();
    
    const result = await checkAndTransitionToLive();
    
    const duration = Date.now() - startTime;
    
    logger.info('Auto go-live job completed', {
      checked: result.checked,
      transitioned: result.transitioned,
      errors: result.errors.length,
      duration
    });
    
    return result;
  } catch (error) {
    logger.error('Auto go-live job failed', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  checkAndTransitionToLive,
  runAutoGoLiveJob
};

