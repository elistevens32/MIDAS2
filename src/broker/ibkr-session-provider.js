'use strict';

/**
 * IBKR Session Provider - Phase 5.3
 *
 * Provides session data from reqContractDetails for The Bell.
 * Implements the same interface as the fixture provider.
 *
 * Critical requirements:
 * - Same interface as fixture provider (no calling code changes)
 * - Session data from reqContractDetails
 * - Exchange calendar fails closed (Standing Constraint 20)
 * - IBKR wins on discrepancy with cached data
 *
 * Interface:
 * - getSession(symbol, timestamp) -> { open, close, isHoliday, isHalfDay }
 * - getHolidays(symbol, year) -> Array of holidays
 */

const db = require('../core/db');
const clock = require('../core/clock');
const instrumentSpec = require('./instrument-spec');

/**
 * Parse IBKR trading hours string.
 *
 * Two formats, both accepted:
 *   old:     "20241223:0930-1600;20241224:0930-1300;20241225:CLOSED"
 *   current: "20261223:0930-20261223:1600;20261224:0930-20261224:1300;20261225:CLOSED"
 * A day may have several ranges separated by "," (first open, last close).
 *
 * @param {string} tradingHours - Trading hours string from IBKR
 * @returns {Object} Map of date -> { open, close, closed, halfDay }
 */
function parseTradingHours(tradingHours) {
  if (!tradingHours || typeof tradingHours !== 'string') return {};

  const result = {};
  const entries = tradingHours.split(';');

  // "0930" or "20261224:0930" -> "0930"
  const timeOf = part => {
    const t = part.includes(':') ? part.slice(part.indexOf(':') + 1) : part;
    return /^\d{4}$/.test(t) ? t : null;
  };

  for (const entry of entries) {
    const sep = entry.indexOf(':');
    if (sep < 0) continue;
    const dateStr = entry.slice(0, sep);
    const timeRange = entry.slice(sep + 1);
    if (!/^\d{8}$/.test(dateStr) || !timeRange) continue;

    // Convert YYYYMMDD to YYYY-MM-DD
    const dateKey = `${dateStr.slice(0, 4)}-${dateStr.slice(4, 6)}-${dateStr.slice(6, 8)}`;

    if (timeRange === 'CLOSED') {
      result[dateKey] = { closed: true };
      continue;
    }

    const ranges = timeRange.split(',').map(r => r.split('-')).filter(r => r.length === 2);
    if (ranges.length === 0) continue;
    const openStr = timeOf(ranges[0][0]);
    const closeStr = timeOf(ranges[ranges.length - 1][1]);
    if (!openStr || !closeStr) continue;

    const openHour = parseInt(openStr.slice(0, 2), 10);
    const openMin = parseInt(openStr.slice(2, 4), 10);
    const closeHour = parseInt(closeStr.slice(0, 2), 10);
    const closeMin = parseInt(closeStr.slice(2, 4), 10);

    result[dateKey] = {
      openHour,
      openMin,
      closeHour,
      closeMin,
      // Regular session closes at 16:00; an earlier close is a half day
      halfDay: closeHour < 16
    };
  }

  return result;
}

/**
 * The stored instruments.trading_hours value, as the hours of the regular
 * session. Contract refresh (H5.5) stores { liquidHours, tradingHours,
 * timeZoneId }: liquidHours is the regular session (tradingHours of a stock
 * includes pre- and post-market). Older rows hold the hours string itself.
 *
 * @param {string|null} stored - JSON text from instruments.trading_hours
 * @returns {string|null} hours string
 */
function regularHoursString(stored) {
  if (!stored) return null;
  let value;
  try {
    value = JSON.parse(stored);
  } catch (err) {
    return null;
  }
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return value.liquidHours || value.tradingHours || null;
  return null;
}

/**
 * Get the timezone offset for US Eastern (handles DST).
 *
 * @param {number} timestamp - UTC timestamp
 * @returns {number} Hours offset from UTC (4 for EDT, 5 for EST)
 */
