/**
 * Backtest Auto-Expiry Module
 * 
 * Phase 5 - Feature 5.11: Backtest Auto-Expiry (90-Day Rule)
 * 
 * **Purpose:** Automatically expire backtests older than 90 days
 * **Why:** Market participants and liquidity change → 90-day old backtest is stale. Cannot trust old data for new deployments.
 * 
 * **Key Features:**
 * - 90-day expiry rule (MANDATORY)
 * - Auto-expire backtests after 90 days
 * - Status field: ACTIVE → EXPIRED
 * - Block deployment from expired backtests
 * - Must re-run backtest to reactivate
 * 
 * @module backtester/expiry/backtestExpiry
 */

const pool = require('../../config/dbConfig');
const { logger } = require('../../utils/logger');

/**
 * Hard-coded expiry constants (MANDATORY - NO EXCEPTIONS)
 */
const EXPIRY_CONSTANTS = {
  EXPIRY_DAYS: 90, // 90 days = ~3 months
  NO_OVERRIDE: true // Cannot be overridden, even by root user
};

/**
 * Calculate expiry date (90 days from creation date)
 * 
 * @param {Date} [createdAt] - Creation date (default: now)
 * @returns {Date} Expiry date (90 days from creation)
 */
function calculateExpiryDate(createdAt = new Date()) {
  const created = createdAt instanceof Date ? createdAt : new Date(createdAt);
  const expiryDate = new Date(created);
  expiryDate.setDate(expiryDate.getDate() + EXPIRY_CONSTANTS.EXPIRY_DAYS);
  
  // Set to end of day (23:59:59)
  expiryDate.setHours(23, 59, 59, 999);
  
  return expiryDate;
}

/**
 * Check if backtest is expired
 * 
 * @param {Object} backtestRun - Backtest run object with expires_at and status
 * @returns {Object} Expiry status: { isExpired, daysRemaining, expiresAt, status }
 */
function checkBacktestExpiry(backtestRun) {
  if (!backtestRun) {
    return {
      isExpired: true,
      daysRemaining: 0,
      expiresAt: null,
      status: 'EXPIRED',
      reason: 'Backtest not found'
    };
  }
  
  // If status is already EXPIRED, return expired
  if (backtestRun.status === 'EXPIRED') {
    return {
      isExpired: true,
      daysRemaining: 0,
      expiresAt: backtestRun.expires_at,
      status: 'EXPIRED',
      reason: 'Backtest already expired'
    };
  }
  
  // If no expires_at date, calculate from created_at
  const expiresAt = backtestRun.expires_at 
    ? new Date(backtestRun.expires_at)
    : calculateExpiryDate(backtestRun.created_at);
  
  const now = new Date();
  const isExpired = now > expiresAt;
  
  // Calculate days remaining (negative if expired)
  const msDiff = expiresAt - now;
  const daysRemaining = Math.ceil(msDiff / (1000 * 60 * 60 * 24));
  
  return {
    isExpired,
    daysRemaining: Math.max(0, daysRemaining),
    expiresAt: expiresAt.toISOString(),
    status: isExpired ? 'EXPIRED' : (backtestRun.status || 'ACTIVE'),
    reason: isExpired ? 'Backtest expired (older than 90 days)' : 'Backtest is active'
  };
}

/**
 * Check if backtest run is expired by ID
 * 
 * @param {number|string} backtestRunId - Backtest run ID
 * @returns {Promise<Object>} Expiry status
 */
async function checkBacktestExpiryById(backtestRunId) {
  try {
    const result = await pool.query(
      `SELECT id, status, expires_at, created_at 
       FROM backtest_runs 
       WHERE id = $1`,
      [backtestRunId]
    );
    
    if (result.rows.length === 0) {
      return {
        isExpired: true,
        daysRemaining: 0,
        expiresAt: null,
        status: 'EXPIRED',
        reason: 'Backtest not found'
      };
    }
    
    const backtestRun = result.rows[0];
    return checkBacktestExpiry(backtestRun);
    
  } catch (error) {
    logger.error('Error checking backtest expiry', {
      backtestRunId,
      error: error.message,
      stack: error.stack
    });
    
    // Fail safe: assume expired if error (conservative)
    return {
      isExpired: true,
      daysRemaining: 0,
      expiresAt: null,
      status: 'EXPIRED',
      reason: `Error checking expiry: ${error.message}`
    };
  }
}

/**
 * Expire a backtest run
 * 
 * @param {number|string} backtestRunId - Backtest run ID
 * @returns {Promise<Object>} Expiry result
 */
