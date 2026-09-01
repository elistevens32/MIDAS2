'use strict';

/**
 * Expression resolver - session-relative and absolute cron expressions.
 *
 * Supports:
 * - Session-relative: open+30m, close-30m, open+2h, close-90m
 * - Absolute cron: standard 5-field cron (minute, hour, day, month, dow)
 *
 * Exit criteria:
 * - close-30m resolves correctly on a normal day AND a half day
 */

const bell = require('./bell');
const clock = require('../core/clock');

// Session-relative pattern: (open|close)(+|-)(\d+)(m|h|s)
const SESSION_RELATIVE_PATTERN = /^(open|close)([+-])(\d+)(m|h|s)$/i;

/**
 * Parse a session-relative expression.
 *
 * @param {string} expr - Expression like "close-30m" or "open+2h"
 * @returns {object|null} { anchor: 'open'|'close', offsetMs: number } or null if not matched
 */
function parseSessionRelative(expr) {
  const match = expr.trim().match(SESSION_RELATIVE_PATTERN);
  if (!match) {
    return null;
  }

  const [, anchor, sign, value, unit] = match;

  let multiplier;
  switch (unit.toLowerCase()) {
    case 's':
      multiplier = 1000;
      break;
    case 'm':
      multiplier = 60 * 1000;
      break;
    case 'h':
      multiplier = 60 * 60 * 1000;
      break;
    default:
      return null;
  }

  const offsetMs = parseInt(value, 10) * multiplier * (sign === '-' ? -1 : 1);

  return {
    anchor: anchor.toLowerCase(),
    offsetMs
  };
}

/**
 * Resolve a session-relative expression to a timestamp.
 *
 * @param {string} expr - Expression like "close-30m"
 * @param {string} symbol - Trading symbol
 * @param {number} [timestamp] - Reference timestamp (defaults to clock.now())
 * @returns {object} { resolved: number|null, expr, anchor, offsetMs, sessionTime, error }
 */
function resolveSessionRelative(expr, symbol, timestamp) {
  const ts = timestamp ?? clock.now();
  const parsed = parseSessionRelative(expr);

  if (!parsed) {
    return {
      resolved: null,
      expr,
      error: 'Invalid session-relative expression'
    };
  }

  const { anchor, offsetMs } = parsed;

  // Get session for this day
  const session = bell.getSession(symbol, ts);

  if (!session || session.isHoliday || !session.open || !session.close) {
    return {
      resolved: null,
      expr,
      anchor,
      offsetMs,
      error: 'No trading session on this day'
    };
  }

  const anchorTime = anchor === 'open' ? session.open : session.close;
  const resolved = anchorTime + offsetMs;

  return {
    resolved,
    expr,
    anchor,
    offsetMs,
    sessionTime: anchorTime,
    isHalfDay: session.isHalfDay
  };
}

/**
 * Parse a simple cron expression (5 fields: min hour dom month dow).
 * This is a subset implementation for scheduled tasks.
 *
 * @param {string} expr - Cron expression
 * @returns {object|null} Parsed cron fields or null if invalid
 */
function parseCron(expr) {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) {
    return null;
  }

  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts;

  // Basic validation (not comprehensive)
  const parseField = (field, min, max) => {
    if (field === '*') {
      return { type: 'any' };
    }
    if (field.includes('/')) {
      const [base, step] = field.split('/');
      if (base === '*') {
        return { type: 'step', step: parseInt(step, 10), min, max };
      }
    }
    if (field.includes(',')) {
      return { type: 'list', values: field.split(',').map(v => parseInt(v, 10)) };
    }
    if (field.includes('-')) {
      const [start, end] = field.split('-').map(v => parseInt(v, 10));
      return { type: 'range', start, end };
    }
    const val = parseInt(field, 10);
    if (isNaN(val) || val < min || val > max) {
      return null;
    }
    return { type: 'exact', value: val };
  };

  const minuteField = parseField(minute, 0, 59);
  const hourField = parseField(hour, 0, 23);
  const domField = parseField(dayOfMonth, 1, 31);
  const monthField = parseField(month, 1, 12);
  const dowField = parseField(dayOfWeek, 0, 6);

  if (!minuteField || !hourField || !domField || !monthField || !dowField) {
    return null;
  }

  return {
    minute: minuteField,
    hour: hourField,
    dayOfMonth: domField,
    month: monthField,
    dayOfWeek: dowField
  };
}

