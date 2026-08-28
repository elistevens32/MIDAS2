'use strict';

/**
 * Alternate fixture provider for testing provider injection.
 *
 * This provider has different session times than the US equities provider.
 * Used to prove that swapping providers requires no code changes to The Bell.
 */

function createAlternateProvider(config = {}) {
  const {
    openTime = '08:00',
    closeTime = '17:00',
    holidays = [],
    halfDays = [],
    halfDayCloseTime = '12:00',
    utcOffset = 0
  } = config;

  const holidaySet = new Set(holidays);
  const halfDaySet = new Set(halfDays);

  const [regOpenH, regOpenM] = openTime.split(':').map(Number);
  const [regCloseH, regCloseM] = closeTime.split(':').map(Number);
  const [halfCloseH, halfCloseM] = halfDayCloseTime.split(':').map(Number);

  function getSession(symbol, timestamp) {
    const d = new Date(timestamp);
    const dateKey = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;

    const dayOfWeek = d.getUTCDay();
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      return {
        open: null,
        close: null,
        isHoliday: false,
        isHalfDay: false
      };
    }

    if (holidaySet.has(dateKey)) {
      return {
        open: null,
        close: null,
        isHoliday: true,
        isHalfDay: false
      };
    }

    const isHalf = halfDaySet.has(dateKey);

    const openUTC = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      regOpenH + utcOffset,
      regOpenM,
      0,
      0
    );

    const closeUTC = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      (isHalf ? halfCloseH : regCloseH) + utcOffset,
      isHalf ? halfCloseM : regCloseM,
      0,
      0
    );

    return {
      open: openUTC,
      close: closeUTC,
      isHoliday: false,
      isHalfDay: isHalf
    };
  }

  function getHolidays(symbol, year) {
    return holidays
      .filter(h => h.startsWith(String(year)))
      .map(date => ({ date, name: 'Holiday' }));
  }

  return {
    getSession,
    getHolidays,
    _config: config
  };
}

module.exports = {
  createAlternateProvider
};
