'use strict';

/**
 * Market days in New York time. A day is written YYYY-MM-DD and runs from
 * midnight to midnight in New York, so an evening fill in Denver still counts
 * for the right session.
 */

const MARKET_TZ = 'America/New_York';

const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone: MARKET_TZ });
const clockFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: MARKET_TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

/** YYYY-MM-DD in New York for a timestamp. */
function marketDate(ts) {
  return dateFormat.format(new Date(ts));
}

/** UTC ms of midnight New York time on a YYYY-MM-DD date. */
function startOfDate(date) {
  const [y, m, d] = date.split('-').map(Number);
  // Midnight is UTC+4h in summer and UTC+5h in winter.
  for (const offset of [4, 5]) {
    const t = Date.UTC(y, m - 1, d, offset);
    if (marketDate(t) === date && clockFormat.format(new Date(t)) === '00:00') return t;
  }
  throw new Error(`No New York midnight for ${date}`);
}

/** UTC ms of midnight New York time on the market day of a timestamp. */
function startOfDay(ts) {
  return startOfDate(marketDate(ts));
}

/** A YYYY-MM-DD date plus n calendar days. */
function addDays(date, n) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** 0 = Sunday ... 6 = Saturday. */
function weekday(date) {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** [start, end) of a day in UTC ms. */
function dayRange(date) {
  return { since: startOfDate(date), until: startOfDate(addDays(date, 1)) };
}

module.exports = { MARKET_TZ, marketDate, startOfDate, startOfDay, addDays, weekday, dayRange };
