/**
 * Unified Position Sizing Module
 * 
 * Phase 2.2 - Check 8: Regime-Aware Execution & Position Sizing
 * 
 * Single Source of Truth for position sizing logic used by both Trade Manager and Backtester.
 * 
 * Combines:
 * 1. Kelly sizing (fractional Kelly with win rate and payoff ratio)
 * 2. Volatility scaling (ATR-based adjustment)
 * 3. Regime-based caps (regime multipliers from Forecast Engine)
 * 4. Liquidity caps (volume-based position limits)
 * 5. Slippage models (regime-aware slippage multipliers)
 * 
 * CRITICAL: Trade Manager and Backtester MUST use this module to ensure identical calculations.
 */

const { logger } = require('../../utils/logger');
const { getRegimeMultiplier } = require('../../backtester/engine/regimeAdaptiveSizing');
const { calculateLiquidityCap } = require('../../backtester/engine/liquidityCap');
const { getCalibratedSlippage } = require('../../backtester/engine/fillCalibration');

/**
 * Calculate fractional Kelly fraction
 * 
 * Phase 2.2 - Check 8: Unified Kelly calculation
 * 
 * @param {number} winRate - Win rate (0-1)
 * @param {number} avgWin - Average winning trade amount
 * @param {number} avgLoss - Average losing trade amount
 * @param {Object} config - Position sizing config:
 *   - {number} fractionMin - Minimum Kelly fraction (default: 0.15)
 *   - {number} fractionMax - Maximum Kelly fraction (default: 0.35)
 *   - {number} multiplier - Kelly multiplier (default: 0.25)
 * @returns {number} Fractional Kelly fraction
 */
function calculateFractionalKelly(winRate, avgWin, avgLoss, config = {}) {
  const {
    fractionMin = 0.15,
    fractionMax = 0.35,
    multiplier = 0.25
  } = config;
  
  try {
    // Validate inputs
    if (!winRate || winRate <= 0 || winRate >= 1) {
      logger.debug('Invalid win rate for Kelly calculation', { winRate });
      return fractionMin; // Use minimum fraction
    }

    if (!avgWin || !avgLoss || avgWin <= 0 || avgLoss <= 0) {
      logger.debug('Invalid avg win/loss for Kelly calculation', { avgWin, avgLoss });
      return fractionMin; // Use minimum fraction
    }

    // Calculate payoff ratio
    const payoffRatio = avgWin / avgLoss;

    // Kelly formula: f = (p * b - (1 - p)) / b
    // where p = win rate, b = payoff ratio
    const rawKelly = (winRate * payoffRatio - (1 - winRate)) / payoffRatio;

    // Apply Kelly multiplier and clamp to limits
    // If raw Kelly is negative, use minimum fraction
    const kellyFraction = rawKelly > 0
      ? Math.max(
          fractionMin,
          Math.min(fractionMax, rawKelly * multiplier)
        )
      : fractionMin;

    return kellyFraction;
  } catch (error) {
    logger.error('Error calculating fractional Kelly', {
      winRate,
      avgWin,
      avgLoss,
      error: error.message
    });
    return fractionMin; // Fallback to minimum
  }
}

/**
 * Calculate base position size from Kelly fraction
 * 
 * Phase 2.2 - Check 8: Unified position size calculation
 * 
 * @param {number} equity - Account equity
 * @param {number} kellyFraction - Kelly fraction (0-1)
 * @param {number} stopDistance - Stop distance in price units
 * @param {number} dollarsPerPoint - Dollars per point/contract
 * @returns {Object} Base position size: { quantity, riskDollars, kellyFraction }
 */
function calculateBasePositionSize(equity, kellyFraction, stopDistance, dollarsPerPoint) {
  if (!equity || equity <= 0) {
    throw new Error(`Invalid equity: ${equity}. Cannot calculate position size.`);
  }
  
  if (!stopDistance || stopDistance <= 0) {
    throw new Error(`Invalid stop distance: ${stopDistance}. Cannot calculate position size.`);
  }
  
  if (!dollarsPerPoint || dollarsPerPoint <= 0) {
    throw new Error(`Invalid dollars per point: ${dollarsPerPoint}. Cannot calculate position size.`);
  }
  
  // Calculate risk dollars
  const riskDollars = equity * kellyFraction;
  
  // Calculate position size: riskDollars / (stopDistance * dollarsPerPoint)
  const quantity = Math.floor(riskDollars / (stopDistance * dollarsPerPoint));
  
  return {
    quantity: Math.max(1, quantity), // Minimum 1 contract
    riskDollars,
    kellyFraction
  };
}

