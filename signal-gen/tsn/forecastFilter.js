/**
 * Forecast Filter (TSN Filter)
 * 
 * Checks market regime/forecast and blocks signals in invalid regimes.
 * Integrates Forecast Engine with Signal Gen via TSN filter system.
 * 
 * Phase 11.2: Integrate Forecast Filter into TSN System
 * 
 * 🎯 CRITICAL PRINCIPLE: Multi-Timeframe Regime Alignment
 * Only take a trade if:
 * 1. Current timeframe regime supports the strategy
 * 2. Higher timeframe regime is aligned or neutral (never fight the higher timeframe)
 * 
 * 🔥 TIER-0 UPGRADES:
 * - Session/Liquidity filter (most overlooked killer in 2025)
 * - Rollover gap protection
 * - VIX Term Structure Overlay (contango collapse detection)
 */

const { 
  getForecast, 
  shouldBlockSignal, 
  getHigherTimeframes,
  checkMultiTimeframeAlignment,
  isSessionValid,
  isRolloverGapDay
} = require('../utils/forecast');
const { logger } = require('../../utils/logger');

/**
 * Check forecast filter for deployment (multi-timeframe regime alignment)
 * 
 * Implements the pro trader principle:
 * - Current timeframe must support the strategy
 * - Higher timeframes must be aligned or neutral
 * - Never fight the higher timeframe
 * 
 * 🔥 TIER-0 UPGRADES:
 * - Session/Liquidity filter (most overlooked killer in 2025)
 * - Rollover gap protection
 * - VIX Term Structure Overlay (contango collapse detection)
 * 
 * Phase 11.3: Supports Signal Gen config system with per-deployment overrides
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} timeframe - Timeframe (e.g., '5min', '15min')
 * @param {string} [signalDirection] - Signal direction ('long' or 'short') - optional, used for multi-timeframe check
 * @param {number} [barTimestamp] - Bar timestamp for session/rollover checks
 * @param {Array} [bars] - Recent bars for rollover gap detection
 * @param {Object} [tsnConfig] - Optional TSN config (from tsnManager.getTsnConfig()) for per-deployment overrides
 * @returns {Promise<Object>} TSN filter result { blocked: boolean, reason: string, filterName: string, regime?: string }
 */