async function expireBacktest(backtestRunId) {
  try {
    const result = await pool.query(
      `UPDATE backtest_runs 
       SET status = 'EXPIRED', updated_at = NOW()
       WHERE id = $1 AND status != 'EXPIRED'
       RETURNING id, status, expires_at`,
      [backtestRunId]
    );
    
    if (result.rows.length === 0) {
      // Backtest not found or already expired
      const existing = await pool.query(
        `SELECT id, status FROM backtest_runs WHERE id = $1`,
        [backtestRunId]
      );
      
      if (existing.rows.length === 0) {
        return {
          success: false,
          reason: 'Backtest not found',
          backtestRunId
        };
      }
      
      return {
        success: true,
        alreadyExpired: true,
        status: existing.rows[0].status,
        backtestRunId
      };
    }
    
    logger.info('Backtest expired', {
      backtestRunId,
      status: result.rows[0].status,
      expiresAt: result.rows[0].expires_at
    });
    
    return {
      success: true,
      alreadyExpired: false,
      status: result.rows[0].status,
      backtestRunId
    };
    
  } catch (error) {
    logger.error('Error expiring backtest', {
      backtestRunId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Auto-expire all backtests older than 90 days
 * 
 * This function should be called by a scheduled job (daily)
 * 
 * @returns {Promise<Object>} Expiry result: { expired, skipped, errors }
 */
async function autoExpireBacktests() {
  try {
    logger.info('Starting auto-expiry check for backtests', {
      type: 'auto_expiry_start'
    });
    
    // Get all ACTIVE backtests that should be expired
    // Check both expires_at date and created_at date (90 days ago)
    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() - EXPIRY_CONSTANTS.EXPIRY_DAYS);
    
    const result = await pool.query(
      `SELECT id, status, expires_at, created_at 
       FROM backtest_runs 
       WHERE status = 'ACTIVE'
         AND (
           expires_at IS NOT NULL AND expires_at < NOW()
           OR created_at < $1
         )`,
      [expiryDate]
    );
    
    if (result.rows.length === 0) {
      logger.info('No backtests to expire');
      return {
        expired: 0,
        skipped: 0,
        errors: []
      };
    }
    
    let expired = 0;
    let skipped = 0;
    const errors = [];
    
    for (const backtest of result.rows) {
      try {
        const expiryStatus = checkBacktestExpiry(backtest);
        
        if (expiryStatus.isExpired) {
          const expireResult = await expireBacktest(backtest.id);
          
          if (expireResult.success) {
            expired++;
            logger.debug('Backtest auto-expired', {
              backtestRunId: backtest.id,
              createdAt: backtest.created_at,
              expiresAt: backtest.expires_at
            });
          } else {
            skipped++;
          }
        } else {
          skipped++;
        }
      } catch (error) {
        errors.push({
          backtestRunId: backtest.id,
          error: error.message
        });
        logger.error('Error expiring backtest', {
          backtestRunId: backtest.id,
          error: error.message
        });
      }
    }
    
    logger.info('Auto-expiry check completed', {
      type: 'auto_expiry_complete',
      expired,
      skipped,
      errors: errors.length
    });
    
    return {
      expired,
      skipped,
      errors
    };
    
  } catch (error) {
    logger.error('Error in auto-expiry check', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Set expiry date for a backtest run
 * 
 * Called when backtest is created or updated
 * 
 * @param {number|string} backtestRunId - Backtest run ID
 * @param {Date} [createdAt] - Creation date (optional, will fetch if not provided)
 * @returns {Promise<Date>} Expiry date that was set
 */
async function setExpiryDate(backtestRunId, createdAt = null) {
  try {
    let createdDate = createdAt;
    
    // If createdAt not provided, fetch from database
    if (!createdDate) {
      const result = await pool.query(
        `SELECT created_at FROM backtest_runs WHERE id = $1`,
        [backtestRunId]
      );
      
      if (result.rows.length === 0) {
        throw new Error(`Backtest run ${backtestRunId} not found`);
      }
      
      createdDate = result.rows[0].created_at;
    }
    
    // Calculate expiry date
    const expiryDate = calculateExpiryDate(createdDate);
    
    // Update backtest run with expiry date
    await pool.query(
      `UPDATE backtest_runs 
       SET expires_at = $1, updated_at = NOW()
       WHERE id = $2`,
      [expiryDate, backtestRunId]
    );
    
    logger.debug('Expiry date set for backtest', {
      backtestRunId,
      createdAt: createdDate,
      expiresAt: expiryDate
    });
    
    return expiryDate;
    
  } catch (error) {
    logger.error('Error setting expiry date', {
      backtestRunId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Get expiry constants (read-only)
 * 
 * @returns {Object} Expiry constants
 */
function getExpiryConstants() {
  return {
    ...EXPIRY_CONSTANTS,
    description: '90-day backtest expiry rule constants (MANDATORY - NO EXCEPTIONS)'
  };
}

module.exports = {
  calculateExpiryDate,
  checkBacktestExpiry,
  checkBacktestExpiryById,
  expireBacktest,
  autoExpireBacktests,
  setExpiryDate,
  getExpiryConstants,
  EXPIRY_CONSTANTS
};

