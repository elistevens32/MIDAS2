'use strict';

/**
 * The Bell - session state and market phase detection.
 *
 * Standing Constraints applied:
 * - #7: All times UTC via clock.js
 * - #20: Exchange calendar fails closed
 *
 * Critical design requirement:
 * - Session data source MUST be INJECTED, not imported
 * - Phase 5 replaces fixture provider with IBKR provider
 * - No consuming code changes between the two
 *
 * Session phases (from §13):
 * - preOpen: Before session open
 * - openingDrive: open+0m to open+120m (default 120 minutes)
 * - midday: open+120m to close-90m
 * - powerHour: close-90m to close-30m
 * - close: close-30m to close
 * - afterHours: After close
 * - closed: Weekend, holiday
 */

const clock = require('../core/clock');

const PHASES = {
  PRE_OPEN: 'preOpen',
  OPENING_DRIVE: 'openingDrive',
  MIDDAY: 'midday',
  POWER_HOUR: 'powerHour',
  CLOSE: 'close',
  AFTER_HOURS: 'afterHours',
  CLOSED: 'closed'
};

const DEFAULT_BOUNDARIES = {
  openingDriveMinutes: 120,
  powerHourStartMinutes: 90,
  closeStartMinutes: 30
};

let sessionProvider = null;
let sessionCache = new Map();

function injectProvider(provider) {
  if (!provider) {
    throw new Error('Provider is required');
  }
  if (typeof provider.getSession !== 'function') {
    throw new Error('Provider must implement getSession(symbol, date)');
  }
  if (typeof provider.getHolidays !== 'function') {
    throw new Error('Provider must implement getHolidays(symbol, year)');
  }

  sessionProvider = provider;
  sessionCache.clear();
}

function clearProvider() {
  sessionProvider = null;
  sessionCache.clear();
}

function hasProvider() {
  return sessionProvider !== null;
}

function getDateKey(timestamp) {
  const d = clock.toDate(timestamp);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function getSession(symbol, timestamp) {
  if (!sessionProvider) {
    throw new Error('No session provider injected. Call injectProvider() first.');
  }

  const dateKey = getDateKey(timestamp);
  const cacheKey = `${symbol}:${dateKey}`;

  if (sessionCache.has(cacheKey)) {
    return sessionCache.get(cacheKey);
  }

  const session = sessionProvider.getSession(symbol, timestamp);
  sessionCache.set(cacheKey, session);

  return session;
}

function getPhase(symbol, timestamp, boundaries = {}) {
  const ts = timestamp ?? clock.now();
  const bounds = { ...DEFAULT_BOUNDARIES, ...boundaries };

  const session = getSession(symbol, ts);

  if (!session || session.isHoliday) {
    return {
      phase: PHASES.CLOSED,
      session: null,
      timestamp: ts,
      msToNextPhase: null,
      reason: session?.isHoliday ? 'holiday' : 'no_session'
    };
  }

  const dayOfWeek = clock.toDate(ts).getUTCDay();
  if (dayOfWeek === 0 || dayOfWeek === 6) {
    if (!session.open && !session.close) {
      return {
        phase: PHASES.CLOSED,
        session: null,
        timestamp: ts,
        msToNextPhase: null,
        reason: 'weekend'
      };
    }
  }

  const { open, close, isHalfDay } = session;

  if (!open || !close) {
    return {
      phase: PHASES.CLOSED,
      session: null,
      timestamp: ts,
      msToNextPhase: null,
      reason: 'no_session_times'
    };
  }

  const openingDriveMs = bounds.openingDriveMinutes * 60 * 1000;
  const powerHourMs = bounds.powerHourStartMinutes * 60 * 1000;
  const closePhaseMs = bounds.closeStartMinutes * 60 * 1000;

  const openingDriveEnd = open + openingDriveMs;
  const powerHourStart = close - powerHourMs;
  const closePhaseStart = close - closePhaseMs;

  const middayStart = openingDriveEnd;
  const middayEnd = powerHourStart;

  let phase;
  let msToNextPhase;

  if (ts < open) {
    phase = PHASES.PRE_OPEN;
    msToNextPhase = open - ts;
  } else if (ts >= close) {
    phase = PHASES.AFTER_HOURS;
    msToNextPhase = null;
  } else if (ts < openingDriveEnd) {
    phase = PHASES.OPENING_DRIVE;
    msToNextPhase = openingDriveEnd - ts;
  } else if (middayEnd > middayStart && ts < middayEnd) {
    phase = PHASES.MIDDAY;
    msToNextPhase = powerHourStart - ts;
  } else if (ts < closePhaseStart) {
    phase = PHASES.POWER_HOUR;
    msToNextPhase = closePhaseStart - ts;
  } else {
    phase = PHASES.CLOSE;
    msToNextPhase = close - ts;
  }

  return {
    phase,
    session: { open, close, isHalfDay },
    timestamp: ts,
    msToNextPhase
  };
}

function isOpen(symbol, timestamp) {
  const { phase } = getPhase(symbol, timestamp);
  return ![PHASES.PRE_OPEN, PHASES.AFTER_HOURS, PHASES.CLOSED].includes(phase);
}

function isOpeningDrive(symbol, timestamp) {
  const { phase } = getPhase(symbol, timestamp);
  return phase === PHASES.OPENING_DRIVE;
}

function isClosePhase(symbol, timestamp) {
  const { phase } = getPhase(symbol, timestamp);
  return phase === PHASES.CLOSE;
}

function msUntilOpen(symbol, timestamp) {
  const result = getPhase(symbol, timestamp);
  if (result.phase === PHASES.PRE_OPEN) {
    return result.msToNextPhase;
  }
  return null;
}

function msUntilClose(symbol, timestamp) {
  const ts = timestamp ?? clock.now();
  const session = getSession(symbol, ts);

  if (!session || session.isHoliday || !session.close || ts >= session.close) {
    return null;
  }

  return session.close - ts;
}

function isHoliday(symbol, timestamp) {
  const session = getSession(symbol, timestamp);
  return session?.isHoliday === true;
}

function isHalfDay(symbol, timestamp) {
  const session = getSession(symbol, timestamp);
  return session?.isHalfDay === true;
}

function getNextOpen(symbol, timestamp, maxDaysAhead = 7) {
  const ts = timestamp ?? clock.now();
  const oneDayMs = 24 * 60 * 60 * 1000;

  const session = getSession(symbol, ts);
  if (session && !session.isHoliday && session.open && ts < session.open) {
    return session.open;
  }

  for (let i = 1; i <= maxDaysAhead; i++) {
    const futureTs = ts + (i * oneDayMs);
    const futureSession = getSession(symbol, futureTs);
    if (futureSession && !futureSession.isHoliday && futureSession.open) {
      return futureSession.open;
    }
  }

  return null;
}

function clearCache() {
  sessionCache.clear();
}

function getPhases() {
  return { ...PHASES };
}

function getDefaultBoundaries() {
  return { ...DEFAULT_BOUNDARIES };
}

module.exports = {
  injectProvider,
  clearProvider,
  hasProvider,
  getSession,
  getPhase,
  isOpen,
  isOpeningDrive,
  isClosePhase,
  msUntilOpen,
  msUntilClose,
  isHoliday,
  isHalfDay,
  getNextOpen,
  clearCache,
  getPhases,
  getDefaultBoundaries,
  PHASES,
  DEFAULT_BOUNDARIES
};
