/**
 * Hybrid Backtest Engine
 * 
 * Phase 2 - Feature 2.1: Vectorized + Event-Driven Hybrid Engine
 * 
 * **Architecture:**
 * - Vectorized engine for <1h timeframes (fast, prevents lookahead on intraday)
 * - Event-driven engine for >4h timeframes (prevents lookahead on daily/weekly)
 * - Automatic timeframe detection and engine selection
 * 
 * **Performance Target:** <8 seconds for 10y daily data
 * 
 * **Integration:**
 * - Uses Run Engine bar cache (single source of truth)
 * - Replays Signal Gen strategies exactly (bar-by-bar)
 * - Applies TSN filter chain
 * - Applies Trade Manager risk logic
 * 
 * @module backtester/engine/hybridEngine
 */

const { logger } = require('../../utils/logger');
const vectorizedEngine = require('./vectorizedEngine');
const eventDrivenEngine = require('./eventDrivenEngine');
const { detectOutOfSampleDecay } = require('./outOfSampleDecayDetector');
// Phase 2.2 - Check 0: Module Version Lockdown
const { BACKTESTER_VERSION } = require('../../shared/constants/versions');

/**
 * Detect timeframe and determine which engine to use
 * 
 * @param {string} timeframe - Timeframe string (e.g., '1m', '5m', '15m', '1h', '4h', 'daily')
 * @returns {Object} Engine selection: { engine: 'vectorized' | 'event-driven', reason: string }
 */
function detectTimeframe(timeframe) {
  // Normalize timeframe string
  const normalized = timeframe.toLowerCase().trim();
  
  // Map timeframes to minutes
  const timeframeMinutes = {
    '1m': 1,
    '5m': 5,
    '15m': 15,
    '30m': 30,
    '1h': 60,
    '4h': 240,
    'daily': 1440,
    'weekly': 10080
  };
  
  // Extract numeric value and unit
  const match = normalized.match(/^(\d+)([mhdw])$/);
  if (match) {
    const value = parseInt(match[1]);
    const unit = match[2];
    
    let minutes;
    switch (unit) {
      case 'm':
        minutes = value;
        break;
      case 'h':
        minutes = value * 60;
        break;
      case 'd':
        minutes = value * 1440;
        break;
      case 'w':
        minutes = value * 10080;
        break;
      default:
        minutes = timeframeMinutes[normalized] || 60;
    }
    
    // Use vectorized for <1h (60 minutes), event-driven for >=4h (240 minutes)
    // For 1h-4h, use vectorized (most common case)
    if (minutes < 60) {
      return {
        engine: 'vectorized',
        reason: `Timeframe ${timeframe} (${minutes}min) < 1h - using vectorized engine for speed`
      };
    } else if (minutes >= 240) {
      return {
        engine: 'event-driven',
        reason: `Timeframe ${timeframe} (${minutes}min) >= 4h - using event-driven engine to prevent lookahead`
      };
    } else {
      // 1h-4h: use vectorized (common case, fast enough)
      return {
        engine: 'vectorized',
        reason: `Timeframe ${timeframe} (${minutes}min) between 1h-4h - using vectorized engine`
      };
    }
  }
  
  // Fallback: check known timeframes
  if (timeframeMinutes[normalized]) {
    const minutes = timeframeMinutes[normalized];
    if (minutes < 60) {
      return {
        engine: 'vectorized',
        reason: `Timeframe ${timeframe} < 1h - using vectorized engine`
      };
    } else if (minutes >= 240) {
      return {
        engine: 'event-driven',
        reason: `Timeframe ${timeframe} >= 4h - using event-driven engine`
      };
    } else {
      return {
        engine: 'vectorized',
        reason: `Timeframe ${timeframe} between 1h-4h - using vectorized engine`
      };
    }
  }
  
  // Default: use vectorized (safer for unknown timeframes)
  logger.warn('Unknown timeframe format, defaulting to vectorized engine', {
    timeframe,
    normalized
  });
  return {
    engine: 'vectorized',
    reason: `Unknown timeframe ${timeframe} - defaulting to vectorized engine`
  };
}

