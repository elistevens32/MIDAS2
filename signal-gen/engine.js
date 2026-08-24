/**
 * Signal Engine Core
 * 
 * The core signal generation engine that processes deployments and generates signals.
 * Runs every bar and ensures 100% reproducible signals identical to backtests.
 * 
 * Phase 5.9: TSN Filters Integrated into Signal Engine
 * 
 * ⚠️ TIER-1 FIX #1: TSN Filters Run FIRST (Before Strategy Logic)
 * ⚠️ TIER-1 FIX #2: Never uses IBKR raw bars - always uses data_snapshots
 * ⚠️ TIER-1 FIX #3: Prevents double entries by checking position state
 * ⚠️ TIER-2 FIX #7: Validates bar timestamps to detect stale feeds
 */

const { logger } = require('../utils/logger');
const redis = require('../config/redisConfig');
const pool = require('../config/dbConfig');
const configLoader = require('./config/configLoader');
const { loadBarsForDeployment } = require('./utils/dataLoader');
const { validateBarTimestamp } = require('./utils/barUpdater');
const tsnManager = require('./tsn/tsnManager');
const strategyFactory = require('./strategies/strategyFactory');
const { tradeSignalQueue } = require('../jobs/queues');
const { processEnsembleDeployment } = require('./ensemble/voting');
// Phase 9.2: Prometheus metrics integration
const prometheusMetrics = require('./monitoring/prometheusMetrics');

// Phase 3: Integration Point 3 - Redis Stream for Trade Manager
// Import Redis Stream constant (fallback to string if TypeScript not available)
let SIGNAL_STREAM = 'signal-stream';
try {
  const redisKeys = require('../shared/constants/redisKeys');
  SIGNAL_STREAM = redisKeys.SIGNAL_STREAM || 'signal-stream';
} catch (error) {
  // TypeScript constants not available, use string constant
  logger.debug('Using string constant for SIGNAL_STREAM (TypeScript constants not available)');
}

/**
 * Log TSN filter result to database
 * 
 * Phase 5.9: Logs TSN filter check results to tsn_filter_results table for auditing and analysis
 * 
 * @param {Object} filterResult - TSN filter result data
 * @param {number|string} filterResult.deploymentId - Deployment ID
 * @param {string} [filterResult.signalId] - Signal ID (if available)
 * @param {string} filterResult.filterName - Filter name ('ADX', 'SESSION', 'VIX', 'CONSECUTIVE_LOSS', 'ATR_SPIKE')
 * @param {boolean} filterResult.blocked - Whether filter blocked the signal
 * @param {string} [filterResult.reason] - Reason for blocking/passing
 * @param {number} [filterResult.filterValue] - Filter value (ADX, VIX, ATR ratio, etc.)
 * @param {number} [filterResult.thresholdValue] - Threshold value that triggered block
 * @param {string} [filterResult.actionTaken] - Action taken ('BLOCKED', 'PAUSED', 'HALVED_SIZE')
 * @returns {Promise<void>}
 */
