/**
 * Opening Range Breakout Strategy
 * 
 * Phase 7.1: Opening Range Breakout Strategy
 * 
 * Identifies the opening range (first N minutes of trading session),
 * waits for breakout above/below range, and enters on breakout confirmation.
 * 
 * Parameters:
 *   - openingRangeMinutes: Number of minutes for opening range (default: 30)
 *   - breakoutMultiplier: Multiplier for target calculation (default: 1.5)
 * 
 * Logic:
 *   - Identifies opening range (first N minutes)
 *   - Waits for breakout above/below range
 *   - Entry on breakout confirmation
 *   - Stop: opposite side of range
 *   - Target: range height * multiplier
 * 
 * ⚠️ Pure function - no state stored, calculates opening range from bars provided
 */

const BaseStrategy = require('./baseStrategy');
const configLoader = require('../config/configLoader');

/**
 * Convert time string (HH:mm) to minutes since midnight
 * 
 * @param {string} timeStr - Time string in HH:mm format
 * @returns {number} Minutes since midnight
 */
function timeToMinutes(timeStr) {
  const [hours, minutes] = timeStr.split(':').map(Number);
  return hours * 60 + minutes;
}

/**
 * Get the time of a bar in EST timezone
 * 
 * @param {Object} bar - Bar object with timestamp
 * @param {string} timezone - Timezone (default: 'America/New_York')
 * @returns {Object} { hours, minutes, totalMinutes }
 */
function getBarTime(bar, timezone = 'America/New_York') {
  const timestamp = bar.timestamp || (bar.time ? new Date(bar.time).getTime() : Date.now());
  const date = new Date(timestamp);
  
  // Convert to EST (America/New_York timezone)
  // Using Intl.DateTimeFormat for timezone conversion
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
  
  const parts = formatter.formatToParts(date);
  const hours = parseInt(parts.find(p => p.type === 'hour').value);
  const minutes = parseInt(parts.find(p => p.type === 'minute').value);
  
  return {
    hours,
    minutes,
    totalMinutes: hours * 60 + minutes
  };
}

/**
 * Check if a bar is within the opening range period
 * 
 * @param {Object} bar - Bar object
 * @param {string} sessionStart - Session start time (HH:mm)
 * @param {number} openingRangeMinutes - Minutes for opening range
 * @param {string} timezone - Timezone
 * @returns {boolean} True if bar is in opening range
 */
function isInOpeningRange(bar, sessionStart, openingRangeMinutes, timezone = 'America/New_York') {
  const barTime = getBarTime(bar, timezone);
  const sessionStartMinutes = timeToMinutes(sessionStart);
  const rangeEndMinutes = sessionStartMinutes + openingRangeMinutes;
  
  return barTime.totalMinutes >= sessionStartMinutes && 
         barTime.totalMinutes < rangeEndMinutes;
}

/**
 * Check if a bar is after the opening range period
 * 
 * @param {Object} bar - Bar object
 * @param {string} sessionStart - Session start time (HH:mm)
 * @param {number} openingRangeMinutes - Minutes for opening range
 * @param {string} timezone - Timezone
 * @returns {boolean} True if bar is after opening range
 */
function isAfterOpeningRange(bar, sessionStart, openingRangeMinutes, timezone = 'America/New_York') {
  const barTime = getBarTime(bar, timezone);
  const sessionStartMinutes = timeToMinutes(sessionStart);
  const rangeEndMinutes = sessionStartMinutes + openingRangeMinutes;
  
  return barTime.totalMinutes >= rangeEndMinutes;
}

/**
 * Calculate opening range high and low from bars
 * 
 * @param {Array<Object>} bars - Array of bar objects
 * @param {string} sessionStart - Session start time (HH:mm)
 * @param {number} openingRangeMinutes - Minutes for opening range
 * @param {string} timezone - Timezone
 * @returns {Object|null} { high, low, rangeHeight } or null if insufficient data
 */
function calculateOpeningRange(bars, sessionStart, openingRangeMinutes, timezone = 'America/New_York') {
  if (!bars || bars.length === 0) {
    return null;
  }
  
  // Filter bars that are in the opening range
  const openingRangeBars = bars.filter(bar => 
    isInOpeningRange(bar, sessionStart, openingRangeMinutes, timezone)
  );
  
  if (openingRangeBars.length === 0) {
    return null;
  }
  
    // Calculate high and low of opening range
    // Handle edge case where all bars might have same high/low
    const highs = openingRangeBars.map(b => b.high).filter(h => h !== null && h !== undefined);
    const lows = openingRangeBars.map(b => b.low).filter(l => l !== null && l !== undefined);
    
    if (highs.length === 0 || lows.length === 0) {
      return null;
    }
    
    const high = Math.max(...highs);
    const low = Math.min(...lows);
    const rangeHeight = high - low;
  
  return {
    high,
    low,
    rangeHeight,
    barCount: openingRangeBars.length
  };
}