function getEasternOffset(timestamp) {
  const d = clock.toDate(timestamp);
  const year = d.getUTCFullYear();

  // US DST rules (since 2007):
  // Starts: Second Sunday of March at 2:00 AM
  // Ends: First Sunday of November at 2:00 AM

  const march = clock.toDate(Date.UTC(year, 2, 1)); // March 1
  const november = clock.toDate(Date.UTC(year, 10, 1)); // November 1

  // Find second Sunday of March
  let marchSunday = clock.toDate(march.getTime());
  while (marchSunday.getUTCDay() !== 0) {
    marchSunday.setUTCDate(marchSunday.getUTCDate() + 1);
  }
  marchSunday.setUTCDate(marchSunday.getUTCDate() + 7); // Second Sunday
  marchSunday.setUTCHours(7, 0, 0, 0); // 2 AM ET = 7 AM UTC during EST

  // Find first Sunday of November
  let novSunday = clock.toDate(november.getTime());
  while (novSunday.getUTCDay() !== 0) {
    novSunday.setUTCDate(novSunday.getUTCDate() + 1);
  }
  novSunday.setUTCHours(6, 0, 0, 0); // 2 AM ET = 6 AM UTC during EDT

  if (timestamp >= marchSunday.getTime() && timestamp < novSunday.getTime()) {
    return 4; // EDT
  }
  return 5; // EST
}

/**
 * Create an IBKR session provider.
 *
 * This provider uses trading hours data from reqContractDetails
 * stored in the instruments table.
 *
 * @returns {Object} Session provider with getSession and getHolidays methods
 */
// Exchange key of the US equity calendar in trading_calendar (data-quality H5.6)
const CALENDAR_EXCHANGE = 'NYSE';

/**
 * The trading_calendar row for a date, or null (no calendar, switched off,
 * or a database without the table).
 *
 * @param {string} dateKey - YYYY-MM-DD
 */
function getCalendarDay(dateKey) {
  try {
    const hookup = require('../core/hookup');
    if (!(hookup.isEnabled('h5') && hookup.isEnabled('h5_calendar'))) return null;
    return db.queryOne(
      'SELECT status, open_time, close_time FROM trading_calendar WHERE exchange = ? AND date = ?',
      [CALENDAR_EXCHANGE, dateKey]
    ) || null;
  } catch (err) {
    return null;
  }
}

