/**
 * EST Date Utilities Module
 * 
 * Provides centralized EST (America/New_York) timezone date operations
 * for consistent date handling across the entire MIDAS application.
 * 
 * Phase 2: Utility Module Creation
 * 
 * All date operations use 'America/New_York' timezone which automatically
 * handles EST/EDT transitions (daylight saving time).
 * 
 * @module utils/estDateUtils
 */

const moment = require('moment-timezone');

const EST_TZ = 'America/New_York';

/**
 * EST Date Utilities
 */
const estDateUtils = {
  /**
   * Get current moment in EST timezone
   * @returns {moment.Moment} Current moment in EST
   */
  now: () => {
    return moment.tz(EST_TZ);
  },

  /**
   * Get today's date string in EST (YYYY-MM-DD)
   * @returns {string} Today's date in EST
   */
  today: () => {
    return moment.tz(EST_TZ).format('YYYY-MM-DD');
  },

  /**
   * Parse a date (Date object, moment, or timestamp) in EST timezone
   * @param {Date|moment.Moment|number|string} date - Date to parse
   * @returns {moment.Moment} Parsed moment in EST
   */
  parse: (date) => {
    return moment.tz(date, EST_TZ);
  },

  /**
   * Parse a date string with explicit format in EST timezone
   * @param {string} dateStr - Date string to parse
   * @param {string} format - Format string (default: 'YYYY-MM-DD')
   * @returns {moment.Moment} Parsed moment in EST
   */
  parseString: (dateStr, format = 'YYYY-MM-DD') => {
    return moment.tz(dateStr, format, EST_TZ);
  },

  /**
   * Format a date in EST timezone
   * @param {Date|moment.Moment|number|string} date - Date to format
   * @param {string} format - Format string (default: 'YYYY-MM-DD')
   * @returns {string} Formatted date string
   */
  format: (date, format = 'YYYY-MM-DD') => {
    return moment.tz(date, EST_TZ).format(format);
  },

  /**
   * Check if date1 is after date2 (EST comparison)
   * @param {Date|moment.Moment|number|string} date1 - First date
   * @param {Date|moment.Moment|number|string} date2 - Second date
   * @returns {boolean} True if date1 is after date2
   */
  isAfter: (date1, date2) => {
    return moment.tz(date1, EST_TZ).isAfter(moment.tz(date2, EST_TZ));
  },

  /**
   * Check if date1 is before date2 (EST comparison)
   * @param {Date|moment.Moment|number|string} date1 - First date
   * @param {Date|moment.Moment|number|string} date2 - Second date
   * @returns {boolean} True if date1 is before date2
   */
  isBefore: (date1, date2) => {
    return moment.tz(date1, EST_TZ).isBefore(moment.tz(date2, EST_TZ));
  },

  /**
   * Check if date1 is same as date2 (EST comparison)
   * @param {Date|moment.Moment|number|string} date1 - First date
   * @param {Date|moment.Moment|number|string} date2 - Second date
   * @param {string} granularity - Granularity ('day', 'month', 'year', etc.)
   * @returns {boolean} True if dates are the same
   */
  isSame: (date1, date2, granularity = 'day') => {
    return moment.tz(date1, EST_TZ).isSame(moment.tz(date2, EST_TZ), granularity);
  },

  /**
   * Calculate difference between two dates in EST
   * @param {Date|moment.Moment|number|string} date1 - First date
   * @param {Date|moment.Moment|number|string} date2 - Second date
   * @param {string} unit - Unit of difference ('days', 'hours', 'minutes', etc.)
   * @returns {number} Difference in specified unit
   */
  diff: (date1, date2, unit = 'days') => {
    return moment.tz(date1, EST_TZ).diff(moment.tz(date2, EST_TZ), unit);
  },

  /**
   * Get current EST time as JavaScript Date object
   * @returns {Date} Current EST time as Date object
   */
  nowEST: () => {
    return moment.tz(EST_TZ).toDate();
  },

  /**
   * Convert a date to EST timezone Date object
   * @param {Date|moment.Moment|number|string} date - Date to convert
   * @returns {Date} Date object in EST
   */
  toEST: (date) => {
    return moment.tz(date, EST_TZ).toDate();
  },

  /**
   * Format a date in EST with default format
   * @param {Date|moment.Moment|number|string} date - Date to format
   * @param {string} format - Format string (default: 'YYYY-MM-DD HH:mm:ss')
   * @returns {string} Formatted date string
   */
  formatEST: (date, format = 'YYYY-MM-DD HH:mm:ss') => {
    return moment.tz(date, EST_TZ).format(format);
  },

  /**
   * Check if current time is in daylight saving time (EDT)
   * @returns {boolean} True if currently in DST (EDT), false if EST
   */
  isDST: () => {
    return moment.tz(EST_TZ).isDST();
  },

  /**
   * Get current timezone label (EST or EDT)
   * @returns {string} 'EST' or 'EDT'
   */
  timezoneLabel: () => {
    return moment.tz(EST_TZ).isDST() ? 'EDT' : 'EST';
  }
};

module.exports = estDateUtils;

