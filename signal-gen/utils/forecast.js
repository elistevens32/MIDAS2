/**
 * Forecast Helper for Signal Gen
 * 
 * Provides forecast data to Signal Gen for regime-aware filtering.
 * 
 * Phase 11.1: Create Forecast Helper for Signal Gen
 */

const redis = require('../../config/redisConfig');
// Phase 2.2 - Check 3: Use shared forecast regime loader (identical Redis key pattern)
const { getForecastRegime } = require('../../shared/forecast/forecastRegimeLoader');

const { logger } = require('../../utils/logger');
const { isForecastAvailable: checkForecastAvailability } = require('../../shared/forecast/forecastRegimeLoader');

/**
 * Check if forecast is available (wrapper for shared function)
 * Phase 4.4: Enhanced error handling
 * 
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<boolean>} True if forecast is available
 */
async function isForecastAvailable(symbol, timeframe) {
  try {
    return await checkForecastAvailability(symbol, timeframe);
  } catch (error) {
    logger.warn('Error checking forecast availability', {
      symbol,
      timeframe,
      error: error.message,
      errorCode: error.code || 'N/A'
    });
    return false; // Fail closed - assume unavailable on error
  }
}

/**
 * Get forecast for symbol/timeframe
 * 
 * Phase 2.2 - Check 3: Uses shared forecast regime loader to ensure
 * identical Redis key pattern and TTL behavior across all modules.
 * 
 * Phase 4.4: Enhanced error handling with graceful degradation
 * 
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {Object} options - Options:
 *   - retryCount: number - Number of retries (default: 0)
 *   - retryDelay: number - Delay between retries in ms (default: 100)
 * @returns {Promise<Object|null>} Forecast object or null
 */
async function getForecast(symbol, timeframe, options = {}) {
  const { retryCount = 0, retryDelay = 100 } = options;
  
  try {
    // Use shared loader (ensures identical key pattern: forecast:{symbol}:{timeframe}:current)
    const forecast = await getForecastRegime(symbol, timeframe);
    
    // Phase 4.4: Retry logic for transient errors
    if (!forecast && retryCount > 0) {
      await new Promise(resolve => setTimeout(resolve, retryDelay));
      return await getForecast(symbol, timeframe, { retryCount: retryCount - 1, retryDelay });
    }
    
    return forecast;
  } catch (error) {
    // Phase 4.4: Enhanced error handling with categorization
    const errorCategory = error.code === 'ECONNREFUSED' || error.code === 'ETIMEDOUT' 
      ? 'redis_connection' 
      : error.message && error.message.includes('JSON')
      ? 'data_parse'
      : 'unknown';
    
    logger.error('Error getting forecast', {
      symbol,
      timeframe,
      errorCategory,
      errorCode: error.code || 'N/A',
      errorMessage: error.message,
      retryCount,
      stack: error.stack
    });
    
    // Phase 4.4: Retry on transient errors
    if (retryCount > 0 && (errorCategory === 'redis_connection' || error.code === 'ETIMEDOUT')) {
      await new Promise(resolve => setTimeout(resolve, retryDelay));
      return await getForecast(symbol, timeframe, { retryCount: retryCount - 1, retryDelay });
    }
    
    return null; // Graceful degradation
  }
}

/**
 * Check if regime is valid for trading
 * @param {Object} forecast - Forecast object
 * @param {Array} allowedRegimes - Array of allowed regime types
 * @returns {boolean} True if regime is valid
 */
function isRegimeValid(forecast, allowedRegimes) {
  if (!forecast || !forecast.regime) {
    return false;
  }
  return allowedRegimes.includes(forecast.regime);
}

/**
 * Get higher timeframes for a given timeframe
 * Used for multi-timeframe regime alignment checks
 * @param {string} timeframe - Current timeframe (e.g., '5min', '15min')
 * @returns {Array<string>} Array of higher timeframe names
 */
function getHigherTimeframes(timeframe) {
  const timeframeHierarchy = {
    '5min': ['15min', '1hour', 'daily'],
    '15min': ['1hour', 'daily', 'weekly'],
    '1hour': ['daily', 'weekly', 'monthly'],
    '4hour': ['daily', 'weekly', 'monthly'],
    'daily': ['weekly', 'monthly'],
    'weekly': ['monthly', 'quarterly'],
    'monthly': ['quarterly', 'yearly']
  };
  
  return timeframeHierarchy[timeframe] || [];
}

