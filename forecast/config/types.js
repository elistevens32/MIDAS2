/**
 * Forecast Engine Type Definitions
 * 
 * Defines all types and interfaces used by the Forecast Engine.
 */

/**
 * Market Regime Types
 * @typedef {'STRONG_BULL' | 'BULL_TREND' | 'WEAK_BULL' | 'STRONG_BEAR' | 'BEAR_TREND' | 'WEAK_BEAR' | 'RANGING' | 'CHOPPY' | 'HIGH_VOL' | 'CRASH_MODE' | 'LOW_VOL' | 'INSUFFICIENT_DATA'} Regime
 */

/**
 * ADF Test Result Object
 * @typedef {Object} ADFTestResult
 * @property {number} pValue - P-value from ADF test (0-1)
 * @property {number} testStatistic - ADF test statistic value
 */

/**
 * Forecast Object Structure
 * @typedef {Object} Forecast
 * @property {string} symbol - Symbol (e.g., 'ES', 'NQ')
 * @property {string} timeframe - Timeframe name (e.g., '5min', '1hour')
 * @property {Regime} regime - Current market regime
 * @property {number} adx - ADX value (0-100)
 * @property {number} plusDI - +DI value (0-100)
 * @property {number} minusDI - -DI value (0-100)
 * @property {number} atrRatio - Current ATR / 60-bar SMA of ATR
 * @property {number} [vix] - VIX value (optional, for crash detection)
 * @property {number} [hurstExponent] - Hurst exponent (0-1, optional, for trend/mean-reversion detection)
 * @property {ADFTestResult} [adfTest] - ADF test result (optional, for trend/mean-reversion detection)
 * @property {number} [efficiencyRatio] - Efficiency Ratio (0-1, optional, TIER-1 upgrade)
 * @property {number} confidence - Confidence score (0-100)
 * @property {number} updatedAt - Timestamp (Unix milliseconds)
 * @property {boolean} [partial] - Partial flag for cold-start fallback (optional)
 * @property {string} [error] - Error message if calculation failed (optional)
 */

const REGIME_TYPES = {
  STRONG_BULL: 'STRONG_BULL',
  BULL_TREND: 'BULL_TREND',
  WEAK_BULL: 'WEAK_BULL',
  STRONG_BEAR: 'STRONG_BEAR',
  BEAR_TREND: 'BEAR_TREND',
  WEAK_BEAR: 'WEAK_BEAR',
  RANGING: 'RANGING',
  CHOPPY: 'CHOPPY',
  HIGH_VOL: 'HIGH_VOL',
  LOW_VOL: 'LOW_VOL',
  CRASH_MODE: 'CRASH_MODE',
  INSUFFICIENT_DATA: 'INSUFFICIENT_DATA'
};

/**
 * Array of all valid regime types
 * @type {Regime[]}
 */
const REGIMES = Object.values(REGIME_TYPES);

/**
 * Check if a string is a valid regime type
 * @param {string} regime - Regime string to validate
 * @returns {boolean} True if valid regime
 */
function isValidRegime(regime) {
  return REGIMES.includes(regime);
}

/**
 * Check if a regime is a bullish regime
 * @param {Regime} regime - Regime to check
 * @returns {boolean} True if bullish
 */
function isBullishRegime(regime) {
  return ['STRONG_BULL', 'BULL_TREND', 'WEAK_BULL'].includes(regime);
}

/**
 * Check if a regime is a bearish regime
 * @param {Regime} regime - Regime to check
 * @returns {boolean} True if bearish
 */
function isBearishRegime(regime) {
  return ['STRONG_BEAR', 'BEAR_TREND', 'WEAK_BEAR'].includes(regime);
}

/**
 * Check if a regime is a neutral/ranging regime
 * @param {Regime} regime - Regime to check
 * @returns {boolean} True if neutral/ranging
 */
function isNeutralRegime(regime) {
  return ['RANGING', 'CHOPPY', 'LOW_VOL'].includes(regime);
}

/**
 * Check if a regime is an extreme volatility regime
 * @param {Regime} regime - Regime to check
 * @returns {boolean} True if extreme volatility
 */
function isExtremeVolatilityRegime(regime) {
  return ['HIGH_VOL', 'CRASH_MODE'].includes(regime);
}

module.exports = {
  REGIME_TYPES,
  REGIMES,
  isValidRegime,
  isBullishRegime,
  isBearishRegime,
  isNeutralRegime,
  isExtremeVolatilityRegime
};

