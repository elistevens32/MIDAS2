/**
 * Mean Reversion Volume Strategy
 * 
 * Phase 7.2: Mean Reversion Volume Strategy
 * 
 * Uses volume-weighted mean to identify extreme price deviations and enter
 * on mean reversion opportunities.
 * 
 * Parameters:
 *   - lookback: Number of bars to look back for mean calculation (default: 20)
 *   - oversoldThreshold: Standard deviations below mean for long entry (default: -2)
 *   - overboughtThreshold: Standard deviations above mean for short entry (default: 2)
 * 
 * Logic:
 *   - Calculates price deviation from mean
 *   - Uses volume-weighted mean
 *   - Entry on extreme deviation
 *   - Exit on mean reversion
 * 
 * ⚠️ Pure function - no state stored, calculates from bars provided
 */

const BaseStrategy = require('./baseStrategy');
const configLoader = require('../config/configLoader');

/**
 * Calculate volume-weighted mean price
 * 
 * @param {Array<Object>} bars - Array of bar objects with close and volume
 * @param {number} lookback - Number of bars to look back
 * @returns {number|null} Volume-weighted mean price or null if insufficient data
 */
function calculateVolumeWeightedMean(bars, lookback) {
  if (!bars || bars.length < lookback) {
    return null;
  }
  
  // Get last N bars
  const recentBars = bars.slice(-lookback);
  
  // Calculate volume-weighted mean
  let totalVolumePrice = 0;
  let totalVolume = 0;
  
  for (const bar of recentBars) {
    const price = bar.close;
    const volume = bar.volume || 0;
    
    if (price !== null && price !== undefined && !isNaN(price) && volume > 0) {
      totalVolumePrice += price * volume;
      totalVolume += volume;
    }
  }
  
  if (totalVolume === 0) {
    return null;
  }
  
  return totalVolumePrice / totalVolume;
}

/**
 * Calculate standard deviation of prices
 * 
 * @param {Array<Object>} bars - Array of bar objects with close
 * @param {number} lookback - Number of bars to look back
 * @param {number} mean - Mean price (volume-weighted mean)
 * @returns {number|null} Standard deviation or null if insufficient data
 */
function calculateStandardDeviation(bars, lookback, mean) {
  if (!bars || bars.length < lookback || mean === null || mean === undefined) {
    return null;
  }
  
  // Get last N bars
  const recentBars = bars.slice(-lookback);
  
  // Calculate variance using the provided mean (volume-weighted mean)
  let sumSquaredDifferences = 0;
  let validCount = 0;
  
  for (const bar of recentBars) {
    const price = bar.close;
    
    if (price !== null && price !== undefined && !isNaN(price)) {
      const difference = price - mean;
      sumSquaredDifferences += difference * difference;
      validCount++;
    }
  }
  
  if (validCount < 2) {
    return null;
  }
  
  // Use sample standard deviation (divide by n-1 for unbiased estimate)
  const variance = sumSquaredDifferences / (validCount - 1);
  const stdDev = Math.sqrt(variance);
  
  // Ensure minimum std dev to avoid division by zero
  return stdDev > 0.01 ? stdDev : null;
}

/**
 * Calculate price deviation in standard deviations from mean
 * 
 * @param {number} currentPrice - Current price
 * @param {number} mean - Mean price
 * @param {number} stdDev - Standard deviation
 * @returns {number|null} Deviation in standard deviations or null if invalid
 */
function calculateDeviation(currentPrice, mean, stdDev) {
  if (mean === null || mean === undefined || stdDev === null || stdDev === undefined || stdDev === 0) {
    return null;
  }
  
  if (currentPrice === null || currentPrice === undefined || isNaN(currentPrice)) {
    return null;
  }
  
  return (currentPrice - mean) / stdDev;
}

class MeanReversionVolume extends BaseStrategy {
  constructor(params = {}) {
    super(params);
    
    // Default parameters
    this.params = {
      lookback: params.lookback || 20,
      oversoldThreshold: params.oversoldThreshold || -2,
      overboughtThreshold: params.overboughtThreshold || 2,
      atrMult: params.atrMult || 1.5, // ATR multiplier for stop
      rr: params.rr || 1.5, // Risk-reward ratio
      maxBars: params.maxBars || null // Will use config default if null
    };
  }

