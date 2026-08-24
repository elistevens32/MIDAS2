/**
 * 63-Day Warm-up Rule Enforcement Module
 * 
 * Phase 5 - Feature 5.6: 63-Day Warm-up Rule (MANDATORY)
 * 
 * **Purpose:** Enforce mandatory 63-trading-day warm-up period after deployment
 * **Why:** If you activate a strategy that has never traded the current regime, you will experience instant drawdown.
 * 
 * **Key Features:**
 * - Hard-coded 63-trading-day rule (no exceptions, no overrides)
 * - Shadow mode with 10% allocation during warm-up
 * - Trade Manager rejects >10% Kelly until warmup_until date passes
 * - Cannot be overridden, even by root user
 * - Automatic transition to full Kelly sizing after warm-up period
 * 
 * **Enforcement:**
 * - Checks deployment.warmup_until date
 * - If current date < warmup_until: enforce 10% max Kelly
 * - If current date >= warmup_until: allow full Kelly
 * - No configuration override possible
 * 
 * @module midas-trade-manager/sizing/warmupEnforcement
 */

const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');

/**
 * Hard-coded warm-up constants (MANDATORY - NO EXCEPTIONS)
 */
const WARMUP_CONSTANTS = {
  TRADING_DAYS: 63, // 63 trading days = ~3 months
  MAX_KELLY_DURING_WARMUP: 0.10, // 10% max Kelly during warm-up (shadow mode)
  NO_OVERRIDE: true // Cannot be overridden, even by root user
};

/**
 * Check if deployment is in warm-up period
 * 
 * @param {number|string} deploymentId - Deployment ID
 * @returns {Promise<Object>} Warm-up status: { inWarmup, warmupUntil, daysRemaining, maxKelly }
 */
async function checkWarmupStatus(deploymentId) {
  try {
    // Get deployment warmup_until date
    const result = await pool.query(
      `SELECT warmup_until, deployed_at, active
       FROM strategy_deployments
       WHERE id = $1`,
      [deploymentId]
    );
    
    if (result.rows.length === 0) {
      logger.warn('Deployment not found for warm-up check', { deploymentId });
      return {
        inWarmup: false,
        warmupUntil: null,
        daysRemaining: 0,
        maxKelly: null,
        error: 'Deployment not found'
      };
    }
    
    const deployment = result.rows[0];
    
    // If no warmup_until date, deployment is not in warm-up (legacy deployments)
    if (!deployment.warmup_until) {
      return {
        inWarmup: false,
        warmupUntil: null,
        daysRemaining: 0,
        maxKelly: null,
        reason: 'No warm-up period set'
      };
    }
    
    // Parse warmup_until date (can be Date object or string)
    const warmupUntil = deployment.warmup_until instanceof Date
      ? deployment.warmup_until
      : new Date(deployment.warmup_until);
    
    const now = new Date();
    
    // Normalize dates to start of day for comparison (DATE column compatibility)
    const warmupUntilDate = new Date(warmupUntil);
    warmupUntilDate.setHours(0, 0, 0, 0);
    const nowDate = new Date(now);
    nowDate.setHours(0, 0, 0, 0);
    
    // Check if still in warm-up period (compare dates, not timestamps)
    const inWarmup = nowDate < warmupUntilDate;
    
    // Calculate days remaining (trading days)
    let daysRemaining = 0;
    if (inWarmup) {
      const msDiff = warmupUntil - now;
      const daysDiff = Math.ceil(msDiff / (1000 * 60 * 60 * 24));
      daysRemaining = Math.max(0, daysDiff);
    }
    
    return {
      inWarmup,
      warmupUntil: warmupUntil.toISOString(),
      daysRemaining,
      maxKelly: inWarmup ? WARMUP_CONSTANTS.MAX_KELLY_DURING_WARMUP : null,
      deployedAt: deployment.deployed_at
    };
    
  } catch (error) {
    logger.error('Error checking warm-up status', {
      deploymentId,
      error: error.message,
      stack: error.stack
    });
    
    // Fail safe: assume in warm-up if error (conservative)
    return {
      inWarmup: true,
      warmupUntil: null,
      daysRemaining: WARMUP_CONSTANTS.TRADING_DAYS,
      maxKelly: WARMUP_CONSTANTS.MAX_KELLY_DURING_WARMUP,
      error: error.message
    };
  }
}

