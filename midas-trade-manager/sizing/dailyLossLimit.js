/**
 * Daily Loss Limit
 * Phase 3.3: Position Sizing & Pyramiding
 * 
 * Volatility-scaled daily loss limit enforcement.
 * 
 * ⚠️ CRITICAL FIX: Make daily loss limit volatility-scaled (not static %)
 * On a $10M account, -2% is fine. On a $500k account it's a rounding error.
 * Need volatility-adjusted limits using ATR of equity curve.
 * 
 * TIER-2 FIX #6: Equity curve tracker → 20-day ATR → volatility-scaled daily loss limit
 */

const { logger } = require('../../utils/logger');
const { getTodayPnL, getLiveEquity } = require('../../ibkr/monitoring');
const { getDailyLossLimitConfig } = require('../config/configLoader');
const redis = require('../../config/redisConfig');

// Redis key for equity curve (same as drawdownHalt.js)
const EQUITY_CURVE_KEY = 'midas:equity:curve';

/**
 * Get equity curve from Redis sorted set
 * 
 * @param {number} lookbackDays - Number of days to look back (default: 30)
 * @returns {Promise<Array<number>>} Array of equity values (sorted by timestamp)
 */
async function getEquityCurve(lookbackDays = 30) {
  try {
    const now = Date.now();
    const lookbackMs = lookbackDays * 24 * 60 * 60 * 1000;
    const startTimestamp = now - lookbackMs;
    
    // Get all equity values in the lookback period from sorted set
    const equityValues = await redis.zrangebyscore(
      EQUITY_CURVE_KEY,
      startTimestamp,
      now,
      'WITHSCORES'
    );
    
    if (!equityValues || equityValues.length === 0) {
      logger.debug('No equity curve data available', {
        lookbackDays,
        key: EQUITY_CURVE_KEY
      });
      return [];
    }
    
    // Extract equity values from members (format: timestamp:equity)
    // WITHSCORES returns: [member1, score1, member2, score2, ...]
    // Members are in format: timestamp:equity
    const equityArray = [];
    for (let i = 0; i < equityValues.length; i += 2) {
      const member = equityValues[i]; // Format: "timestamp:equity"
      if (member && typeof member === 'string') {
        // Extract equity value from member (format: timestamp:equity)
        const parts = member.split(':');
        if (parts.length >= 2) {
          const equity = parseFloat(parts[parts.length - 1]); // Get last part (equity)
          if (!isNaN(equity) && equity > 0) {
            equityArray.push(equity);
          }
        }
      }
    }
    
    return equityArray;
  } catch (error) {
    logger.error('Error getting equity curve', {
      lookbackDays,
      error: error.message,
      stack: error.stack
    });
    return [];
  }
}

/**
 * Calculate ATR (Average True Range) of equity curve
 * 
 * For equity curve, we only have equity values (not high/low), so we calculate
 * ATR based on the absolute change in equity values.
 * 
 * @param {Array<number>} equityValues - Array of equity values
 * @param {number} period - Period for ATR calculation (default: 20)
 * @returns {number | null} ATR value or null if insufficient data
 */
function calculateEquityATR(equityValues, period = 20) {
  try {
    if (!Array.isArray(equityValues) || equityValues.length < period + 1) {
      logger.debug('Insufficient equity data for ATR calculation', {
        dataPoints: equityValues?.length || 0,
        required: period + 1
      });
      return null;
    }

    // Calculate True Range for equity curve
    // Since we only have equity values (no high/low), we use:
    // TR = |equity[i] - equity[i-1]| (absolute change)
    const trueRanges = [];
    for (let i = 1; i < equityValues.length; i++) {
      const tr = Math.abs(equityValues[i] - equityValues[i - 1]);
      trueRanges.push(tr);
    }

    if (trueRanges.length < period) {
      return null;
    }

    // Calculate ATR using Wilder's smoothing method
    // First ATR value is simple average of first 'period' TRs
    let sumTR = 0;
    for (let i = 0; i < period; i++) {
      sumTR += trueRanges[i];
    }
    let atr = sumTR / period;

    // Subsequent ATR values use Wilder's smoothing
    for (let i = period; i < trueRanges.length; i++) {
      atr = (atr * (period - 1) + trueRanges[i]) / period;
    }

    return atr;
  } catch (error) {
    logger.error('Error calculating equity ATR', {
      dataPoints: equityValues?.length || 0,
      period,
      error: error.message
    });
    return null;
  }
}

/**
 * Calculate volatility-scaled daily loss limit
 * 
 * @param {number} equityATR - ATR of equity curve
 * @param {Object} config - Daily loss limit configuration
 * @returns {Object} { softHaltLimit, hardHaltLimit, multiplier }
 */
