/**
 * Triple MA + RSI Strategy
 * 
 * This strategy matches the Strategy Passport: triple-ma-rsi-es-5min-20251216-v42
 * 
 * **Matching Strategy Passport:**
 * - File: `example-strategy-passport.json`
 * - Strategy ID: `triple-ma-rsi-es-5min-20251216-v42`
 * - Strategy Name: `triple-ma-rsi`
 * 
 * **Parameters (from passport):**
 * - fast_ma: 12
 * - mid_ma: 50
 * - slow_ma: 150
 * - rsi_period: 14
 * - rsi_oversold: 30
 * - rsi_overbought: 70
 * 
 * **Logic (from passport rules_description):**
 * - Entry: Long on triple MA alignment (fast > mid > slow) + RSI crosses above oversold threshold
 * - Exit: RSI crosses below overbought OR reverse crossover (fast < mid or mid < slow)
 * 
 * **Location:** This file should be placed in `signal-gen/strategies/tripleMaRsi.js`
 * 
 * **Note:** This is a template/example file. For actual use, place in `signal-gen/strategies/` directory.
 */

const BaseStrategy = require('../../signal-gen/strategies/baseStrategy');
const { sma, rsi, atr } = require('../../signal-gen/indicators');
const configLoader = require('../../signal-gen/config/configLoader');

class TripleMaRsi extends BaseStrategy {
  /**
   * Expected parameters with validation rules
   * Used by Strategy Passport ingestion to validate parameters
   */
  static EXPECTED_PARAMS = {
    fast_ma: { type: 'number', min: 5, max: 50 },
    mid_ma: { type: 'number', min: 20, max: 100 },
    slow_ma: { type: 'number', min: 100, max: 300 },
    rsi_period: { type: 'number', min: 9, max: 21 },
    rsi_oversold: { type: 'number', min: 20, max: 40 },
    rsi_overbought: { type: 'number', min: 60, max: 80 }
  };

  constructor(params = {}) {
    super(params);
    
    // Parameters match passport exactly (snake_case for consistency)
    // Defaults match passport example values
    this.params = {
      fast_ma: params.fast_ma || 12,
      mid_ma: params.mid_ma || 50,
      slow_ma: params.slow_ma || 150,
      rsi_period: params.rsi_period || 14,
      rsi_oversold: params.rsi_oversold || 30,
      rsi_overbought: params.rsi_overbought || 70,
      atrMult: params.atrMult || 2, // Not in passport, but needed for stop/target calculation
      rr: params.rr || 2 // Risk-reward ratio (not in passport, but needed)
    };
  }

  /**
   * Generate signal from bars and position state
   * 
   * Implementation matches passport rules_description:
   * "Long on triple MA alignment (fast > mid > slow) + RSI crosses above oversold threshold.
   *  Exit on RSI crosses below overbought OR reverse crossover (fast < mid or mid < slow)."
   * 
   * @param {Array<Object>} bars - Array of bar objects {timestamp, open, high, low, close, volume}
   * @param {Object} positionState - Current position state { currentPosition, barsSinceEntry }
   * @returns {Object|null} Signal object or null if no signal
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

    // Calculate indicators using passport parameters
    const fastSma = sma.calculate(close, this.params.fast_ma);
    const midSma = sma.calculate(close, this.params.mid_ma);
    const slowSma = sma.calculate(close, this.params.slow_ma);
    const rsiValues = rsi.calculate(close, this.params.rsi_period);
    const atrValues = atr.calculate(high, low, close, 14);

    // Check if we have enough data
    if (!fastSma || fastSma.length === 0 || 
        !midSma || midSma.length === 0 ||
        !slowSma || slowSma.length === 0 ||
        !rsiValues || rsiValues.length === 0 || 
        !atrValues || atrValues.length === 0) {
      return null;
    }

    const i = bars.length - 1;
    const latestBar = bars[i];
    const latestFast = fastSma[fastSma.length - 1];
    const latestMid = midSma[midSma.length - 1];
    const latestSlow = slowSma[slowSma.length - 1];
    const latestRsi = rsiValues[rsiValues.length - 1];
    const latestAtr = atrValues[atrValues.length - 1];
    const prevRsi = rsiValues.length > 1 ? rsiValues[rsiValues.length - 2] : latestRsi;

    // Triple MA alignment: fast > mid > slow (uptrend)
    const inUptrend = latestFast > latestMid && latestMid > latestSlow;
    
    // RSI crosses above oversold threshold
    const rsiCrossedAboveOversold = prevRsi <= this.params.rsi_oversold && latestRsi > this.params.rsi_oversold;

    // ENTRY_LONG: Triple MA alignment + RSI crossed above oversold
    if (!positionState.currentPosition && inUptrend && rsiCrossedAboveOversold) {
      const entryPrice = latestBar.close * 1.0005; // Tiny buffer for limit order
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
        barTime: latestBar.timestamp 
          ? new Date(latestBar.timestamp).toISOString() 
          : new Date().toISOString(),
        reason: `Triple MA alignment + RSI ${latestRsi.toFixed(2)} crossed above ${this.params.rsi_oversold}`,
        regime: 'trending'
      };
    }

    // EXIT: RSI crosses below overbought OR reverse crossover
    if (positionState.currentPosition === 'long') {
      const rsiCrossedBelowOverbought = prevRsi >= this.params.rsi_overbought && latestRsi < this.params.rsi_overbought;
      const reverseCrossover = latestFast < latestMid || latestMid < latestSlow;
      
      if (rsiCrossedBelowOverbought || reverseCrossover) {
        return {
          direction: 'flat',
          entryType: 'market',
          reason: rsiCrossedBelowOverbought 
            ? `RSI ${latestRsi.toFixed(2)} crossed below ${this.params.rsi_overbought}`
            : 'Reverse MA crossover (fast < mid or mid < slow)',
          timestamp: latestBar.timestamp || Date.now(),
          barTime: latestBar.timestamp 
            ? new Date(latestBar.timestamp).toISOString() 
            : new Date().toISOString()
        };
      }
    }

    // No signal
    return null;
  }

  /**
   * Check if market regime is valid for this strategy
   * 
   * Optional: Override for regime-specific filtering.
   * This strategy performs best in trending markets.
   * 
   * @param {Array<Object>} bars - Array of bar objects
   * @returns {boolean} True if regime is valid
   */
  isRegimeValid(bars) {
    // This strategy works best in trending markets
    // Can use regimeFilter module if needed
    // For now, allow all regimes (can be refined later)
    return true;
  }
}

module.exports = TripleMaRsi;
