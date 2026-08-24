/**
 * Average True Range (ATR) Indicator Wrapper
 * 
 * Deterministic wrapper around technicalindicators.ATR
 * Ensures consistent results across all Node versions and CPU architectures
 */

const { ATR } = require('technicalindicators');

/**
 * Calculate Average True Range
 * 
 * @param {Array<number>} high - Array of high prices
 * @param {Array<number>} low - Array of low prices
 * @param {Array<number>} close - Array of close prices
 * @param {number} period - Period for ATR calculation (default: 14)
 * @returns {Array<number|null>} Array of ATR values (nulls for initial periods)
 * @throws {Error} If insufficient data or invalid parameters
 */
function calculateATR(high, low, close, period = 14) {
  if (!Array.isArray(high) || !Array.isArray(low) || !Array.isArray(close)) {
    throw new Error('ATR: high, low, and close must be arrays');
  }

  if (high.length !== low.length || high.length !== close.length) {
    throw new Error('ATR: high, low, and close arrays must have the same length');
  }

  if (high.length === 0) {
    throw new Error('ATR: arrays must be non-empty');
  }

  if (typeof period !== 'number' || period < 1 || !Number.isInteger(period)) {
    throw new Error(`ATR: period must be a positive integer, got ${period}`);
  }

  // ATR needs at least period + 1 values
  if (high.length < period + 1) {
    // Return array with nulls for insufficient data
    return new Array(high.length).fill(null);
  }

  try {
    const result = ATR.calculate({
      period: period,
      high: high,
      low: low,
      close: close
    });

    // technicalindicators returns array starting after lookback period
    // Pad with nulls to match input length
    const padded = new Array(high.length - result.length).fill(null);
    return [...padded, ...result];
  } catch (error) {
    throw new Error(`ATR calculation failed: ${error.message}`);
  }
}

/**
 * Get the latest ATR value
 * 
 * @param {Array<number>} high - Array of high prices
 * @param {Array<number>} low - Array of low prices
 * @param {Array<number>} close - Array of close prices
 * @param {number} period - Period for ATR calculation (default: 14)
 * @returns {number|null} Latest ATR value or null if insufficient data
 */
function getLatestATR(high, low, close, period = 14) {
  const atr = calculateATR(high, low, close, period);
  const latest = atr[atr.length - 1];
  return latest !== null && latest !== undefined ? latest : null;
}

/**
 * Calculate ATR from bars array
 * 
 * @param {Array<Object>} bars - Array of bar objects with {high, low, close}
 * @param {number} period - Period for ATR calculation (default: 14)
 * @returns {Array<number|null>} Array of ATR values
 */
function calculateATRFromBars(bars, period = 14) {
  if (!Array.isArray(bars) || bars.length === 0) {
    throw new Error('ATR: bars must be a non-empty array');
  }

  const high = bars.map(bar => bar.high);
  const low = bars.map(bar => bar.low);
  const close = bars.map(bar => bar.close);

  return calculateATR(high, low, close, period);
}

/**
 * Get the latest ATR value from bars array
 * 
 * @param {Array<Object>} bars - Array of bar objects with {high, low, close}
 * @param {number} period - Period for ATR calculation (default: 14)
 * @returns {number|null} Latest ATR value or null if insufficient data
 */
function getLatestATRFromBars(bars, period = 14) {
  const atr = calculateATRFromBars(bars, period);
  const latest = atr[atr.length - 1];
  return latest !== null && latest !== undefined ? latest : null;
}

module.exports = {
  calculate: calculateATR,
  getLatest: getLatestATR,
  calculateFromBars: calculateATRFromBars,
  getLatestFromBars: getLatestATRFromBars
};