async function checkForecastFilter(symbol, timeframe, signalDirection = null, barTimestamp = null, bars = null, tsnConfig = null) {
  try {
    // Phase 11.3: Check if forecast filter is enabled (allows per-deployment disable)
    if (tsnConfig && tsnConfig.forecast && tsnConfig.forecast.enabled === false) {
      return {
        blocked: false,
        reason: 'Forecast filter disabled for this deployment',
        filterName: 'FORECAST'
      };
    }
    
    // Phase 11.3: Extract forecast config for session/rollover overrides
    const forecastConfig = tsnConfig && tsnConfig.forecast ? tsnConfig.forecast : null;
    
    // 🔥 TIER-0 UPGRADE: Session/Liquidity Filter (most overlooked killer in 2025)
    if (barTimestamp) {
      const sessionCheck = isSessionValid(barTimestamp, symbol, forecastConfig);
      if (!sessionCheck || !sessionCheck.valid) {
        return {
          blocked: true,
          reason: `Signal blocked - ${sessionCheck.reason}`,
          filterName: 'FORECAST_SESSION',
          sessionBlocked: true
        };
      }
    }
    
    // 🔥 TIER-0 UPGRADE: Rollover Gap Protection
    if (bars && isRolloverGapDay(symbol, bars, forecastConfig)) {
      // On rollover day, inherit previous regime (handled in engine.js)
      // But block new signals during rollover gap
      return {
        blocked: true,
        reason: 'Signal blocked - Rollover gap detected (volume < 10% of 20-bar avg)',
        filterName: 'FORECAST_ROLLOVER',
        rolloverGap: true
      };
    }
    
    // STEP 1: Check current timeframe forecast
    // Phase 4.4: Enhanced error handling with retry logic
    let currentForecast;
    try {
      currentForecast = await getForecast(symbol, timeframe, {
        retryCount: 1,
        retryDelay: 100
      });
    } catch (error) {
      // Phase 4.4: Enhanced error logging
      logger.warn('Error getting forecast for filter check - graceful degradation', {
        symbol,
        timeframe,
        errorCategory: error.code === 'ECONNREFUSED' ? 'redis_unavailable' : 'forecast_error',
        errorCode: error.code || 'N/A',
        errorMessage: error.message,
        action: 'Allowing signal (fail-open behavior)'
      });
      // Forecast unavailable - don't block (graceful degradation)
      return {
        blocked: false,
        reason: `Forecast unavailable (${error.message}) - allowing signal`,
        filterName: 'FORECAST',
        errorCategory: error.code === 'ECONNREFUSED' ? 'redis_unavailable' : 'forecast_error'
      };
    }
    
    if (!currentForecast) {
      // Forecast unavailable - don't block (graceful degradation)
      logger.debug('Forecast unavailable for forecast filter check', {
        symbol,
        timeframe,
        reason: 'Forecast key does not exist or expired'
      });
      return {
        blocked: false,
        reason: 'Forecast unavailable - allowing signal',
        filterName: 'FORECAST'
      };
    }
    
    // 🔥 TIER-0 UPGRADE: VIX Term Structure Overlay (check before other regimes)
    // Catches contango collapse (VX spread > 8 points) even when spot VIX is moderate
    try {
      const { getVixTermStructure, isVixTermStructureCrash } = require('../../forecast/utils/vix');
      const termData = await getVixTermStructure();
      if (termData && isVixTermStructureCrash(termData)) {
        // Phase 4.1: Track regime block
        const prometheusMetrics = require('../monitoring/prometheusMetrics');
        prometheusMetrics.incrementRegimeBlock('CRASH_MODE', 'forecast');
        
        return {
          blocked: true,
          reason: `Signal blocked - VIX Term Structure Contango Collapse detected (spread: ${termData.contango?.toFixed(2) || 'N/A'} points). Forcing CRASH_MODE.`,
          filterName: 'FORECAST_VIX_TERM',
          regime: 'CRASH_MODE',
          vixTermStructure: termData
        };
      }
    } catch (error) {
      // VIX term structure check failed - non-critical, continue with other checks
      logger.debug('VIX term structure check failed (non-critical):', error.message);
    }
    
    // STEP 2: Check if current timeframe regime blocks the signal
    const shouldBlock = shouldBlockSignal(currentForecast);
    
    if (shouldBlock) {
      // Phase 4.1: Track regime block
      const prometheusMetrics = require('../monitoring/prometheusMetrics');
      prometheusMetrics.incrementRegimeBlock(currentForecast.regime || 'unknown', 'forecast');
      
      return {
        blocked: true,
        reason: `Signal blocked - Current timeframe (${timeframe}) regime: ${currentForecast.regime}`,
        filterName: 'FORECAST',
        regime: currentForecast.regime,
        timeframe: timeframe,
        adx: currentForecast.adx,
        atrRatio: currentForecast.atrRatio,
        vix: currentForecast.vix
      };
    }
    
    // STEP 3: Check multi-timeframe alignment (if signal direction is known)
    if (signalDirection) {
      const higherTimeframes = getHigherTimeframes(timeframe);
      
      if (higherTimeframes.length > 0) {
        // Fetch forecasts for all higher timeframes
        const higherForecasts = {};
        for (const higherTF of higherTimeframes) {
          const higherForecast = await getForecast(symbol, higherTF);
          if (higherForecast) {
            higherForecasts[higherTF] = higherForecast;
          }
        }
        
        // Check multi-timeframe alignment
        const alignmentCheck = checkMultiTimeframeAlignment(
          currentForecast,
          higherForecasts,
          signalDirection
        );
        
        if (alignmentCheck.blocked) {
          return {
            blocked: true,
            reason: alignmentCheck.reason,
            filterName: 'FORECAST',
            regime: currentForecast.regime,
            timeframe: timeframe,
            higherTimeframes: Object.keys(higherForecasts),
            signalDirection: signalDirection
          };
        }
      }
    }
    
    // All checks passed
    return {
      blocked: false,
      reason: `Forecast check passed - Current regime: ${currentForecast.regime}${signalDirection ? `, Multi-timeframe alignment: OK` : ''}`,
      filterName: 'FORECAST',
      regime: currentForecast.regime,
      timeframe: timeframe
    };
    
  } catch (error) {
    logger.error('Error checking forecast filter', {
      symbol,
      timeframe,
      error: error.message,
      stack: error.stack
    });
    // Fail open - don't block on errors
    return {
      blocked: false,
      reason: `Forecast filter error: ${error.message}`,
      filterName: 'FORECAST'
    };
  }
}

module.exports = {
  checkForecastFilter
};