/**
 * Run hybrid backtest (automatically selects vectorized or event-driven engine)
 * 
 * **Critical:** This function receives pre-resampled data from Run Engine bar cache.
 * It never resamples data - uses exact same bars as live Signal Gen.
 * 
 * @param {Array<Object>} bars - Pre-resampled bars from Run Engine cache
 *   Each bar: {timestamp, open, high, low, close, volume}
 * @param {Object} strategyConfig - Strategy configuration:
 *   - {string} strategyName - Strategy class name
 *   - {Object} parameters - Strategy parameters
 *   - {string} symbol - Trading symbol
 *   - {string} timeframe - Timeframe (e.g., '5m', '1h', 'daily')
 * @param {Object} options - Backtest options:
 *   - {number} initialEquity - Starting equity (default: 100000)
 *   - {boolean} applyTsnFilters - Apply TSN filter chain (default: true)
 *   - {boolean} applyTradeManager - Apply Trade Manager risk logic (default: true)
 *   - {Object} executionConfig - Execution simulation config
 * @returns {Promise<Object>} Backtest result:
 *   - {string} engine - Engine used ('vectorized' or 'event-driven')
 *   - {number} sharpe - Sharpe ratio
 *   - {number} maxDD - Maximum drawdown (0-1)
 *   - {number} pnl - Total PnL
 *   - {number} trades - Number of trades
 *   - {number} winRate - Win rate (0-1)
 *   - {Array<number>} equityCurve - Equity curve array
 *   - {Array<Object>} tradesArray - Array of trade objects
 *   - {Object} metrics - Additional metrics
 *   - {number} executionTimeMs - Execution time in milliseconds
 */
async function runHybridBacktest(bars, strategyConfig, options = {}) {
  const startTime = Date.now();
  
  if (!bars || bars.length === 0) {
    throw new Error('No bars provided for backtest');
  }
  
  if (!strategyConfig || !strategyConfig.strategyName) {
    throw new Error('Strategy configuration required: strategyName');
  }
  
  const {
    strategyName,
    parameters = {},
    symbol,
    timeframe = '5m'
  } = strategyConfig;
  
  const {
    initialEquity = 100000,
    applyTsnFilters = true,
    applyTradeManager = true,
    executionConfig = {}
  } = options;
  
  // Detect timeframe and select engine
  const engineSelection = detectTimeframe(timeframe);
  logger.info('Hybrid engine selection', {
    timeframe,
    engine: engineSelection.engine,
    reason: engineSelection.reason,
    barCount: bars.length
  });
  
  // Prepare common config for both engines
  const commonConfig = {
    bars,
    strategyName,
    parameters,
    symbol,
    timeframe,
    initialEquity,
    applyTsnFilters,
    applyTradeManager,
    executionConfig
  };
  
  let result;
  
  // Run appropriate engine
  if (engineSelection.engine === 'vectorized') {
    result = await vectorizedEngine.runVectorizedBacktest(commonConfig);
  } else {
    result = await eventDrivenEngine.runEventDrivenBacktest(commonConfig);
  }
  
  // Add metadata
  result.engine = engineSelection.engine;
  result.engineReason = engineSelection.reason;
  result.executionTimeMs = Date.now() - startTime;
  result.barCount = bars.length;
  result.timeframe = timeframe;
  
  // Performance check
  if (result.executionTimeMs > 8000) {
    logger.warn('Backtest exceeded performance target', {
      executionTimeMs: result.executionTimeMs,
      targetMs: 8000,
      barCount: bars.length,
      timeframe,
      engine: engineSelection.engine
    });
  } else {
    logger.info('Backtest completed within performance target', {
      executionTimeMs: result.executionTimeMs,
      targetMs: 8000,
      barCount: bars.length,
      timeframe,
      engine: engineSelection.engine
    });
  }
  
  // Feature 5.3: Out-of-Sample Decay Detector
  // Automatically detect OOS decay if enabled
  if (options.enableOosDecayDetection !== false) {
    try {
      const decayResult = detectOutOfSampleDecay(result, {
        isRatio: options.isRatio || 0.7,
        warningThreshold: options.warningThreshold || 0.20,
        criticalThreshold: options.criticalThreshold || 0.40,
        splitDate: options.splitDate || null
      });
      
      // Add decay detection to result
      result.oosDecay = decayResult;
      
      // Log if decay detected
      if (decayResult.decayDetected) {
        logger.warn('OOS decay detected in backtest', {
          strategyName: strategyConfig.name || strategyConfig.strategyName,
          severity: decayResult.severity,
          overallDecay: decayResult.decayAnalysis?.overallDecay,
          isTrades: decayResult.decayAnalysis?.splitInfo?.isTrades,
          oosTrades: decayResult.decayAnalysis?.splitInfo?.oosTrades
        });
      }
    } catch (error) {
      logger.error('Error detecting OOS decay', {
        error: error.message,
        strategyName: strategyConfig.name || strategyConfig.strategyName
      });
      // Don't fail the backtest if decay detection fails
    }
  }
  
  return result;
}

module.exports = {
  runHybridBacktest,
  detectTimeframe,
  // Phase 2.2 - Check 0: Module Version Lockdown
  BACKTESTER_VERSION,
  MODULE_NAME: 'backtesterEngine'
};