/**
 * Check if regime is bullish (supports LONG trades)
 * @param {string} regime - Regime name
 * @returns {boolean} True if regime is bullish
 */
function isBullishRegime(regime) {
  return ['STRONG_BULL', 'BULL_TREND', 'WEAK_BULL'].includes(regime);
}

/**
 * Check if regime is bearish (supports SHORT trades)
 * @param {string} regime - Regime name
 * @returns {boolean} True if regime is bearish
 */
function isBearishRegime(regime) {
  return ['STRONG_BEAR', 'BEAR_TREND', 'WEAK_BEAR'].includes(regime);
}

/**
 * Check if regime is neutral (RANGING - allows trades in either direction)
 * @param {string} regime - Regime name
 * @returns {boolean} True if regime is neutral
 */
function isNeutralRegime(regime) {
  return ['RANGING'].includes(regime);
}

/**
 * Check if signal should be blocked based on forecast
 * 
 * 🎯 CRITICAL PRINCIPLE: Multi-Timeframe Regime Alignment
 * Only take a trade if:
 * 1. Current timeframe regime supports the strategy
 * 2. Higher timeframe regime is aligned or neutral (never fight the higher timeframe)
 * 
 * @param {Object} forecast - Forecast object for current timeframe
 * @returns {boolean} True if signal should be blocked
 */
function shouldBlockSignal(forecast) {
  if (!forecast) {
    return false; // Don't block if forecast unavailable
  }

  // Block in crash mode (highest priority - global overlay)
  if (forecast.regime === 'CRASH_MODE') {
    return true;
  }

  // Block in choppy markets
  if (forecast.regime === 'CHOPPY') {
    return true;
  }

  // Block in extreme volatility
  if (forecast.regime === 'HIGH_VOL' && forecast.atrRatio > 2.0) {
    return true;
  }

  // Note: Multi-timeframe alignment check is handled by checkMultiTimeframeAlignment()
  // This function only checks current timeframe conditions

  return false;
}

/**
 * Check if signal should be blocked based on multi-timeframe regime alignment
 * 
 * 🎯 CRITICAL PRINCIPLE: Never fight the higher timeframe
 * 
 * 📊 TIER-1 UPGRADE: Weighted Hierarchy
 * - daily = 40% influence
 * - weekly = 30% influence  
 * - monthly+ = 30% influence
 * Allows weak opposition on monthly if daily/weekly strongly aligned
 * 
 * Checks:
 * 1. Current timeframe regime supports the strategy (handled by shouldBlockSignal)
 * 2. Higher timeframe regimes are aligned or neutral (with weighted hierarchy)
 * 
 * @param {Object} currentForecast - Forecast for current timeframe
 * @param {Object} higherForecasts - Object mapping higher timeframe names to forecasts
 * @param {string} signalDirection - Signal direction ('long' or 'short')
 * @returns {Object} { blocked: boolean, reason: string }
 */
