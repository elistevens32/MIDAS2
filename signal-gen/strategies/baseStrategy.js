/**
 * Base Strategy Class
 * 
 * All Signal Generator strategies must extend this class.
 * Provides common functionality and enforces required methods.
 * 
 * ⚠️ TIER-1 FIX #4: Max Holding Time Enforcement
 */

const configLoader = require('../config/configLoader');
const { isTrendingMarket, getMarketRegime } = require('../filters/regimeFilter');

class BaseStrategy {
  constructor(params = {}) {
    this.params = params;
  }

  /**
   * Generate signal from bars and position state
   * 
   * Every strategy MUST implement this method.
   * 
   * @param {Array<Object>} bars - Array of bar objects
   * @param {Object} positionState - Current position state { currentPosition, barsSinceEntry }
   * @returns {Object|null} Signal object or null if no signal
   */
  generateSignal(bars, positionState) {
    throw new Error('generateSignal() must be implemented by strategy subclass');
  }

  /**
   * Check if market regime is valid for this strategy
   * 
   * Phase 6.1: Strategy-Specific Regime Filter
   * 
   * Optional: Override in strategy for regime-specific filtering.
   * This is STRATEGY-SPECIFIC, not global like TSN filters.
   * 
   * Strategies can use the regimeFilter module helpers:
   * - isTrendingMarket(bars, minAdx) - Check if market is trending
   * - getMarketRegime(bars) - Get regime classification ('TRENDING', 'CHOP', 'UNCERTAIN')
   * 
   * @param {Array<Object>} bars - Array of bar objects
   * @returns {boolean} True if regime is valid
   */
  isRegimeValid(bars) {
    return true; // Default: all regimes valid
  }

  /**
   * Get max holding bars for this strategy
   * 
   * @returns {number} Maximum number of bars to hold position
   */
  getMaxHoldingBars() {
    const config = configLoader.loadConfig();
    return this.params.maxBars || config.position.defaultMaxBars || 50;
  }

  /**
   * Check max holding time and return EXIT_TIME signal if exceeded
   * 
   * ⚠️ TIER-1 FIX #4: Max holding time enforcement
   * 
   * @param {number} barsSinceEntry - Number of bars since position entry
   * @returns {Object|null} EXIT_TIME signal or null
   */
  checkMaxHoldingTime(barsSinceEntry) {
    const maxBars = this.getMaxHoldingBars();
    
    if (barsSinceEntry > maxBars) {
      return {
        signalType: 'EXIT_TIME',
        direction: 'flat', // Exit current position
        reason: `Max holding time exceeded (${barsSinceEntry} bars > ${maxBars})`,
        timestamp: Date.now(),
        barTime: new Date().toISOString(),
        confidence: 100, // High confidence for time-based exits
        stopPrice: 0, // Not applicable for time exits
        entryType: 'market'
      };
    }
    
    return null;
  }
}

module.exports = BaseStrategy;

