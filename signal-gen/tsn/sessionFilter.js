/**
 * Session Filter (Thou Shalt Not)
 * 
 * Blocks signals in first/last N minutes of trading session.
 * Prevents overnight gap risk and end-of-day illiquidity.
 * 
 * Phase 5.2: Opening Session Noise Filter
 * ⚠️ CRITICAL FIX: skipFirstMins and skipLastMins enforcement
 * 
 * Why: This is the #1 source of overnight gap risk for intraday systems
 * Impact: Huge drawdown reduction by avoiding opening noise and end-of-day illiquidity
 */

const configLoader = require('../config/configLoader');
const { logger } = require('../../utils/logger');

/**
 * Check session filter
 * 
 * @param {number|Date|string} timestamp - Timestamp to check (Unix ms, Date, or ISO string)
 * @param {string} [sessionStart] - Session start time (HH:mm format, default: from config)
 * @param {string} [sessionEnd] - Session end time (HH:mm format, default: from config)
 * @param {number} [skipFirstMins] - Minutes to skip at start (default: from config)
 * @param {number} [skipLastMins] - Minutes to skip at end (default: from config)
 * @returns {Object} { blocked: boolean, reason: string }
 */
function checkSessionFilter(timestamp, sessionStart = null, sessionEnd = null, skipFirstMins = null, skipLastMins = null) {
  try {
    const config = configLoader.loadConfig();
    const sessionConfig = config.tsnFilters.session || {};

    // Get configuration values
    const startTime = sessionStart || sessionConfig.sessionStart || '09:45';
    const endTime = sessionEnd || sessionConfig.sessionEnd || '15:30';
    const timezone = sessionConfig.timezone || 'America/New_York';
    const firstMins = skipFirstMins !== null ? skipFirstMins : (sessionConfig.skipFirstMins || 15);
    const lastMins = skipLastMins !== null ? skipLastMins : (sessionConfig.skipLastMins || 15);

    // Convert timestamp to Date object
    let date;
    if (typeof timestamp === 'number') {
      date = new Date(timestamp);
    } else if (timestamp instanceof Date) {
      date = timestamp;
    } else if (typeof timestamp === 'string') {
      date = new Date(timestamp);
    } else {
      return {
        blocked: false,
        reason: 'Invalid timestamp format'
      };
    }

    // Convert to configured timezone
    // Note: For simplicity, we'll use UTC and adjust for EST/EDT
    // In production, use a proper timezone library like 'date-fns-tz' or 'moment-timezone'
    const dateStr = date.toLocaleString('en-US', { timeZone: timezone });
    const localDate = new Date(dateStr);
    
    // Parse session start/end times
    const [startHour, startMin] = startTime.split(':').map(Number);
    const [endHour, endMin] = endTime.split(':').map(Number);

    // Create date objects for session boundaries
    const sessionStartDate = new Date(localDate);
    sessionStartDate.setHours(startHour, startMin, 0, 0);

    const sessionEndDate = new Date(localDate);
    sessionEndDate.setHours(endHour, endMin, 0, 0);

    // Calculate skip windows
    const skipStartDate = new Date(sessionStartDate);
    skipStartDate.setMinutes(skipStartDate.getMinutes() + firstMins);

    const skipEndDate = new Date(sessionEndDate);
    skipEndDate.setMinutes(skipEndDate.getMinutes() - lastMins);

    // Check if within skip windows
    if (localDate < skipStartDate) {
      return {
        blocked: true,
        reason: `Opening session noise (first ${firstMins} minutes blocked)`
      };
    }

    if (localDate > skipEndDate) {
      return {
        blocked: true,
        reason: `End of session illiquidity (last ${lastMins} minutes blocked)`,
        sessionEnd: endTime,
        skipLastMins: lastMins
      };
    }

    // Check if outside session entirely
    if (localDate < sessionStartDate || localDate > sessionEndDate) {
      return {
        blocked: true,
        reason: `Outside trading session (${startTime} - ${endTime})`
      };
    }

    return {
      blocked: false,
      reason: 'Within valid trading session'
    };

  } catch (error) {
    logger.error('Error checking session filter', {
      error: error.message,
      stack: error.stack
    });
    // Fail open - don't block on calculation errors
    return {
      blocked: false,
      reason: `Session filter error: ${error.message}`
    };
  }
}

/**
 * Check if timestamp is within valid trading session
 * 
 * @param {number|Date|string} timestamp - Timestamp to check
 * @param {string} [sessionStart] - Session start time
 * @param {string} [sessionEnd] - Session end time
 * @param {number} [skipFirstMins] - Minutes to skip at start
 * @param {number} [skipLastMins] - Minutes to skip at end
 * @returns {boolean} True if within valid session
 */
function isWithinSession(timestamp, sessionStart = null, sessionEnd = null, skipFirstMins = 15, skipLastMins = 15) {
  const result = checkSessionFilter(timestamp, sessionStart, sessionEnd, skipFirstMins, skipLastMins);
  return !result.blocked;
}

module.exports = {
  checkSessionFilter,
  isWithinSession
};

