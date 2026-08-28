'use strict';

/**
 * Fixture-based session data provider for testing.
 *
 * Implements the session provider interface required by The Bell.
 * This provider uses static fixture data.
 * In Phase 5, an IBKR provider will be swapped in with no code changes.
 */

const fs = require('fs');
const path = require('path');

function createFixtureProvider(fixturePath) {
  const data = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

  const holidays = new Set();
  const halfDays = new Set();

  (data.holidays2024 || []).forEach(h => holidays.add(h.date));
  (data.halfDays2024 || []).forEach(h => halfDays.add(h.date));

  const [regOpenH, regOpenM] = data.regularSession.open.split(':').map(Number);
  const [regCloseH, regCloseM] = data.regularSession.close.split(':').map(Number);
  const [halfOpenH, halfOpenM] = data.halfDaySession.open.split(':').map(Number);
  const [halfCloseH, halfCloseM] = data.halfDaySession.close.split(':').map(Number);

  function isDaylightSavingTime(timestamp, transitions) {
    if (!transitions || transitions.length < 2) {
      return false;
    }

    const d = new Date(timestamp);
    const year = d.getUTCFullYear();

    const springForward = transitions.find(t =>
      t.type === 'spring_forward' && t.date.startsWith(String(year))
    );
    const fallBack = transitions.find(t =>
      t.type === 'fall_back' && t.date.startsWith(String(year))
    );

    if (!springForward || !fallBack) {
      return false;
    }

    const springDate = new Date(springForward.date + 'T07:00:00Z');
    const fallDate = new Date(fallBack.date + 'T06:00:00Z');

    return timestamp >= springDate.getTime() && timestamp < fallDate.getTime();
  }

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

    if (holidays.has(dateKey)) {
      return {
        open: null,
        close: null,
        isHoliday: true,
        isHalfDay: false
      };
    }

    const isHalf = halfDays.has(dateKey);

    const openHour = isHalf ? halfOpenH : regOpenH;
    const openMin = isHalf ? halfOpenM : regOpenM;
    const closeHour = isHalf ? halfCloseH : regCloseH;
    const closeMin = isHalf ? halfCloseM : regCloseM;

    const isDST = isDaylightSavingTime(timestamp, data.dstTransitions2024);
    const offset = isDST ? 4 : 5;

    const openUTC = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      openHour + offset,
      openMin,
      0,
      0
    );

    const closeUTC = Date.UTC(
      d.getUTCFullYear(),
      d.getUTCMonth(),
      d.getUTCDate(),
      closeHour + offset,
      closeMin,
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
    const key = `holidays${year}`;
    return data[key] || [];
  }

  return {
    getSession,
    getHolidays,
    isDaylightSavingTime,
    _data: data
  };
}

function createUSEquitiesProvider() {
  const fixturePath = path.join(__dirname, 'us-equities.json');
  return createFixtureProvider(fixturePath);
}

module.exports = {
  createFixtureProvider,
  createUSEquitiesProvider
};