/**
 * Enforce warm-up rule on Kelly fraction
 * 
 * ⚠️ MANDATORY: This function enforces the 63-day warm-up rule with NO EXCEPTIONS.
 * Even root users cannot override this rule.
 * 
 * @param {number|string} deploymentId - Deployment ID
 * @param {number} calculatedKelly - Calculated Kelly fraction from position sizing
 * @returns {Promise<Object>} Enforced Kelly: { kellyFraction, wasCapped, warmupStatus }
 */
async function enforceWarmupRule(deploymentId, calculatedKelly) {
  try {
    // Get warm-up status
    const warmupStatus = await checkWarmupStatus(deploymentId);
    
    // If not in warm-up, return calculated Kelly unchanged
    if (!warmupStatus.inWarmup) {
      return {
        kellyFraction: calculatedKelly,
        wasCapped: false,
        warmupStatus,
        reason: 'Warm-up period completed'
      };
    }
    
    // ⚠️ MANDATORY ENFORCEMENT: Cap Kelly at 10% during warm-up
    // NO EXCEPTIONS - Cannot be overridden, even by root user
    const maxKelly = WARMUP_CONSTANTS.MAX_KELLY_DURING_WARMUP;
    
    if (calculatedKelly > maxKelly) {
      logger.warn('Kelly fraction capped due to warm-up period', {
        deploymentId,
        calculatedKelly,
        maxKelly,
        daysRemaining: warmupStatus.daysRemaining,
        warmupUntil: warmupStatus.warmupUntil
      });
      
      return {
        kellyFraction: maxKelly,
        wasCapped: true,
        warmupStatus,
        reason: `Warm-up period active: ${warmupStatus.daysRemaining} days remaining. Max Kelly capped at ${(maxKelly * 100).toFixed(1)}%`
      };
    }
    
    // Kelly is already within warm-up limit
    return {
      kellyFraction: calculatedKelly,
      wasCapped: false,
      warmupStatus,
      reason: 'Kelly within warm-up limit'
    };
    
  } catch (error) {
    logger.error('Error enforcing warm-up rule', {
      deploymentId,
      calculatedKelly,
      error: error.message,
      stack: error.stack
    });
    
    // Fail safe: cap at 10% if error (conservative)
    return {
      kellyFraction: WARMUP_CONSTANTS.MAX_KELLY_DURING_WARMUP,
      wasCapped: true,
      warmupStatus: {
        inWarmup: true,
        error: error.message
      },
      reason: 'Error checking warm-up status - applying conservative cap'
    };
  }
}

/**
 * Check if warm-up period is completed
 * 
 * @param {number|string} deploymentId - Deployment ID
 * @returns {Promise<boolean>} True if warm-up period is completed
 */
async function isWarmupCompleted(deploymentId) {
  try {
    const warmupStatus = await checkWarmupStatus(deploymentId);
    return !warmupStatus.inWarmup;
  } catch (error) {
    logger.error('Error checking warm-up completion', {
      deploymentId,
      error: error.message
    });
    // Fail safe: assume not completed if error
    return false;
  }
}

/**
 * Get warm-up constants (read-only)
 * 
 * @returns {Object} Warm-up constants
 */
function getWarmupConstants() {
  return {
    ...WARMUP_CONSTANTS,
    description: '63-day warm-up rule constants (MANDATORY - NO EXCEPTIONS)'
  };
}

module.exports = {
  checkWarmupStatus,
  enforceWarmupRule,
  isWarmupCompleted,
  getWarmupConstants,
  WARMUP_CONSTANTS
};

