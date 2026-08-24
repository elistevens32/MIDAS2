/**
 * Emergency Flatten-All API Route
 * Phase 7.1: Emergency Controls
 * 
 * ⚠️ TIER-1 SHOWSTOPPER FIX #4: Emergency Flatten-All Endpoint
 * 
 * CRITICAL: Sets global halt flag FIRST (before flattening positions)
 * This prevents Signal Generator from emitting new signals during flatten
 * 
 * Why: When the Fed surprises or you get hacked, you need to be flat in <3 seconds.
 * But Signal Generator keeps firing for minutes while you flatten.
 * You die from new entries during the flatten.
 */

const express = require('express');
const router = express.Router();
const { logger } = require('../utils/logger');
const redis = require('../config/redisConfig');
const { userAuth, adminAuth } = require('../config/authConfig');
const { emergencyFlatten } = require('../ibkr/emergencyFlatten');
const { getPositions } = require('../ibkr/monitoring');
const pool = require('../config/dbConfig');

// Redis key for global trading halt flag (matching signalProcessor.js)
const TRADING_HALT_KEY = 'midas:trading:halted';
const TRADING_HALT_REASON = 'EMERGENCY_FLATTEN';
const TRADING_HALT_TTL_SECONDS = 3600; // 1 hour TTL

// Apply authentication - admin only for emergency controls
router.use(userAuth);
router.use(adminAuth);

/**
 * POST /api/v1/flatten-all
 * Emergency flatten all positions
 * 
 * ⚠️ TIER-1 FIX #4: Sets global halt flag FIRST (before flattening)
 * 
 * Request body (optional):
 * {
 *   reason?: string,  // Optional reason for flatten (default: 'EMERGENCY_FLATTEN')
 *   skipConfirmation?: boolean  // Skip confirmation (for automated calls)
 * }
 * 
 * Response:
 * {
 *   success: boolean,
 *   status: 'FLATTENING_ALL',
 *   count: number,  // Number of positions to flatten
 *   tradingHalted: boolean,
 *   haltKey: string,
 *   haltTTL: number
 * }
 */
router.post('/api/v1/flatten-all', async (req, res) => {
  const startTime = Date.now();
  const reason = req.body?.reason || TRADING_HALT_REASON;
  const userId = req.user?.id || req.user?.username || 'unknown';
  
  try {
    logger.error('⚠️ EMERGENCY FLATTEN-ALL TRIGGERED', {
      reason,
      userId,
      timestamp: new Date().toISOString(),
      ip: req.ip,
      userAgent: req.get('user-agent')
    });
    
    // ⚠️ TIER-1 FIX #4: Set global halt flag FIRST (before flattening positions)
    // This is CRITICAL - Signal Generator checks this flag on every bar
    // Setting it first prevents new signals from being emitted during flatten
    // Use setex for compatibility with ioredis
    await redis.setex(TRADING_HALT_KEY, TRADING_HALT_TTL_SECONDS, TRADING_HALT_REASON);
    
    logger.info('Global trading halt flag set', {
      key: TRADING_HALT_KEY,
      value: TRADING_HALT_REASON,
      ttl: TRADING_HALT_TTL_SECONDS,
      timestamp: new Date().toISOString()
    });
    
    // Get all open positions
    const positions = getPositions();
    const openPositions = positions.filter(pos => {
      const qty = Math.abs(pos.position || 0);
      return qty > 0;
    });
    
    if (!openPositions || openPositions.length === 0) {
      logger.info('No positions to flatten', {
        reason,
        userId
      });
      
      // Log to audit trail
      await logEmergencyFlatten(reason, 0, 0, userId, 'NO_POSITIONS');
      
      return res.json({
        success: true,
        status: 'NO_POSITIONS',
        count: 0,
        tradingHalted: true,
        haltKey: TRADING_HALT_KEY,
        haltTTL: TRADING_HALT_TTL_SECONDS,
        message: 'No positions to flatten. Trading halted.'
      });
    }
    
    // Queue flatten jobs for all positions
    // Note: Using existing emergencyFlatten function which handles order placement
    // In future phases, this could queue jobs to execution queue instead
    const flattenResult = await emergencyFlatten(reason);
    
    // Log to audit trail
    await logEmergencyFlatten(
      reason,
      openPositions.length,
      flattenResult.totalPnL || 0,
      userId,
      'SUCCESS'
    );
    
    const duration = Date.now() - startTime;
    
    logger.error('✅ Emergency flatten-all completed', {
      reason,
      positionsFlattened: openPositions.length,
      totalPnL: flattenResult.totalPnL || 0,
      duration,
      userId
    });
    
    res.json({
      success: true,
      status: 'FLATTENING_ALL',
      count: openPositions.length,
      tradingHalted: true,
      haltKey: TRADING_HALT_KEY,
      haltTTL: TRADING_HALT_TTL_SECONDS,
      positionsFlattened: flattenResult.positionsFlattened || openPositions.length,
      totalPnL: flattenResult.totalPnL || 0,
      duration,
      message: `Emergency flatten-all executed. ${openPositions.length} positions flattened. Trading halted for ${TRADING_HALT_TTL_SECONDS} seconds.`
    });
    
  } catch (error) {
    logger.error('❌ Emergency flatten-all failed', {
      error: error.message,
      stack: error.stack,
      reason,
      userId,
      timestamp: new Date().toISOString()
    });
    
    // CRITICAL: Even if flatten fails, keep halt flag set
    // Better to halt trading than allow new signals during emergency
    try {
      await redis.setex(TRADING_HALT_KEY, TRADING_HALT_TTL_SECONDS, `${TRADING_HALT_REASON}_FAILED`);
      logger.warn('Halt flag kept set after flatten failure', {
        key: TRADING_HALT_KEY,
        value: `${TRADING_HALT_REASON}_FAILED`
      });
    } catch (redisError) {
      logger.error('Failed to set halt flag after flatten failure', {
        error: redisError.message
      });
    }
    
    // Log failure to audit trail
    try {
      await logEmergencyFlatten(reason, 0, 0, userId, 'FAILED', error.message);
    } catch (logError) {
      logger.error('Failed to log emergency flatten failure', {
        error: logError.message
      });
    }
    
    res.status(500).json({
      success: false,
      error: error.message,
      tradingHalted: true, // Still halted even on failure
      haltKey: TRADING_HALT_KEY,
      message: 'Emergency flatten-all failed, but trading remains halted.'
    });
  }
});

