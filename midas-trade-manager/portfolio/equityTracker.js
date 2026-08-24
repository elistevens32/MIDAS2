/**
 * Equity Tracker
 * Phase 4.3: Portfolio State Management
 * 
 * Tracks equity curve and calculates peak equity.
 * 
 * Features:
 * - Records equity to Redis sorted set (for fast lookups)
 * - Stores equity data in database (for long-term analysis)
 * - Calculates peak equity (30-day rolling)
 * - Calculates ATR of equity curve (for volatility-scaled daily loss limit)
 * 
 * TIER-2 FIX #6: Calculates 20-day ATR of equity curve for volatility-scaled daily loss limit
 */

const { logger } = require('../../utils/logger');
const { getLiveEquity } = require('../../ibkr/monitoring');
const { getEquityTrackingConfig } = require('../config/configLoader');
const { recordEquity, getPeakEquity, calculateDrawdown } = require('../risk/drawdownHalt');
const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');

// Redis keys (matching drawdownHalt.js)
const EQUITY_CURVE_KEY = 'midas:equity:curve';
const PEAK_EQUITY_KEY = 'midas:equity:peak';

/**
 * Calculate ATR (Average True Range) of equity curve
 * Used for volatility-scaled daily loss limit (TIER-2 FIX #6)
 * 
 * @param {number} period - ATR period (default: 20 days)
 * @returns {Promise<number>} ATR value
 */
async function calculateEquityATR(period = 20) {
  try {
    const now = Date.now();
    const lookbackMs = period * 24 * 60 * 60 * 1000; // period days in milliseconds
    const startTimestamp = now - lookbackMs;
    
    // Get equity values from Redis sorted set
    const equityValues = await redis.zrangebyscore(
      EQUITY_CURVE_KEY,
      startTimestamp,
      now,
      'WITHSCORES'
    );
    
    if (!equityValues || equityValues.length < period) {
      logger.warn('Insufficient equity data for ATR calculation', {
        required: period,
        available: equityValues ? equityValues.length / 2 : 0
      });
      return 0;
    }
    
    // Extract equity values and calculate true ranges
    const equityPoints = [];
    for (let i = 0; i < equityValues.length; i += 2) {
      const member = equityValues[i];
      if (member && typeof member === 'string') {
        const parts = member.split(':');
        if (parts.length >= 2) {
          const equity = parseFloat(parts[parts.length - 1]);
          if (!isNaN(equity)) {
            equityPoints.push(equity);
          }
        }
      }
    }
    
    if (equityPoints.length < 2) {
      return 0;
    }
    
    // Calculate True Range for each period
    // True Range = |currentEquity - previousEquity|
    const trueRanges = [];
    for (let i = 1; i < equityPoints.length; i++) {
      const tr = Math.abs(equityPoints[i] - equityPoints[i - 1]);
      trueRanges.push(tr);
    }
    
    // Calculate ATR as average of true ranges
    if (trueRanges.length === 0) {
      return 0;
    }
    
    const atr = trueRanges.reduce((sum, tr) => sum + tr, 0) / trueRanges.length;
    
    return atr;
    
  } catch (error) {
    logger.error('Error calculating equity ATR', {
      period,
      error: error.message,
      stack: error.stack
    });
    return 0;
  }
}

/**
 * Get equity curve data
 * 
 * @param {number} lookbackDays - Number of days to look back (default: 30)
 * @returns {Promise<Array>} Array of equity points: [{ timestamp, equity }]
 */
async function getEquityCurve(lookbackDays = 30) {
  try {
    const now = Date.now();
    const lookbackMs = lookbackDays * 24 * 60 * 60 * 1000;
    const startTimestamp = now - lookbackMs;
    
    // Get equity values from Redis sorted set
    const equityValues = await redis.zrangebyscore(
      EQUITY_CURVE_KEY,
      startTimestamp,
      now,
      'WITHSCORES'
    );
    
    const curve = [];
    for (let i = 0; i < equityValues.length; i += 2) {
      const member = equityValues[i];
      const timestamp = parseInt(equityValues[i + 1]);
      
      if (member && typeof member === 'string' && !isNaN(timestamp)) {
        const parts = member.split(':');
        if (parts.length >= 2) {
          const equity = parseFloat(parts[parts.length - 1]);
          if (!isNaN(equity)) {
            curve.push({
              timestamp,
              equity
            });
          }
        }
      }
    }
    
    return curve.sort((a, b) => a.timestamp - b.timestamp);
    
  } catch (error) {
    logger.error('Error getting equity curve', {
      lookbackDays,
      error: error.message
    });
    return [];
  }
}

