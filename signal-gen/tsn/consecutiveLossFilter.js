/**
 * Consecutive Loss Killswitch Filter (Thou Shalt Not)
 * 
 * Blocks signals after N consecutive losses.
 * Prevents death spirals before account wipe.
 * 
 * Phase 5.4: Consecutive Loss Killswitch Filter
 * ⚠️ CRITICAL FIX: Store consecutive losses in strategy_deployments table (not Redis per strategyId)
 * 
 * Why: Two deployments of the same strategy will reset each other's loss counter if stored per strategyId
 * Impact: Stops death spirals before account wipe
 */

const configLoader = require('../config/configLoader');
const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');

/**
 * Get consecutive loss count for deployment
 * 
 * Phase 5.4: Reads from strategy_deployments.consecutive_losses (not Redis)
 * 
 * @param {number|string} deploymentId - Deployment ID
 * @returns {Promise<number>} Count of consecutive losses
 */
async function getConsecutiveLossCount(deploymentId) {
  try {
    const result = await pool.query(
      `SELECT consecutive_losses FROM strategy_deployments WHERE id = $1`,
      [deploymentId]
    );

    if (result.rows.length === 0) {
      return 0;
    }

    return result.rows[0].consecutive_losses || 0;

  } catch (error) {
    logger.error('Error getting consecutive loss count', {
      deploymentId,
      error: error.message
    });
    return 0; // Fail open
  }
}

/**
 * Reset consecutive losses for deployment
 * 
 * @param {number|string} deploymentId - Deployment ID
 * @returns {Promise<void>}
 */
async function resetConsecutiveLosses(deploymentId) {
  try {
    // Phase 5.4: Reset consecutive losses and last_loss_time on first win or manual reset
    await pool.query(
      `UPDATE strategy_deployments 
       SET consecutive_losses = 0, last_loss_time = NULL, last_loss_at = NULL, updated_at = NOW()
       WHERE id = $1`,
      [deploymentId]
    );

    logger.info('Consecutive losses reset', {
      deploymentId
    });

  } catch (error) {
    logger.error('Error resetting consecutive losses', {
      deploymentId,
      error: error.message
    });
  }
}

/**
 * Get pause until timestamp for deployment
 * 
 * @param {number|string} deploymentId - Deployment ID
 * @returns {Promise<Date|null>} Timestamp when pause expires or null
 */
async function getPauseUntilTimestamp(deploymentId) {
  try {
    // Phase 5.4: Read last_loss_time from strategy_deployments table
    const result = await pool.query(
      `SELECT last_loss_time, last_loss_at FROM strategy_deployments WHERE id = $1`,
      [deploymentId]
    );

    if (result.rows.length === 0) {
      return null;
    }

    // Handle both column names (last_loss_time and last_loss_at) for compatibility
    const lastLossTime = result.rows[0].last_loss_time 
      ? new Date(result.rows[0].last_loss_time) 
      : (result.rows[0].last_loss_at ? new Date(result.rows[0].last_loss_at) : null);

    if (!lastLossTime) {
      return null;
    }

    const config = configLoader.loadConfig();
    const pauseHours = config.tsnFilters.consecutiveLoss.pauseHours || 24;
    const pauseUntil = new Date(lastLossTime.getTime() + pauseHours * 3600000);

    return pauseUntil;

  } catch (error) {
    logger.error('Error getting pause until timestamp', {
      deploymentId,
      error: error.message
    });
    return null;
  }
}

/**
 * Check consecutive loss filter
 * 
 * Phase 5.4: Checks consecutive losses per deployment (not per strategyId)
 * Blocks signal if consecutive losses >= maxLosses
 * 
 * @param {number|string} deploymentId - Deployment ID
 * @param {number} [maxLosses] - Maximum consecutive losses (default: from config)
 * @param {number} [pauseHours] - Hours to pause after max losses (default: from config)
 * @returns {Promise<Object>} { blocked: boolean, reason: string, pauseUntil?: Date }
 */
