'use strict';

/**
 * Resource Registry module - Phase 1
 *
 * Standing Constraint #22: No bare setInterval or setTimeout — the registry owns timers.
 *
 * All timers must be registered here with a name.
 * Replacing a same-named timer cancels the old one.
 */

const clock = require('./clock');

const timers = new Map();
const intervals = new Map();

/**
 * Register a timeout (one-shot timer).
 * If a timer with the same name exists, it is cancelled and replaced.
 *
 * @param {string} name - Unique timer name
 * @param {Function} callback - Function to call when timer fires
 * @param {number} delayMs - Delay in milliseconds
 * @returns {string} Timer name
 */
function registerTimeout(name, callback, delayMs) {
  if (!name || typeof name !== 'string') {
    throw new Error('Timer name is required');
  }
  if (typeof callback !== 'function') {
    throw new Error('Callback must be a function');
  }
  if (!Number.isInteger(delayMs) || delayMs < 0) {
    throw new Error('Delay must be a non-negative integer');
  }

  // Cancel existing timer with same name
  clearTimeout(name);

  const timerId = setTimeout(() => {
    timers.delete(name);
    callback();
  }, delayMs);

  timers.set(name, {
    id: timerId,
    type: 'timeout',
    callback,
    delayMs,
    createdAt: clock.now()
  });

  return name;
}

/**
 * Register an interval (recurring timer).
 * If an interval with the same name exists, it is cancelled and replaced.
 *
 * @param {string} name - Unique interval name
 * @param {Function} callback - Function to call on each tick
 * @param {number} intervalMs - Interval in milliseconds
 * @returns {string} Interval name
 */
function registerInterval(name, callback, intervalMs) {
  if (!name || typeof name !== 'string') {
    throw new Error('Interval name is required');
  }
  if (typeof callback !== 'function') {
    throw new Error('Callback must be a function');
  }
  if (!Number.isInteger(intervalMs) || intervalMs <= 0) {
    throw new Error('Interval must be a positive integer');
  }

  // Cancel existing interval with same name
  clearInterval(name);

  const intervalId = setInterval(callback, intervalMs);

  intervals.set(name, {
    id: intervalId,
    type: 'interval',
    callback,
    intervalMs,
    createdAt: clock.now()
  });

  return name;
}

/**
 * Clear a timeout by name.
 *
 * @param {string} name - Timer name
 * @returns {boolean} True if timer was found and cleared
 */
function clearTimeout(name) {
  const timer = timers.get(name);
  if (timer) {
    global.clearTimeout(timer.id);
    timers.delete(name);
    return true;
  }
  return false;
}

/**
 * Clear an interval by name.
 *
 * @param {string} name - Interval name
 * @returns {boolean} True if interval was found and cleared
 */
function clearInterval(name) {
  const interval = intervals.get(name);
  if (interval) {
    global.clearInterval(interval.id);
    intervals.delete(name);
    return true;
  }
  return false;
}

/**
 * Clear a timer or interval by name (tries both).
 *
 * @param {string} name - Timer/interval name
 * @returns {boolean} True if found and cleared
 */
function clear(name) {
  return clearTimeout(name) || clearInterval(name);
}

/**
 * Clear all timers and intervals.
 */
function clearAll() {
  for (const [name] of timers) {
    clearTimeout(name);
  }
  for (const [name] of intervals) {
    clearInterval(name);
  }
}

/**
 * Get the count of active timeouts.
 *
 * @returns {number} Number of active timeouts
 */
function timeoutCount() {
  return timers.size;
}

/**
 * Get the count of active intervals.
 *
 * @returns {number} Number of active intervals
 */
function intervalCount() {
  return intervals.size;
}

/**
 * Get the total count of active timers (timeouts + intervals).
 *
 * @returns {number} Total timer count
 */
function timerCount() {
  return timers.size + intervals.size;
}

/**
 * Check if a timer exists.
 *
 * @param {string} name - Timer name
 * @returns {boolean} True if exists
 */
function hasTimer(name) {
  return timers.has(name) || intervals.has(name);
}

/**
 * Get information about a timer.
 *
 * @param {string} name - Timer name
 * @returns {Object|null} Timer info or null
 */
function getTimerInfo(name) {
  return timers.get(name) || intervals.get(name) || null;
}

/**
 * List all active timers.
 *
 * @returns {Array} Array of { name, type, delayMs/intervalMs, createdAt }
 */
function listTimers() {
  const list = [];

  for (const [name, info] of timers) {
    list.push({
      name,
      type: 'timeout',
      delayMs: info.delayMs,
      createdAt: info.createdAt
    });
  }

  for (const [name, info] of intervals) {
    list.push({
      name,
      type: 'interval',
      intervalMs: info.intervalMs,
      createdAt: info.createdAt
    });
  }

  return list;
}

/**
 * Get registry statistics.
 *
 * @returns {Object} Stats object
 */
function getStats() {
  return {
    timeouts: timers.size,
    intervals: intervals.size,
    total: timers.size + intervals.size
  };
}

module.exports = {
  registerTimeout,
  registerInterval,
  clearTimeout,
  clearInterval,
  clear,
  clearAll,
  timeoutCount,
  intervalCount,
  timerCount,
  hasTimer,
  getTimerInfo,
  listTimers,
  getStats
};