/**
 * Store equity snapshot in database
 * Stores daily equity snapshots for long-term analysis
 * 
 * @param {number} equity - Current equity value
 * @param {number} [timestamp] - Timestamp (default: now)
 * @returns {Promise<void>}
 */
async function storeEquitySnapshot(equity, timestamp = null) {
  try {
    const ts = timestamp || Date.now();
    const date = new Date(ts);
    
    // Store daily snapshot (one per day)
    const query = `
      INSERT INTO portfolio_equity_snapshots (
        equity,
        peak_equity,
        drawdown,
        snapshot_date,
        created_at
      ) VALUES ($1, $2, $3, $4, NOW())
      ON CONFLICT (snapshot_date) DO UPDATE SET
        equity = EXCLUDED.equity,
        peak_equity = EXCLUDED.peak_equity,
        drawdown = EXCLUDED.drawdown,
        updated_at = NOW()
    `;
    
    // Get peak equity for this date
    const peakEquity = await getPeakEquity(30);
    const drawdown = peakEquity > 0 ? calculateDrawdown(equity, peakEquity) : 0;
    
    // Use date only (no time) for daily snapshots
    const snapshotDate = date.toISOString().split('T')[0]; // YYYY-MM-DD
    
    await pool.query(query, [
      equity,
      peakEquity,
      drawdown,
      snapshotDate
    ]);
    
    logger.debug('Equity snapshot stored in database', {
      equity,
      peakEquity,
      drawdown,
      date: snapshotDate
    });
    
  } catch (error) {
    // Table might not exist - log warning but don't fail
    if (error.message && error.message.includes('does not exist')) {
      logger.debug('portfolio_equity_snapshots table does not exist - skipping database storage', {
        error: error.message
      });
    } else {
      logger.warn('Error storing equity snapshot in database', {
        error: error.message
      });
    }
  }
}

/**
 * Update equity
 * Records equity to Redis sorted set and optionally stores in database
 * 
 * @param {number} [newEquity] - Equity value (if not provided, fetches from IBKR)
 * @param {Object} [options] - Options:
 *   {
 *     storeInDatabase: boolean,  // Store daily snapshot in database (default: true)
 *     forceUpdate: boolean       // Force update even if equity hasn't changed (default: false)
 *   }
 * @returns {Promise<Object>} Update result:
 *   {
 *     equity: number,
 *     peakEquity: number,
 *     drawdown: number,
 *     timestamp: number
 *   }
 */
async function updateEquity(newEquity = null, options = {}) {
  try {
    const config = getEquityTrackingConfig();
    const updateInterval = config.updateIntervalSeconds || 60;
    const storeInDatabase = options.storeInDatabase !== false; // Default to true
    
    // Get equity value
    const equity = newEquity !== null ? newEquity : getLiveEquity();
    
    if (!equity || equity <= 0) {
      logger.warn('Invalid equity value for tracking', { equity });
      return {
        equity: 0,
        peakEquity: 0,
        drawdown: 0,
        timestamp: Date.now()
      };
    }
    
    // Record to Redis sorted set (uses recordEquity from drawdownHalt)
    await recordEquity(equity);
    
    // Get peak equity
    const peakEquity = await getPeakEquity(30);
    
    // Calculate drawdown
    const drawdown = peakEquity > 0 ? calculateDrawdown(equity, peakEquity) : 0;
    
    // Store daily snapshot in database (if enabled)
    if (storeInDatabase) {
      await storeEquitySnapshot(equity);
    }
    
    logger.debug('Equity updated', {
      equity,
      peakEquity,
      drawdown: (drawdown * 100).toFixed(2) + '%',
      timestamp: Date.now()
    });
    
    return {
      equity,
      peakEquity,
      drawdown,
      drawdownPercent: drawdown * 100,
      timestamp: Date.now()
    };
    
  } catch (error) {
    logger.error('Error updating equity', {
      error: error.message,
      stack: error.stack
    });
    
    return {
      equity: 0,
      peakEquity: 0,
      drawdown: 0,
      timestamp: Date.now()
    };
  }
}

