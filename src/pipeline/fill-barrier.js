'use strict';

/**
 * Fill Barrier - Phase 12.3
 *
 * Queues inbound fills during the evaluation phase.
 * Applies them atomically between ticks for consistent snapshots.
 *
 * The Problem:
 * Fills arrive asynchronously via execDetails. If a fill lands
 * mid-evaluation-loop, instance A evaluated against one position
 * state and instance F against another. Two instances in the same
 * tick made decisions on inconsistent views.
 *
 * The Fix:
 * - open(): Start of evaluation, take position snapshot
 * - enqueueFill(): During evaluation, queue fills
 * - close(): End of evaluation, return queued fills for application
 *
 * EXCEPTION: Protective stop fills apply immediately.
 * Risk reduction never waits.
 */

const clock = require('../core/clock');

// Barrier state
let barrierOpen = false;
let positionSnapshot = null;
let fillQueue = [];
let openedAt = null;

/**
 * Open the barrier at the start of evaluation phase.
 *
 * Takes a snapshot of current positions. All fills queue until close.
 *
 * @param {Object} currentPositions - Current position state by symbol
 */
function open(currentPositions) {
  if (barrierOpen) {
    throw new Error('Fill barrier already open');
  }

  barrierOpen = true;
  openedAt = clock.now();

  // Deep clone the position snapshot
  positionSnapshot = {};
  for (const symbol in currentPositions) {
    positionSnapshot[symbol] = { ...currentPositions[symbol] };
  }
}

/**
 * Get the frozen position snapshot for evaluations.
 *
 * All instances in this tick see this identical snapshot.
 *
 * @returns {Object} Frozen position snapshot
 */
function getSnapshot() {
  if (!barrierOpen) {
    throw new Error('Fill barrier not open — cannot get snapshot');
  }
  return positionSnapshot;
}

/**
 * Get position from snapshot.
 *
 * @param {string} symbol - Symbol
 * @returns {Object} Position or null
 */
function getPositionFromSnapshot(symbol) {
  if (!barrierOpen) {
    return null;
  }
  return positionSnapshot[symbol] || null;
}

/**
 * Queue a fill during evaluation.
 *
 * Exception: Protective stop fills apply immediately.
 * Risk reduction never waits.
 *
 * @param {Object} fill - Fill details
 * @param {boolean} isProtectiveStop - Is this a protective stop fill?
 * @returns {Object} Result { queued, applyNow }
 */
function enqueueFill(fill, isProtectiveStop = false) {
  // Protective stops apply immediately - risk reduction never waits
  if (isProtectiveStop) {
    return { queued: false, applyNow: true, reason: 'protective_stop' };
  }

  // If barrier not open, no evaluation in progress - apply immediately
  if (!barrierOpen) {
    return { queued: false, applyNow: true, reason: 'barrier_closed' };
  }

  // Queue the fill
  fillQueue.push({
    fill,
    receivedAt: clock.now()
  });

  return { queued: true, applyNow: false, queueDepth: fillQueue.length };
}

/**
 * Close the barrier at the end of evaluation phase.
 *
 * Returns queued fills in receipt order for application.
 *
 * @returns {Array} Queued fills to apply
 */
function close() {
  if (!barrierOpen) {
    throw new Error('Fill barrier not open — cannot close');
  }

  barrierOpen = false;
  const fills = fillQueue.splice(0, fillQueue.length);
  positionSnapshot = null;
  openedAt = null;

  return fills;
}

/**
 * Check if barrier is open.
 *
 * @returns {boolean} True if open
 */
function isOpen() {
  return barrierOpen;
}

/**
 * Get queue depth.
 *
 * A deep queue means evaluation is running long.
 *
 * @returns {number} Queue depth
 */
function getQueueDepth() {
  return fillQueue.length;
}

/**
 * Get barrier status.
 *
 * @returns {Object} Status
 */
function getStatus() {
  return {
    isOpen: barrierOpen,
    queueDepth: fillQueue.length,
    openedAt,
    hasSnapshot: positionSnapshot !== null
  };
}

/**
 * Reset barrier state (for testing).
 */
function reset() {
  barrierOpen = false;
  positionSnapshot = null;
  fillQueue = [];
  openedAt = null;
}

module.exports = {
  open,
  getSnapshot,
  getPositionFromSnapshot,
  enqueueFill,
  close,
  isOpen,
  getQueueDepth,
  getStatus,
  reset
};