class OpeningRangeBreakout extends BaseStrategy {
  constructor(params = {}) {
    super(params);
    
    // Default parameters
    this.params = {
      openingRangeMinutes: params.openingRangeMinutes || 30,
      breakoutMultiplier: params.breakoutMultiplier || 1.5,
      sessionStart: params.sessionStart || null, // Will use config if null
      timezone: params.timezone || 'America/New_York',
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
    const minBarsRequired = config.strategy.minBarsRequired || 50;

    // Check minimum bars requirement
    if (bars.length < minBarsRequired) {
      return null;
    }

    // Get session configuration
    const sessionConfig = config.tsnFilters.session || {};
    const sessionStart = this.params.sessionStart || sessionConfig.sessionStart || '09:45';
    const timezone = this.params.timezone || sessionConfig.timezone || 'America/New_York';
    const openingRangeMinutes = this.params.openingRangeMinutes;

    // Get latest bar
    const latestBar = bars[bars.length - 1];
    
    // Calculate opening range from historical bars first
    // We need to calculate it before checking if we're past the range
    const openingRange = calculateOpeningRange(
      bars,
      sessionStart,
      openingRangeMinutes,
      timezone
    );

    if (!openingRange || openingRange.rangeHeight <= 0) {
      return null; // No valid opening range found
    }

    // Check if we're past the opening range period
    // Strategy only works after opening range is established
    if (!isAfterOpeningRange(latestBar, sessionStart, openingRangeMinutes, timezone)) {
      return null; // Still in opening range, wait for it to complete
    }

    // Check position state - don't enter if already in position
    const currentPosition = positionState.currentPosition || 'flat';
    if (currentPosition !== 'flat') {
      return null; // Already in position, no new entries
    }

    const currentPrice = latestBar.close;
    const { high, low, rangeHeight } = openingRange;

    // LONG BREAKOUT: Price breaks above opening range high
    if (currentPrice > high) {
      const entryPrice = high; // Enter at breakout level
      const stopPrice = low; // Stop at opposite side of range
      const targetPrice = entryPrice + (rangeHeight * this.params.breakoutMultiplier);

      // Calculate confidence based on breakout strength
      const breakoutStrength = (currentPrice - high) / rangeHeight;
      const confidence = Math.min(100, Math.max(60, 50 + breakoutStrength * 100));

      return {
        direction: 'long',
        entryPrice,
        entryType: 'limit', // Limit order at breakout level
        stopPrice,
        targetPrice,
        confidence,
        timestamp: latestBar.timestamp || Date.now(),
        barTime: latestBar.timestamp 
          ? new Date(latestBar.timestamp).toISOString() 
          : new Date().toISOString(),
        reason: `Opening range breakout long: ${currentPrice.toFixed(2)} > ${high.toFixed(2)} (range: ${low.toFixed(2)}-${high.toFixed(2)})`,
        regime: 'breakout',
        _version: 2
      };
    }

    // SHORT BREAKOUT: Price breaks below opening range low
    if (currentPrice < low) {
      const entryPrice = low; // Enter at breakout level
      const stopPrice = high; // Stop at opposite side of range
      const targetPrice = entryPrice - (rangeHeight * this.params.breakoutMultiplier);

      // Calculate confidence based on breakout strength
      const breakoutStrength = (low - currentPrice) / rangeHeight;
      const confidence = Math.min(100, Math.max(60, 50 + breakoutStrength * 100));

      return {
        direction: 'short',
        entryPrice,
        entryType: 'limit', // Limit order at breakout level
        stopPrice,
        targetPrice,
        confidence,
        timestamp: latestBar.timestamp || Date.now(),
        barTime: latestBar.timestamp 
          ? new Date(latestBar.timestamp).toISOString() 
          : new Date().toISOString(),
        reason: `Opening range breakout short: ${currentPrice.toFixed(2)} < ${low.toFixed(2)} (range: ${low.toFixed(2)}-${high.toFixed(2)})`,
        regime: 'breakout',
        _version: 2
      };
    }

    // No breakout signal
    return null;
  }
}

module.exports = OpeningRangeBreakout;

// Export helper functions for testing
module.exports.calculateOpeningRange = calculateOpeningRange;
module.exports.isAfterOpeningRange = isAfterOpeningRange;
module.exports.isInOpeningRange = isInOpeningRange;
module.exports.getBarTime = getBarTime;

