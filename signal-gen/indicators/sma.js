/**
 * Simple Moving Average (SMA) Indicator Wrapper
 * 
 * Deterministic wrapper around technicalindicators.SMA
 * Ensures consistent results across all Node versions and CPU architectures
 */

const { SMA } = require('technicalindicators');

/**
 * Calculate Simple Moving Average
 * 
 * @param {Array<number>} values - Array of price values (typically close prices)
 * @param {number} period - Period for SMA calculation
 * @returns {Array<number|null>} Array of SMA values (nulls for initial periods)
 * @throws {Error} If insufficient data or invalid parameters
 */
function calculateSMA(values, period) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('SMA: values must be a non-empty array');
  }

  if (typeof period !== 'number' || period < 1 || !Number.isInteger(period)) {
    throw new Error(`SMA: period must be a positive integer, got ${period}`);
  }

  if (values.length < period) {
    // Return array with nulls for insufficient data
    return new Array(values.length).fill(null);
  }

  try {
    const result = SMA.calculate({
      period: period,
      values: values
    });

    // technicalindicators returns array starting after lookback period
    // Pad with nulls to match input length
    const padded = new Array(values.length - result.length).fill(null);
    return [...padded, ...result];
  } catch (error) {
    throw new Error(`SMA calculation failed: ${error.message}`);
  }
}

/**
 * Get the latest SMA value
 * 
 * @param {Array<number>} values - Array of price values
 * @param {number} period - Period for SMA calculation
 * @returns {number|null} Latest SMA value or null if insufficient data
 */
function getLatestSMA(values, period) {
  const sma = calculateSMA(values, period);
  const latest = sma[sma.length - 1];
  return latest !== null && latest !== undefined ? latest : null;
}

module.exports = {
  calculate: calculateSMA,
  getLatest: getLatestSMA
};

