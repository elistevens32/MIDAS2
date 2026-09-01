'use strict';

/**
 * Scheduler tick loop - the heartbeat of MIDAS.
 *
 * Standing Constraints applied:
 * - #7: All times UTC via clock.js
 * - #22: No bare setInterval - this IS the managed timer
 *
 * Features:
 * - One-second resolution with drift correction
 * - Re-entrancy guard prevents overlapping ticks
 * - Overrun detection and logging
 */

const clock = require('../core/clock');
const resourceRegistry = require('../core/resource-registry');

let running = false;
let tickTimer = null;
let lastTickTime = null;
let tickInProgress = false;
let tickCount = 0;
let expectedNextTick = null;
let onTick = null;
let onOverrun = null;
let onDriftCorrection = null;

const TICK_INTERVAL_MS = 1000;
const MAX_DRIFT_MS = 50;

const stats = {
  totalTicks: 0,
  overruns: 0,
  driftCorrections: 0,
  maxDriftMs: 0,
  totalDriftMs: 0,
  lastTickDurationMs: 0,
  maxTickDurationMs: 0
};

function start(options) {
  if (running) {
    throw new Error('Scheduler already running');
  }
  if (typeof options.onTick !== 'function') {
    throw new Error('onTick callback is required');
  }

  onTick = options.onTick;
  onOverrun = options.onOverrun || null;
  onDriftCorrection = options.onDriftCorrection || null;

  running = true;
  tickInProgress = false;
  tickCount = 0;
  lastTickTime = clock.now();
  expectedNextTick = lastTickTime + TICK_INTERVAL_MS;

  stats.totalTicks = 0;
  stats.overruns = 0;
  stats.driftCorrections = 0;
  stats.maxDriftMs = 0;
  stats.totalDriftMs = 0;
  stats.lastTickDurationMs = 0;
  stats.maxTickDurationMs = 0;

  scheduleTick();
}

function stop() {
  running = false;
  if (tickTimer !== null) {
    resourceRegistry.clearTimeout(tickTimer);
    tickTimer = null;
  }
  onTick = null;
  onOverrun = null;
  onDriftCorrection = null;
}

function scheduleTick() {
  if (!running) return;

  const now = clock.now();
  let delay = expectedNextTick - now;

  if (delay < 0) {
    const drift = Math.abs(delay);
    stats.totalDriftMs += drift;
    if (drift > stats.maxDriftMs) {
      stats.maxDriftMs = drift;
    }
    if (drift > MAX_DRIFT_MS) {
      stats.driftCorrections++;
      if (onDriftCorrection) {
        onDriftCorrection({ driftMs: drift, timestamp: now });
      }
    }
    delay = 0;
  }

  tickTimer = resourceRegistry.registerTimeout('scheduler-tick', executeTick, delay);
}

async function executeTick() {
  if (!running) return;

  if (tickInProgress) {
    stats.overruns++;
    if (onOverrun) {
      onOverrun({
        timestamp: clock.now(),
        tickNumber: tickCount,
        reason: 'previous_tick_still_running'
      });
    }
    expectedNextTick += TICK_INTERVAL_MS;
    scheduleTick();
    return;
  }

  tickInProgress = true;
  const tickStart = clock.monotonicMs();
  const tickTimestamp = clock.now();

  tickCount++;
  stats.totalTicks++;

  try {
    await onTick({
      timestamp: tickTimestamp,
      tickNumber: tickCount
    });
  } catch (err) {
    console.error('Tick handler error:', err);
  } finally {
    tickInProgress = false;

    const tickEnd = clock.monotonicMs();
    const duration = tickEnd - tickStart;
    stats.lastTickDurationMs = duration;
    if (duration > stats.maxTickDurationMs) {
      stats.maxTickDurationMs = duration;
    }

    if (duration > TICK_INTERVAL_MS) {
      stats.overruns++;
      if (onOverrun) {
        onOverrun({
          timestamp: tickTimestamp,
          tickNumber: tickCount,
          durationMs: duration,
          reason: 'tick_exceeded_interval'
        });
      }
    }

    lastTickTime = tickTimestamp;
    expectedNextTick = tickTimestamp + TICK_INTERVAL_MS;
    scheduleTick();
  }
}

function isRunning() {
  return running;
}

function getStats() {
  return { ...stats };
}

function getTickCount() {
  return tickCount;
}

function isTickInProgress() {
  return tickInProgress;
}

async function runSimulated(options) {
  const { startTime, durationMs, onTick: testOnTick, tickDuration = 0 } = options;

  clock.setTestTime(startTime);

  const results = {
    ticks: [],
    overruns: [],
    driftCorrections: [],
    finalDriftMs: 0
  };

  const tickHandler = async (tickInfo) => {
    results.ticks.push({ ...tickInfo });
    if (testOnTick) {
      await testOnTick(tickInfo);
    }
  };

  const overrunHandler = (info) => {
    results.overruns.push({ ...info });
  };

  const driftHandler = (info) => {
    results.driftCorrections.push({ ...info });
  };

  const expectedTicks = Math.floor(durationMs / TICK_INTERVAL_MS);
  const endTime = startTime + durationMs;

  start({
    onTick: tickHandler,
    onOverrun: overrunHandler,
    onDriftCorrection: driftHandler
  });

  while (clock.now() < endTime && results.ticks.length < expectedTicks) {
    if (tickTimer) {
      resourceRegistry.clearTimeout(tickTimer);
      tickTimer = null;
    }
    await executeTick();
    clock.advanceTestTime(TICK_INTERVAL_MS);
  }

  stop();

  const expectedEndTime = startTime + (results.ticks.length * TICK_INTERVAL_MS);
  const actualEndTime = results.ticks.length > 0
    ? results.ticks[results.ticks.length - 1].timestamp
    : startTime;
  results.finalDriftMs = Math.abs(actualEndTime - expectedEndTime + TICK_INTERVAL_MS);

  clock.resetToLive();

  return results;
}

async function runSimulatedHour(options = {}) {
  const startTime = options.startTime || Date.UTC(2024, 0, 1, 12, 0, 0);
  const oneHour = 60 * 60 * 1000;

  const results = await runSimulated({
    startTime,
    durationMs: oneHour,
    onTick: options.onTick
  });

  const expectedTicks = Math.floor(oneHour / TICK_INTERVAL_MS);

  return {
    ...results,
    expectedTicks,
    actualTicks: results.ticks.length,
    tickDifference: Math.abs(expectedTicks - results.ticks.length),
    driftWithinTolerance: results.finalDriftMs < TICK_INTERVAL_MS
  };
}

module.exports = {
  start,
  stop,
  isRunning,
  getStats,
  getTickCount,
  isTickInProgress,
  runSimulated,
  runSimulatedHour,
  TICK_INTERVAL_MS
};
