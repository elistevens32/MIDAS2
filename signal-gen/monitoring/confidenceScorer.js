/**
 * Signal Confidence Scorer
 * 
 * Phase 6.2: Signal Confidence Scoring
 * 
 * Calculates confidence scores (0-100) for trading signals based on multiple factors:
 * - Indicator alignment (multiple indicators agree = higher confidence)
 * - Volume confirmation (higher volume = higher confidence)
 * - Trend strength (stronger trend = higher confidence)
 * - Regime quality (trending market = higher confidence)
 * - Regime forecast penalty (RANGING/WEAK regimes reduce confidence)
 * 
 * Why: A perfect setup in a ranging/choppy regime is garbage
 */

const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');
const { isTrendingMarket, getMarketRegime } = require('../filters/regimeFilter');
const { adx, atr } = require('../indicators');

/**
 * Calculate base confidence score from signal characteristics
 * 
 * @param {Object} signal - Signal object
 * @param {Array<Object>} bars - Array of bar objects
 * @param {Object} [indicators] - Pre-calculated indicators (optional)
 * @returns {number} Base confidence score (0-100)
 */
function calculateBaseConfidence(signal, bars, indicators = {}) {
  let confidence = 50; // Start with neutral confidence
  
  if (!bars || bars.length < 20) {
    return 0; // Insufficient data
  }

  const latestBar = bars[bars.length - 1];
  const recentBars = bars.slice(-20); // Last 20 bars for analysis

  // Factor 1: Trend Strength (0-30 points)
  // Stronger trends = higher confidence
  try {
    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);
    const close = bars.map(b => b.close);
    
    const adxValues = adx.calculate(high, low, close, 14);
    if (adxValues && adxValues.length > 0) {
      const validValues = adxValues.filter(v => v !== null && v !== undefined);
      if (validValues.length > 0) {
        const latest = validValues[validValues.length - 1];
        const adxValue = typeof latest === 'object' && latest !== null && 'adx' in latest 
          ? latest.adx 
          : (typeof latest === 'number' ? latest : 0);
        
        // ADX > 25 = strong trend (30 points), ADX < 20 = weak trend (0 points)
        const trendStrength = Math.min(30, Math.max(0, (adxValue - 20) * 1.5));
        confidence += trendStrength;
      }
    }
  } catch (error) {
    logger.debug('Error calculating trend strength for confidence', { error: error.message });
  }

  // Factor 2: Volume Confirmation (0-20 points)
  // Higher volume = higher confidence
  try {
    const volumes = recentBars.map(b => b.volume || 0);
    const avgVolume = volumes.reduce((sum, v) => sum + v, 0) / volumes.length;
    const currentVolume = latestBar.volume || 0;
    
    if (avgVolume > 0) {
      const volumeRatio = currentVolume / avgVolume;
      // Volume > 1.5x average = high confidence (20 points)
      // Volume < 0.5x average = low confidence (0 points)
      const volumeScore = Math.min(20, Math.max(0, (volumeRatio - 0.5) * 20));
      confidence += volumeScore;
    }
  } catch (error) {
    logger.debug('Error calculating volume confirmation for confidence', { error: error.message });
  }

  // Factor 3: Regime Quality (0-20 points)
  // Trending market = higher confidence
  try {
    const regime = getMarketRegime(bars, 25, 20);
    if (regime === 'TRENDING') {
      confidence += 20; // Full points for trending market
    } else if (regime === 'CHOP') {
      confidence += 0; // No bonus for choppy market
    } else {
      confidence += 10; // Partial points for uncertain regime
    }
  } catch (error) {
    logger.debug('Error calculating regime quality for confidence', { error: error.message });
  }

  // Factor 4: Indicator Alignment (0-20 points)
  // Multiple indicators agreeing = higher confidence
  // This is strategy-specific, so we check signal.reason and signal.regime
  try {
    let alignmentScore = 0;
    
    // If signal has regime field and it's 'trending', add points
    if (signal.regime === 'trending') {
      alignmentScore += 10;
    }
    
    // If signal has a detailed reason (suggests multiple conditions met), add points
    if (signal.reason && signal.reason.includes('+')) {
      alignmentScore += 10; // Multiple conditions (e.g., "Uptrend + RSI < 30")
    }
    
    confidence += alignmentScore;
  } catch (error) {
    logger.debug('Error calculating indicator alignment for confidence', { error: error.message });
  }

  // Factor 5: Risk-Reward Ratio (0-10 points)
  // Better R:R = higher confidence
  try {
    if (signal.stopPrice && signal.targetPrice) {
      const entryPrice = signal.entryPrice || latestBar.close;
      const risk = Math.abs(entryPrice - signal.stopPrice);
      const reward = Math.abs(signal.targetPrice - entryPrice);
      
      if (risk > 0) {
        const rrRatio = reward / risk;
        // R:R > 2:1 = high confidence (10 points), R:R < 1:1 = low confidence (0 points)
        // Linear scaling: 1:1 = 0 points, 2:1 = 10 points
        const rrScore = Math.min(10, Math.max(0, (rrRatio - 1) * 10));
        confidence += rrScore;
      }
    }
  } catch (error) {
    logger.debug('Error calculating risk-reward ratio for confidence', { error: error.message });
  }

  // Cap confidence at 100
  return Math.min(100, Math.max(0, Math.round(confidence)));
}

