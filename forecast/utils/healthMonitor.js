/**
 * Forecast Health Monitor (TIER-2 Enhancement #7)
 * 
 * Detects when Forecast Engine is stale across all symbols/timeframes.
 * Checks last update timestamp for each forecast.
 * 
 * Alert: If any forecast > 10 minutes old, log warning
 * Prevents silent failures
 * 
 * Phase 9: Forecast Health Monitor
 */

const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');
const { getActiveInstruments } = require('./symbols');
const { TIMEFRAMES } = require('../config/timeframes');

const STALE_THRESHOLD_MS = 10 * 60 * 1000; // 10 minutes
const HEALTH_CHECK_INTERVAL_MS = 60 * 1000; // Check every minute

/**
 * Check health of all forecasts
 * @returns {Promise<Object>} Health status object
 */
async function checkForecastHealth() {
  try {
    const instruments = await getActiveInstruments();
    const symbols = instruments.map(inst => inst.root || inst.symbol);
    
    const healthStatus = {
      timestamp: Date.now(),
      totalForecasts: 0,
      staleForecasts: [],
      healthyForecasts: [],
      missingForecasts: [],
      symbols: symbols.length,
      timeframes: TIMEFRAMES.length
    };

    // Check each symbol/timeframe combination
    for (const symbol of symbols) {
      for (const timeframe of TIMEFRAMES) {
        const key = `forecast:${symbol}:${timeframe.name}:current`;
        
        try {
          const data = await redis.get(key);
          
          if (!data) {
            healthStatus.missingForecasts.push({
              symbol,
              timeframe: timeframe.name
            });
            continue;
          }

          const forecast = JSON.parse(data);
          healthStatus.totalForecasts++;

          const age = Date.now() - (forecast.updatedAt || 0);
          
          if (age > STALE_THRESHOLD_MS) {
            healthStatus.staleForecasts.push({
              symbol,
              timeframe: timeframe.name,
              age: Math.round(age / 1000 / 60), // Age in minutes
              lastUpdated: forecast.updatedAt
            });
          } else {
            healthStatus.healthyForecasts.push({
              symbol,
              timeframe: timeframe.name,
              age: Math.round(age / 1000 / 60) // Age in minutes
            });
          }
        } catch (error) {
          logger.warn('Error checking forecast health:', {
            symbol,
            timeframe: timeframe.name,
            error: error.message
          });
        }
      }
    }

    // Log warnings for stale forecasts
    if (healthStatus.staleForecasts.length > 0) {
      logger.warn('⚠️ Forecast Health Check: Stale forecasts detected', {
        staleCount: healthStatus.staleForecasts.length,
        staleForecasts: healthStatus.staleForecasts.map(f => 
          `${f.symbol}/${f.timeframe} (${f.age} min old)`
        )
      });
    }

    // Log info for healthy status
    if (healthStatus.staleForecasts.length === 0 && healthStatus.missingForecasts.length === 0) {
      logger.debug('✅ Forecast Health Check: All forecasts healthy', {
        totalForecasts: healthStatus.totalForecasts,
        symbols: healthStatus.symbols,
        timeframes: healthStatus.timeframes
      });
    }

    return healthStatus;
  } catch (error) {
    logger.error('Error checking forecast health:', {
      error: error.message,
      stack: error.stack
    });
    
    return {
      timestamp: Date.now(),
      error: error.message,
      totalForecasts: 0,
      staleForecasts: [],
      healthyForecasts: [],
      missingForecasts: []
    };
  }
}

/**
 * Get health status summary
 * @returns {Promise<Object>} Summary object with health metrics
 */
async function getHealthSummary() {
  const health = await checkForecastHealth();
  
  const totalExpected = health.symbols * health.timeframes;
  const totalActual = health.totalForecasts;
  const coverage = totalExpected > 0 ? (totalActual / totalExpected) * 100 : 0;
  
  return {
    timestamp: health.timestamp,
    healthy: health.staleForecasts.length === 0 && health.missingForecasts.length === 0,
    totalForecasts: health.totalForecasts,
    staleCount: health.staleForecasts.length,
    missingCount: health.missingForecasts.length,
    coverage: Math.round(coverage * 100) / 100,
    staleForecasts: health.staleForecasts.slice(0, 10), // Limit to first 10 for summary
    missingForecasts: health.missingForecasts.slice(0, 10) // Limit to first 10 for summary
  };
}

/**
 * Start periodic health monitoring
 * @param {number} intervalMs - Check interval in milliseconds (default: 60 seconds)
 * @returns {Function} Stop function to cancel monitoring
 */
function startHealthMonitoring(intervalMs = HEALTH_CHECK_INTERVAL_MS) {
  let intervalId = null;
  
  const checkHealth = async () => {
    try {
      await checkForecastHealth();
    } catch (error) {
      logger.error('Error in periodic health check:', {
        error: error.message
      });
    }
  };
  
  // Run initial check
  checkHealth();
  
  // Set up periodic checks
  intervalId = setInterval(checkHealth, intervalMs);
  
  logger.info('✅ Forecast Health Monitor started', {
    intervalMs
  });
  
  // Return stop function
  return () => {
    if (intervalId) {
      clearInterval(intervalId);
      intervalId = null;
      logger.info('✅ Forecast Health Monitor stopped');
    }
  };
}

module.exports = {
  checkForecastHealth,
  getHealthSummary,
  startHealthMonitoring,
  STALE_THRESHOLD_MS
};

