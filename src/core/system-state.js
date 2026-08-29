'use strict';

/**
 * System State module - Phase 1
 *
 * Standing Constraint #14: Trading modes persist to disk, no TTL, human-cleared only.
 *
 * Trading mode is stored as a set of causes in mode_causes table.
 * The effective mode is the most restrictive active cause.
 * Modes are ordered: normal < reduce_only < wind_down < flatten
 */

const db = require('./db');
const clock = require('./clock');

/**
 * Mode severity ordering (higher = more restrictive).
 */
const MODE_SEVERITY = {
  normal: 0,
  reduce_only: 1,
  wind_down: 2,
  flatten: 3
};

/**
 * Get the current effective trading mode.
 * This is the most restrictive active cause, or 'normal' if none.
 *
 * @returns {string} Current mode: 'normal' | 'reduce_only' | 'wind_down' | 'flatten'
 */
function getCurrentMode() {
  const activeCauses = getActiveCauses();

  if (activeCauses.length === 0) {
    return 'normal';
  }

  // Find the most restrictive mode
  let maxSeverity = 0;
  let effectiveMode = 'normal';

  for (const cause of activeCauses) {
    const severity = MODE_SEVERITY[cause.mode] || 0;
    if (severity > maxSeverity) {
      maxSeverity = severity;
      effectiveMode = cause.mode;
    }
  }

  return effectiveMode;
}

/**
 * Get all active (uncleared) causes.
 *
 * @returns {Array} Active causes
 */
function getActiveCauses() {
  const rows = db.query(
    'SELECT * FROM mode_causes WHERE cleared_at IS NULL ORDER BY raised_at DESC'
  );
  return rows.map(parseCauseRow);
}

/**
 * Raise a mode cause.
 * Causes are idempotent - raising the same cause_key twice does not duplicate.
 *
 * @param {string} causeKey - Unique identifier for this cause
 * @param {string} mode - Mode to set: 'reduce_only' | 'wind_down'
 * @param {string} sourceModule - Module that raised this cause
 * @param {string} clearCondition - What must be true to clear this cause
 * @param {Object} [detail=null] - Additional detail
 * @returns {Object} The cause (new or existing)
 */
