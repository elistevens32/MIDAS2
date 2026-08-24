/**
 * Relative Strength Index (RSI) Indicator Wrapper
 * 
 * Deterministic wrapper around technicalindicators.RSI
 * Ensures consistent results across all Node versions and CPU architectures
 */

const { RSI } = require('technicalindicators');

/**
 * Calculate Relative Strength Index
 * 
 * @param {Array<number>} values - Array of price values (typically close prices)
 * @param {number} period - Period for RSI calculation (default: 14)
 * @returns {Array<number|null>} Array of RSI values (nulls for initial periods)
 * @throws {Error} If insufficient data or invalid parameters
 */
function calculateRSI(values, period = 14) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('RSI: values must be a non-empty array');
  }

  if (typeof period !== 'number' || period < 1 || !Number.isInteger(period)) {
    throw new Error(`RSI: period must be a positive integer, got ${period}`);
  }

  // RSI needs at least period + 1 values
  if (values.length < period + 1) {
    // Return array with nulls for insufficient data
    return new Array(values.length).fill(null);
  }

  try {
    const result = RSI.calculate({
      period: period,
      values: values
    });

    // technicalindicators returns array starting after lookback period
    // Pad with nulls to match input length
    const padded = new Array(values.length - result.length).fill(null);
    return [...padded, ...result];
  } catch (error) {
    throw new Error(`RSI calculation failed: ${error.message}`);
  }
}

/**
 * Get the latest RSI value
 * 
 * @param {Array<number>} values - Array of price values
 * @param {number} period - Period for RSI calculation (default: 14)
 * @returns {number|null} Latest RSI value (0-100) or null if insufficient data
 */
function getLatestRSI(values, period = 14) {
  const rsi = calculateRSI(values, period);
  const latest = rsi[rsi.length - 1];
  return latest !== null && latest !== undefined ? latest : null;
}

/**
 * Check if RSI indicates oversold condition
 * 
 * @param {Array<number>} values - Array of price values
 * @param {number} period - Period for RSI calculation (default: 14)
 * @param {number} threshold - Oversold threshold (default: 30)
 * @returns {boolean} True if RSI < threshold
 */
function isOversold(values, period = 14, threshold = 30) {
  const rsi = getLatestRSI(values, period);
  return rsi !== null && rsi < threshold;
}

/**
 * Check if RSI indicates overbought condition
 * 
 * @param {Array<number>} values - Array of price values
 * @param {number} period - Period for RSI calculation (default: 14)
 * @param {number} threshold - Overbought threshold (default: 70)
 * @returns {boolean} True if RSI > threshold
 */
function isOverbought(values, period = 14, threshold = 70) {
  const rsi = getLatestRSI(values, period);
  return rsi !== null && rsi > threshold;
}

module.exports = {
  calculate: calculateRSI,
  getLatest: getLatestRSI,
  isOversold,
  isOverbought
};

