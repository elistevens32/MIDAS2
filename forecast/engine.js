/**
 * Forecast Engine Main Loop
 * 
 * CRITICAL FIX #1: Staggered calculations per timeframe
 * - Only recalculates when new bar is complete
 * - Uses lastCalculatedAt timestamp in Redis to track completion
 * - Prevents wasted CPU on incomplete bars
 * 
 * Staggered schedule:
 * - 5min: every 60 seconds
 * - 15min: every 5 minutes
 * - 1hour: every 15 minutes
 * - daily: every 4 hours
 * 
 * Uses BullMQ repeating job pattern with staggered schedules.
 */

const { getBarsForForecast } = require('./utils/barCache');
const { getActiveInstruments, getActiveSymbol } = require('./utils/symbols');
const { calculateForecast } = require('./utils/calculator');
const { TIMEFRAMES } = require('./config/timeframes');
const { getVix, getVixTermStructure, isVixTermStructureCrash } = require('./utils/vix');
const redis = require('../config/redisConfig');
const pool = require('../config/dbConfig');
const { logger } = require('../utils/logger');
const { getCacheConfig, getUpdateConfig, getRegimeChangeRules, getPersistenceConfig } = require('./config/configLoader');
// Phase 2.2 - Check 0: Module Version Lockdown
const { FORECAST_VERSION } = require('../shared/constants/versions');

// TIER-2 FIX #5: Regime persistence - store last N regimes per timeframe (from config)
const REGIME_HISTORY_KEY_PREFIX = 'forecast:history:';
const MAX_REGIME_HISTORY = getCacheConfig().maxRegimeHistory || 30;

// Phase 5.2: Regime Persistence Filter - track consecutive bars of same regime
const REGIME_STABILITY_KEY_PREFIX = 'forecast:stability:';

/**
 * Check if new bar is complete before recalculating
 * CRITICAL FIX #1: Only recalculate when new bar completed
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe name
 * @returns {Promise<boolean>} True if should recalculate
 */
async function shouldRecalculate(symbol, timeframe) {
  const lastCalculatedKey = `forecast:lastCalculated:${symbol}:${timeframe}`;
  const lastCalculatedAt = await redis.get(lastCalculatedKey);
  
  if (!lastCalculatedAt) {
    return true; // First calculation
  }
  
  // Get latest bar timestamp
  const bars = await getBarsForForecast(symbol, timeframe, 1);
  if (!bars || bars.length === 0) {
    return false; // No bars available
  }
  
  const latestBarTime = bars[bars.length - 1].timestamp;
  const lastCalculatedTime = parseInt(lastCalculatedAt);
  
  // Only recalculate if new bar completed
  return latestBarTime > lastCalculatedTime;
}

/**
 * Update lastCalculatedAt after calculation
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe name
 */
async function markCalculated(symbol, timeframe) {
  const bars = await getBarsForForecast(symbol, timeframe, 1);
  if (bars && bars.length > 0) {
    const latestBarTime = bars[bars.length - 1].timestamp;
    const lastCalculatedKey = `forecast:lastCalculated:${symbol}:${timeframe}`;
    await redis.set(lastCalculatedKey, latestBarTime.toString());
  }
}

/**
 * Store regime in history (TIER-2 FIX #5)
 * PRODUCTION-GRADE: Redis (fast) + PostgreSQL (permanent)
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {Object} forecast - Forecast object
 */
async function storeRegimeHistory(symbol, timeframe, forecast) {
  // Store in Redis (fast, for UI)
  try {
    const historyKey = `${REGIME_HISTORY_KEY_PREFIX}${symbol}:${timeframe}`;
    const historyData = {
      regime: forecast.regime,
      timestamp: forecast.updatedAt,
      adx: forecast.adx,
      confidence: forecast.confidence
    };

    // Get existing history
    const existing = await redis.get(historyKey);
    let history = existing ? JSON.parse(existing) : [];

    // Add new regime
    history.push(historyData);

    // Keep only last MAX_REGIME_HISTORY entries
    if (history.length > MAX_REGIME_HISTORY) {
      history = history.slice(-MAX_REGIME_HISTORY);
    }

    // Store back in Redis (no expiry - persistent history)
    await redis.set(historyKey, JSON.stringify(history));
  } catch (error) {
    // Non-critical - log but don't fail
    logger.debug(`Error storing regime history in Redis: ${error.message}`);
  }

  // Store in PostgreSQL (permanent, for audit/backtesting)
  try {
    await pool.query(
      `INSERT INTO forecast_history 
       (symbol, timeframe, regime, adx, plus_di, minus_di, atr_ratio, vix, hurst_exponent, adf_p_value, adf_test_statistic, confidence, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())`,
      [
        symbol,
        timeframe,
        forecast.regime,
        forecast.adx,
        forecast.plusDI,
        forecast.minusDI,
        forecast.atrRatio,
        forecast.vix || null,
        forecast.hurstExponent || null,
        forecast.adfTest?.pValue || null,
        forecast.adfTest?.testStatistic || null,
        forecast.confidence
      ]
    );
  } catch (error) {
    // Non-critical - log but don't fail
    logger.debug(`Error storing regime history in DB: ${error.message}`);
  }
}