function raiseCause(causeKey, mode, sourceModule, clearCondition, detail = null) {
  if (!causeKey || typeof causeKey !== 'string') {
    throw new Error('causeKey is required');
  }
  if (!['reduce_only', 'wind_down'].includes(mode)) {
    throw new Error('mode must be reduce_only or wind_down');
  }
  if (!sourceModule || typeof sourceModule !== 'string') {
    throw new Error('sourceModule is required');
  }
  if (!clearCondition || typeof clearCondition !== 'string') {
    throw new Error('clearCondition is required');
  }

  // Check if cause already exists and is active
  const existing = db.queryOne(
    'SELECT * FROM mode_causes WHERE cause_key = ? AND cleared_at IS NULL',
    [causeKey]
  );

  if (existing) {
    return parseCauseRow(existing);
  }

  // Insert new cause
  const now = clock.now();
  const detailJson = detail !== null ? JSON.stringify(detail) : null;

  db.run(
    `INSERT INTO mode_causes (cause_key, mode, source_module, detail, clear_condition, raised_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [causeKey, mode, sourceModule, detailJson, clearCondition, now]
  );

  const inserted = db.queryOne(
    'SELECT * FROM mode_causes WHERE cause_key = ? AND cleared_at IS NULL',
    [causeKey]
  );

  return parseCauseRow(inserted);
}

/**
 * Clear a mode cause.
 * Standing Constraint #14: Requires a reason and clearedBy.
 *
 * @param {string} causeKey - The cause to clear
 * @param {string} clearedBy - Who/what is clearing this (e.g., 'operator', 'reconciler')
 * @param {string} clearReason - Why this cause is being cleared
 * @returns {boolean} True if cause was found and cleared
 */
function clearCause(causeKey, clearedBy, clearReason) {
  if (!causeKey || typeof causeKey !== 'string') {
    throw new Error('causeKey is required');
  }
  if (!clearedBy || typeof clearedBy !== 'string') {
    throw new Error('clearedBy is required');
  }
  if (!clearReason || typeof clearReason !== 'string') {
    throw new Error('clearReason is required');
  }

  const now = clock.now();

  const result = db.run(
    `UPDATE mode_causes SET cleared_at = ?, cleared_by = ?, clear_reason = ?
     WHERE cause_key = ? AND cleared_at IS NULL`,
    [now, clearedBy, clearReason, causeKey]
  );

  return result.changes > 0;
}

/**
 * Get a specific cause by key.
 *
 * @param {string} causeKey - The cause key
 * @param {boolean} [activeOnly=true] - Only return if active
 * @returns {Object|null} The cause or null
 */
function getCause(causeKey, activeOnly = true) {
  let sql = 'SELECT * FROM mode_causes WHERE cause_key = ?';
  if (activeOnly) {
    sql += ' AND cleared_at IS NULL';
  }
  sql += ' ORDER BY raised_at DESC LIMIT 1';

  const row = db.queryOne(sql, [causeKey]);
  return row ? parseCauseRow(row) : null;
}

/**
 * Get cause history for a specific key.
 *
 * @param {string} causeKey - The cause key
 * @param {number} [limit=10] - Maximum records to return
 * @returns {Array} Historical causes
 */
function getCauseHistory(causeKey, limit = 10) {
  const rows = db.query(
    'SELECT * FROM mode_causes WHERE cause_key = ? ORDER BY raised_at DESC LIMIT ?',
    [causeKey, limit]
  );
  return rows.map(parseCauseRow);
}

/**
 * Check if a specific cause is active.
 *
 * @param {string} causeKey - The cause key
 * @returns {boolean} True if cause is active
 */
function isCauseActive(causeKey) {
  const row = db.queryOne(
    'SELECT 1 FROM mode_causes WHERE cause_key = ? AND cleared_at IS NULL',
    [causeKey]
  );
  return row !== undefined;
}

/**
 * Get or set a system state value (key-value store).
 * For non-trading-mode state that needs to persist.
 *
 * @param {string} key - State key
 * @param {string} [value] - Value to set (omit to get)
 * @returns {string|null} Current value
 */
function systemState(key, value) {
  if (value !== undefined) {
    const now = clock.now();
    db.run(
      `INSERT INTO system_state (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      [key, value, now]
    );
    return value;
  }

  const row = db.queryOne('SELECT value FROM system_state WHERE key = ?', [key]);
  return row ? row.value : null;
}

/**
 * Delete a system state value.
 *
 * @param {string} key - State key to delete
 * @returns {boolean} True if deleted
 */
function deleteState(key) {
  const result = db.run('DELETE FROM system_state WHERE key = ?', [key]);
  return result.changes > 0;
}

/**
 * Get all system state values.
 *
 * @returns {Object} Key-value pairs
 */
function getAllState() {
  const rows = db.query('SELECT key, value, updated_at FROM system_state');
  const state = {};
  for (const row of rows) {
    state[row.key] = {
      value: row.value,
      updatedAt: row.updated_at
    };
  }
  return state;
}

/**
 * Parse a database row into a cause object.
 *
 * @param {Object} row - Database row
 * @returns {Object} Parsed cause
 */
function parseCauseRow(row) {
  return {
    id: row.id,
    causeKey: row.cause_key,
    mode: row.mode,
    sourceModule: row.source_module,
    detail: row.detail ? JSON.parse(row.detail) : null,
    clearCondition: row.clear_condition,
    raisedAt: row.raised_at,
    clearedAt: row.cleared_at,
    clearedBy: row.cleared_by,
    clearReason: row.clear_reason
  };
}

/**
 * Get a summary of the current trading mode state.
 *
 * @returns {Object} Mode summary
 */
function getModeSummary() {
  const activeCauses = getActiveCauses();
  return {
    currentMode: getCurrentMode(),
    activeCausesCount: activeCauses.length,
    activeCauses: activeCauses.map(c => ({
      causeKey: c.causeKey,
      mode: c.mode,
      sourceModule: c.sourceModule,
      raisedAt: c.raisedAt
    }))
  };
}

module.exports = {
  getCurrentMode,
  getActiveCauses,
  raiseCause,
  clearCause,
  getCause,
  getCauseHistory,
  isCauseActive,
  systemState,
  deleteState,
  getAllState,
  getModeSummary,
  MODE_SEVERITY
};