async function checkConsecutiveLossFilter(deploymentId, maxLosses = null, pauseHours = null) {
  try {
    const config = configLoader.loadConfig();
    const maxLoss = maxLosses !== null ? maxLosses : (config.tsnFilters.consecutiveLoss.maxLosses || 3);
    const pauseHrs = pauseHours !== null ? pauseHours : (config.tsnFilters.consecutiveLoss.pauseHours || 24);

    // Phase 5.4: Read from strategy_deployments table (per-deployment tracking)
    // CRITICAL FIX: Per-deployment tracking (not per strategyId) prevents counter reset
    const result = await pool.query(
      `SELECT consecutive_losses, last_loss_time, last_loss_at FROM strategy_deployments WHERE id = $1`,
      [deploymentId]
    );

    if (result.rows.length === 0) {
      return {
        blocked: false,
        reason: 'Deployment not found'
      };
    }

    const deployment = result.rows[0];
    const consecutiveLosses = deployment.consecutive_losses || 0;
    // Handle both column names (last_loss_time and last_loss_at) for compatibility
    const lastLossTime = deployment.last_loss_time 
      ? new Date(deployment.last_loss_time) 
      : (deployment.last_loss_at ? new Date(deployment.last_loss_at) : null);

    // Check if pause period is still active
    if (lastLossTime) {
      const pauseUntil = new Date(lastLossTime.getTime() + pauseHrs * 3600000);
      if (Date.now() < pauseUntil.getTime()) {
        return {
          blocked: true,
          reason: `Consecutive loss pause active (${consecutiveLosses} losses, pause expires ${pauseUntil.toISOString()})`,
          pauseUntil
        };
      }
    }

    // Phase 5.4: Check if consecutive losses >= maxLosses
    // Blocks signal if consecutive losses >= maxLosses
    if (consecutiveLosses >= maxLoss) {
      // Set pause timestamp (Phase 5.4: Store last_loss_time in database)
      const now = new Date();
      await pool.query(
        `UPDATE strategy_deployments 
         SET last_loss_time = $1, last_loss_at = $1, updated_at = NOW()
         WHERE id = $2`,
        [now, deploymentId]
      );

      const pauseUntil = new Date(now.getTime() + pauseHrs * 3600000);

      logger.warn('⚠️ Consecutive loss killswitch activated', {
        deploymentId,
        consecutiveLosses,
        maxLosses: maxLoss,
        pauseUntil: pauseUntil.toISOString(),
        pauseHours: pauseHrs
      });

      return {
        blocked: true,
        reason: `Consecutive loss killswitch (${consecutiveLosses} losses >= ${maxLoss})`,
        pauseUntil,
        consecutiveLosses,
        maxLosses: maxLoss
      };
    }

    return {
      blocked: false,
      reason: `Consecutive losses: ${consecutiveLosses} < ${maxLoss}`
    };

  } catch (error) {
    logger.error('Error checking consecutive loss filter', {
      deploymentId,
      error: error.message,
      stack: error.stack
    });
    // Fail open - don't block on database errors
    return {
      blocked: false,
      reason: `Consecutive loss filter error: ${error.message}`
    };
  }
}

/**
 * Update consecutive loss count (called by Trade Hub on trade result)
 * 
 * @param {number|string} deploymentId - Deployment ID
 * @param {string} result - 'WIN' or 'LOSS'
 * @returns {Promise<void>}
 */
async function updateConsecutiveLosses(deploymentId, result) {
  try {
    if (result === 'WIN') {
      // Phase 5.4: Reset on first win
      await resetConsecutiveLosses(deploymentId);
      logger.info('Consecutive losses reset on win', {
        deploymentId
      });
    } else if (result === 'LOSS') {
      // Phase 5.4: Increment consecutive losses per deployment
      const current = await getConsecutiveLossCount(deploymentId);
      const now = new Date();
      await pool.query(
        `UPDATE strategy_deployments 
         SET consecutive_losses = $1, last_loss_time = $2, last_loss_at = $2, updated_at = NOW()
         WHERE id = $3`,
        [current + 1, now, deploymentId]
      );
      
      logger.info('Consecutive loss incremented', {
        deploymentId,
        consecutiveLosses: current + 1
      });
    }

  } catch (error) {
    logger.error('Error updating consecutive losses', {
      deploymentId,
      result,
      error: error.message
    });
  }
}

module.exports = {
  checkConsecutiveLossFilter,
  getConsecutiveLossCount,
  resetConsecutiveLosses,
  getPauseUntilTimestamp,
  updateConsecutiveLosses
};

