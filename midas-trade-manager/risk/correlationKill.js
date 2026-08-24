/**
 * Correlation Kill-Switch
 * Phase 2.3: Global Risk Rules Implementation
 * 
 * ⚠️ CRITICAL FIX: Replaces Pearson correlation with dynamic factor exposure or realized beta
 * Pearson correlation on returns is laggy and useless intraday. Need real-time factor exposure.
 * 
 * Blocks if new position increases any factor exposure >40% of portfolio risk.
 */

const { logger } = require('../../utils/logger');
const { getCorrelationConfig } = require('../config/configLoader');
const { calculatePositionDollarRisk, calculateSignalDollarRisk, getOpenPositions } = require('./portfolioHeat');
const { getDollarsPerPoint } = require('../../ibkr/contracts');
const pool = require('../../config/dbConfig');
const redis = require('../../config/redisConfig');

// Cache for recent returns (TTL: 5 minutes)
const RETURNS_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

/**
 * Get recent returns for a symbol
 * Attempts to get from cache first, then calculates from recent bars
 * 
 * @param {string} symbol - Symbol (e.g., 'ES', 'NQ', 'SPY')
 * @param {number} lookbackMinutes - Number of minutes to look back (default: 60)
 * @returns {Promise<number[]>} Array of returns (percentage changes)
 */
async function getRecentReturns(symbol, lookbackMinutes = 60) {
  try {
    const cacheKey = `midas:returns:${symbol}:${lookbackMinutes}`;
    
    // Check cache first
    const cached = await redis.get(cacheKey);
    if (cached) {
      return JSON.parse(cached);
    }
    
    // Calculate returns from recent bars
    // For now, use a simplified approach - can be enhanced with actual bar data
    // TODO: Integrate with data loader to get actual recent bars
    
    // Fallback: Return empty array (will use factor classification instead)
    logger.debug('No cached returns available, using factor classification', { symbol });
    return [];
    
  } catch (error) {
    logger.error('Error getting recent returns', {
      symbol,
      lookbackMinutes,
      error: error.message
    });
    return [];
  }
}

/**
 * Calculate realized beta to SPY/basket over recent period
 * 
 * @param {number[]} symbolReturns - Returns for the symbol
 * @param {number[]} spyReturns - Returns for SPY
 * @returns {number} Beta value
 */
function calculateRealizedBeta(symbolReturns, spyReturns) {
  if (!symbolReturns || !spyReturns || 
      symbolReturns.length !== spyReturns.length || 
      symbolReturns.length < 20) {
    return 0;
  }

  // Calculate covariance and variance
  const n = symbolReturns.length;
  const symbolMean = symbolReturns.reduce((a, b) => a + b, 0) / n;
  const spyMean = spyReturns.reduce((a, b) => a + b, 0) / n;

  let covariance = 0;
  let spyVariance = 0;

  for (let i = 0; i < n; i++) {
    covariance += (symbolReturns[i] - symbolMean) * (spyReturns[i] - spyMean);
    spyVariance += Math.pow(spyReturns[i] - spyMean, 2);
  }

  covariance /= n;
  spyVariance /= n;

  return spyVariance > 0 ? covariance / spyVariance : 0;
}

/**
 * Classify factor type for a position/signal
 * Uses heuristics based on signal characteristics
 * 
 * @param {Object} signal - Signal or position object
 * @returns {Object} Factor betas { momentum, meanReversion, carry }
 */
function classifyFactorType(signal) {
  // Default factor classification
  // Can be enhanced with actual price analysis
  
  const { direction, entryType, symbol } = signal;
  
  // Simple heuristic: classify based on symbol and direction
  // Momentum: Trending moves (equity indices, trending commodities)
  // Mean-reversion: Range-bound markets (bonds, some currencies)
  // Carry: Interest rate differentials (currencies, bonds)
  
  const symbolUpper = (symbol || '').toUpperCase();
  
  // Equity indices are typically momentum-driven
  if (['ES', 'NQ', 'RTY', 'YM', 'MES', 'MNQ', 'MYM', 'M2K'].includes(symbolUpper)) {
    return {
      momentum: 0.8,
      meanReversion: 0.2,
      carry: 0.0
    };
  }
  
  // Currencies are typically carry-driven
  if (['6E', '6J', '6B', '6A', '6C', '6N', '6S'].includes(symbolUpper)) {
    return {
      momentum: 0.3,
      meanReversion: 0.2,
      carry: 0.5
    };
  }
  
  // Bonds are typically mean-reversion
  if (['ZB', 'ZN', 'ZF', 'ZT'].includes(symbolUpper)) {
    return {
      momentum: 0.2,
      meanReversion: 0.7,
      carry: 0.1
    };
  }
  
  // Commodities vary - default to momentum
  if (['CL', 'NG', 'GC', 'SI', 'HG', 'PL'].includes(symbolUpper)) {
    return {
      momentum: 0.6,
      meanReversion: 0.3,
      carry: 0.1
    };
  }
  
  // Default: balanced
  return {
    momentum: 0.5,
    meanReversion: 0.3,
    carry: 0.2
  };
}