/**
 * Apply volatility scaling to Kelly fraction
 * 
 * Phase 2.2 - Check 8: Unified volatility scaling
 * 
 * @param {number} kellyFraction - Base Kelly fraction
 * @param {number} volatilityMultiplier - Volatility multiplier (from ATR or similar)
 * @returns {number} Adjusted Kelly fraction
 */
function applyVolatilityScaling(kellyFraction, volatilityMultiplier = 1.0) {
  if (!volatilityMultiplier || volatilityMultiplier <= 0) {
    logger.warn('Invalid volatility multiplier, using 1.0', { volatilityMultiplier });
    return kellyFraction;
  }
  
  return kellyFraction * volatilityMultiplier;
}

/**
 * Apply regime-based sizing adjustment
 * 
 * Phase 2.2 - Check 8: Unified regime-based caps
 * 
 * @param {number} baseQuantity - Base position quantity (from Kelly)
 * @param {string} regime - Market regime (from Forecast Engine)
 * @param {Object} options - Options:
 *   - { customMultipliers: Object } - Custom multipliers
 * @returns {Object} Adjusted position size: { quantity, multiplier, regime, baseQuantity }
 */
function applyRegimeBasedSizing(baseQuantity, regime, options = {}) {
  try {
    // Get regime multiplier (from shared source)
    const multiplier = getRegimeMultiplier(regime, options);
    
    // Apply multiplier to base quantity
    const adjustedQuantity = Math.floor(baseQuantity * multiplier);
    
    // Ensure minimum 1 contract if base quantity > 0
    const finalQuantity = baseQuantity > 0 && adjustedQuantity < 1 ? 1 : adjustedQuantity;
    
    return {
      quantity: finalQuantity,
      multiplier,
      regime,
      baseQuantity,
      wasAdjusted: multiplier !== 1.0
    };
  } catch (error) {
    logger.error('Error applying regime-based sizing', {
      baseQuantity,
      regime,
      error: error.message
    });
    
    // On error, return base quantity (no adjustment)
    return {
      quantity: baseQuantity,
      multiplier: 1.0,
      regime: 'RANGING',
      baseQuantity,
      wasAdjusted: false
    };
  }
}

/**
 * Apply liquidity cap to position size
 * 
 * Phase 2.2 - Check 8: Unified liquidity caps
 * 
 * @param {Object} config - Liquidity cap configuration:
 *   - {string} symbol - Trading symbol
 *   - {number} quantity - Position quantity (from Kelly + regime adjustment)
 *   - {string} regime - Market regime
 *   - {string} timeframe - Timeframe (default: 'daily')
 *   - {number} lookbackDays - Lookback days (default: 20)
 * @returns {Promise<Object>} Capped position size: { quantity, wasCapped, capInfo }
 */
async function applyLiquidityCap(config) {
  const {
    symbol,
    quantity,
    regime = 'RANGING',
    timeframe = 'daily',
    lookbackDays = 20
  } = config;
  
  try {
    // Use shared liquidity cap calculation (from Backtester)
    const capResult = await calculateLiquidityCap({
      symbol,
      kellyQuantity: quantity,
      regime,
      timeframe,
      lookbackDays
    });
    
    return {
      quantity: capResult.cappedQuantity,
      wasCapped: capResult.wasCapped,
      capInfo: {
        originalQuantity: capResult.originalQuantity,
        avgDailyVolume: capResult.avgDailyVolume,
        capPercentage: capResult.capPercentage,
        volumeBasedCap: capResult.volumeBasedCap,
        regime: capResult.regime,
        reason: capResult.reason
      }
    };
  } catch (error) {
    logger.error('Error applying liquidity cap', {
      symbol,
      quantity,
      regime,
      error: error.message
    });
    
    // On error, return original quantity (fail open - but log warning)
    logger.warn('Liquidity cap calculation failed - using original quantity (RISK)', {
      symbol,
      quantity
    });
    
    return {
      quantity,
      wasCapped: false,
      capInfo: {
        reason: 'ERROR_FALLBACK',
        error: error.message
      }
    };
  }
}

/**
 * Get regime-aware slippage multiplier
 * 
 * Phase 2.2 - Check 8: Unified slippage models
 * 
 * @param {string} regime - Market regime (from Forecast Engine)
 * @param {number} volatility - Current volatility (ATR ratio or similar, default: 1.0)
 * @returns {Object} Slippage data: { min, max, mean, adjusted }
 */
