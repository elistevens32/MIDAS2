'use strict';

/**
 * Elapsed Time Tripwire Type - Phase 9.7
 *
 * MIDAS-enforced time stop.
 * Forces exit after maximum hold duration.
 *
 * Default: 3 days (deliberately generous for testing phase).
 *
 * Evaluated by the watcher on each tick.
 */

const clock = require('../../core/clock');

// Default 3 days in milliseconds
const DEFAULT_MAX_DURATION_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Validate elapsed_time tripwire parameters.
 *
 * @param {Object} params - Tripwire parameters
 * @param {number} params.maxDurationMs - Maximum hold duration in ms
 * @param {number} params.expiresAt - Expiration timestamp
 * @returns {Object} Validation result
 */
function validate(params) {
  if (!params.maxDurationMs || typeof params.maxDurationMs !== 'number') {
    return { valid: false, error: 'maxDurationMs is required and must be a number' };
  }

  if (params.maxDurationMs <= 0) {
    return { valid: false, error: 'maxDurationMs must be positive' };
  }

  if (!params.expiresAt || typeof params.expiresAt !== 'number') {
    return { valid: false, error: 'expiresAt is required and must be a number' };
  }

  return { valid: true };
}

/**
 * Get description of elapsed_time tripwire.
 *
 * @param {Object} params - Tripwire parameters
 * @returns {string} Human-readable description
 */
function describe(params) {
  const days = (params.maxDurationMs / (24 * 60 * 60 * 1000)).toFixed(1);
  const expiresDate = clock.toDate(params.expiresAt).toISOString();
  return `Time stop: ${days} days max hold, expires ${expiresDate}`;
}

/**
 * Create default params for elapsed_time.
 *
 * @param {number} armedAt - Armed timestamp
 * @param {number} [durationMs] - Optional custom duration
 * @returns {Object} Tripwire params
 */
function createParams(armedAt, durationMs = DEFAULT_MAX_DURATION_MS) {
  return {
    maxDurationMs: durationMs,
    expiresAt: armedAt + durationMs
  };
}

module.exports = {
  type: 'elapsed_time',
  enforcedBy: 'midas',
  validate,
  describe,
  createParams,
  DEFAULT_MAX_DURATION_MS
};
