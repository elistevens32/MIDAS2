'use strict';

/**
 * Clock module - the single source of time.
 *
 * Standing Constraints applied:
 * - #7: All storage UTC. clock.js is the single time source.
 * - #8: Wall time and monotonic time are separate
 * - #22: No bare setInterval/setTimeout (this module feeds the scheduler)
 *
 * Three modes:
 * - live: Uses system time
 * - test: Uses manually settable time
 * - replay: Advances through supplied timestamps
 */

let mode = 'live';
let testTime = null;
let replayTimestamps = [];
let replayIndex = 0;
let monotonicOffset = 0n;

function now() {
  switch (mode) {
    case 'live':
      return Date.now();
    case 'test':
      if (testTime === null) {
        throw new Error('Clock in test mode but no time set. Call setTestTime() first.');
      }
      return testTime;
    case 'replay':
      if (replayIndex >= replayTimestamps.length) {
        throw new Error('Clock in replay mode but no more timestamps available.');
      }
      return replayTimestamps[replayIndex];
    default:
      throw new Error(`Unknown clock mode: ${mode}`);
  }
}

function monotonic() {
  return process.hrtime.bigint() + monotonicOffset;
}

function monotonicMs() {
  return Number(monotonic() / 1_000_000n);
}

function setTestTime(timestamp) {
  mode = 'test';
  testTime = timestamp;
}

function advanceTestTime(ms) {
  if (mode !== 'test') {
    throw new Error('advanceTestTime() only works in test mode');
  }
  if (testTime === null) {
    throw new Error('No test time set');
  }
  testTime += ms;
}

function setReplayMode(timestamps) {
  if (!Array.isArray(timestamps) || timestamps.length === 0) {
    throw new Error('Replay mode requires a non-empty array of timestamps');
  }
  mode = 'replay';
  replayTimestamps = timestamps;
  replayIndex = 0;
}

function advanceReplay() {
  if (mode !== 'replay') {
    throw new Error('advanceReplay() only works in replay mode');
  }
  replayIndex++;
  if (replayIndex >= replayTimestamps.length) {
    throw new Error('No more replay timestamps available');
  }
  return replayTimestamps[replayIndex];
}

function resetToLive() {
  mode = 'live';
  testTime = null;
  replayTimestamps = [];
  replayIndex = 0;
}

function getMode() {
  return mode;
}

function toDate(timestamp) {
  return new Date(timestamp ?? now());
}

function toISO() {
  return toDate().toISOString();
}

function durationMs(startNs, endNs) {
  const end = endNs ?? monotonic();
  return Number((end - startNs) / 1_000_000n);
}

function deadline(timeoutMs) {
  const startNs = monotonic();
  const timeoutNs = BigInt(timeoutMs) * 1_000_000n;

  return {
    isExpired() {
      return monotonic() - startNs >= timeoutNs;
    },
    remainingMs() {
      const elapsed = monotonic() - startNs;
      const remaining = timeoutNs - elapsed;
      return remaining > 0n ? Number(remaining / 1_000_000n) : 0;
    }
  };
}

module.exports = {
  now,
  monotonic,
  monotonicMs,
  setTestTime,
  advanceTestTime,
  setReplayMode,
  advanceReplay,
  resetToLive,
  getMode,
  toDate,
  toISO,
  durationMs,
  deadline
};