/**
 * Calculate confidence score with regime forecast penalty
 * 
 * Phase 6.2: Signal Confidence Scoring
 * 
 * Pulls current forecast from Redis and applies penalty for RANGING/WEAK regimes.
 * A perfect setup in a ranging/choppy regime is garbage.
 * 
 * @param {Object} signal - Signal object
 * @param {Array<Object>} bars - Array of bar objects
 * @param {Object} [indicators] - Pre-calculated indicators (optional)
 * @returns {Promise<number>} Final confidence score (0-100)
 */
async function calculateConfidence(signal, bars, indicators = {}) {
  try {
    // Calculate base confidence
    let baseConfidence = calculateBaseConfidence(signal, bars, indicators);
    
    // Phase 6.2: Apply regime forecast penalty
    // STRONGLY RECOMMENDED: Include regime forecast in confidence calculation
    let confidencePenalty = 1.0;
    
    try {
      // Phase 2.2 - Check 3: Use shared forecast regime loader (identical Redis key pattern)
      const { getForecastRegime } = require('../../shared/forecast/forecastRegimeLoader');
      const timeframe = signal.timeframe || '5min'; // Default to 5min if not specified
      
      const forecastData = await getForecastRegime(signal.symbol, timeframe);
      
      if (forecastData) {
        
        // Apply confidence penalty for RANGING or WEAK regimes
        if (forecastData.regime === 'RANGING' || forecastData.regime === 'WEAK' || 
            forecastData.regime === 'WEAK_BULL' || forecastData.regime === 'WEAK_BEAR') {
          confidencePenalty = 0.5; // Halve confidence in choppy/ranging markets
          
          logger.debug('Applied regime forecast penalty to confidence', {
            symbol: signal.symbol,
            regime: forecastData.regime,
            baseConfidence,
            penalty: confidencePenalty
          });
        } else if (forecastData.regime === 'TRENDING' || forecastData.regime === 'STRONG_BULL' || 
                   forecastData.regime === 'STRONG_BEAR') {
          // Boost confidence slightly for strong trending regimes
          confidencePenalty = 1.1; // 10% boost
          confidencePenalty = Math.min(1.2, confidencePenalty); // Cap at 20% boost
        }
      }
    } catch (redisError) {
      // If Redis is unavailable or forecast doesn't exist, continue without penalty
      logger.debug('Could not fetch regime forecast for confidence calculation', {
        symbol: signal.symbol,
        error: redisError.message
      });
      // Continue with base confidence (no penalty)
    }
    
    // Apply regime penalty
    const finalConfidence = Math.floor(baseConfidence * confidencePenalty);
    
    // Ensure confidence stays within 0-100 range
    return Math.min(100, Math.max(0, finalConfidence));
    
  } catch (error) {
    logger.error('Error calculating confidence score', {
      error: error.message,
      stack: error.stack,
      symbol: signal?.symbol
    });
    // Return default confidence on error
    return 50;
  }
}

module.exports = {
  calculateConfidence,
  calculateBaseConfidence
};