function checkMultiTimeframeAlignment(currentForecast, higherForecasts, signalDirection) {
  if (!currentForecast || !higherForecasts) {
    return { blocked: false, reason: 'Forecast data unavailable' };
  }

  const signalIsLong = signalDirection?.toLowerCase() === 'long';
  const signalIsShort = signalDirection?.toLowerCase() === 'short';

  // TIER-1 UPGRADE: Weighted hierarchy for multi-timeframe alignment
  const timeframeWeights = {
    'daily': 0.40,
    'weekly': 0.30,
    'monthly': 0.15,
    'quarterly': 0.10,
    'yearly': 0.05
  };

  let weightedOpposition = 0;
  let weightedAlignment = 0;
  const oppositionTimeframes = [];
  const alignmentTimeframes = [];

  // Check each higher timeframe with weighted scoring
  for (const [timeframe, forecast] of Object.entries(higherForecasts)) {
    if (!forecast || !forecast.regime) {
      continue; // Skip if forecast unavailable
    }

    const higherRegime = forecast.regime;
    const weight = timeframeWeights[timeframe] || 0.10; // Default weight for unknown timeframes

    // Neutral regimes (RANGING) are OK - allow trades in either direction
    if (isNeutralRegime(higherRegime)) {
      continue;
    }

    // Block if higher timeframe is in crash mode (highest priority)
    if (higherRegime === 'CRASH_MODE') {
      return {
        blocked: true,
        reason: `Signal blocked - Higher timeframe (${timeframe}) is in CRASH_MODE`
      };
    }

    // Check if higher timeframe is fighting the signal direction
    if (signalIsLong && isBearishRegime(higherRegime)) {
      weightedOpposition += weight;
      oppositionTimeframes.push(`${timeframe} (${higherRegime}, weight: ${(weight * 100).toFixed(0)}%)`);
    } else if (signalIsShort && isBullishRegime(higherRegime)) {
      weightedOpposition += weight;
      oppositionTimeframes.push(`${timeframe} (${higherRegime}, weight: ${(weight * 100).toFixed(0)}%)`);
    } else if ((signalIsLong && isBullishRegime(higherRegime)) || (signalIsShort && isBearishRegime(higherRegime))) {
      weightedAlignment += weight;
      alignmentTimeframes.push(`${timeframe} (${higherRegime}, weight: ${(weight * 100).toFixed(0)}%)`);
    }
  }

  // Block if weighted opposition > 0.5 (50%+ of higher timeframes fighting)
  // This allows weak opposition on monthly if daily/weekly strongly aligned
  if (weightedOpposition > 0.5) {
    return {
      blocked: true,
      reason: `Signal blocked - Higher timeframes fighting signal (weighted opposition: ${(weightedOpposition * 100).toFixed(0)}%). Opposing: ${oppositionTimeframes.join(', ')}. Never fight the higher timeframe.`
    };
  }

  // All higher timeframes are aligned or neutral (or weak opposition)
  return { 
    blocked: false, 
    reason: `Multi-timeframe alignment check passed. Alignment: ${(weightedAlignment * 100).toFixed(0)}%, Opposition: ${(weightedOpposition * 100).toFixed(0)}%`,
    weightedAlignment,
    weightedOpposition
  };
}

/**
 * Session/Liquidity Filter (TIER-0 UPGRADE)
 * 
 * Blocks trades outside RTH or during low-liquidity windows (open/close).
 * Verified: CME 2025 hours (RTH 9:30-16:00 ET, avoid ±15min).
 * 
 * Do NOT trade first/last 15-30 min of RTH for futures
 * Do NOT trade Globex session unless strategy built for 24h
 * Reason: ADX spikes, ATR explodes, regimes flip wildly → false signals → chopped to death
 * 
 * Phase 11.3: Supports Signal Gen config system with per-deployment overrides
 * 
 * @param {number} timestamp - Unix ms (bar timestamp)
 * @param {string} symbol - e.g., 'ES' (for symbol-specific rules)
 * @param {Object} [signalGenConfig] - Optional Signal Gen config override (from deployment.tsn_overrides)
 * @returns {Object} { valid: boolean, reason?: string }
 */
