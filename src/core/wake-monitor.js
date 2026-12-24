'use strict';

/**
 * Wake monitor: notices when MIDAS stopped running for a while, and says why.
 *
 * On 2026-12-23 the Mac slept 38 times on battery, with gaps of up to 45
 * minutes. MIDAS was frozen each time and nobody was told. This module checks
 * every few seconds how much time really passed since the last check:
 *
 *   - 'sleep':  wall-clock time jumped but the process clock did not. The
 *               machine was asleep (macOS stops the process clock in sleep).
 *   - 'freeze': both clocks moved, so MIDAS was awake but its event loop was
 *               blocked or the process was suspended.
 *
 * A backwards wall-clock step (time sync) is not a gap. Listeners get
 * { kind, gapMs, startedAt, endedAt }. checkNow() can be called by anyone who
 * needs the answer before the next timer tick: after a wake, timers and
 * network callbacks run in no particular order (see broker/clock-drift.js).
 */

const clock = require('./clock');
const resourceRegistry = require('./resource-registry');

const TIMER = 'wake-monitor';
const DEFAULTS = { intervalMs: 5000, gapThresholdMs: 15000 };

let config = { ...DEFAULTS };
let last = null; // { wall, mono }
let lastGap = null;
let running = false;
const listeners = new Set();

// Time sources, overridable in tests. Simulated time (tests, replay) is not
// measured: it jumps without the machine having slept.
const REAL = { wallMs: () => Date.now(), monotonicMs: () => clock.monotonicMs(), simulated: () => clock.getMode() !== 'live' };
let time = REAL;

function configure(options = {}) {
  config = { ...config, ...options };
}

function start(options = {}) {
  configure(options);
  if (running) return;
  running = true;
  last = { wall: time.wallMs(), mono: time.monotonicMs() };
  resourceRegistry.registerInterval(TIMER, checkNow, config.intervalMs);
}

function stop() {
  if (!running) return;
  running = false;
  resourceRegistry.clearInterval(TIMER);
  last = null;
}

/** @param {(gap: object) => void} fn @returns {() => void} unsubscribe */
function onGap(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/**
 * Measure the time since the previous check. Returns the gap if this check
 * found one, else null.
 */
function checkNow() {
  if (!running || !last || time.simulated()) return null;
  const wall = time.wallMs();
  const mono = time.monotonicMs();
  const wallMs = wall - last.wall;
  const monoMs = mono - last.mono;
  const startedAt = last.wall;
  last = { wall, mono };

  const passed = Math.max(wallMs, monoMs);
  if (passed - config.intervalMs < config.gapThresholdMs) return null;

  // Asleep if most of the time is missing from the process clock.
  const kind = wallMs - monoMs > passed / 2 ? 'sleep' : 'freeze';
  const gap = { kind, gapMs: passed, startedAt, endedAt: wall };
  lastGap = { ...gap, monoEndedAt: mono };
  for (const fn of listeners) {
    try { fn(gap); } catch (err) { console.error(`[WakeMonitor] listener failed: ${err.message}`); }
  }
  return gap;
}

/** Did a gap end within the last `withinMs`? Checks for a new gap first. */
function recentlyWoke(withinMs) {
  checkNow();
  return Boolean(lastGap && time.monotonicMs() - lastGap.monoEndedAt < withinMs);
}

function getStatus() {
  return { running, ...config, lastGap };
}

function _reset(options = {}) {
  stop();
  config = { ...DEFAULTS };
  lastGap = null;
  listeners.clear();
  time = options.time ? { simulated: () => false, ...options.time } : REAL;
}

module.exports = { start, stop, configure, onGap, checkNow, recentlyWoke, getStatus, _reset };