/**
 * GET /api/v1/flatten-all/status
 * Get current trading halt status
 * 
 * Response:
 * {
 *   halted: boolean,
 *   reason: string | null,
 *   ttl: number | null,
 *   timestamp: string | null
 * }
 */
router.get('/api/v1/flatten-all/status', async (req, res) => {
  try {
    const haltValue = await redis.get(TRADING_HALT_KEY);
    const ttl = await redis.ttl(TRADING_HALT_KEY);
    
    res.json({
      halted: !!haltValue,
      reason: haltValue || null,
      ttl: ttl > 0 ? ttl : null,
      timestamp: haltValue ? new Date().toISOString() : null
    });
  } catch (error) {
    logger.error('Error getting halt status', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * GET /api/v1/flatten-all/config
 * Get hotkey binding configuration
 * Phase 7.2: Physical Hotkey Binding
 * 
 * Response:
 * {
 *   enabled: boolean,
 *   keybinding: string,
 *   description: string
 * }
 */
router.get('/api/v1/flatten-all/config', async (req, res) => {
  try {
    const configLoader = require('../midas-trade-manager/config/configLoader');
    const hotkeyConfig = configLoader.getHotkeyBindingConfig();
    
    res.json({
      success: true,
      config: hotkeyConfig
    });
  } catch (error) {
    logger.error('Error getting hotkey config', {
      error: error.message
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * POST /api/v1/flatten-all/resume
 * Resume trading (clear halt flag)
 * 
 * Response:
 * {
 *   success: boolean,
 *   message: string
 * }
 */
router.post('/api/v1/flatten-all/resume', async (req, res) => {
  const userId = req.user?.id || req.user?.username || 'unknown';
  
  try {
    await redis.del(TRADING_HALT_KEY);
    
    logger.info('Trading halt flag cleared', {
      key: TRADING_HALT_KEY,
      userId,
      timestamp: new Date().toISOString()
    });
    
    res.json({
      success: true,
      message: 'Trading resumed. Halt flag cleared.'
    });
  } catch (error) {
    logger.error('Error resuming trading', {
      error: error.message,
      userId
    });
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

/**
 * Log emergency flatten to database (audit trail)
 * 
 * @param {string} triggerReason - Reason for flatten
 * @param {number} positionsFlattened - Number of positions flattened
 * @param {number} totalPnL - Total P&L
 * @param {string} userId - User who triggered flatten
 * @param {string} status - Status ('SUCCESS', 'FAILED', 'NO_POSITIONS')
 * @param {string} errorMessage - Error message if failed
 */
async function logEmergencyFlatten(triggerReason, positionsFlattened, totalPnL, userId, status, errorMessage = null) {
  try {
    // Check if table exists, create if not
    const createTableQuery = `
      CREATE TABLE IF NOT EXISTS emergency_flatten_logs (
        id SERIAL PRIMARY KEY,
        trigger_reason VARCHAR(255) NOT NULL,
        positions_flattened INTEGER NOT NULL DEFAULT 0,
        total_pnl DECIMAL(15, 2) DEFAULT 0,
        user_id VARCHAR(255),
        status VARCHAR(50) NOT NULL,
        error_message TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `;
    
    await pool.query(createTableQuery);
    
    const insertQuery = `
      INSERT INTO emergency_flatten_logs (
        trigger_reason, positions_flattened, total_pnl, user_id, status, error_message
      ) VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING id;
    `;
    
    const result = await pool.query(insertQuery, [
      triggerReason,
      positionsFlattened,
      totalPnL,
      userId,
      status,
      errorMessage
    ]);
    
    logger.debug('Emergency flatten logged to database', {
      logId: result.rows[0].id,
      triggerReason,
      positionsFlattened,
      status
    });
  } catch (error) {
    logger.error('Error logging emergency flatten to database', {
      error: error.message,
      stack: error.stack
    });
    // Don't throw - logging failure shouldn't block flatten
  }
}

module.exports = router;

