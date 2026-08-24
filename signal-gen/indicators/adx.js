/**
 * Average Directional Index (ADX) Indicator Wrapper
 * 
 * Deterministic wrapper around technicalindicators.ADX
 * Ensures consistent results across all Node versions and CPU architectures
 * Used for regime filtering (choppy vs trending markets)
 */

const { ADX } = require('technicalindicators');

/**
 * Calculate Average Directional Index
 * 
 * @param {Array<number>} high - Array of high prices
 * @param {Array<number>} low - Array of low prices
 * @param {Array<number>} close - Array of close prices
 * @param {number} period - Period for ADX calculation (default: 14)
 * @returns {Array<number|null>} Array of ADX values (nulls for initial periods)
 * @throws {Error} If insufficient data or invalid parameters
 */
function calculateADX(high, low, close, period = 14) {
  if (!Array.isArray(high) || !Array.isArray(low) || !Array.isArray(close)) {
    throw new Error('ADX: high, low, and close must be arrays');
  }

  if (high.length !== low.length || high.length !== close.length) {
    throw new Error('ADX: high, low, and close arrays must have the same length');
  }

  if (high.length === 0) {
    throw new Error('ADX: arrays must be non-empty');
  }

  if (typeof period !== 'number' || period < 1 || !Number.isInteger(period)) {
    throw new Error(`ADX: period must be a positive integer, got ${period}`);
  }

  // ADX needs at least 2*period values for accurate calculation
  if (high.length < 2 * period) {
    // Return array with nulls for insufficient data
    return new Array(high.length).fill(null);
  }

  try {
    const result = ADX.calculate({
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
    throw new Error(`ADX calculation failed: ${error.message}`);
  }
}

/**
 * Get the latest ADX value
 * 
 * @param {Array<number>} high - Array of high prices
 * @param {Array<number>} low - Array of low prices
 * @param {Array<number>} close - Array of close prices
 * @param {number} period - Period for ADX calculation (default: 14)
 * @returns {number|null} Latest ADX value (0-100) or null if insufficient data
 */
function getLatestADX(high, low, close, period = 14) {
  const adx = calculateADX(high, low, close, period);
  const latest = adx[adx.length - 1];
  return latest !== null && latest !== undefined ? latest : null;
}

/**
 * Calculate ADX from bars array
 * 
 * @param {Array<Object>} bars - Array of bar objects with {high, low, close}
 * @param {number} period - Period for ADX calculation (default: 14)
 * @returns {Array<number|null>} Array of ADX values
 */
function calculateADXFromBars(bars, period = 14) {
  if (!Array.isArray(bars) || bars.length === 0) {
    throw new Error('ADX: bars must be a non-empty array');
  }

  const high = bars.map(bar => bar.high);
  const low = bars.map(bar => bar.low);
  const close = bars.map(bar => bar.close);

  return calculateADX(high, low, close, period);
}

/**
 * Get the latest ADX value from bars array
 * 
 * @param {Array<Object>} bars - Array of bar objects with {high, low, close}
 * @param {number} period - Period for ADX calculation (default: 14)
 * @returns {number|null} Latest ADX value or null if insufficient data
 */
function getLatestADXFromBars(bars, period = 14) {
  const adx = calculateADXFromBars(bars, period);
  const latest = adx[adx.length - 1];
  return latest !== null && latest !== undefined ? latest : null;
}

/**
 * Check if market is trending (ADX > threshold)
 * 
 * @param {Array<Object>} bars - Array of bar objects with {high, low, close}
 * @param {number} threshold - ADX threshold for trending market (default: 25)
 * @param {number} period - Period for ADX calculation (default: 14)
 * @returns {boolean} True if ADX > threshold (trending market)
 */
function isTrendingMarket(bars, threshold = 25, period = 14) {
  const adx = getLatestADXFromBars(bars, period);
  return adx !== null && adx > threshold;
}

/**
 * Check if market is choppy/ranging (ADX < threshold)
 * 
 * @param {Array<Object>} bars - Array of bar objects with {high, low, close}
 * @param {number} threshold - ADX threshold for choppy market (default: 20)
 * @param {number} period - Period for ADX calculation (default: 14)
 * @returns {boolean} True if ADX < threshold (choppy market)
 */
function isChoppyMarket(bars, threshold = 20, period = 14) {
  const adx = getLatestADXFromBars(bars, period);
  return adx !== null && adx < threshold;
}

module.exports = {
  calculate: calculateADX,
  getLatest: getLatestADX,
  calculateFromBars: calculateADXFromBars,
  getLatestFromBars: getLatestADXFromBars,
  isTrendingMarket,
  isChoppyMarket
};

