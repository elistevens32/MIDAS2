'use strict';

/**
 * Event Log module - Phase 1
 *
 * Append-only system event log.
 * Standing Constraint #11: Append-only tables never receive UPDATE.
 *
 * Events are written to the `events` table and cannot be modified.
 */

const db = require('./db');
const clock = require('./clock');

/**
 * Log an event to the append-only event log.
 *
 * @param {string} type - Event type (e.g., 'trading_mode_change', 'connection_lost')
 * @param {string} source - Source module that generated the event
 * @param {Object} [detail=null] - Additional event details (stored as JSON)
 * @returns {number} The ID of the inserted event
 */
function logEvent(type, source, detail = null) {
  if (!type || typeof type !== 'string') {
    throw new Error('Event type is required and must be a string');
  }
  if (!source || typeof source !== 'string') {
    throw new Error('Event source is required and must be a string');
  }

  const detailJson = detail !== null ? JSON.stringify(detail) : null;
  const now = clock.now();

  const result = db.run(
    'INSERT INTO events (type, source, detail, created_at) VALUES (?, ?, ?, ?)',
    [type, source, detailJson, now]
  );

  return result.lastInsertRowid;
}

/**
 * Query events by type.
 *
 * @param {string} type - Event type to query
 * @param {Object} [options] - Query options
 * @param {number} [options.limit=100] - Maximum events to return
 * @param {number} [options.since] - Only events after this timestamp
 * @param {number} [options.until] - Only events before this timestamp
 * @returns {Array} Matching events
 */
function getEventsByType(type, options = {}) {
  const { limit = 100, since, until } = options;

  let sql = 'SELECT * FROM events WHERE type = ?';
  const params = [type];

  if (since !== undefined) {
    sql += ' AND created_at >= ?';
    params.push(since);
  }

  if (until !== undefined) {
    sql += ' AND created_at <= ?';
    params.push(until);
  }

  sql += ' ORDER BY created_at DESC LIMIT ?';
  params.push(limit);

  const rows = db.query(sql, params);
  return rows.map(parseEventRow);
}

/**
 * Query events by source module.
 *
 * @param {string} source - Source module
 * @param {Object} [options] - Query options
 * @param {number} [options.limit=100] - Maximum events to return
 * @returns {Array} Matching events
 */
function getEventsBySource(source, options = {}) {
  const { limit = 100 } = options;

  const rows = db.query(
    'SELECT * FROM events WHERE source = ? ORDER BY created_at DESC LIMIT ?',
    [source, limit]
  );

  return rows.map(parseEventRow);
}

/**
 * Get recent events.
 *
 * @param {Object} [options] - Query options
 * @param {number} [options.limit=100] - Maximum events to return
 * @param {number} [options.since] - Only events after this timestamp
 * @returns {Array} Recent events
 */
function getRecentEvents(options = {}) {
  const { limit = 100, since } = options;

  let sql = 'SELECT * FROM events';
  const params = [];

  if (since !== undefined) {
    sql += ' WHERE created_at >= ?';
    params.push(since);
  }

  sql += ' ORDER BY created_at DESC LIMIT ?';
  params.push(limit);

  const rows = db.query(sql, params);
  return rows.map(parseEventRow);
}

/**
 * Get event by ID.
 *
 * @param {number} id - Event ID
 * @returns {Object|null} Event or null if not found
 */
function getEventById(id) {
  const row = db.queryOne('SELECT * FROM events WHERE id = ?', [id]);
  return row ? parseEventRow(row) : null;
}

/**
 * Count events by type within a time range.
 *
 * @param {string} type - Event type
 * @param {number} since - Start timestamp
 * @param {number} [until] - End timestamp (default: now)
 * @returns {number} Event count
 */
function countEvents(type, since, until) {
  const untilTime = until !== undefined ? until : clock.now();

  const result = db.queryOne(
    'SELECT COUNT(*) as count FROM events WHERE type = ? AND created_at >= ? AND created_at <= ?',
    [type, since, untilTime]
  );

  return result ? result.count : 0;
}

/**
 * Parse a database row into an event object.
 *
 * @param {Object} row - Database row
 * @returns {Object} Parsed event
 */
function parseEventRow(row) {
  return {
    id: row.id,
    type: row.type,
    source: row.source,
    detail: row.detail ? JSON.parse(row.detail) : null,
    createdAt: row.created_at
  };
}

/**
 * Verify append-only constraint by attempting an UPDATE (should fail).
 * This is for testing purposes only.
 *
 * @returns {boolean} True if UPDATE was properly rejected
 */
function verifyAppendOnly() {
  // Insert a test event
  const id = logEvent('_test_append_only', 'event-log', { test: true });

  try {
    // Attempt to update - this should fail or be rejected
    db.run('UPDATE events SET type = ? WHERE id = ?', ['_modified', id]);
    // If we get here, the UPDATE succeeded (bad)
    return false;
  } catch (err) {
    // UPDATE failed (good - append-only enforced)
    return true;
  }
}

module.exports = {
  logEvent,
  getEventsByType,
  getEventsBySource,
  getRecentEvents,
  getEventById,
  countEvents,
  verifyAppendOnly
};