/**
 * Initialize equity tracking
 * Sets up periodic equity recording
 * Should be called when Trade Manager starts
 * 
 * @param {number} [intervalSeconds] - Recording interval in seconds (default: 60)
 * @returns {NodeJS.Timeout} Interval timer (can be cleared if needed)
 */
function initializeEquityTracking(intervalSeconds = 60) {
  // Record initial equity
  updateEquity().catch(err => {
    logger.error('Error recording initial equity', { error: err.message });
  });
  
  // Set up periodic recording
  const intervalMs = intervalSeconds * 1000;
  const timer = setInterval(() => {
    updateEquity().catch(err => {
      logger.error('Error recording equity in periodic task', { error: err.message });
    });
  }, intervalMs);
  
  logger.info('Equity tracking initialized', {
    intervalSeconds,
    equityCurveKey: EQUITY_CURVE_KEY,
    peakEquityKey: PEAK_EQUITY_KEY
  });
  
  return timer;
}

/**
 * Get equity statistics
 * Returns comprehensive equity statistics for analysis
 * 
 * @param {number} [lookbackDays] - Number of days to analyze (default: 30)
 * @returns {Promise<Object>} Equity statistics:
 *   {
 *     currentEquity: number,
 *     peakEquity: number,
 *     drawdown: number,
 *     equityATR: number,
 *     curveLength: number,
 *     firstEquity: number,
 *     lastEquity: number,
 *     equityChange: number,
 *     equityChangePercent: number
 *   }
 */
async function getEquityStatistics(lookbackDays = 30) {
  try {
    const curve = await getEquityCurve(lookbackDays);
    const currentEquity = getLiveEquity();
    const peakEquity = await getPeakEquity(lookbackDays);
    
    // Use last equity from curve if current equity is 0 (IBKR not connected)
    const effectiveEquity = currentEquity > 0 ? currentEquity : (curve.length > 0 ? curve[curve.length - 1].equity : 0);
    const drawdown = peakEquity > 0 && effectiveEquity > 0 ? calculateDrawdown(effectiveEquity, peakEquity) : 0;
    const equityATR = await calculateEquityATR(20);
    
    if (curve.length === 0) {
      return {
        currentEquity: effectiveEquity,
        peakEquity: peakEquity || effectiveEquity,
        drawdown: 0,
        drawdownPercent: 0,
        equityATR: 0,
        curveLength: 0,
        firstEquity: effectiveEquity,
        lastEquity: effectiveEquity,
        equityChange: 0,
        equityChangePercent: 0
      };
    }
    
    const firstEquity = curve[0].equity;
    const lastEquity = curve[curve.length - 1].equity;
    const equityChange = lastEquity - firstEquity;
    const equityChangePercent = firstEquity > 0 ? (equityChange / firstEquity) * 100 : 0;
    
    return {
      currentEquity: effectiveEquity,
      peakEquity,
      drawdown,
      drawdownPercent: drawdown * 100,
      equityATR,
      curveLength: curve.length,
      firstEquity,
      lastEquity,
      equityChange,
      equityChangePercent
    };
    
  } catch (error) {
    logger.error('Error getting equity statistics', {
      lookbackDays,
      error: error.message
    });
    
    return {
      currentEquity: 0,
      peakEquity: 0,
      drawdown: 0,
      drawdownPercent: 0,
      equityATR: 0,
      curveLength: 0,
      firstEquity: 0,
      lastEquity: 0,
      equityChange: 0,
      equityChangePercent: 0
    };
  }
}

module.exports = {
  updateEquity,
  initializeEquityTracking,
  getEquityCurve,
  getEquityStatistics,
  calculateEquityATR,
  storeEquitySnapshot
};