async function logTsnFilterResult(filterResult) {
  try {
    const {
      deploymentId,
      signalId = null,
      filterName,
      blocked,
      reason = null,
      filterValue = null,
      thresholdValue = null,
      actionTaken = blocked ? 'BLOCKED' : null
    } = filterResult;

    await pool.query(
      `INSERT INTO tsn_filter_results (
        deployment_id, signal_id, filter_name, blocked, reason,
        filter_value, threshold_value, action_taken, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        deploymentId,
        signalId,
        filterName,
        blocked,
        reason,
        filterValue,
        thresholdValue,
        actionTaken,
        new Date()
      ]
    );

    logger.debug('TSN filter result logged to database', {
      deploymentId,
      filterName,
      blocked
    });

  } catch (error) {
    // Non-blocking - don't fail signal generation if logging fails
    logger.error('Error logging TSN filter result', {
      deploymentId: filterResult.deploymentId,
      filterName: filterResult.filterName,
      error: error.message
    });
  }
}

/**
 * Log signal to database
 * 
 * @param {Object} signalData - Signal data to log
 * @returns {Promise<void>}
 */
async function logSignalToDatabase(signalData) {
  try {
    const {
      deploymentId,
      strategyId,
      symbol,
      direction,
      entryPrice,
      entryType = 'market',
      stopPrice,
      stopTicks,
      targetPrice,
      targetTicks,
      confidence,
      timestamp,
      barTime,
      regime,
      blocked_by_tsn = false,
      tsn_filter_name = null,
      position_state = null,
      bars_since_entry = null,
      reason = 'Strategy signal'
    } = signalData;

    // Generate unique signal ID
    const signalId = `signal-${Date.now()}-${deploymentId}-${Math.random().toString(36).substr(2, 9)}`;

    // Determine signal type
    let signalType = 'ENTRY';
    if (direction === 'long') {
      signalType = 'ENTRY_LONG';
    } else if (direction === 'short') {
      signalType = 'ENTRY_SHORT';
    } else if (signalData.signalType) {
      signalType = signalData.signalType; // For EXIT_TIME, etc.
    }

    // Determine status
    const status = blocked_by_tsn ? 'BLOCKED_BY_TSN' : 'PENDING';

    // Insert into trade_signals table
    await pool.query(
      `INSERT INTO trade_signals (
        signal_id, deployment_id, strategy_id, symbol, signal_type, direction,
        entry_price, stop_price, target_price, confidence, reason,
        blocked_by_tsn, tsn_filter_name, position_state, bars_since_entry,
        created_at, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
      ON CONFLICT (signal_id) DO NOTHING`,
      [
        signalId,
        deploymentId,
        strategyId,
        symbol,
        signalType,
        direction,
        entryPrice || null,
        stopPrice,
        targetPrice || null,
        confidence || 50,
        reason,
        blocked_by_tsn,
        tsn_filter_name,
        position_state,
        bars_since_entry,
        new Date(timestamp || Date.now()),
        status
      ]
    );

    logger.debug('Signal logged to database', {
      signalId,
      deploymentId,
      symbol,
      signalType,
      blocked_by_tsn
    });
  } catch (error) {
    logger.error('Error logging signal to database', {
      error: error.message,
      signalData
    });
    // Don't throw - logging failure shouldn't stop signal generation
  }
}

/**
 * Get tick size for a symbol
 * Helper function for calculating stopPrice from stopTicks
 * @param {string} symbol - Trading symbol
 * @returns {number} Tick size
 */
function getTickSize(symbol) {
  const symbolUpper = symbol.toUpperCase();
  const tickSizes = {
    'ES': 0.25,   // E-mini S&P 500
    'NQ': 0.25,   // E-mini Nasdaq
    'YM': 1.0,    // E-mini Dow
    'RTY': 0.10,  // E-mini Russell 2000
    'MES': 0.25,  // Micro E-mini S&P 500
    'MNQ': 0.25,  // Micro E-mini Nasdaq
    'MYM': 1.0,   // Micro E-mini Dow
    'M2K': 0.10   // Micro E-mini Russell 2000
  };
  
  return tickSizes[symbolUpper] || 0.25; // Default to 0.25
}

/**
 * Validate signal structure
 * 
 * @param {Object} signal - Signal object
 * @returns {Object} { valid: boolean, errors: string[] }
 */
function validateSignal(signal) {
  const errors = [];

  if (!signal) {
    return { valid: false, errors: ['Signal is null or undefined'] };
  }

  // Required fields (TIER-1 FIX #1)
  if (!signal.deploymentId) {
    errors.push('Missing deploymentId');
  }
  if (!signal.strategyId) {
    errors.push('Missing strategyId');
  }
  if (!signal.symbol) {
    errors.push('Missing symbol');
  }
  if (!signal.direction) {
    errors.push('Missing direction');
  }
  if (!signal.stopPrice && !signal.stopTicks) {
    errors.push('Missing stopPrice or stopTicks (TIER-1 FIX #1)');
  }
  if (!signal.entryType) {
    errors.push('Missing entryType');
  }
  if (signal.confidence === undefined || signal.confidence === null) {
    errors.push('Missing confidence');
  }
  if (!signal.timestamp) {
    errors.push('Missing timestamp');
  }
  if (!signal.barTime) {
    errors.push('Missing barTime');
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Process a single deployment and generate signal if conditions are met
 * 
 * @param {Object} deployment - Deployment object from database
 * @returns {Promise<Object|null>} Generated signal or null
 */
async function processDeployment(deployment) {
  try {
    // STEP 1: Get cached bars using exact snapshot source (TIER-1 FIX #2)
    let bars;
    try {
      bars = await loadBarsForDeployment(deployment);
      
      if (!bars || bars.length === 0) {
        logger.warn('No bars available for deployment', {
          deploymentId: deployment.id,
          symbol: deployment.symbol,
          timeframe: deployment.timeframe
        });
        return null;
      }

      // Validate bar timestamps (TIER-2 FIX #7)
      const latestBar = bars[bars.length - 1];
      const validation = validateBarTimestamp(latestBar, deployment.timeframe);
      if (!validation.valid) {
        logger.warn('Stale bar detected - skipping signal generation', {
          deploymentId: deployment.id,
          symbol: deployment.symbol,
          reason: validation.reason,
          ageSeconds: validation.ageSeconds
        });
        return null;
      }
    } catch (error) {
      logger.error('Error loading bars for deployment', {
        deploymentId: deployment.id,
        symbol: deployment.symbol,
        error: error.message
      });
      return null;
    }

    // STEP 2: Check position state (TIER-1 FIX #3)
    // ⚠️ CRITICAL ENFORCEMENT - Prevent double entries
    // MANDATORY: Reads current_position from DB (Trade Hub is single source of truth)
    const currentPosition = deployment.current_position || 'flat';
    const barsSinceEntry = deployment.bars_since_entry || 0;
    
    // Parse parameters (may be JSON string from database)
    let params = {};
    if (deployment.parameters) {
      if (typeof deployment.parameters === 'string') {
        try {
          params = JSON.parse(deployment.parameters);
        } catch (error) {
          logger.warn('Failed to parse deployment parameters as JSON', {
            deploymentId: deployment.id,
            error: error.message
          });
        }
      } else if (typeof deployment.parameters === 'object') {
        params = deployment.parameters;
      }
    }
    
    const allowPyramiding = params.allowPyramiding === true;

    const positionState = {
      currentPosition,
      barsSinceEntry
    };

    // Check before generating ENTRY signals
    if (currentPosition !== 'flat' && !allowPyramiding) {
      logger.info('Skipping signal - already in position', {
        deploymentId: deployment.id,
        currentPosition,
        allowPyramiding
      });
      return null; // Already in trade - no new entries
    }

    // STEP 3: Check global trading halted flag (TIER-1 FIX #2)
    // ⚠️ EXACT FIX: Global halt flag check FIRST (before TSN filters)
    const tradingHalted = await redis.get('midas:trading:halted');
    if (tradingHalted) {
      logger.warn('Signal blocked - trading halted globally', {
        deploymentId: deployment.id,
        reason: 'TRADING_HALTED',
        haltReason: tradingHalted
      });
      // Phase 9.2: Track blocked signal in Prometheus
      prometheusMetrics.incrementSignalsBlocked('TRADING_HALTED', `Trading halted: ${tradingHalted}`);
      await logSignalToDatabase({
        deploymentId: deployment.id,
        strategyId: deployment.strategy_id?.toString() || 'unknown',
        symbol: deployment.symbol,
        direction: 'long', // Placeholder
        stopPrice: 0,
        confidence: 0,
        timestamp: Date.now(),
        barTime: new Date().toISOString(),
        blocked_by_tsn: true,
        tsn_filter_name: 'TRADING_HALTED',
        reason: `Trading halted: ${tradingHalted}`,
        status: 'BLOCKED_BY_TSN'
      });
      return null; // ← INSTANTLY STOP emitting signals
    }

    // Phase 5.3: Check VIX pause flag (pauses ALL intraday strategies when VIX > threshold)
    const vixPaused = await redis.get('midas:vix:paused');
    if (vixPaused === 'true') {
      const vixValue = await redis.get('midas:vix:paused:vixValue');
      logger.warn('Signal blocked - VIX filter paused all intraday strategies', {
        deploymentId: deployment.id,
        reason: 'VIX_PAUSED',
        vixValue: vixValue || 'unknown'
      });
      // Phase 9.2: Track blocked signal in Prometheus
      prometheusMetrics.incrementSignalsBlocked('VIX', `VIX filter paused (VIX: ${vixValue || 'unknown'})`);
      await logSignalToDatabase({
        deploymentId: deployment.id,
        strategyId: deployment.strategy_id?.toString() || 'unknown',
        symbol: deployment.symbol,
        direction: 'long', // Placeholder
        stopPrice: 0,
        confidence: 0,
        timestamp: Date.now(),
        barTime: new Date().toISOString(),
        blocked_by_tsn: true,
        tsn_filter_name: 'VIX',
        reason: `VIX filter paused all intraday strategies (VIX: ${vixValue || 'unknown'})`,
        status: 'BLOCKED_BY_TSN'
      });
      return null; // ← INSTANTLY STOP emitting signals
    }

    // STEP 4: TSN FILTERS CHECK (GLOBAL - BEFORE STRATEGY LOGIC)
    // ⚠️ TIER-1 FIX #1: TSN Filters Run FIRST
    // Phase 5.9: TSN Filters Integrated into Signal Engine
    const tsnCheck = await tsnManager.checkAllTsnFilters(deployment, bars, deployment.symbol);
    
    // Phase 5.9: Log TSN filter result to tsn_filter_results table (for auditing)
    // Generate signal ID for logging (even if blocked)
    const signalIdForLogging = `signal-${Date.now()}-${deployment.id}-${Math.random().toString(36).substr(2, 9)}`;
    
    if (tsnCheck.blocked) {
      logger.info('Signal blocked by TSN filter', {
        deploymentId: deployment.id,
        filterName: tsnCheck.filterName,
        reason: tsnCheck.reason
      });
      
      // Phase 9.2: Track blocked signal in Prometheus
      prometheusMetrics.incrementSignalsBlocked(
        tsnCheck.filterName || 'UNKNOWN',
        tsnCheck.reason || 'TSN filter blocked'
      );
      
      // Phase 5.9: Log TSN filter result to tsn_filter_results table
      await logTsnFilterResult({
        deploymentId: deployment.id,
        signalId: signalIdForLogging,
        filterName: tsnCheck.filterName,
        blocked: true,
        reason: tsnCheck.reason,
        filterValue: tsnCheck.filterValue || null,
        thresholdValue: tsnCheck.threshold || null,
        actionTaken: tsnCheck.action || 'BLOCKED'
      });
      
      // TIER-2 FIX #8: Log with blocked_by_tsn flag to trade_signals table
      await logSignalToDatabase({
        deploymentId: deployment.id,
        strategyId: deployment.strategy_id?.toString() || 'unknown',
        symbol: deployment.symbol,
        direction: 'long', // Placeholder
        stopPrice: 0,
        confidence: 0,
        timestamp: Date.now(),
        barTime: new Date().toISOString(),
        blocked_by_tsn: true,
        tsn_filter_name: tsnCheck.filterName,
        reason: tsnCheck.reason,
        status: 'BLOCKED_BY_TSN'
      });
      return null; // ← BLOCK BEFORE strategy runs
    } else {
      // Phase 5.9: Log passed TSN filters (for analysis - only if filter was checked)
      // Note: We only log if a filter was actually checked (not just "all passed")
      // This prevents excessive logging when all filters pass
      if (tsnCheck.filterName) {
        // This means a filter was checked but didn't block (e.g., HALVE_SIZE action)
        await logTsnFilterResult({
          deploymentId: deployment.id,
          signalId: signalIdForLogging,
          filterName: tsnCheck.filterName,
          blocked: false,
          reason: tsnCheck.reason,
          filterValue: tsnCheck.filterValue || null,
          thresholdValue: tsnCheck.threshold || null,
          actionTaken: tsnCheck.action || null
        });
      }
    }

    // STEP 5: STRATEGY LOGIC (only runs if TSN filters pass)
    const strategy = strategyFactory.createStrategy(deployment);
    
    // Check max holding time if in position (TIER-1 FIX #4)
    if (currentPosition !== 'flat') {
      const maxHoldingCheck = strategy.checkMaxHoldingTime(barsSinceEntry);
      if (maxHoldingCheck) {
        // Generate EXIT_TIME signal (goes through normal pipeline for audit trail)
        logger.info('Max holding time reached - generating EXIT signal', {
          deploymentId: deployment.id,
          barsSinceEntry,
          currentPosition
        });
        // Note: EXIT_TIME signal handling will be implemented in Trade Hub
        return maxHoldingCheck; // EXIT_TIME signal
      }
    }

    // Phase 6.1: Check strategy-specific regime validity
    // This is OPTIONAL and strategy-specific (different from TSN filters)
    // Phase 2.1: Enhanced logging for regime verification
    logger.debug('Checking strategy-specific regime validity', {
      deploymentId: deployment.id,
      symbol: deployment.symbol,
      timeframe: deployment.timeframe
    });
    
    if (!strategy.isRegimeValid(bars)) {
      // Phase 4.1: Track regime block
      prometheusMetrics.incrementRegimeBlock('strategy_specific', 'strategy_specific');
      
      logger.info('Signal blocked by strategy-specific regime filter', {
        deploymentId: deployment.id,
        strategyId: deployment.strategy_id,
        symbol: deployment.symbol,
        timeframe: deployment.timeframe,
        reason: 'Strategy isRegimeValid() returned false'
      });
      return null; // Regime not valid for this strategy
    }

    // Phase 2.2: Explicit Safety Net Checks
    // 🛡️ CRITICAL: Final gatekeeper checks BEFORE signal generation
    // These checks are redundant with forecast filter but add critical safety net
    // Non-negotiable in real trading - prevents catastrophic mistakes
    
    // Safety check 1: Ensure deployment is active
    if (!deployment.active) {
      logger.warn('Skipping inactive deployment - safety net check', {
        deploymentId: deployment.id,
        symbol: deployment.symbol,
        timeframe: deployment.timeframe,
        active: deployment.active
      });
      return null;
    }
    
    // Safety check 2: Get forecast - CRITICAL: no regime = no trade
    // Phase 4.4: Enhanced error handling with retry logic
    const { getForecast, isForecastAvailable } = require('./utils/forecast');
    let forecast;
    
    try {
      // Try with one retry for transient Redis errors
      forecast = await getForecast(deployment.symbol, deployment.timeframe || '5min', {
        retryCount: 1,
        retryDelay: 100
      });
    } catch (error) {
      // Phase 4.4: Enhanced error logging
      logger.error('Error retrieving forecast - safety net blocking signal', {
        deploymentId: deployment.id,
        symbol: deployment.symbol,
        timeframe: deployment.timeframe,
        errorCategory: error.code === 'ECONNREFUSED' ? 'redis_unavailable' : 'forecast_error',
        errorCode: error.code || 'N/A',
        errorMessage: error.message,
        reason: 'CRITICAL: Forecast Engine unavailable - no regime = no trade'
      });
      
      // Track safety net block
      prometheusMetrics.incrementRegimeBlock('NO_FORECAST', 'safety_net');
      prometheusMetrics.incrementSignalsBlocked('SAFETY_NET', 'forecast_error');
      return null; // CRITICAL: no regime = no trade
    }
    
    if (!forecast) {
      // Phase 4.4: Check if forecast key exists (to distinguish between missing vs expired)
      let forecastAvailable = false;
      try {
        forecastAvailable = await isForecastAvailable(deployment.symbol, deployment.timeframe || '5min');
      } catch (error) {
        // If we can't check availability, assume unavailable
        logger.warn('Cannot check forecast availability', {
          deploymentId: deployment.id,
          symbol: deployment.symbol,
          timeframe: deployment.timeframe,
          error: error.message
        });
      }
      
      logger.error('No forecast available - safety net blocking signal', {
        deploymentId: deployment.id,
        symbol: deployment.symbol,
        timeframe: deployment.timeframe,
        forecastKeyExists: forecastAvailable,
        reason: forecastAvailable 
          ? 'Forecast key exists but data is invalid or expired - CRITICAL: no regime = no trade'
          : 'Forecast key does not exist - Forecast Engine may be down or not initialized - CRITICAL: no regime = no trade',
        actionableMessage: forecastAvailable
          ? 'Check Forecast Engine logs for data parsing errors'
          : 'Ensure Forecast Engine is running and has generated forecasts for this symbol/timeframe'
      });
      
      // Track safety net block
      prometheusMetrics.incrementRegimeBlock('NO_FORECAST', 'safety_net');
      prometheusMetrics.incrementSignalsBlocked('SAFETY_NET', 'no_forecast');
      return null; // CRITICAL: no regime = no trade
    }
    
    // Safety check 3: Block in crash mode or high volatility (non-negotiable)
    if (forecast.regime === 'CRASH_MODE' || forecast.regime === 'HIGH_VOL') {
      logger.warn('Signal blocked by safety net - dangerous regime', {
        deploymentId: deployment.id,
        symbol: deployment.symbol,
        timeframe: deployment.timeframe,
        regime: forecast.regime,
        reason: 'Non-negotiable safety net: CRASH_MODE or HIGH_VOL blocks all signals'
      });
      // Track safety net block
      prometheusMetrics.incrementRegimeBlock(forecast.regime, 'safety_net');
      prometheusMetrics.incrementSignalsBlocked('SAFETY_NET', forecast.regime);
      return null;
    }
    
    // Phase 2.2: Log that safety net checks passed
    logger.debug('Safety net checks passed', {
      deploymentId: deployment.id,
      symbol: deployment.symbol,
      timeframe: deployment.timeframe,
      regime: forecast.regime,
      active: deployment.active
    });

    // Generate signal from strategy
    const signal = strategy.generateSignal(bars, positionState);
    
    if (!signal) {
      return null; // No signal generated
    }

    // Phase 11.5: Multi-Timeframe Alignment Check
    // 🎯 CRITICAL PRINCIPLE: Never fight the higher timeframe
    // Check forecast filter with signal direction for full multi-timeframe alignment
    // This runs AFTER signal generation when direction is known (enables multi-timeframe check)
    // Phase 2.1: Enhanced logging for regime verification
    logger.debug('Checking forecast filter (multi-timeframe regime alignment)', {
      deploymentId: deployment.id,
      symbol: deployment.symbol,
      timeframe: deployment.timeframe,
      signalDirection: signal.direction
    });
    
    const { checkForecastFilter } = require('./tsn/forecastFilter');
    const latestBar = bars && bars.length > 0 ? bars[bars.length - 1] : null;
    const barTimestamp = latestBar ? latestBar.timestamp : Date.now();
    
    // Get TSN config for forecast filter (allows per-deployment overrides)
    const tsnConfig = tsnManager.getTsnConfig(deployment);
    
    const forecastCheck = await checkForecastFilter(
      deployment.symbol,
      deployment.timeframe || '5min',
      signal.direction, // 'long' or 'short' - enables multi-timeframe alignment check
      barTimestamp, // TIER-0: Session check
      bars, // TIER-0: Rollover gap detection
      tsnConfig // Phase 11.3: Per-deployment config overrides
    );
    
    // Phase 2.1: Enhanced logging - log forecast check result regardless of outcome
    logger.debug('Forecast filter check completed', {
      deploymentId: deployment.id,
      symbol: deployment.symbol,
      timeframe: deployment.timeframe,
      blocked: forecastCheck.blocked,
      reason: forecastCheck.reason,
      regime: forecastCheck.regime,
      filterName: forecastCheck.filterName
    });
    
    if (forecastCheck.blocked) {
      logger.info('Signal blocked by forecast filter (multi-timeframe alignment)', {
        deploymentId: deployment.id,
        reason: forecastCheck.reason,
        signalDirection: signal.direction,
        regime: forecastCheck.regime,
        timeframe: deployment.timeframe,
        filterName: forecastCheck.filterName,
        symbol: deployment.symbol
      });
      
      // Log to database for audit trail (Phase 11.5)
      await logSignalToDatabase({
        deploymentId: deployment.id,
        strategyId: deployment.strategy_id?.toString() || 'unknown',
        symbol: deployment.symbol,
        direction: signal.direction,
        entryPrice: signal.entryPrice || 0,
        stopPrice: signal.stopPrice || 0,
        targetPrice: signal.targetPrice || 0,
        confidence: signal.confidence || 0,
        timestamp: Date.now(),
        barTime: latestBar ? new Date(latestBar.timestamp).toISOString() : new Date().toISOString(),
        blocked_by_tsn: true,
        tsn_filter_name: forecastCheck.filterName || 'FORECAST',
        reason: forecastCheck.reason,
        regime: forecastCheck.regime,
        position_state: currentPosition,
        bars_since_entry: barsSinceEntry
      });
      
      // Log TSN filter result for analysis
      await logTsnFilterResult({
        deploymentId: deployment.id,
        signalId: null, // Signal was blocked before ID generation
        filterName: forecastCheck.filterName || 'FORECAST',
        blocked: true,
        reason: forecastCheck.reason,
        filterValue: forecastCheck.adx || forecastCheck.atrRatio || forecastCheck.vix,
        thresholdValue: null, // Forecast doesn't use thresholds
        actionTaken: 'BLOCKED'
      });
      
      return null; // Block signal
    }

    // STEP 6: Calculate confidence score (Phase 6.2)
    const { calculateConfidence } = require('./monitoring/confidenceScorer');
    
    // Add symbol and timeframe to signal for confidence calculation
    const signalWithMetadata = {
      ...signal,
      symbol: deployment.symbol,
      timeframe: deployment.timeframe || '5min' // Default to 5min if not specified
    };
    
    const calculatedConfidence = await calculateConfidence(signalWithMetadata, bars);
    
    // Use calculated confidence if signal doesn't have one, or enhance existing confidence
    const finalConfidence = signal.confidence !== undefined 
      ? Math.round((signal.confidence + calculatedConfidence) / 2) // Average strategy and calculated confidence
      : calculatedConfidence;
    
    // Phase 6.2: Filter low-confidence signals using config threshold
    const config = configLoader.loadConfig();
    const minConfidence = config.signal.minConfidenceThreshold || 50;
    
    if (finalConfidence < minConfidence) {
      logger.debug('Signal filtered due to low confidence', {
        deploymentId: deployment.id,
        confidence: finalConfidence,
        threshold: minConfidence
      });
      return null; // Filter out low-confidence signals
    }

    // STEP 7: Validate and enrich signal
    const validation = validateSignal(signal);
    if (!validation.valid) {
      logger.error('Signal validation failed', {
        deploymentId: deployment.id,
        errors: validation.errors,
        signal
      });
      return null;
    }

    // Add deployment metadata and enhanced confidence
    const enrichedSignal = {
      ...signal,
      deploymentId: deployment.id.toString(),
      strategyId: deployment.strategy_id?.toString() || signal.strategyId || 'unknown',
      symbol: deployment.symbol,
      timestamp: signal.timestamp || Date.now(),
      barTime: signal.barTime || new Date().toISOString(),
      confidence: finalConfidence, // Use calculated/enhanced confidence
      _version: 2
    };

    // STEP 7: Process Signal
    // Log to database
    await logSignalToDatabase({
      ...enrichedSignal,
      blocked_by_tsn: false,
      position_state: currentPosition,
      bars_since_entry: barsSinceEntry
    });

    // Phase 3: Integration Point 3 - Emit to Redis Stream for Trade Manager
    // ⚠️ TIER-1 FIX: Signal MUST include stopPrice (mandatory)
    try {
      // Validate stopPrice is present (TIER-1 FIX #1)
      if (!enrichedSignal.stopPrice && !enrichedSignal.stopTicks) {
        logger.error('Signal missing stopPrice - cannot emit to stream', {
          deploymentId: deployment.id,
          symbol: enrichedSignal.symbol,
          direction: enrichedSignal.direction
        });
        throw new Error('Signal missing stopPrice - required for Trade Manager risk checks');
      }

      // Calculate stopPrice from stopTicks if needed
      let stopPrice = enrichedSignal.stopPrice;
      if (!stopPrice && enrichedSignal.stopTicks && enrichedSignal.entryPrice) {
        const tickSize = getTickSize(enrichedSignal.symbol);
        const stopDistance = enrichedSignal.stopTicks * tickSize;
        stopPrice = enrichedSignal.direction === 'long' 
          ? enrichedSignal.entryPrice - stopDistance
          : enrichedSignal.entryPrice + stopDistance;
      }

      // Emit to Redis Stream (signal-stream) for Trade Manager
      await redis.xadd(SIGNAL_STREAM, '*',
        'strategyId', enrichedSignal.strategyId?.toString() || 'unknown',
        'symbol', enrichedSignal.symbol,
        'direction', enrichedSignal.direction,
        'entry', enrichedSignal.entryPrice?.toString() || '',
        'stopPrice', stopPrice.toString(), // ⚠️ MANDATORY (TIER-1 FIX #1)
        'target', enrichedSignal.targetPrice?.toString() || '',
        'confidence', enrichedSignal.confidence?.toString() || '50',
        'timestamp', enrichedSignal.timestamp?.toString() || Date.now().toString(),
        'barTime', enrichedSignal.barTime || new Date().toISOString(),
        'deploymentId', deployment.id.toString()
      );

      logger.info('Signal emitted to Redis Stream', {
        deploymentId: deployment.id,
        symbol: enrichedSignal.symbol,
        direction: enrichedSignal.direction,
        strategyId: enrichedSignal.strategyId,
        stopPrice: stopPrice,
        stream: SIGNAL_STREAM
      });

      // Phase 9.2: Track emitted signal in Prometheus
      prometheusMetrics.incrementSignalsEmitted(
        enrichedSignal.symbol,
        enrichedSignal.direction,
        enrichedSignal.strategyId
      );

    } catch (streamError) {
      logger.error('Error emitting signal to Redis Stream', {
        deploymentId: deployment.id,
        error: streamError.message,
        stack: streamError.stack,
        signal: enrichedSignal
      });
      // Don't throw - signal is logged, stream failure is recoverable
    }

    // Also enqueue to trade-signal-queue for backward compatibility (legacy worker)
    try {
      await tradeSignalQueue.add('strategy-signal', {
        signalId: `signal-${Date.now()}-${deployment.id}`,
        deploymentId: deployment.id,
        strategyId: enrichedSignal.strategyId,
        symbol: enrichedSignal.symbol,
        direction: enrichedSignal.direction,
        entryPrice: enrichedSignal.entryPrice,
        entryType: enrichedSignal.entryType,
        stopPrice: enrichedSignal.stopPrice,
        stopTicks: enrichedSignal.stopTicks,
        targetPrice: enrichedSignal.targetPrice,
        targetTicks: enrichedSignal.targetTicks,
        confidence: enrichedSignal.confidence,
        timestamp: enrichedSignal.timestamp,
        barTime: enrichedSignal.barTime,
        regime: enrichedSignal.regime
      }, {
        priority: 5,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 }
      });

      logger.debug('Signal also enqueued to trade-signal-queue (legacy)', {
        deploymentId: deployment.id,
        symbol: enrichedSignal.symbol
      });
    } catch (queueError) {
      logger.warn('Error enqueueing signal to legacy queue (non-critical)', {
        deploymentId: deployment.id,
        error: queueError.message
      });
      // Don't throw - Redis Stream emission is primary, legacy queue is secondary
    }

    return enrichedSignal;

  } catch (error) {
    logger.error('Error processing deployment', {
      deploymentId: deployment.id,
      symbol: deployment.symbol,
      error: error.message,
      stack: error.stack
    });
    return null; // Return null on error (don't throw - one deployment failure shouldn't stop others)
  }
}

/**
 * Process all active deployments
 * 
 * @returns {Promise<Array<Object>>} Array of generated signals
 */
async function processAllDeployments() {
  try {
    // Query strategy_deployments table for active deployments
    const result = await pool.query(
      `SELECT * FROM strategy_deployments 
       WHERE active = true 
       AND (status IS NULL OR status = 'active')
       ORDER BY id ASC`,
      []
    );

    const deployments = result.rows;
    logger.info(`Processing ${deployments.length} active deployments`);

    const signals = [];

    // Process each deployment
    for (const deployment of deployments) {
      try {
        // Parse parameters for each deployment (may be JSON string from database)
        if (deployment.parameters && typeof deployment.parameters === 'string') {
          try {
            deployment.parameters = JSON.parse(deployment.parameters);
          } catch (error) {
            logger.warn('Failed to parse deployment parameters as JSON', {
              deploymentId: deployment.id,
              error: error.message
            });
            deployment.parameters = {};
          }
        }
        
        // Filter out paused deployments (Redis flag)
        const paused = await redis.get(`deployment:${deployment.id}:paused`);
        if (paused === 'true') {
          logger.debug('Deployment paused - skipping', {
            deploymentId: deployment.id
          });
          continue;
        }

        // Phase 6.3.4: Check if this is an ensemble deployment
        const isEnsemble = deployment.type === 'ensemble' || 
                          (deployment.parameters && deployment.parameters.ensemble === true) ||
                          (deployment.parameters && Array.isArray(deployment.parameters.strategyIds));

        if (isEnsemble) {
          // Process ensemble deployment
          try {
            // Get bars for ensemble (all strategies in ensemble use same symbol/timeframe)
            const bars = await loadBarsForDeployment(deployment);
            if (!bars || bars.length === 0) {
              logger.warn('No bars available for ensemble deployment', {
                deploymentId: deployment.id,
                symbol: deployment.symbol
              });
              continue;
            }

            // Get position state
            const currentPosition = deployment.current_position || 'flat';
            const barsSinceEntry = deployment.bars_since_entry || 0;
            const positionState = {
              currentPosition,
              barsSinceEntry
            };

            // Process ensemble deployment
            const ensembleSignal = await processEnsembleDeployment(
              deployment,
              bars,
              positionState,
              processDeployment // Pass processDeployment as callback for individual strategies
            );

            if (ensembleSignal) {
              signals.push(ensembleSignal);
            }
          } catch (ensembleError) {
            logger.error('Error processing ensemble deployment', {
              deploymentId: deployment.id,
              error: ensembleError.message,
              stack: ensembleError.stack
            });
            // Continue processing other deployments
          }
        } else {
          // Process regular deployment
          const signal = await processDeployment(deployment);
          if (signal) {
            signals.push(signal);
          }
        }
      } catch (error) {
        // Handle errors gracefully (one deployment failure doesn't stop others)
        logger.error('Error processing deployment in batch', {
          deploymentId: deployment.id,
          error: error.message
        });
        // Continue to next deployment
      }
    }

    logger.info(`Processed ${deployments.length} deployments, generated ${signals.length} signals`);
    return signals;

  } catch (error) {
    logger.error('Error processing all deployments', {
      error: error.message,
      stack: error.stack
    });
    return []; // Return empty array on error
  }
}

module.exports = {
  processDeployment,
  processAllDeployments,
  logSignalToDatabase,
  validateSignal,
  logTsnFilterResult
};

