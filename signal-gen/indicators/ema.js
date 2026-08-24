/**
 * Exponential Moving Average (EMA) Indicator Wrapper
 * 
 * Deterministic wrapper around technicalindicators.EMA
 * Ensures consistent results across all Node versions and CPU architectures
 */

const { EMA } = require('technicalindicators');

/**
 * Calculate Exponential Moving Average
 * 
 * @param {Array<number>} values - Array of price values (typically close prices)
 * @param {number} period - Period for EMA calculation
 * @returns {Array<number|null>} Array of EMA values (nulls for initial periods)
 * @throws {Error} If insufficient data or invalid parameters
 */
function calculateEMA(values, period) {
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('EMA: values must be a non-empty array');
  }

  if (typeof period !== 'number' || period < 1 || !Number.isInteger(period)) {
    throw new Error(`EMA: period must be a positive integer, got ${period}`);
  }

  if (values.length < period) {
    // Return array with nulls for insufficient data
    return new Array(values.length).fill(null);
  }

  try {
    const result = EMA.calculate({
      period: period,
      values: values
    });

    // technicalindicators returns array starting after lookback period
    // Pad with nulls to match input length
    const padded = new Array(values.length - result.length).fill(null);
    return [...padded, ...result];
  } catch (error) {
    throw new Error(`EMA calculation failed: ${error.message}`);
  }
}

/**
 * Get the latest EMA value
 * 
 * @param {Array<number>} values - Array of price values
 * @param {number} period - Period for EMA calculation
 * @returns {number|null} Latest EMA value or null if insufficient data
 */
function getLatestEMA(values, period) {
  const ema = calculateEMA(values, period);
  const latest = ema[ema.length - 1];
  return latest !== null && latest !== undefined ? latest : null;
}

module.exports = {
  calculate: calculateEMA,
  getLatest: getLatestEMA
};

