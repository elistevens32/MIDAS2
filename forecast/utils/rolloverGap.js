/**
 * Rollover Gap Protection (TIER-0 UPGRADE)
 * 
 * Phase 11.4: Enhanced Rollover Gap Protection for Forecast Engine
 * 
 * Detects volume/OI drop near expiry and inherits previous regime.
 * Verified: CME rollover detection via vol <10% 20-bar avg, 3-5 days pre-expiry.
 * 
 * On rollover day: volume < 10% of 20-bar avg → inherit previous regime for 4-6 hours
 * Prevents regime flip to RANGING on low-volume rollover bars
 * 
 * This is a critical protection that prevents false regime flips during futures contract rollovers.
 */

const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');
const { getRolloverConfig } = require('../config/configLoader');
const { logger } = require('../../utils/logger');

/**
 * Check if rollover gap is detected for a symbol
 * 
 * @param {string} symbol - Active contract symbol (e.g., 'ESM26')
 * @param {Array} bars - Recent bars with volume data
 * @returns {Promise<Object|null>} Rollover gap info or null if not detected
 */
async function detectRolloverGap(symbol, bars) {
  if (!bars || bars.length < 20) {
    return null;
  }
  
  try {
    const config = getRolloverConfig();
    const volThreshold = config.volumeThreshold || 0.1;
    const oiThreshold = config.oiThreshold || 0.5;
    const daysPreExpiry = config.daysPreExpiry || { min: 3, max: 5 };
    
    // Get expiry date from DB (if futures_contracts table exists)
    let expiry = null;
    try {
      const expiryResult = await pool.query(
        'SELECT expiry FROM futures_contracts WHERE symbol = $1 AND is_active = true LIMIT 1',
        [symbol]
      );
      
      if (expiryResult.rows.length > 0) {
        expiry = new Date(expiryResult.rows[0].expiry);
      }
    } catch (error) {
      // Table might not exist yet - non-critical
      logger.debug('futures_contracts table check failed (non-critical):', error.message);
    }
    
    // If expiry available, check if we're in the rollover window (3-5 days pre-expiry)
    if (expiry) {
      const now = new Date();
      const daysToExpiry = (expiry - now) / (1000 * 60 * 60 * 24);
      
      // Only check 3-5 days pre-expiry
      if (daysToExpiry < daysPreExpiry.min || daysToExpiry > daysPreExpiry.max) {
        return null; // Not in rollover window
      }
    }
    
    // Calculate 20-bar average volume
    const recentVols = bars.slice(-21).map(b => b.volume || 0).filter(v => v > 0);
    if (recentVols.length < 20) {
      return null; // Insufficient volume data
    }
    
    const avgVol = recentVols.slice(0, -1).reduce((a, b) => a + b, 0) / 20;
    const currentVol = recentVols[recentVols.length - 1];
    const volDrop = avgVol > 0 && (currentVol / avgVol < volThreshold);
    
    // OI check (if bars have oi field; else skip)
    let oiDrop = false;
    if (bars[0].oi !== undefined) {
      const recentOIs = bars.slice(-21).map(b => b.oi || 0).filter(oi => oi > 0);
      if (recentOIs.length >= 20) {
        const avgOI = recentOIs.slice(0, -1).reduce((a, b) => a + b, 0) / 20;
        const currentOI = recentOIs[recentOIs.length - 1];
        oiDrop = avgOI > 0 && (currentOI / avgOI < oiThreshold);
      }
    }
    
    if (volDrop || oiDrop) {
      const volDropPercent = avgVol > 0 ? (1 - currentVol / avgVol) * 100 : 0;
      logger.warn(`🔄 Rollover gap detected for ${symbol}: Volume drop ${volDropPercent.toFixed(1)}%`);
      
      return {
        detected: true,
        volumeDrop: volDropPercent,
        avgVolume: avgVol,
        currentVolume: currentVol,
        oiDrop: oiDrop,
        expiry: expiry ? expiry.toISOString() : null,
        daysToExpiry: expiry ? (expiry - new Date()) / (1000 * 60 * 60 * 24) : null
      };
    }
    
    return null;
  } catch (error) {
    // Non-critical - log but don't fail
    logger.debug('Rollover gap detection error (non-critical):', error.message);
    return null;
  }
}

/**
 * Get previous forecast for a symbol/timeframe
 * Used to inherit regime during rollover gaps
 * 
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<Object|null>} Previous forecast or null
 */
