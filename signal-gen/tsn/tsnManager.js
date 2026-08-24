/**
 * TSN (Thou Shalt Not) Filter Manager & Orchestrator
 * 
 * Phase 5.7: TSN Filter Manager & Orchestrator
 * 
 * Orchestrates all TSN filters that run BEFORE strategy logic.
 * TSN filters are global market condition filters that block signals in dangerous conditions.
 * 
 * Integration: Called FIRST in signal engine (before strategy logic)
 * If ANY filter blocks, return null (no signal)
 * Log filter results to database
 */

const configLoader = require('../config/configLoader');
const { logger } = require('../../utils/logger');
const { checkAdxFilter } = require('./adxFilter');
const { checkSessionFilter } = require('./sessionFilter');
const { checkVixFilter } = require('./vixFilter');
const { checkConsecutiveLossFilter } = require('./consecutiveLossFilter');
const { checkAtrSpikeFilter } = require('./atrSpikeFilter');
const { checkForecastFilter } = require('./forecastFilter');
// Phase 2.2 - Check 0: Module Version Lockdown
const { TSN_VERSION } = require('../../shared/constants/versions');

/**
 * Get TSN configuration for deployment (global + overrides)
 * 
 * Phase 5.6: TSN Filter Configuration System
 * 
 * Loads global TSN config from config.json and merges with deployment overrides
 * from strategy_deployments.tsn_overrides (JSONB column).
 * 
 * Example deployment override: { adx: { defaultThreshold: 25 } } — overrides global ADX threshold
 * 
 * @param {Object} deployment - Deployment object from database
 * @returns {Object} TSN configuration (global config merged with deployment overrides)
 */
function getTsnConfig(deployment) {
  try {
    // Phase 5.6: Load global TSN config from config.json
    const globalConfig = configLoader.getTsnConfig();
    
    if (!globalConfig) {
      logger.warn('Global TSN config not found, using defaults', {
        deploymentId: deployment?.id
      });
      // Return default structure if global config missing
      return {
        adx: { minAdxGlobal: 20, defaultThreshold: 23 },
        session: { skipFirstMins: 15, skipLastMins: 15, sessionStart: '09:45', sessionEnd: '15:30', timezone: 'America/New_York' },
        vix: { maxVix: 35, gapThreshold: 0.02 },
        consecutiveLoss: { maxLosses: 3, pauseHours: 24 },
        atrSpike: { maxAtrRatio: 2.0, lookbackDays: 20, action: 'BLOCK' }
      };
    }

    // Phase 5.6: Parse deployment overrides from tsn_overrides JSONB column
    let deploymentOverrides = {};
    if (deployment && deployment.tsn_overrides) {
      try {
        // Handle JSONB column: PostgreSQL returns JSONB as object or string
        if (typeof deployment.tsn_overrides === 'string') {
          deploymentOverrides = JSON.parse(deployment.tsn_overrides);
        } else if (typeof deployment.tsn_overrides === 'object') {
          deploymentOverrides = deployment.tsn_overrides;
        }
      } catch (parseError) {
        logger.error('Error parsing deployment tsn_overrides', {
          deploymentId: deployment.id,
          tsn_overrides: deployment.tsn_overrides,
          error: parseError.message
        });
        // Continue with empty overrides if parsing fails
        deploymentOverrides = {};
      }
    }

    // Phase 5.6: Merge global config with deployment overrides
    // Deployment overrides take precedence over global config
    const config = {
      adx: {
        ...globalConfig.adx,
        ...(deploymentOverrides.adx || {})
      },
      session: {
        ...globalConfig.session,
        ...(deploymentOverrides.session || {})
      },
      vix: {
        ...globalConfig.vix,
        ...(deploymentOverrides.vix || {})
      },
      consecutiveLoss: {
        ...globalConfig.consecutiveLoss,
        ...(deploymentOverrides.consecutiveLoss || {})
      },
      atrSpike: {
        ...globalConfig.atrSpike,
        ...(deploymentOverrides.atrSpike || {})
      },
      forecast: {
        ...globalConfig.forecast,
        ...(deploymentOverrides.forecast || {})
      }
    };

    // Log if overrides are being used (for debugging)
    if (Object.keys(deploymentOverrides).length > 0) {
      logger.debug('Using deployment TSN overrides', {
        deploymentId: deployment?.id,
        overrides: deploymentOverrides
      });
    }

    return config;

  } catch (error) {
    logger.error('Error getting TSN config', {
      deploymentId: deployment?.id,
      error: error.message,
      stack: error.stack
    });
    // Return default config on error (fail gracefully)
    return {
      adx: { minAdxGlobal: 20, defaultThreshold: 23 },
      session: { skipFirstMins: 15, skipLastMins: 15, sessionStart: '09:45', sessionEnd: '15:30', timezone: 'America/New_York' },
      vix: { maxVix: 35, gapThreshold: 0.02 },
      consecutiveLoss: { maxLosses: 3, pauseHours: 24 },
      atrSpike: { maxAtrRatio: 2.0, lookbackDays: 20, action: 'BLOCK' },
      forecast: {
        enabled: true,
        session: { rthStart: '09:30', rthEnd: '16:00', avoidOpenCloseMinutes: 15, avoidGlobex: true },
        rollover: { volumeThreshold: 0.1, oiThreshold: 0.5, inheritHours: 6 },
        blockingRegimes: ['CRASH_MODE', 'CHOPPY', 'HIGH_VOL'],
        highVolAtrThreshold: 2.0
      }
    };
  }
}

