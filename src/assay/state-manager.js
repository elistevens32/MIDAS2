'use strict';

/**
 * State Manager - Phase 10.6
 *
 * Manages strategy instance state.
 *
 * CRITICAL:
 * - 64KB cap is an ERROR, not silent truncation
 * - State must be serializable to JSON
 * - State versioning for safe evolution
 */

const db = require('../core/db');
const clock = require('../core/clock');

// 64KB limit in bytes
const STATE_SIZE_LIMIT = 64 * 1024;

// In-memory state cache
const stateCache = new Map();

// Last evaluation timestamps
const lastEvaluationCache = new Map();

/**
 * Get state for an instance.
 *
 * @param {string} instanceId - Instance ID
 * @returns {Object} State object (empty if not found)
 */
function getState(instanceId) {
  // Check cache first
  if (stateCache.has(instanceId)) {
    return cloneState(stateCache.get(instanceId));
  }

  // Load from database
  try {
    const row = db.queryOne(`
      SELECT state, state_version FROM strategy_state
      WHERE instance_id = ?
    `, [instanceId]);

    if (!row || !row.state) {
      return {};
    }

    const state = JSON.parse(row.state);
    stateCache.set(instanceId, state);
    return cloneState(state);
  } catch (err) {
    // Return empty state on error
    return {};
  }
}

/**
 * Save state for an instance.
 *
 * @param {string} instanceId - Instance ID
 * @param {Object} state - State object
 * @param {number} timestamp - Evaluation timestamp
 * @throws {Error} If state exceeds 64KB limit
 */
function saveState(instanceId, state, timestamp) {
  // Validate state is an object
  if (state === null || typeof state !== 'object') {
    throw new Error('State must be an object');
  }

  // Serialize to JSON
  let serialized;
  try {
    serialized = JSON.stringify(state);
  } catch (err) {
    throw new Error(`State is not serializable: ${err.message}`);
  }

  // Check size limit - ERROR, not silent truncation
  const sizeBytes = Buffer.byteLength(serialized, 'utf8');
  if (sizeBytes > STATE_SIZE_LIMIT) {
    throw new Error(
      `STATE SIZE ERROR: State for ${instanceId} is ${sizeBytes} bytes, ` +
      `exceeding the ${STATE_SIZE_LIMIT} byte (64KB) limit. ` +
      `State was NOT saved. Reduce state size or archive historical data.`
    );
  }

  const now = clock.now();

  // Get current version
  let currentVersion = 1;
  try {
    const row = db.queryOne(`
      SELECT state_version FROM strategy_state WHERE instance_id = ?
    `, [instanceId]);
    if (row) {
      currentVersion = row.state_version + 1;
    }
  } catch (err) {
    // Ignore - will use version 1
  }

  // Save to database
  db.run(`
    INSERT INTO strategy_state (instance_id, state, state_version, last_evaluation_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(instance_id) DO UPDATE SET
      state = excluded.state,
      state_version = excluded.state_version,
      last_evaluation_at = excluded.last_evaluation_at,
      updated_at = excluded.updated_at
  `, [instanceId, serialized, currentVersion, timestamp, now]);

  // Update caches
  stateCache.set(instanceId, cloneState(state));
  lastEvaluationCache.set(instanceId, timestamp);
}

/**
 * Get last evaluation timestamp.
 *
 * @param {string} instanceId - Instance ID
 * @returns {number|null} Timestamp or null
 */
function getLastEvaluationAt(instanceId) {
  // Check cache
  if (lastEvaluationCache.has(instanceId)) {
    return lastEvaluationCache.get(instanceId);
  }

  // Load from database
  try {
    const row = db.queryOne(`
      SELECT last_evaluation_at FROM strategy_state WHERE instance_id = ?
    `, [instanceId]);

    if (row && row.last_evaluation_at) {
      lastEvaluationCache.set(instanceId, row.last_evaluation_at);
      return row.last_evaluation_at;
    }
  } catch (err) {
    // Ignore
  }

  return null;
}

/**
 * Get state size in bytes.
 *
 * @param {string} instanceId - Instance ID
 * @returns {number} Size in bytes
 */
function getStateSize(instanceId) {
  const state = getState(instanceId);
  const serialized = JSON.stringify(state);
  return Buffer.byteLength(serialized, 'utf8');
}

/**
 * Check if state is near the limit.
 *
 * @param {string} instanceId - Instance ID
 * @param {number} [threshold=0.8] - Warning threshold (0.0 to 1.0)
 * @returns {Object} Size check result
 */
function checkStateSize(instanceId, threshold = 0.8) {
  const size = getStateSize(instanceId);
  const percentUsed = size / STATE_SIZE_LIMIT;

  return {
    sizeBytes: size,
    limitBytes: STATE_SIZE_LIMIT,
    percentUsed,
    nearLimit: percentUsed >= threshold,
    remaining: STATE_SIZE_LIMIT - size
  };
}

/**
 * Clear state for an instance.
 *
 * @param {string} instanceId - Instance ID
 */
function clearState(instanceId) {
  try {
    db.run(`
      DELETE FROM strategy_state WHERE instance_id = ?
    `, [instanceId]);
  } catch (err) {
    // Ignore
  }

  stateCache.delete(instanceId);
  lastEvaluationCache.delete(instanceId);
}

/**
 * Get state version.
 *
 * @param {string} instanceId - Instance ID
 * @returns {number} State version (0 if not found)
 */
function getStateVersion(instanceId) {
  try {
    const row = db.queryOne(`
      SELECT state_version FROM strategy_state WHERE instance_id = ?
    `, [instanceId]);

    return row ? row.state_version : 0;
  } catch (err) {
    return 0;
  }
}

/**
 * Archive old state (for state cleanup strategies).
 *
 * @param {string} instanceId - Instance ID
 * @param {string} archiveKey - Key for archived data
 */
function archiveState(instanceId, archiveKey) {
  const state = getState(instanceId);
  const now = clock.now();

  // Store in events as an archive record
  try {
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'state_archive',
      'state-manager',
      JSON.stringify({
        instanceId,
        archiveKey,
        state,
        archivedAt: now
      }),
      now
    ]);
  } catch (err) {
    throw new Error(`Failed to archive state: ${err.message}`);
  }
}

/**
 * Clone state for safe mutation.
 */
function cloneState(state) {
  if (!state || typeof state !== 'object') {
    return {};
  }
  return JSON.parse(JSON.stringify(state));
}

/**
 * Reset all state (for testing).
 */
function reset() {
  stateCache.clear();
  lastEvaluationCache.clear();
}

module.exports = {
  getState,
  saveState,
  getLastEvaluationAt,
  getStateSize,
  checkStateSize,
  clearState,
  getStateVersion,
  archiveState,
  reset,
  STATE_SIZE_LIMIT
};