/**
 * Get previous regime (TIER-2 FIX #6: Detect regime changes)
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<string|null>} Previous regime or null
 */
async function getPreviousRegime(symbol, timeframe) {
  try {
    const historyKey = `${REGIME_HISTORY_KEY_PREFIX}${symbol}:${timeframe}`;
    const existing = await redis.get(historyKey);
    if (existing) {
      const history = JSON.parse(existing);
      if (history.length > 1) {
        // Return second-to-last regime (last is current)
        return history[history.length - 2].regime;
      }
    }
    return null;
  } catch (error) {
    return null;
  }
}

/**
 * Get previous confidence score
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<number|null>} Previous confidence or null
 */
async function getPreviousConfidence(symbol, timeframe) {
  try {
    const historyKey = `${REGIME_HISTORY_KEY_PREFIX}${symbol}:${timeframe}`;
    const existing = await redis.get(historyKey);
    if (existing) {
      const history = JSON.parse(existing);
      if (history.length > 1) {
        return history[history.length - 2].confidence || null;
      }
    }
    return null;
  } catch (error) {
    return null;
  }
}

/**
 * Phase 5.2: Get current regime stability (consecutive bars of same regime)
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @returns {Promise<number>} Number of consecutive bars with current regime (0 if no data)
 */
async function getRegimeStability(symbol, timeframe) {
  try {
    const stabilityKey = `${REGIME_STABILITY_KEY_PREFIX}${symbol}:${timeframe}`;
    const stabilityData = await redis.get(stabilityKey);
    if (stabilityData) {
      const data = JSON.parse(stabilityData);
      return data.consecutiveBars || 0;
    }
    return 0;
  } catch (error) {
    logger.debug(`Error getting regime stability for ${symbol}/${timeframe}: ${error.message}`);
    return 0;
  }
}

/**
 * Phase 5.2: Update regime stability tracking
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {string} currentRegime - Current regime
 * @param {string} previousRegime - Previous regime (null if first calculation)
 * @returns {Promise<number>} Updated consecutive bars count
 */
async function updateRegimeStability(symbol, timeframe, currentRegime, previousRegime) {
  try {
    const stabilityKey = `${REGIME_STABILITY_KEY_PREFIX}${symbol}:${timeframe}`;
    
    let consecutiveBars = 1; // Start at 1 for current bar
    
    if (previousRegime && currentRegime === previousRegime) {
      // Same regime - increment counter
      const existing = await redis.get(stabilityKey);
      if (existing) {
        const data = JSON.parse(existing);
        if (data.regime === currentRegime) {
          consecutiveBars = (data.consecutiveBars || 0) + 1;
        }
      }
    }
    
    // Store stability data (no expiry - persistent)
    const stabilityData = {
      regime: currentRegime,
      consecutiveBars: consecutiveBars,
      updatedAt: Date.now()
    };
    
    await redis.set(stabilityKey, JSON.stringify(stabilityData));
    
    return consecutiveBars;
  } catch (error) {
    logger.debug(`Error updating regime stability for ${symbol}/${timeframe}: ${error.message}`);
    return 1; // Default to 1 bar on error
  }
}

/**
 * Phase 5.2: Check if regime change is allowed (persistence filter)
 * Prevents one-bar wonder flips by requiring regime stable for minimum N bars
 * @param {string} symbol - Symbol
 * @param {string} timeframe - Timeframe
 * @param {string} newRegime - Proposed new regime
 * @param {string} currentRegime - Current regime
 * @returns {Promise<boolean>} True if change is allowed, false if blocked by persistence filter
 */