/**
 * Check all TSN filters for a deployment
 * 
 * Phase 5.7: Orchestrates ALL TSN filters in sequence.
 * Gets TSN config (global + deployment overrides).
 * Stops at first blocking filter (short-circuit evaluation).
 * 
 * Order of checks:
 * 1. ADX Filter (choppy market) - uses config.defaultThreshold (global or override)
 * 2. Session Filter (opening noise) - always global
 * 3. VIX Filter (volatility spikes) - always global
 * 4. Consecutive Loss Filter (death spiral) - per-deployment
 * 5. ATR Spike Filter (volatility explosion) - always global
 * 
 * @param {Object} deployment - Deployment object from database
 * @param {Array<Object>} bars - Array of bar objects
 * @param {string} symbol - Trading symbol
 * @returns {Promise<Object>} { blocked: boolean, reason: string, filterName: string, ... }
 */
async function checkAllTsnFilters(deployment, bars, symbol) {
  try {
    const tsnConfig = getTsnConfig(deployment);
    const timestamp = bars && bars.length > 0 ? bars[bars.length - 1].timestamp : Date.now();

    // 1. ADX Filter (choppy market)
    // Phase 5.1: Use defaultThreshold (23) instead of minAdxGlobal (20)
    const adxThreshold = tsnConfig.adx.defaultThreshold || tsnConfig.adx.minAdxGlobal || 23;
    const adxResult = checkAdxFilter(bars, adxThreshold);
    if (adxResult.blocked) {
      return {
        blocked: true,
        reason: adxResult.reason,
        filterName: 'ADX',
        filterValue: adxResult.adxValue,
        threshold: adxResult.threshold
      };
    }

    // 2. Session Filter (opening noise)
    const sessionResult = checkSessionFilter(
      timestamp,
      tsnConfig.session.sessionStart,
      tsnConfig.session.sessionEnd,
      tsnConfig.session.skipFirstMins,
      tsnConfig.session.skipLastMins
    );
    if (sessionResult.blocked) {
      return {
        blocked: true,
        reason: sessionResult.reason,
        filterName: 'SESSION'
      };
    }

    // 3. VIX Filter (volatility spikes)
    const vixResult = await checkVixFilter(
      symbol,
      bars,
      tsnConfig.vix.maxVix,
      tsnConfig.vix.gapThreshold
    );
    if (vixResult.blocked) {
      return {
        blocked: true,
        reason: vixResult.reason,
        filterName: 'VIX',
        action: vixResult.action,
        filterValue: vixResult.vixValue || vixResult.gapValue,
        threshold: vixResult.threshold
      };
    }

    // 4. Consecutive Loss Filter (death spiral)
    const lossResult = await checkConsecutiveLossFilter(
      deployment.id,
      tsnConfig.consecutiveLoss.maxLosses,
      tsnConfig.consecutiveLoss.pauseHours
    );
    if (lossResult.blocked) {
      return {
        blocked: true,
        reason: lossResult.reason,
        filterName: 'CONSECUTIVE_LOSS',
        pauseUntil: lossResult.pauseUntil
      };
    }

    // 5. ATR Spike Filter (volatility explosion)
    const atrResult = checkAtrSpikeFilter(
      bars,
      tsnConfig.atrSpike.maxAtrRatio,
      tsnConfig.atrSpike.lookbackDays
    );
    if (atrResult.blocked) {
      return {
        blocked: true,
        reason: atrResult.reason,
        filterName: 'ATR_SPIKE',
        action: atrResult.action,
        filterValue: atrResult.atrRatio,
        threshold: atrResult.threshold,
        sizeMultiplier: atrResult.sizeMultiplier
      };
    }
    
    // Phase 5.5: Handle HALVE_SIZE action (doesn't block, but reduces position size)
    // Pass through sizeMultiplier even if not blocked so Trade Hub can apply it
    if (atrResult.action === 'HALVE_SIZE' && atrResult.sizeMultiplier) {
      return {
        blocked: false,
        reason: atrResult.reason,
        filterName: 'ATR_SPIKE',
        action: atrResult.action,
        filterValue: atrResult.atrRatio,
        threshold: atrResult.threshold,
        sizeMultiplier: atrResult.sizeMultiplier
      };
    }

    // 6. Forecast Filter (market regime + session/rollover + multi-timeframe alignment)
    // Phase 11.2: Integrate Forecast Filter into TSN System
    // 🎯 CRITICAL PRINCIPLE: Never fight the higher timeframe
    // 🔥 TIER-0 UPGRADES: Session/Liquidity filter + Rollover gap protection
    // Note: Signal direction is not available at TSN filter stage, so we check current timeframe only
    // Multi-timeframe check can be done later when signal direction is known
    const latestBar = bars && bars.length > 0 ? bars[bars.length - 1] : null;
    const barTimestamp = latestBar ? latestBar.timestamp : Date.now();

    // Phase 11.3: Pass TSN config to forecast filter for per-deployment overrides
    const forecastResult = await checkForecastFilter(
      symbol,
      deployment.timeframe || '5min', // Use deployment timeframe or default
      null, // Signal direction not available at TSN stage - will check current timeframe only
      barTimestamp, // TIER-0: Pass timestamp for session check
      bars, // TIER-0: Pass bars for rollover gap detection
      tsnConfig // Phase 11.3: Pass TSN config for per-deployment overrides
    );
    if (forecastResult.blocked) {
      return {
        blocked: true,
        reason: forecastResult.reason,
        filterName: forecastResult.filterName || 'FORECAST',
        regime: forecastResult.regime,
        filterValue: forecastResult.adx || forecastResult.atrRatio || forecastResult.vix,
        threshold: null // Forecast doesn't use thresholds, uses regime classification
      };
    }

    // All filters passed
    return {
      blocked: false,
      reason: 'All TSN filters passed',
      filterName: null
    };

  } catch (error) {
    logger.error('Error checking TSN filters', {
      deploymentId: deployment.id,
      symbol,
      error: error.message,
      stack: error.stack
    });
    // Fail open - don't block on errors
    return {
      blocked: false,
      reason: `TSN filter error: ${error.message}`,
      filterName: null
    };
  }
}