async function getPreviousForecast(symbol, timeframe) {
  try {
    // Try Redis first (fastest)
    const redisKey = `forecast:${symbol}:${timeframe}:current`;
    const cached = await redis.get(redisKey);
    if (cached) {
      const forecast = JSON.parse(cached);
      // Check if forecast is recent (within inheritHours window)
      const config = getRolloverConfig();
      const inheritHours = config.inheritHours || 6;
      const maxAge = inheritHours * 60 * 60 * 1000; // Convert to ms
      
      if (forecast.updatedAt && (Date.now() - forecast.updatedAt) < maxAge) {
        return forecast;
      }
    }
    
    // Try regime history (Redis)
    const historyKey = `forecast:history:${symbol}:${timeframe}`;
    const historyData = await redis.get(historyKey);
    if (historyData) {
      const history = JSON.parse(historyData);
      if (history.length > 0) {
        // Get most recent regime from history
        const lastRegime = history[history.length - 1];
        return {
          regime: lastRegime.regime,
          adx: lastRegime.adx,
          confidence: lastRegime.confidence,
          updatedAt: lastRegime.timestamp
        };
      }
    }
    
    // Try database (forecast_history table)
    try {
      const dbResult = await pool.query(
        `SELECT regime, adx, confidence, created_at 
         FROM forecast_history 
         WHERE symbol = $1 AND timeframe = $2 
         ORDER BY created_at DESC 
         LIMIT 1`,
        [symbol, timeframe]
      );
      
      if (dbResult.rows.length > 0) {
        const row = dbResult.rows[0];
        return {
          regime: row.regime,
          adx: row.adx,
          confidence: row.confidence,
          updatedAt: new Date(row.created_at).getTime()
        };
      }
    } catch (dbError) {
      // Table might not exist - non-critical
      logger.debug('forecast_history table check failed (non-critical):', dbError.message);
    }
    
    return null;
  } catch (error) {
    logger.debug('Error getting previous forecast (non-critical):', error.message);
    return null;
  }
}

/**
 * Check and handle rollover gap - inherit previous regime if gap detected
 * 
 * Phase 11.4: Enhanced rollover gap protection for Forecast Engine
 * 
 * This function is called in updateForecast() before calculating new forecast.
 * If rollover gap is detected, it returns the previous forecast instead of calculating new one.
 * 
 * @param {string} symbol - Active contract symbol
 * @param {string} timeframe - Timeframe
 * @param {Array} bars - Recent bars for volume check
 * @returns {Promise<Object|null>} Inherited forecast if gap detected, else null
 */
async function checkAndHandleRolloverGap(symbol, timeframe, bars) {
  try {
    // Detect rollover gap
    const gapInfo = await detectRolloverGap(symbol, bars);
    if (!gapInfo || !gapInfo.detected) {
      return null; // No rollover gap detected
    }
    
    // Get previous forecast to inherit
    const previousForecast = await getPreviousForecast(symbol, timeframe);
    if (!previousForecast) {
      logger.warn(`Rollover gap detected for ${symbol}/${timeframe} but no previous forecast available - using RANGING fallback`);
      // Fallback: Force neutral regime
      return {
        symbol,
        timeframe,
        regime: 'RANGING',
        adx: 0,
        plusDI: 0,
        minusDI: 0,
        atrRatio: 1.0,
        confidence: 0,
        updatedAt: Date.now(),
        note: 'ROLLOVER_INHERIT_FALLBACK',
        rolloverGap: gapInfo
      };
    }
    
    // Inherit previous forecast with updated timestamp
    const inheritedForecast = {
      ...previousForecast,
      symbol,
      timeframe,
      updatedAt: Date.now(),
      note: 'ROLLOVER_INHERIT',
      rolloverGap: gapInfo
    };
    
    logger.info(`🔄 Inheriting previous regime for ${symbol}/${timeframe} during rollover gap: ${previousForecast.regime}`);
    
    // Store inherited forecast in Redis (same as normal forecast)
    try {
      const redisKey = `forecast:${symbol}:${timeframe}:current`;
      const cacheConfig = require('../config/configLoader').getCacheConfig();
      await redis.set(redisKey, JSON.stringify(inheritedForecast), 'EX', cacheConfig.forecastTTL);
    } catch (redisError) {
      logger.warn(`Redis write failed for inherited forecast ${symbol}/${timeframe}:`, redisError.message);
    }
    
    return inheritedForecast;
  } catch (error) {
    logger.error('Error checking rollover gap (non-critical):', {
      symbol,
      timeframe,
      error: error.message
    });
    // Non-critical - return null to continue with normal forecast calculation
    return null;
  }
}

module.exports = {
  detectRolloverGap,
  getPreviousForecast,
  checkAndHandleRolloverGap
};