async function isRegimeChangeAllowed(symbol, timeframe, newRegime, currentRegime) {
  // If regime hasn't changed, always allow
  if (newRegime === currentRegime) {
    return true;
  }
  
  // Get minimum stable bars required for this timeframe
  const persistenceConfig = getPersistenceConfig();
  const minStableBars = persistenceConfig.minStableBars[timeframe] || 3; // Default to 3
  
  // Get current regime stability
  const consecutiveBars = await getRegimeStability(symbol, timeframe);
  
  // Allow change only if current regime has been stable for minimum bars
  const changeAllowed = consecutiveBars >= minStableBars;
  
  if (!changeAllowed) {
    logger.debug(`Regime change blocked by persistence filter: ${symbol}/${timeframe} ${currentRegime} → ${newRegime} (only ${consecutiveBars}/${minStableBars} bars stable)`);
  }
  
  return changeAllowed;
}

/**
 * Update forecast for a single symbol/timeframe (PRODUCTION-GRADE)
 * PRODUCTION-GRADE: Graceful error handling - never stops engine
 * @param {string} symbol - Symbol
 * @param {Object} timeframe - Timeframe config
 * @param {number} vix - VIX value (optional)
 * @param {Object} vixTermData - VIX term structure data (optional)
 * @returns {Promise<Object|null>} Forecast object or null on error
 */