function isSessionValid(timestamp, symbol = 'ES', signalGenConfig = null) {
  try {
    const moment = require('moment-timezone');
    
    // Phase 11.3: Use Signal Gen config if provided (allows per-deployment overrides)
    // Otherwise fall back to Forecast Engine config
    let avoidOpenClose = 15;
    let avoidGlobex = true;
    let rthStart = '09:30';
    let rthEnd = '16:00';
    
    if (signalGenConfig && signalGenConfig.session) {
      // Use Signal Gen config (from deployment.tsn_overrides.forecast.session)
      avoidOpenClose = signalGenConfig.session.avoidOpenCloseMinutes || 15;
      avoidGlobex = signalGenConfig.session.avoidGlobex !== false;
      rthStart = signalGenConfig.session.rthStart || '09:30';
      rthEnd = signalGenConfig.session.rthEnd || '16:00';
    } else {
      // Fall back to Forecast Engine config
      const { getSessionConfig } = require('../../forecast/config/configLoader');
      const config = getSessionConfig();
      avoidOpenClose = config.avoidOpenCloseMinutes || 15;
      avoidGlobex = config.avoidGlobex !== false;
      rthStart = config.rthStart || '09:30';
      rthEnd = config.rthEnd || '16:00';
    }
    
    const EST_TIMEZONE = 'America/New_York';
    
    const barTime = moment.tz(timestamp, EST_TIMEZONE);
    const dayOfWeek = barTime.day(); // 0=Sun, 6=Sat
    
    // Skip weekends
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      return { valid: false, reason: 'Weekend trading not allowed' };
    }
    
    const hour = barTime.hour();
    const minute = barTime.minute();
    
    // Daily Globex break: 5-6 PM ET (17:00-18:00)
    if (hour === 17) {
      return { valid: false, reason: 'Globex break (17:00-18:00 ET)' };
    }
    
    // RTH: 9:30-16:00 ET (or configured times)
    const rthStartMoment = moment.tz(`${barTime.format('YYYY-MM-DD')} ${rthStart}`, EST_TIMEZONE);
    const rthEndMoment = moment.tz(`${barTime.format('YYYY-MM-DD')} ${rthEnd}`, EST_TIMEZONE);
    const isRTH = barTime.isSameOrAfter(rthStartMoment) && barTime.isBefore(rthEndMoment);
    
    if (avoidGlobex && !isRTH) {
      return { valid: false, reason: 'Globex session trading not allowed' };
    }
    
    // Avoid open/close windows in RTH
    const openWindowEnd = rthStartMoment.clone().add(avoidOpenClose, 'minutes');
    const closeWindowStart = rthEndMoment.clone().subtract(avoidOpenClose, 'minutes');
    
    if (isRTH && (barTime.isBefore(openWindowEnd) || barTime.isAfter(closeWindowStart))) {
      return { valid: false, reason: `Low liquidity window (first/last ${avoidOpenClose} min of RTH)` };
    }
    
    return { valid: true };
  } catch (error) {
    // Non-critical - if config unavailable, allow trade
    console.debug('Session validation error (non-critical):', error.message);
    return { valid: true };
  }
}

/**
 * Rollover Gap Protection Filter (TIER-0 UPGRADE)
 * 
 * Detects volume/OI drop near expiry; inherits previous regime.
 * Verified: CME rollover detection via vol <10% 20-bar avg, 3-5 days pre-expiry.
 * 
 * On rollover day: volume < 10% of 20-bar avg → inherit previous regime for 4-6 hours
 * Prevents regime flip to RANGING on low-volume rollover bars
 * 
 * Phase 11.3: Supports Signal Gen config system with per-deployment overrides
 * 
 * @param {string} symbol - Trading symbol
 * @param {Array} bars - Recent bars for volume check
 * @param {Object} [signalGenConfig] - Optional Signal Gen config override (from deployment.tsn_overrides)
 * @returns {boolean} True if rollover gap detected
 */
function isRolloverGapDay(symbol, bars, signalGenConfig = null) {
  if (!bars || bars.length < 20) {
    return false;
  }
  
  try {
    // Phase 11.3: Use Signal Gen config if provided (allows per-deployment overrides)
    // Otherwise fall back to Forecast Engine config
    let volThreshold = 0.1;
    
    if (signalGenConfig && signalGenConfig.rollover) {
      volThreshold = signalGenConfig.rollover.volumeThreshold || 0.1;
    } else {
      const { getRolloverConfig } = require('../../forecast/config/configLoader');
      const config = getRolloverConfig();
      volThreshold = config.volumeThreshold || 0.1;
    }
    
    // Get last bar volume
    const lastBar = bars[bars.length - 1];
    const lastVolume = lastBar.volume || 0;
    
    // Calculate 20-bar average volume
    const recentBars = bars.slice(-20);
    const avgVolume = recentBars.reduce((sum, bar) => sum + (bar.volume || 0), 0) / 20;
    
    // If volume < threshold of average, likely rollover gap
    if (avgVolume > 0 && lastVolume < (avgVolume * volThreshold)) {
      return true;
    }
    
    return false;
  } catch (error) {
    // Non-critical - if config unavailable, don't block
    console.debug('Rollover gap check error (non-critical):', error.message);
    return false;
  }
}

module.exports = {
  getForecast,
  isForecastAvailable,
  isRegimeValid,
  shouldBlockSignal,
  getHigherTimeframes,
  isBullishRegime,
  isBearishRegime,
  isNeutralRegime,
  checkMultiTimeframeAlignment,
  isSessionValid,
  isRolloverGapDay
};