/**
 * Get TSN filter status for a deployment
 * 
 * Phase 5.7: Returns status of all TSN filters for deployment.
 * Shows which filters are active/blocking.
 * 
 * @param {number|string} deploymentId - Deployment ID
 * @param {Array<Object>} bars - Array of bar objects
 * @param {string} symbol - Trading symbol
 * @returns {Promise<Object>} Status of all TSN filters
 */
async function getTsnFilterStatus(deploymentId, bars, symbol) {
  try {
    const pool = require('../../config/dbConfig');
    const result = await pool.query(
      `SELECT * FROM strategy_deployments WHERE id = $1`,
      [deploymentId]
    );

    if (result.rows.length === 0) {
      return {
        deploymentId,
        filters: {},
        overallStatus: 'ERROR',
        error: 'Deployment not found'
      };
    }

    const deployment = result.rows[0];
    const tsnConfig = getTsnConfig(deployment);
    const timestamp = bars && bars.length > 0 ? bars[bars.length - 1].timestamp : Date.now();

    // Phase 5.7: Check each filter individually
    // Use defaultThreshold (23) instead of minAdxGlobal (20) for consistency
    const adxThreshold = tsnConfig.adx.defaultThreshold || tsnConfig.adx.minAdxGlobal || 23;
    const adxResult = checkAdxFilter(bars, adxThreshold);
    const sessionResult = checkSessionFilter(
      timestamp,
      tsnConfig.session.sessionStart,
      tsnConfig.session.sessionEnd,
      tsnConfig.session.skipFirstMins,
      tsnConfig.session.skipLastMins
    );
    const vixResult = await checkVixFilter(
      symbol,
      bars,
      tsnConfig.vix.maxVix,
      tsnConfig.vix.gapThreshold
    );
    const lossResult = await checkConsecutiveLossFilter(
      deploymentId,
      tsnConfig.consecutiveLoss.maxLosses,
      tsnConfig.consecutiveLoss.pauseHours
    );
    const atrResult = checkAtrSpikeFilter(
      bars,
      tsnConfig.atrSpike.maxAtrRatio,
      tsnConfig.atrSpike.lookbackDays
    );

    const filters = {
      ADX: {
        blocked: adxResult.blocked,
        reason: adxResult.reason,
        value: adxResult.adxValue,
        threshold: adxResult.threshold
      },
      SESSION: {
        blocked: sessionResult.blocked,
        reason: sessionResult.reason
      },
      VIX: {
        blocked: vixResult.blocked,
        reason: vixResult.reason,
        value: vixResult.vixValue || vixResult.gapValue,
        threshold: vixResult.threshold
      },
      CONSECUTIVE_LOSS: {
        blocked: lossResult.blocked,
        reason: lossResult.reason,
        pauseUntil: lossResult.pauseUntil
      },
      ATR_SPIKE: {
        blocked: atrResult.blocked,
        reason: atrResult.reason,
        value: atrResult.atrRatio,
        threshold: atrResult.threshold
      }
    };

    const overallStatus = Object.values(filters).some(f => f.blocked) ? 'BLOCKED' : 'PASS';

    return {
      deploymentId,
      filters,
      overallStatus
    };

  } catch (error) {
    logger.error('Error getting TSN filter status', {
      deploymentId,
      error: error.message
    });
    return {
      deploymentId,
      filters: {},
      overallStatus: 'ERROR',
      error: error.message
    };
  }
}

/**
 * Reset TSN filters for a deployment (for testing/manual override)
 * 
 * Phase 5.7: Resets all TSN filter states.
 * Currently resets consecutive loss counter (other filters are stateless).
 * 
 * @param {number|string} deploymentId - Deployment ID
 * @returns {Promise<void>}
 */
async function resetTsnFilters(deploymentId) {
  try {
    // Phase 5.7: Reset consecutive loss filter (only stateful filter)
    const { resetConsecutiveLosses } = require('./consecutiveLossFilter');
    await resetConsecutiveLosses(deploymentId);
    
    // Future: Could reset other filter states here if needed
    // - Clear paused_until timestamps
    // - Reset deployment-specific filter flags
    
    logger.info('TSN filters reset', {
      deploymentId
    });

  } catch (error) {
    logger.error('Error resetting TSN filters', {
      deploymentId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  getTsnConfig,
  checkAllTsnFilters,
  getTsnFilterStatus,
  resetTsnFilters,
  // Phase 2.2 - Check 0: Module Version Lockdown
  TSN_VERSION,
  MODULE_NAME: 'tsnFilters'
};

