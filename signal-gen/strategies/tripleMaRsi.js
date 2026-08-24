/**
 * Triple MA + RSI Strategy
 * 
 * Example strategy that extends BaseStrategy.
 * Uses triple moving averages (fast, mid, slow) with RSI for entry signals.
 * 
 * ⚠️ TIER-1 FIX #4: Max Holding Time Enforcement
 */

const BaseStrategy = require('./baseStrategy');
const { sma, rsi, atr } = require('../indicators');
const { isTrendingMarket } = require('../filters/regimeFilter');
const configLoader = require('../config/configLoader');

class TripleMaRsi extends BaseStrategy {
  constructor(params = {}) {
    super(params);
    
    // Default parameters
    this.params = {
      fast: params.fast || 20,
      mid: params.mid || 50,
      slow: params.slow || 200,
      rsiPeriod: params.rsiPeriod || 14,
      rsiOversold: params.rsiOversold || 30,
      rsiOverbought: params.rsiOverbought || 70,
      atrMult: params.atrMult || 2,
      rr: params.rr || 2, // Risk-reward ratio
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
    const minBarsRequired = config.strategy.minBarsRequired || 300;

    // Check minimum bars requirement
    if (bars.length < minBarsRequired) {
      return null;
    }

    // Extract price arrays
    const close = bars.map(b => b.close);
    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);

    // Calculate indicators
    const fastSma = sma.calculate(close, this.params.fast);
    const midSma = sma.calculate(close, this.params.mid);
    const slowSma = sma.calculate(close, this.params.slow);
    const rsiValues = rsi.calculate(close, this.params.rsiPeriod);
    const atrValues = atr.calculate(high, low, close, 14);

    // Check if we have enough data
    if (!fastSma || fastSma.length === 0 || !rsiValues || rsiValues.length === 0 || !atrValues || atrValues.length === 0) {
      return null;
    }

    const i = bars.length - 1;
    const latestBar = bars[i];
    const latestFast = fastSma[fastSma.length - 1];
    const latestMid = midSma[midSma.length - 1];
    const latestSlow = slowSma[slowSma.length - 1];
    const latestRsi = rsiValues[rsiValues.length - 1];
    const latestAtr = atrValues[atrValues.length - 1];

    // Determine trend
    const inUptrend = latestFast > latestMid && latestMid > latestSlow;
    const inDowntrend = latestFast < latestMid && latestMid < latestSlow;

    // ENTRY_LONG: Uptrend + RSI < oversold
    if (inUptrend && latestRsi < this.params.rsiOversold) {
      const entryPrice = latestBar.close * 1.0005; // Tiny buffer
      const stopPrice = latestBar.close - latestAtr * this.params.atrMult;
      const targetPrice = latestBar.close + latestAtr * this.params.atrMult * this.params.rr;

      return {
        direction: 'long',
        entryPrice,
        entryType: 'limit',
        stopPrice,
        targetPrice,
        confidence: Math.max(50, 100 - latestRsi), // Higher confidence when RSI is more oversold
        timestamp: latestBar.timestamp || Date.now(),
        barTime: latestBar.timestamp ? new Date(latestBar.timestamp).toISOString() : new Date().toISOString(),
        reason: `Uptrend + RSI ${latestRsi.toFixed(2)} < ${this.params.rsiOversold}`,
        regime: 'trending'
      };
    }

    // ENTRY_SHORT: Downtrend + RSI > overbought
    if (inDowntrend && latestRsi > this.params.rsiOverbought) {
      const entryPrice = latestBar.close * 0.9995; // Tiny buffer
      const stopPrice = latestBar.close + latestAtr * this.params.atrMult;
      const targetPrice = latestBar.close - latestAtr * this.params.atrMult * this.params.rr;

      return {
        direction: 'short',
        entryPrice,
        entryType: 'limit',
        stopPrice,
        targetPrice,
        confidence: Math.max(50, latestRsi - 30), // Higher confidence when RSI is more overbought
        timestamp: latestBar.timestamp || Date.now(),
        barTime: latestBar.timestamp ? new Date(latestBar.timestamp).toISOString() : new Date().toISOString(),
        reason: `Downtrend + RSI ${latestRsi.toFixed(2)} > ${this.params.rsiOverbought}`,
        regime: 'trending'
      };
    }

    // No signal
    return null;
  }

  /**
   * Check if market regime is valid for this strategy
   * 
   * Phase 6.1: Strategy-Specific Regime Filter
   * 
   * This strategy requires a trending market (ADX > 25) to generate signals.
   * Uses the regimeFilter module for consistent regime detection.
   * 
   * @param {Array<Object>} bars - Array of bar objects
   * @returns {boolean} True if regime is valid (trending market)
   */
  isRegimeValid(bars) {
    // Require ADX > 25 for trending market
    // This is strategy-specific - other strategies may have different requirements
    return isTrendingMarket(bars, 25, 14);
  }
}

module.exports = TripleMaRsi;