/**
 * Check if a cron field matches a value.
 *
 * @param {object} field - Parsed cron field
 * @param {number} value - Value to check
 * @returns {boolean}
 */
function fieldMatches(field, value) {
  switch (field.type) {
    case 'any':
      return true;
    case 'exact':
      return field.value === value;
    case 'list':
      return field.values.includes(value);
    case 'range':
      return value >= field.start && value <= field.end;
    case 'step':
      return value >= field.min && value <= field.max && (value - field.min) % field.step === 0;
    default:
      return false;
  }
}

/**
 * Get the next matching time for a cron expression.
 *
 * @param {string} expr - Cron expression
 * @param {number} [afterTimestamp] - Find next match after this time (defaults to now)
 * @param {number} [maxIterations=525600] - Max minutes to search (default: 1 year)
 * @returns {object} { next: number|null, expr, error }
 */
function getNextCronTime(expr, afterTimestamp, maxIterations = 525600) {
  const after = afterTimestamp ?? clock.now();
  const parsed = parseCron(expr);

  if (!parsed) {
    return {
      next: null,
      expr,
      error: 'Invalid cron expression'
    };
  }

  // Start from the next minute
  let candidate = clock.toDate(after);
  candidate.setUTCSeconds(0);
  candidate.setUTCMilliseconds(0);
  candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);

  for (let i = 0; i < maxIterations; i++) {
    const minute = candidate.getUTCMinutes();
    const hour = candidate.getUTCHours();
    const dayOfMonth = candidate.getUTCDate();
    const month = candidate.getUTCMonth() + 1;
    const dayOfWeek = candidate.getUTCDay();

    if (
      fieldMatches(parsed.minute, minute) &&
      fieldMatches(parsed.hour, hour) &&
      fieldMatches(parsed.dayOfMonth, dayOfMonth) &&
      fieldMatches(parsed.month, month) &&
      fieldMatches(parsed.dayOfWeek, dayOfWeek)
    ) {
      return {
        next: candidate.getTime(),
        expr
      };
    }

    // Advance by one minute
    candidate.setUTCMinutes(candidate.getUTCMinutes() + 1);
  }

  return {
    next: null,
    expr,
    error: 'No match found within search window'
  };
}

/**
 * Resolve any expression type.
 *
 * @param {string} expr - Expression (session-relative or cron)
 * @param {object} options - Resolution options
 * @param {string} [options.symbol] - Symbol for session-relative (required for session expressions)
 * @param {number} [options.timestamp] - Reference timestamp
 * @returns {object} Resolution result
 */
function resolve(expr, options = {}) {
  const { symbol, timestamp } = options;

  // Try session-relative first
  if (SESSION_RELATIVE_PATTERN.test(expr)) {
    if (!symbol) {
      return {
        resolved: null,
        expr,
        type: 'session_relative',
        error: 'Symbol required for session-relative expression'
      };
    }
    const result = resolveSessionRelative(expr, symbol, timestamp);
    return { ...result, type: 'session_relative' };
  }

  // Try cron
  const cronResult = getNextCronTime(expr, timestamp);
  return { ...cronResult, resolved: cronResult.next, type: 'cron' };
}

/**
 * Check if an expression is session-relative.
 *
 * @param {string} expr - Expression to check
 * @returns {boolean}
 */
function isSessionRelative(expr) {
  return SESSION_RELATIVE_PATTERN.test(expr);
}

/**
 * Check if an expression is a valid cron expression.
 *
 * @param {string} expr - Expression to check
 * @returns {boolean}
 */
function isCron(expr) {
  return parseCron(expr) !== null;
}

/**
 * Format a timestamp as ISO string for logging.
 *
 * @param {number} timestamp - UTC epoch ms
 * @returns {string}
 */
function formatTime(timestamp) {
  return clock.toDate(timestamp).toISOString();
}

module.exports = {
  parseSessionRelative,
  resolveSessionRelative,
  parseCron,
  getNextCronTime,
  resolve,
  isSessionRelative,
  isCron,
  formatTime
};