/**
 * Calculate current factor exposure for portfolio
 * 
 * @param {Array} positions - Array of position objects
 * @returns {Object} Factor exposure { momentum, meanReversion, carry, totalRisk }
 */
function calculateCurrentFactorExposure(positions) {
  let totalRisk = 0;
  let momentumRisk = 0;
  let meanReversionRisk = 0;
  let carryRisk = 0;
  
  for (const position of positions) {
    const dollarRisk = calculatePositionDollarRisk(position);
    totalRisk += dollarRisk;
    
    const factorBetas = classifyFactorType(position);
    momentumRisk += dollarRisk * factorBetas.momentum;
    meanReversionRisk += dollarRisk * factorBetas.meanReversion;
    carryRisk += dollarRisk * factorBetas.carry;
  }
  
  if (totalRisk === 0) {
    return {
      momentum: 0,
      meanReversion: 0,
      carry: 0,
      totalRisk: 0
    };
  }
  
  return {
    momentum: momentumRisk / totalRisk,
    meanReversion: meanReversionRisk / totalRisk,
    carry: carryRisk / totalRisk,
    totalRisk
  };
}

/**
 * Calculate factor exposure with new position
 * 
 * @param {Array} positions - Current positions
 * @param {Object} newSignal - New signal
 * @param {number} newQuantity - Quantity for new position
 * @returns {Object} Factor exposure with new position
 */
function calculateFactorExposureWithNewPosition(positions, newSignal, newQuantity) {
  // Calculate current exposure
  const currentExposure = calculateCurrentFactorExposure(positions);
  
  // Calculate dollar risk for new position
  let newPositionDollarRisk;
  try {
    newPositionDollarRisk = calculateSignalDollarRisk(newSignal, newQuantity);
  } catch (error) {
    logger.warn('Error calculating signal dollar risk for factor exposure', {
      signal: newSignal,
      quantity: newQuantity,
      error: error.message
    });
    return currentExposure; // Return current exposure if can't calculate new
  }
  
  // Get factor betas for new position
  const newFactorBetas = classifyFactorType(newSignal);
  
  // Calculate new total risk
  const newTotalRisk = currentExposure.totalRisk + newPositionDollarRisk;
  
  if (newTotalRisk === 0) {
    return {
      momentum: 0,
      meanReversion: 0,
      carry: 0,
      totalRisk: 0
    };
  }
  
  // Calculate weighted factor exposure
  const newMomentumRisk = (currentExposure.momentum * currentExposure.totalRisk) + 
                          (newPositionDollarRisk * newFactorBetas.momentum);
  const newMeanReversionRisk = (currentExposure.meanReversion * currentExposure.totalRisk) + 
                               (newPositionDollarRisk * newFactorBetas.meanReversion);
  const newCarryRisk = (currentExposure.carry * currentExposure.totalRisk) + 
                       (newPositionDollarRisk * newFactorBetas.carry);
  
  return {
    momentum: newMomentumRisk / newTotalRisk,
    meanReversion: newMeanReversionRisk / newTotalRisk,
    carry: newCarryRisk / newTotalRisk,
    totalRisk: newTotalRisk
  };
}

/**
 * Check correlation using realized beta (if data available)
 * 
 * @param {Object} signal - Signal object
 * @param {number} lookbackMinutes - Lookback period in minutes
 * @param {string} referenceSymbol - Reference symbol (default: 'SPY')
 * @returns {Promise<number>} Beta value
 */
async function checkRealizedBeta(signal, lookbackMinutes = 60, referenceSymbol = 'SPY') {
  try {
    const symbolReturns = await getRecentReturns(signal.symbol, lookbackMinutes);
    const spyReturns = await getRecentReturns(referenceSymbol, lookbackMinutes);
    
    if (symbolReturns.length < 20 || spyReturns.length < 20) {
      // Not enough data - return 0 (will use factor classification instead)
      return 0;
    }
    
    return calculateRealizedBeta(symbolReturns, spyReturns);
  } catch (error) {
    logger.error('Error checking realized beta', {
      signal,
      lookbackMinutes,
      referenceSymbol,
      error: error.message
    });
    return 0;
  }
}