function getRegimeAwareSlippage(regime, volatility = 1.0) {
  try {
    // Use shared slippage calibration (from Backtester)
    const slippageData = getCalibratedSlippage(regime, volatility);
    
    return slippageData;
  } catch (error) {
    logger.error('Error getting regime-aware slippage', {
      regime,
      volatility,
      error: error.message
    });
    
    // Fallback to default slippage (RANGING)
    return {
      min: 0.25,
      max: 0.5,
      mean: 0.375,
      adjusted: 0.375
    };
  }
}

/**
 * Unified position sizing calculation
 * 
 * Phase 2.2 - Check 8: Complete position sizing pipeline
 * 
 * This function combines all position sizing components in the correct order:
 * 1. Calculate fractional Kelly
 * 2. Apply volatility scaling
 * 3. Calculate base position size
 * 4. Apply regime-based sizing adjustment
 * 5. Apply liquidity cap
 * 
 * @param {Object} config - Position sizing configuration:
 *   - {number} equity - Account equity
 *   - {number} winRate - Win rate (0-1)
 *   - {number} avgWin - Average winning trade amount
 *   - {number} avgLoss - Average losing trade amount
 *   - {number} stopDistance - Stop distance in price units
 *   - {number} dollarsPerPoint - Dollars per point/contract
 *   - {number} volatilityMultiplier - Volatility multiplier (default: 1.0)
 *   - {string} regime - Market regime (from Forecast Engine)
 *   - {string} symbol - Trading symbol (for liquidity cap)
 *   - {string} timeframe - Timeframe (for liquidity cap, default: 'daily')
 *   - {Object} kellyConfig - Kelly configuration (optional)
 *   - {Object} regimeOptions - Regime sizing options (optional)
 *   - {boolean} applyLiquidityCap - Whether to apply liquidity cap (default: true)
 * @returns {Promise<Object>} Complete position sizing result
 */
async function calculateUnifiedPositionSize(config) {
  const {
    equity,
    winRate,
    avgWin,
    avgLoss,
    stopDistance,
    dollarsPerPoint,
    volatilityMultiplier = 1.0,
    regime = 'RANGING',
    symbol,
    timeframe = 'daily',
    kellyConfig = {},
    regimeOptions = {},
    applyLiquidityCap: shouldApplyLiquidityCap = true
  } = config;
  
  try {
    // Step 1: Calculate fractional Kelly
    const kellyFraction = calculateFractionalKelly(winRate, avgWin, avgLoss, kellyConfig);
    
    // Step 2: Apply volatility scaling
    const adjustedKelly = applyVolatilityScaling(kellyFraction, volatilityMultiplier);
    
    // Step 3: Calculate base position size
    const baseSize = calculateBasePositionSize(equity, adjustedKelly, stopDistance, dollarsPerPoint);
    
    // Step 4: Apply regime-based sizing adjustment
    const regimeAdjusted = applyRegimeBasedSizing(baseSize.quantity, regime, regimeOptions);
    
    // Step 5: Apply liquidity cap (if enabled)
    let finalSize;
    if (shouldApplyLiquidityCap && symbol) {
      finalSize = await applyLiquidityCap({
        symbol,
        quantity: regimeAdjusted.quantity,
        regime,
        timeframe
      });
    } else {
      finalSize = {
        quantity: regimeAdjusted.quantity,
        wasCapped: false,
        capInfo: { reason: 'LIQUIDITY_CAP_DISABLED' }
      };
    }
    
    return {
      quantity: finalSize.quantity,
      kellyFraction: adjustedKelly,
      baseQuantity: baseSize.quantity,
      regimeAdjustedQuantity: regimeAdjusted.quantity,
      regimeMultiplier: regimeAdjusted.multiplier,
      regime,
      riskDollars: baseSize.riskDollars,
      wasLiquidityCapped: finalSize.wasCapped,
      liquidityCapInfo: finalSize.capInfo,
      wasRegimeAdjusted: regimeAdjusted.wasAdjusted,
      steps: {
        kellyFraction,
        adjustedKelly,
        baseQuantity: baseSize.quantity,
        regimeAdjustedQuantity: regimeAdjusted.quantity,
        finalQuantity: finalSize.quantity
      }
    };
  } catch (error) {
    logger.error('Error calculating unified position size', {
      config,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

module.exports = {
  calculateFractionalKelly,
  calculateBasePositionSize,
  applyVolatilityScaling,
  applyRegimeBasedSizing,
  applyLiquidityCap,
  getRegimeAwareSlippage,
  calculateUnifiedPositionSize
};

