'use strict';

/**
 * system_state key/value helper (Hookup Plan V2, H0.6).
 *
 * The system_state table (key, value, updated_at) holds small JSON status
 * records: last_phase, session_status, credential_window, ... Use this
 * helper instead of raw SQL. Files still using raw SQL move over when the
 * phase that owns them touches them.
 *
 * Trading modes are NOT stored here: they are mode_causes, owned by
 * safety/trading-modes and triage/enforcer (core/system-state was deleted).
 */

const db = require('./db');
const clock = require('./clock');

function parse(raw) {
  if (raw === null || raw === undefined) return null;
  try {
    return JSON.parse(raw);
  } catch (_) {
    return raw;
  }
}

/**
 * @param {string} key
 * @returns {{ value: *, raw: string, updatedAt: number } | null}
 */
function getEntry(key) {
  const row = db.queryOne('SELECT value, updated_at FROM system_state WHERE key = ?', [key]);
  if (!row) return null;
  return { value: parse(row.value), raw: row.value, updatedAt: row.updated_at };
}

/**
 * @param {string} key
 * @returns {*} parsed JSON value (or the raw string if not JSON), null if absent
 */
function get(key) {
  const e = getEntry(key);
  return e ? e.value : null;
}

/**
 * Store a value as JSON.
 *
 * @param {string} key
 * @param {*} value
 * @param {number} [timestamp] - defaults to clock.now()
 */
function set(key, value, timestamp) {
  db.run('INSERT OR REPLACE INTO system_state (key, value, updated_at) VALUES (?, ?, ?)',
    [key, JSON.stringify(value), timestamp ?? clock.now()]);
}

function remove(key) {
  db.run('DELETE FROM system_state WHERE key = ?', [key]);
}

module.exports = { get, getEntry, set, remove };