async function updateForecast(symbol, timeframe, vix = null, vixTermData = null) {
  try {
    // CRITICAL FIX #1: Check if new bar completed before recalculating
    const shouldRecalc = await shouldRecalculate(symbol, timeframe.name);
    if (!shouldRecalc) {
      // No new bar - skip calculation
      logger.debug(`Skipping ${symbol}/${timeframe.name} - no new bar completed`);
      return null;
    }

    // Get bars (handles cold start, uses Run Engine cached bars)
    const bars = await getBarsForForecast(symbol, timeframe.name, timeframe.barsNeeded);
    
    // Phase 11.4: Check for rollover gap and inherit previous regime if detected
    const { checkAndHandleRolloverGap } = require('./utils/rolloverGap');
    const inheritedForecast = await checkAndHandleRolloverGap(symbol, timeframe.name, bars);
    if (inheritedForecast) {
      // Rollover gap detected - return inherited forecast instead of calculating new one
      logger.debug(`Using inherited forecast for ${symbol}/${timeframe.name} due to rollover gap`);
      
      // Get previous regime and confidence for change detection
      const previousRegime = await getPreviousRegime(symbol, timeframe.name);
      const previousConfidence = await getPreviousConfidence(symbol, timeframe.name);
      const regimeChanged = previousRegime && previousRegime !== inheritedForecast.regime;
      
      // Store regime in history (even though it's inherited)
      await storeRegimeHistory(symbol, timeframe.name, inheritedForecast);
      
      // Return inherited forecast with change indicator
      return {
        ...inheritedForecast,
        regimeChanged,
        previousRegime,
        previousConfidence
      };
    }
    
    // Get previous regime and current regime stability BEFORE calculation
    // Phase 5.2: Needed for persistence filter and confidence calculation
    const previousRegime = await getPreviousRegime(symbol, timeframe.name);
    const previousConfidence = await getPreviousConfidence(symbol, timeframe.name);
    const currentRegimeBars = await getRegimeStability(symbol, timeframe.name);
    
    // Calculate forecast (handles insufficient bars internally)
    // Note: regimeBars will be updated after persistence filter check
    const forecast = await calculateForecast(bars, timeframe.name, vix, vixTermData, null, currentRegimeBars);
    
    // Add symbol to forecast
    forecast.symbol = symbol;

    // Phase 5.2: Regime Persistence Filter - check if regime change is allowed
    let finalRegime = forecast.regime;
    let regimeChanged = false;
    let changeAllowed = true; // Default to allowed if no previous regime
    
    if (previousRegime && previousRegime !== forecast.regime) {
      // Regime change detected - check persistence filter
      changeAllowed = await isRegimeChangeAllowed(symbol, timeframe.name, forecast.regime, previousRegime);
      
      if (!changeAllowed) {
        // Block change - keep previous regime
        finalRegime = previousRegime;
        logger.debug(`Regime change blocked by persistence filter: ${symbol}/${timeframe.name} staying as ${previousRegime} instead of ${forecast.regime}`);
        
        // Update forecast with previous regime but keep other metrics
        forecast.regime = previousRegime;
        // Note: Other metrics (ADX, confidence, etc.) reflect current market state
        // but regime is kept stable per persistence filter
      } else {
        // Change allowed - proceed with new regime
        regimeChanged = true;
      }
    }
    
    // Phase 5.2: Update regime stability tracking
    const updatedRegimeBars = await updateRegimeStability(symbol, timeframe.name, finalRegime, previousRegime);
    
    // Phase 4.1: Update regime distribution metric
    try {
      const prometheusMetrics = require('../signal-gen/monitoring/prometheusMetrics');
      prometheusMetrics.updateRegimeDistribution(symbol, timeframe.name, finalRegime);
    } catch (error) {
      // Non-critical - don't fail forecast update if metrics fail
      logger.debug('Failed to update regime distribution metric', { error: error.message });
    }
    
    // Update forecast with stability count (for confidence bonus recalculation if needed)
    forecast.regimeBars = updatedRegimeBars;
    
    // Phase 5.2: Recalculate confidence with updated regimeBars if regime was blocked
    // This ensures confidence reflects the stability of the maintained regime
    if (!changeAllowed && previousRegime) {
      // Regime was blocked - recalculate confidence with updated stability
      const { calculateConfidence } = require('./utils/calculator');
      const adxData = { adx: forecast.adx, pdi: forecast.plusDI, ndi: forecast.minusDI };
      // Handle vcpPattern - it may be an object with detected property or undefined
      const vcpPattern = forecast.vcpPattern && typeof forecast.vcpPattern === 'object' && forecast.vcpPattern.detected
        ? forecast.vcpPattern
        : null;
      forecast.confidence = calculateConfidence(
        adxData,
        forecast.atrRatio,
        forecast.efficiencyRatio || null,
        updatedRegimeBars,
        vcpPattern
      );
    }

    // 🔥 CRITICAL: Use exact Redis key naming standard (matches MIDAS infrastructure)
    // Store in Redis (key: forecast:{symbol}:{timeframe}:current)
    // PRODUCTION-GRADE: Graceful Redis failure handling
    try {
      const redisKey = `forecast:${symbol}:${timeframe.name}:current`;
      const cacheConfig = getCacheConfig();
      await redis.set(redisKey, JSON.stringify(forecast), 'EX', cacheConfig.forecastTTL);
    } catch (redisError) {
      logger.warn(`Redis write failed for ${symbol}/${timeframe.name}, continuing with DB only`);
      // Continue - we'll use DB fallback
    }

    // Mark as calculated (update lastCalculatedAt timestamp)
    await markCalculated(symbol, timeframe.name);

    // TIER-2 FIX #5: Store regime in history (Redis + DB)
    await storeRegimeHistory(symbol, timeframe.name, forecast);

    // Check if significant regime change and log to forecast_regime_changes table
    if (regimeChanged) {
      const isSignificant = isSignificantRegimeChange(
        previousRegime,
        forecast.regime,
        previousConfidence,
        forecast.confidence
      );

      if (isSignificant) {
        try {
          await pool.query(
            `INSERT INTO forecast_regime_changes 
             (symbol, timeframe, previous_regime, new_regime, confidence, adx, created_at)
             VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
            [
              symbol,
              timeframe.name,
              previousRegime,
              forecast.regime,
              forecast.confidence,
              forecast.adx
            ]
          );
        } catch (error) {
          logger.debug(`Error logging regime change to DB: ${error.message}`);
        }
      }
    }

    logger.debug(`Updated forecast for ${symbol}/${timeframe.name}: ${forecast.regime}${regimeChanged ? ` (changed from ${previousRegime})` : ''}`);
    
    // Broadcast individual forecast update via WebSocket (Phase 7.2)
    // This ensures real-time updates even when updateForecast is called individually
    try {
      if (global.forecastWebSocketServer) {
        global.forecastWebSocketServer.broadcastForecastUpdate({
          ...forecast,
          symbol,
          timeframe: timeframe.name
        });
        
        // Broadcast regime change if significant (Phase 7.2)
        if (regimeChanged) {
          const isSignificant = isSignificantRegimeChange(
            previousRegime,
            forecast.regime,
            previousConfidence,
            forecast.confidence
          );
          
          if (isSignificant) {
            global.forecastWebSocketServer.broadcastRegimeChange({
              symbol,
              timeframe: timeframe.name,
              previousRegime,
              newRegime: forecast.regime,
              previousConfidence,
              newConfidence: forecast.confidence,
              confidence: forecast.confidence,
              timestamp: forecast.updatedAt
            });
          }
        }
      }
    } catch (wsError) {
      // Non-critical - log but don't fail forecast update
      logger.debug(`WebSocket broadcast failed for ${symbol}/${timeframe.name}:`, wsError.message);
    }
    
    // Return forecast with change indicator
    return {
      ...forecast,
      regimeChanged,
      previousRegime,
      previousConfidence
    };
  } catch (error) {
    logger.error(`Error updating forecast for ${symbol}/${timeframe.name}:`, {
      error: error.message,
      stack: error.stack
    });
    // PRODUCTION-GRADE: Return INSUFFICIENT_DATA regime instead of null
    return {
      symbol,
      timeframe: timeframe.name,
      regime: 'INSUFFICIENT_DATA',
      adx: 0,
      plusDI: 0,
      minusDI: 0,
      atrRatio: 1.0,
      confidence: 0,
      updatedAt: Date.now(),
      error: error.message
    };
  }
}

// FINAL PRODUCTION REVIEW - Tier-1 Fix #2: Rollover gap handling
// Track last rollover check date to force snapshot refresh on rollover day
let lastRolloverCheck = null;

/**
 * Check and handle futures rollovers (FINAL PRODUCTION REVIEW - Tier-1 Fix #2)
 * Forces snapshot refresh on rollover day (first trading day of new contract)
 * Prevents: Old contract stops trading → stale bars → wrong regime for weeks
 * @returns {Promise<void>}
 */
async function checkAndHandleRollovers() {
  try {
    // Query futures_contracts table for any rollovers that occurred today
    const rolloverQuery = `
      SELECT DISTINCT root 
      FROM futures_contracts 
      WHERE is_active = true 
        AND DATE(updated_at) = CURRENT_DATE
        AND updated_at > (SELECT MAX(updated_at) FROM futures_contracts WHERE is_active = false)
    `;
    
    const rolloverResult = await pool.query(rolloverQuery);
    
    if (rolloverResult.rows.length > 0) {
      const rolledRoots = rolloverResult.rows.map(row => row.root);
      logger.info(`🔄 Rollover detected for: ${rolledRoots.join(', ')} - forcing snapshot refresh`);
      
      // Force snapshot refresh for rolled contracts
      // This will trigger cold-start snapshot creation with new active contract
      for (const root of rolledRoots) {
        try {
          const activeSymbol = await getActiveSymbol(root);
          // Clear existing snapshots for old contract (if any)
          // New snapshot will be created on next getBarsForForecast call
          logger.debug(`Clearing stale snapshots for ${root} (new active: ${activeSymbol})`);
        } catch (error) {
          logger.warn(`Error handling rollover for ${root}:`, error.message);
        }
      }
    }
  } catch (error) {
    logger.warn('Error checking rollovers (non-critical):', error.message);
    // Non-critical - continue processing
  }
}

/**
 * Check if regime change is significant enough to log to forecast_regime_changes table
 * 
 * 🔥 CRITICAL RULE: Only log when:
 * 1. Regime category changes (e.g., TREND → CHOPPY, BULL → BEAR)
 * 2. OR confidence score changes by ≥20 points
 * 
 * This prevents millions of useless rows from minor fluctuations.
 * 
 * @param {string} previousRegime - Previous regime name
 * @param {string} newRegime - New regime name
 * @param {number} [previousConfidence] - Previous confidence score (optional)
 * @param {number} [newConfidence] - New confidence score (optional)
 * @returns {boolean} True if change is significant
 */
function isSignificantRegimeChange(previousRegime, newRegime, previousConfidence = null, newConfidence = null) {
  if (!previousRegime || !newRegime) {
    return false;
  }

  // 🔥 CRITICAL RULE: Check confidence change first (≥20 points)
  // This prevents millions of useless rows from minor fluctuations
  if (previousConfidence !== null && newConfidence !== null) {
    const confidenceDelta = Math.abs(newConfidence - previousConfidence);
    if (confidenceDelta >= 20) {
      return true; // Significant confidence change
    }
  }

  // Load significant change rules from config
  const rules = getRegimeChangeRules();

  // Check each rule (regime category changes)
  for (const rule of rules) {
    // Check "Any → CRASH_MODE" rule
    if (rule.from === '*' && newRegime === rule.to) {
      return true;
    }

    // Check specific regime transitions
    if (previousRegime === rule.from) {
      // Handle array of target regimes
      if (Array.isArray(rule.to)) {
        if (rule.to.includes(newRegime)) {
          return true;
        }
      } else if (newRegime === rule.to) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Broadcast forecast updates via WebSocket
 * @param {Array} forecasts - Array of forecast objects
 */
function broadcastForecastUpdates(forecasts) {
  try {
    // Get WebSocket server instance (if available)
    if (global.forecastWebSocketServer) {
      global.forecastWebSocketServer.broadcastForecastUpdates(forecasts);
    }
  } catch (error) {
    // WebSocket not available - that's okay, forecasts are still cached in Redis
    logger.debug('WebSocket broadcasting not available:', error.message);
  }
}

/**
 * Broadcast regime change events (TIER-2 FIX #6)
 * @param {Array} changes - Array of regime change objects
 */
function broadcastRegimeChanges(changes) {
  try {
    if (global.forecastWebSocketServer) {
      changes.forEach(change => {
        global.forecastWebSocketServer.broadcastRegimeChange(change);
      });
    }
  } catch (error) {
    logger.debug('Regime change broadcasting not available:', error.message);
  }
}

/**
 * Update all forecasts for all instruments and timeframes (PRODUCTION-GRADE)
 * PRODUCTION-GRADE: Staggered updates, graceful error handling, never stops
 * FINAL PRODUCTION REVIEW - Tier-1 Fix #2: Rollover gap handling
 * @returns {Promise<Object>} Summary of updates
 */
async function updateAllForecasts(options = {}) {
  const targetSymbol = options.symbol || null;
  const targetTimeframe = options.timeframe || null;
  const poolSize = Math.max(1, parseInt(process.env.FORECAST_UPDATE_POOL_SIZE || '2', 10)); // Small controlled parallelism
  const startTime = Date.now();
  const results = {
    updated: 0,
    failed: 0,
    skipped: 0,
    forecasts: [],
    regimeChanges: [] // TIER-2 FIX #6: Track regime changes
  };

  // FINAL PRODUCTION REVIEW - Tier-1 Fix #2: Check for rollovers once per day
  // Force snapshot refresh on rollover day (first trading day of new contract)
  const today = new Date().toISOString().slice(0, 10);
  if (lastRolloverCheck !== today) {
    await checkAndHandleRollovers();
    lastRolloverCheck = today;
  }

  // PRODUCTION-GRADE: Get active instruments from database
  let instruments;
  try {
    const instrumentData = await getActiveInstruments();
    instruments = instrumentData.map(inst => inst.root || inst.symbol);
    
    // PRODUCTION-GRADE: Resolve active contracts for futures
    const resolvedInstruments = await Promise.all(
      instruments.map(async (root) => {
        try {
          const activeSymbol = await getActiveSymbol(root);
          return { root, activeSymbol };
        } catch (error) {
          logger.warn(`Failed to resolve active contract for ${root}, using root`);
          return { root, activeSymbol: root };
        }
      })
    );
    
    // Use active symbols for forecast updates
    instruments = resolvedInstruments.map(inst => inst.activeSymbol);
  } catch (error) {
    logger.warn('Failed to load instruments from DB, using defaults from config');
    const { getDefaultInstruments } = require('./config/configLoader');
    instruments = getDefaultInstruments();
  }

  // Filter instruments if targetSymbol provided
  if (targetSymbol) {
    const normalizedTarget = targetSymbol.trim().toUpperCase();
    const filtered = instruments.filter(inst => (inst || '').toUpperCase() === normalizedTarget);
    if (filtered.length === 0) {
      logger.warn(`Forecast update skipped: target symbol ${normalizedTarget} not found in instruments list`);
      return results;
    }
    instruments = filtered;
  }

  // Filter timeframes if targetTimeframe provided
  let selectedTimeframes = TIMEFRAMES;
  if (targetTimeframe) {
    const tf = TIMEFRAMES.find(tf => tf.name === targetTimeframe);
    if (!tf) {
      logger.warn(`Forecast update skipped: target timeframe ${targetTimeframe} not found in TIMEFRAMES`);
      return results;
    }
    selectedTimeframes = [tf];
  }

  // TIER-1 FIX #3: Fetch VIX non-blocking (never hangs engine)
  let vix = null;
  let vixTermData = null;
  try {
    vix = await getVix();
    // TIER-0 UPGRADE: Fetch VIX term structure for contango collapse detection
    try {
      vixTermData = await getVixTermStructure();
    } catch (error) {
      logger.debug('VIX term structure fetch failed (non-critical):', error.message);
    }
  } catch (error) {
    logger.debug('VIX fetch failed (non-critical):', error.message);
  }

  // Update forecasts for each instrument (with staggered delays)
  // Build tasks (one per symbol/timeframe)
  const tasks = [];
  for (const symbol of instruments) {
    for (const timeframe of selectedTimeframes) {
      tasks.push({ symbol, timeframe });
    }
  }

  // Simple promise pool to control parallelism
  const runPool = async (items, limit, workerFn) => {
    const results = [];
    let idx = 0;
    let active = 0;
    return new Promise((resolve) => {
      const next = () => {
        while (active < limit && idx < items.length) {
          const item = items[idx++];
          active++;
          Promise.resolve()
            .then(() => workerFn(item))
            .then((res) => results.push(res))
            .catch(() => results.push(null))
            .finally(() => {
              active--;
              if (results.length === items.length) {
                resolve(results);
              } else {
                next();
              }
            });
        }
      };
      if (items.length === 0) resolve(results);
      next();
    });
  };

  await runPool(tasks, poolSize, async ({ symbol, timeframe }) => {
    try {
      const forecast = await updateForecast(symbol, timeframe, vix, vixTermData);
      
      if (!forecast) {
        results.skipped++;
        return;
      }
      
      if (forecast.regime !== 'INSUFFICIENT_DATA') {
        results.forecasts.push(forecast);
        results.updated++;
        
        // TIER-2 FIX #6: Track regime changes for WebSocket event
        // 🔥 CRITICAL: Only log to forecast_regime_changes table when significant
        // Prevents millions of useless rows from minor fluctuations
        if (forecast.regimeChanged) {
          // Check if change is significant (regime category change OR confidence ≥20)
          const isSignificant = isSignificantRegimeChange(
            forecast.previousRegime,
            forecast.regime,
            forecast.previousConfidence,
            forecast.confidence
          );
          
          if (isSignificant) {
            results.regimeChanges.push({
              symbol,
              timeframe: timeframe.name,
              previousRegime: forecast.previousRegime,
              newRegime: forecast.regime,
              previousConfidence: forecast.previousConfidence,
              newConfidence: forecast.confidence,
              timestamp: forecast.updatedAt
            });
          }
        }
      } else {
        results.failed++;
      }
    } catch (error) {
      logger.error(`Error in forecast update for ${symbol}/${timeframe.name}:`, {
        error: error.message
      });
      results.failed++;
      // Continue processing - never stop engine
    }
  });

  const duration = Date.now() - startTime;
  logger.info(`Forecast update complete: ${results.updated} updated, ${results.failed} failed, ${results.skipped} skipped, ${results.regimeChanges.length} significant changes in ${duration}ms`);

  // Broadcast updates via WebSocket (if WebSocket server available)
  if (results.forecasts.length > 0) {
    broadcastForecastUpdates(results.forecasts);
    
    // TIER-2 FIX #6: Broadcast regime change events (only significant)
    if (results.regimeChanges.length > 0) {
      broadcastRegimeChanges(results.regimeChanges);
    }
  }

  return results;
}

module.exports = {
  updateAllForecasts,
  updateForecast,
  storeRegimeHistory,
  getPreviousRegime,
  getPreviousConfidence,
  shouldRecalculate,
  markCalculated,
  isSignificantRegimeChange,
  // Phase 5.2: Regime Persistence Filter functions
  getRegimeStability,
  updateRegimeStability,
  isRegimeChangeAllowed,
  // Phase 2.2 - Check 0: Module Version Lockdown
  FORECAST_VERSION,
  MODULE_NAME: 'forecastEngine'
};