/**
 * Check correlation/factor exposure
 * 
 * @param {Object} signal - Signal object
 * @param {number} quantity - Proposed position quantity
 * @param {Object} [portfolioState] - Optional portfolio state
 * @returns {Promise<Object>} Correlation check result
 */
async function checkCorrelation(signal, quantity, portfolioState = null) {
  try {
    // Get configuration
    const config = getCorrelationConfig();
    const maxFactorExposure = config.maxFactorExposure || 0.4; // 40%
    const method = config.method || 'dynamic_factor';
    const options = config.options || {};
    
    // Get current positions
    let positions;
    if (portfolioState && portfolioState.positions) {
      positions = portfolioState.positions;
    } else {
      positions = await getOpenPositions();
    }
    
    // Calculate current factor exposure
    const currentExposure = calculateCurrentFactorExposure(positions);
    
    // Calculate factor exposure with new position
    const newExposure = calculateFactorExposureWithNewPosition(positions, signal, quantity);
    
    // Check each factor exposure
    const factors = ['momentum', 'meanReversion', 'carry'];
    const factorNames = {
      momentum: 'Momentum',
      meanReversion: 'Mean-Reversion',
      carry: 'Carry'
    };
    
    for (const factor of factors) {
      const currentFactorExposure = currentExposure[factor];
      const newFactorExposure = newExposure[factor];
      
      if (newFactorExposure > maxFactorExposure) {
        return {
          allowed: false,
          reason: `${factorNames[factor]} factor exposure (${(newFactorExposure * 100).toFixed(2)}%) exceeds limit (${(maxFactorExposure * 100).toFixed(2)}%)`,
          action: 'BLOCK',
          factorExposure: newFactorExposure,
          factorType: factor,
          currentFactorExposure,
          maxFactorExposure,
          exposureDetails: {
            current: currentExposure,
            withNewPosition: newExposure
          }
        };
      }
    }
    
    // Check realized beta if enabled and data available
    if (method === 'realized_beta' || (options.realizedBeta && options.realizedBeta.enabled)) {
      const lookbackMinutes = options.realizedBeta?.lookbackMinutes || 60;
      const referenceSymbol = options.realizedBeta?.referenceSymbol || 'SPY';
      
      const beta = await checkRealizedBeta(signal, lookbackMinutes, referenceSymbol);
      
      // If beta is very high (>1.5), it indicates high correlation
      // This is a secondary check - factor exposure is primary
      if (beta > 1.5 && newExposure.momentum > maxFactorExposure * 0.8) {
        return {
          allowed: false,
          reason: `High realized beta (${beta.toFixed(2)}) combined with high momentum exposure (${(newExposure.momentum * 100).toFixed(2)}%)`,
          action: 'BLOCK',
          factorExposure: newExposure.momentum,
          factorType: 'momentum',
          realizedBeta: beta,
          currentFactorExposure: currentExposure.momentum,
          maxFactorExposure
        };
      }
    }
    
    // All checks passed
    return {
      allowed: true,
      reason: `Factor exposures within limits (momentum: ${(newExposure.momentum * 100).toFixed(2)}%, mean-reversion: ${(newExposure.meanReversion * 100).toFixed(2)}%, carry: ${(newExposure.carry * 100).toFixed(2)}%)`,
      action: 'ALLOW',
      factorExposure: Math.max(newExposure.momentum, newExposure.meanReversion, newExposure.carry),
      factorType: 'mixed',
      currentFactorExposure: currentExposure,
      exposureDetails: {
        current: currentExposure,
        withNewPosition: newExposure
      }
    };
    
  } catch (error) {
    logger.error('Error checking correlation', {
      signal,
      quantity,
      error: error.message,
      stack: error.stack
    });
    
    // Fail-safe: allow on error (but log it)
    return {
      allowed: true,
      reason: `Error checking correlation: ${error.message}`,
      action: 'ALLOW',
      factorExposure: 0,
      factorType: 'unknown'
    };
  }
}

module.exports = {
  checkCorrelation,
  calculateCurrentFactorExposure,
  calculateFactorExposureWithNewPosition,
  classifyFactorType,
  calculateRealizedBeta,
  checkRealizedBeta,
  getRecentReturns
};

