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

// The regular US equity session, New York time
const REGULAR_OPEN = '0930';
const REGULAR_CLOSE = '1600';

/**
 * Parse IBKR trading hours string.
 *
 * Two formats, both accepted:
 *   old:     "20241223:0930-1600;20241224:0930-1300;20241225:CLOSED"
 *   current: "20261223:0930-20261223:1600;20261224:0930-20261224:1300;20261225:CLOSED"
 * A day may have several ranges, separated by "," or as entries of their own
 * (first open, last close).
 *
 * Only ranges within one date that overlap 09:30-16:00 count. liquidHours also
 * lists the overnight session, under the date it starts on:
 *   "20261231:0930-20261231:1600;20261231:2100-20270101:0000"
 * A date with nothing but overnight hours gets no entry, so the market
 * calendar or the default hours decide.
 *
 * @param {string} tradingHours - Trading hours string from IBKR
 * @returns {Object} Map of date -> { openHour, openMin, closeHour, closeMin, halfDay } or { closed }
 */
function parseTradingHours(tradingHours) {
  if (!tradingHours || typeof tradingHours !== 'string') return {};

  const days = {}; // date -> { open, close } as "HHMM"
  const closed = new Set();

  for (const entry of tradingHours.split(';')) {
    const m = /^(\d{8}):(.+)$/.exec(entry.trim());
    if (!m) continue;
    const date = m[1];
    if (m[2] === 'CLOSED') {
      closed.add(date);
      continue;
    }

    for (const range of m[2].split(',')) {
      const r = /^(?:(\d{8}):)?(\d{4})-(?:(\d{8}):)?(\d{4})$/.exec(range);
      if (!r) continue;
      const [, startDate = date, open, endDate = startDate, close] = r;
      if (startDate !== endDate || open >= close) continue; // overnight
      if (open >= REGULAR_CLOSE || close <= REGULAR_OPEN) continue; // outside the regular session
      const day = days[startDate];
      days[startDate] = day
        ? { open: open < day.open ? open : day.open, close: close > day.close ? close : day.close }
        : { open, close };
    }
  }

  const keyOf = d => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
  const result = {};
  for (const date of closed) result[keyOf(date)] = { closed: true };
  for (const [date, { open, close }] of Object.entries(days)) {
    const closeHour = Number(close.slice(0, 2));
    result[keyOf(date)] = {
      openHour: Number(open.slice(0, 2)),
      openMin: Number(open.slice(2)),
      closeHour,
      closeMin: Number(close.slice(2)),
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