  /**
   * Generate signal from bars and position state
   * 
   * @param {Array<Object>} bars - Array of bar objects
   * @param {Object} positionState - Current position state { currentPosition, barsSinceEntry }
   * @returns {Object|null} Signal object or null
   */
  generateSignal(bars, positionState) {
    const config = configLoader.loadConfig();
    const minBarsRequired = config.strategy.minBarsRequired || 50;

    // Check minimum bars requirement
    if (bars.length < minBarsRequired) {
      return null;
    }

    // Need at least lookback bars for calculation
    if (bars.length < this.params.lookback) {
      return null;
    }

    const latestBar = bars[bars.length - 1];
    const currentPrice = latestBar.close;
    const currentPosition = positionState.currentPosition || 'flat';

    // Calculate volume-weighted mean
    const mean = calculateVolumeWeightedMean(bars, this.params.lookback);
    if (mean === null) {
      return null;
    }

    // Calculate standard deviation
    const stdDev = calculateStandardDeviation(bars, this.params.lookback, mean);
    if (stdDev === null || stdDev === 0) {
      return null;
    }

    // Calculate current deviation
    const deviation = calculateDeviation(currentPrice, mean, stdDev);
    if (deviation === null) {
      return null;
    }

    // EXIT LOGIC: If in position, check for mean reversion exit
    if (currentPosition !== 'flat') {
      // Exit long if price reverts back to mean or above
      if (currentPosition === 'long' && deviation >= -0.5) {
        return {
          signalType: 'EXIT_REVERSION',
          direction: 'flat',
          reason: `Mean reversion exit: deviation ${deviation.toFixed(2)} >= -0.5 (price reverted to mean)`,
          timestamp: latestBar.timestamp || Date.now(),
          barTime: latestBar.timestamp 
            ? new Date(latestBar.timestamp).toISOString() 
            : new Date().toISOString(),
          confidence: 100,
          stopPrice: 0,
          entryType: 'market'
        };
      }
      
      // Exit short if price reverts back to mean or below
      if (currentPosition === 'short' && deviation <= 0.5) {
        return {
          signalType: 'EXIT_REVERSION',
          direction: 'flat',
          reason: `Mean reversion exit: deviation ${deviation.toFixed(2)} <= 0.5 (price reverted to mean)`,
          timestamp: latestBar.timestamp || Date.now(),
          barTime: latestBar.timestamp 
            ? new Date(latestBar.timestamp).toISOString() 
            : new Date().toISOString(),
          confidence: 100,
          stopPrice: 0,
          entryType: 'market'
        };
      }
      
      // No exit signal
      return null;
    }

    // ENTRY LOGIC: Enter on extreme deviation
    // Need ATR for stop/target calculation
    const { atr } = require('../indicators');
    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);
    const close = bars.map(b => b.close);
    const atrValues = atr.calculate(high, low, close, 14);
    
    if (!atrValues || atrValues.length === 0) {
      return null;
    }
    
    const latestAtr = atrValues[atrValues.length - 1];
    if (latestAtr === null || latestAtr === undefined || latestAtr === 0) {
      return null;
    }

    // LONG ENTRY: Price is oversold (deviation < oversoldThreshold)
    if (deviation <= this.params.oversoldThreshold) {
      const entryPrice = currentPrice;
      const stopPrice = entryPrice - (latestAtr * this.params.atrMult);
      const targetPrice = entryPrice + (latestAtr * this.params.atrMult * this.params.rr);

      // Calculate confidence based on how extreme the deviation is
      const extremeLevel = Math.abs(deviation - this.params.oversoldThreshold);
      const confidence = Math.min(100, Math.max(60, 70 + extremeLevel * 10));

      return {
        direction: 'long',
        entryPrice,
        entryType: 'limit',
        stopPrice,
        targetPrice,
        confidence,
        timestamp: latestBar.timestamp || Date.now(),
        barTime: latestBar.timestamp 
          ? new Date(latestBar.timestamp).toISOString() 
          : new Date().toISOString(),
        reason: `Mean reversion long: deviation ${deviation.toFixed(2)} <= ${this.params.oversoldThreshold} (oversold)`,
        regime: 'mean_reversion',
        _version: 2
      };
    }

    // SHORT ENTRY: Price is overbought (deviation > overboughtThreshold)
    if (deviation >= this.params.overboughtThreshold) {
      const entryPrice = currentPrice;
      const stopPrice = entryPrice + (latestAtr * this.params.atrMult);
      const targetPrice = entryPrice - (latestAtr * this.params.atrMult * this.params.rr);

      // Calculate confidence based on how extreme the deviation is
      const extremeLevel = Math.abs(deviation - this.params.overboughtThreshold);
      const confidence = Math.min(100, Math.max(60, 70 + extremeLevel * 10));

      return {
        direction: 'short',
        entryPrice,
        entryType: 'limit',
        stopPrice,
        targetPrice,
        confidence,
        timestamp: latestBar.timestamp || Date.now(),
        barTime: latestBar.timestamp 
          ? new Date(latestBar.timestamp).toISOString() 
          : new Date().toISOString(),
        reason: `Mean reversion short: deviation ${deviation.toFixed(2)} >= ${this.params.overboughtThreshold} (overbought)`,
        regime: 'mean_reversion',
        _version: 2
      };
    }

    // No signal
    return null;
  }
}

module.exports = MeanReversionVolume;