function calculateVolatilityScaledLimit(equityATR, config) {
  if (!equityATR || equityATR <= 0) {
    // Fallback to static percentage if ATR unavailable
    const currentEquity = getLiveEquity();
    const fallbackLimit = currentEquity * (config.multiplier / 100); // Convert multiplier to percentage
    
    logger.warn('Equity ATR unavailable, using fallback static limit', {
      equityATR,
      currentEquity,
      fallbackLimit
    });
    
    return {
      softHaltLimit: fallbackLimit * config.softHaltMultiplier,
      hardHaltLimit: fallbackLimit * config.hardHaltMultiplier,
      multiplier: config.multiplier,
      method: 'static_fallback'
    };
  }

  // Volatility-scaled limit: multiplier × equityATR
  const baseLimit = config.multiplier * equityATR;
  
  return {
    softHaltLimit: baseLimit * config.softHaltMultiplier,
    hardHaltLimit: baseLimit * config.hardHaltMultiplier,
    multiplier: config.multiplier,
    method: 'volatility_scaled'
  };
}

/**
 * Check daily loss limit
 * 
 * @param {Object} portfolioState - Portfolio state (optional): { equity, dailyPnL, ... }
 * @returns {Promise<Object>} { allowed: boolean, reason: string, dailyPnL: number, maxDailyLoss: number, equityATR: number, action: string }
 */
async function checkDailyLossLimit(portfolioState = null) {
  try {
    const config = getDailyLossLimitConfig();

    // Check if daily loss limit is enabled
    if (!config.enabled) {
      return {
        allowed: true,
        reason: 'DAILY_LOSS_LIMIT_DISABLED',
        dailyPnL: 0,
        maxDailyLoss: 0,
        equityATR: null,
        action: 'ALLOW'
      };
    }

    // Get daily P&L (from portfolioState or IBKR monitoring)
    let dailyPnL;
    if (portfolioState && portfolioState.dailyPnL !== undefined) {
      dailyPnL = portfolioState.dailyPnL;
    } else {
      dailyPnL = getTodayPnL();
    }

    // Get equity curve for ATR calculation
    const equityCurve = await getEquityCurve(30); // Get 30 days of data (need at least 20 for ATR)
    
    // Calculate equity ATR
    const equityATR = calculateEquityATR(equityCurve, config.equityATR.period);
    
    // Calculate volatility-scaled daily loss limits
    const limits = calculateVolatilityScaledLimit(equityATR, config);
    
    // Determine action based on daily P&L
    let allowed = true;
    let reason = 'ALLOWED';
    let action = 'ALLOW';
    
    // Daily P&L is negative (loss), so we compare absolute values
    const absDailyPnL = Math.abs(dailyPnL);
    
    if (dailyPnL < 0 && absDailyPnL >= limits.hardHaltLimit) {
      // Emergency halt: Daily P&L < -hardHaltLimit (e.g., -2x ATR)
      allowed = false;
      action = 'HARD_HALT';
      reason = `EMERGENCY_HALT: Daily P&L (${dailyPnL.toFixed(2)}) exceeds hard halt limit (${limits.hardHaltLimit.toFixed(2)})`;
    } else if (dailyPnL < 0 && absDailyPnL >= limits.softHaltLimit) {
      // Soft halt: Daily P&L < -softHaltLimit (e.g., -1x ATR)
      allowed = false;
      action = 'SOFT_HALT';
      reason = `SOFT_HALT: Daily P&L (${dailyPnL.toFixed(2)}) exceeds soft halt limit (${limits.softHaltLimit.toFixed(2)})`;
    } else if (dailyPnL < 0) {
      // Loss but within limits
      allowed = true;
      action = 'ALLOW';
      reason = `ALLOWED: Daily P&L (${dailyPnL.toFixed(2)}) within limits (soft: ${limits.softHaltLimit.toFixed(2)}, hard: ${limits.hardHaltLimit.toFixed(2)})`;
    } else {
      // Profit or breakeven
      allowed = true;
      action = 'ALLOW';
      reason = `ALLOWED: Daily P&L is positive (${dailyPnL.toFixed(2)})`;
    }

    logger.debug('Daily loss limit check', {
      dailyPnL,
      equityATR,
      softHaltLimit: limits.softHaltLimit,
      hardHaltLimit: limits.hardHaltLimit,
      allowed,
      action,
      method: limits.method
    });

    return {
      allowed,
      reason,
      dailyPnL,
      maxDailyLoss: limits.hardHaltLimit,
      softHaltLimit: limits.softHaltLimit,
      hardHaltLimit: limits.hardHaltLimit,
      equityATR,
      equityCurveDataPoints: equityCurve.length,
      action,
      method: limits.method
    };
  } catch (error) {
    logger.error('Error checking daily loss limit', {
      error: error.message,
      stack: error.stack
    });
    
    // Fail closed on error - safer to halt than allow
    return {
      allowed: false,
      reason: 'ERROR',
      dailyPnL: 0,
      maxDailyLoss: 0,
      equityATR: null,
      action: 'ERROR_HALT',
      error: error.message
    };
  }
}

module.exports = {
  checkDailyLossLimit,
  getEquityCurve,
  calculateEquityATR,
  calculateVolatilityScaledLimit
};