function createIBKRProvider() {
  // Cache for parsed trading hours
  const tradingHoursCache = new Map();

  /**
   * Get session times for a symbol on a given date.
   *
   * @param {string} symbol - Trading symbol
   * @param {number} timestamp - UTC timestamp
   * @returns {Object|null} Session data or null if not available
   */
  function getSession(symbol, timestamp) {
    const instrument = instrumentSpec.getBySymbol(symbol);

    // Fail closed if no instrument data
    if (!instrument) {
      return {
        open: null,
        close: null,
        isHoliday: false,
        isHalfDay: false,
        source: 'no_instrument'
      };
    }

    const d = clock.toDate(timestamp);
    const dateKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
    const dayOfWeek = d.getUTCDay();

    // Weekend check
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      return {
        open: null,
        close: null,
        isHoliday: false,
        isHalfDay: false,
        source: 'weekend'
      };
    }

    // Check if we have parsed trading hours
    const cacheKey = `${symbol}:${instrument.last_updated}`;
    if (!tradingHoursCache.has(cacheKey)) {
      const hours = regularHoursString(instrument.trading_hours);
      tradingHoursCache.set(cacheKey, hours ? parseTradingHours(hours) : null);
    }

    const parsedHours = tradingHoursCache.get(cacheKey);

    // If we have specific hours for this date
    if (parsedHours && parsedHours[dateKey]) {
      const dayHours = parsedHours[dateKey];

      if (dayHours.closed) {
        return {
          open: null,
          close: null,
          isHoliday: true,
          isHalfDay: false,
          source: 'ibkr_closed'
        };
      }

      const offset = getEasternOffset(timestamp);

      const openUTC = Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
        dayHours.openHour + offset,
        dayHours.openMin,
        0,
        0
      );

      const closeUTC = Date.UTC(
        d.getUTCFullYear(),
        d.getUTCMonth(),
        d.getUTCDate(),
        dayHours.closeHour + offset,
        dayHours.closeMin,
        0,
        0
      );

      return {
        open: openUTC,
        close: closeUTC,
        isHoliday: false,
        isHalfDay: dayHours.halfDay || false,
        source: 'ibkr'
      };
    }

    // Market calendar (H5.6): holidays and early closes for dates IBKR's
    // contract hours do not cover
    const calendarDay = getCalendarDay(dateKey);
    if (calendarDay) {
      if (calendarDay.status === 'closed') {
        return { open: null, close: null, isHoliday: true, isHalfDay: false, source: 'calendar' };
      }
      const offset = getEasternOffset(timestamp);
      const [oh, om] = String(calendarDay.open_time || '09:30').split(':').map(Number);
      const [ch, cm] = String(calendarDay.close_time || '16:00').split(':').map(Number);
      return {
        open: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), oh + offset, om, 0, 0),
        close: Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), ch + offset, cm, 0, 0),
        isHoliday: false,
        isHalfDay: calendarDay.status === 'early_close',
        source: 'calendar'
      };
    }

    // Default to regular US equity hours (9:30 AM - 4:00 PM ET)
    const offset = getEasternOffset(timestamp);

    const openUTC = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      9 + offset,
      30,
      0,
      0
    );

    const closeUTC = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      16 + offset,
      0,
      0,
      0
    );

    return {
      open: openUTC,
      close: closeUTC,
      isHoliday: false,
      isHalfDay: false,
      source: 'default'
    };
  }

  /**
   * Get holidays for a symbol in a given year.
   *
   * Note: This is derived from trading hours data where days are CLOSED.
   *
   * @param {string} symbol - Trading symbol
   * @param {number} year - Year
   * @returns {Array<Object>} Array of { date, name }
   */
  function getHolidays(symbol, year) {
    const instrument = instrumentSpec.getBySymbol(symbol);
    if (!instrument || !instrument.trading_hours) {
      return [];
    }

    const parsed = parseTradingHours(regularHoursString(instrument.trading_hours));

    const holidays = [];
    for (const [dateKey, dayHours] of Object.entries(parsed)) {
      if (dayHours.closed && dateKey.startsWith(String(year))) {
        holidays.push({
          date: dateKey,
          name: 'Market Holiday' // IBKR doesn't provide holiday names
        });
      }
    }

    return holidays;
  }

  /**
   * Clear the trading hours cache.
   */
  function clearCache() {
    tradingHoursCache.clear();
  }

  return {
    getSession,
    getHolidays,
    clearCache
  };
}

/**
 * Log a discrepancy between IBKR and cached data.
 * Per spec: IBKR wins, log as warning.
 *
 * @param {Object} params - Discrepancy details
 */
function logDiscrepancy(params) {
  const { date, symbol, ibkrValue, cachedValue, cachedSource } = params;
  const now = clock.now();

  db.run(`
    INSERT INTO calendar_discrepancies (
      date, instrument, ibkr_value, other_value, other_source, resolution, logged_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `, [
    date,
    symbol,
    JSON.stringify(ibkrValue),
    JSON.stringify(cachedValue),
    cachedSource,
    'ibkr_wins',
    now
  ]);
}

/**
 * Get recent discrepancies.
 *
 * @param {number} [limit=100] - Maximum entries
 * @returns {Array<Object>} Recent discrepancies
 */
function getDiscrepancies(limit = 100) {
  return db.query(
    'SELECT * FROM calendar_discrepancies ORDER BY logged_at DESC LIMIT ?',
    [limit]
  );
}

module.exports = {
  createIBKRProvider,
  parseTradingHours,
  regularHoursString,
  getEasternOffset,
  logDiscrepancy,
  getDiscrepancies
};
