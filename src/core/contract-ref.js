'use strict';

/**
 * Contract Reference module - Phase 1
 *
 * Standing Constraint #27: Contract identity is `con_id`. `symbol` is a label and is never a key.
 *
 * This module provides helpers for working with contract identities.
 * All lookups, joins, and WHERE clauses resolve instruments by con_id, never symbol.
 */

const db = require('./db');
const clock = require('./clock');

/**
 * Get an instrument by con_id (the only valid lookup method).
 *
 * @param {number} conId - IBKR contract ID
 * @returns {Object|null} Instrument or null if not found
 */
function getByConId(conId) {
  if (!Number.isInteger(conId)) {
    throw new Error('con_id must be an integer');
  }

  const row = db.queryOne('SELECT * FROM instruments WHERE con_id = ?', [conId]);
  return row ? parseInstrumentRow(row) : null;
}

/**
 * Check if a con_id exists.
 *
 * @param {number} conId - IBKR contract ID
 * @returns {boolean} True if exists
 */
function exists(conId) {
  if (!Number.isInteger(conId)) {
    throw new Error('con_id must be an integer');
  }

  const row = db.queryOne('SELECT 1 FROM instruments WHERE con_id = ?', [conId]);
  return row !== undefined;
}

/**
 * Insert or update an instrument.
 * The con_id is the unique identifier; symbol is just a label.
 *
 * @param {Object} instrument - Instrument data
 * @param {number} instrument.conId - IBKR contract ID (required)
 * @param {string} instrument.symbol - Display symbol (required, but not a key)
 * @param {string} [instrument.secType='STK'] - Security type
 * @param {string} instrument.exchange - Exchange (required)
 * @param {string} [instrument.currency='USD'] - Currency
 * @param {number} [instrument.multiplier=1] - Contract multiplier
 * @param {number} instrument.tickSizeCents - Tick size in cents (required)
 * @param {number} [instrument.marginRequirement] - Margin requirement
 * @param {boolean} [instrument.shortable=true] - Whether shortable
 * @param {Object} [instrument.tradingHours] - Trading hours JSON
 * @returns {Object} Inserted/updated instrument
 */
function upsert(instrument) {
  const {
    conId,
    symbol,
    secType = 'STK',
    exchange,
    currency = 'USD',
    multiplier = 1,
    tickSizeCents,
    marginRequirement = null,
    shortable = true,
    tradingHours = null
  } = instrument;

  if (!Number.isInteger(conId)) {
    throw new Error('conId is required and must be an integer');
  }
  if (!symbol || typeof symbol !== 'string') {
    throw new Error('symbol is required');
  }
  if (!exchange || typeof exchange !== 'string') {
    throw new Error('exchange is required');
  }
  if (!Number.isInteger(tickSizeCents)) {
    throw new Error('tickSizeCents is required and must be an integer');
  }

  const now = clock.now();
  const tradingHoursJson = tradingHours ? JSON.stringify(tradingHours) : null;

  db.run(
    `INSERT INTO instruments (
      con_id, symbol, sec_type, exchange, currency, multiplier,
      tick_size_cents, margin_requirement, shortable, trading_hours, last_updated
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(con_id) DO UPDATE SET
      symbol = excluded.symbol,
      sec_type = excluded.sec_type,
      exchange = excluded.exchange,
      currency = excluded.currency,
      multiplier = excluded.multiplier,
      tick_size_cents = excluded.tick_size_cents,
      margin_requirement = excluded.margin_requirement,
      shortable = excluded.shortable,
      trading_hours = excluded.trading_hours,
      last_updated = excluded.last_updated`,
    [conId, symbol, secType, exchange, currency, multiplier,
     tickSizeCents, marginRequirement, shortable ? 1 : 0, tradingHoursJson, now]
  );

  return getByConId(conId);
}

/**
 * Get multiple instruments by con_id.
 *
 * @param {number[]} conIds - Array of contract IDs
 * @returns {Object} Map of conId -> instrument
 */
function getMany(conIds) {
  if (!Array.isArray(conIds) || conIds.length === 0) {
    return {};
  }

  for (const id of conIds) {
    if (!Number.isInteger(id)) {
      throw new Error('All con_ids must be integers');
    }
  }

  const placeholders = conIds.map(() => '?').join(',');
  const rows = db.query(
    `SELECT * FROM instruments WHERE con_id IN (${placeholders})`,
    conIds
  );

  const result = {};
  for (const row of rows) {
    const instrument = parseInstrumentRow(row);
    result[instrument.conId] = instrument;
  }

  return result;
}

/**
 * Get all instruments.
 *
 * @returns {Array} All instruments
 */
function getAll() {
  const rows = db.query('SELECT * FROM instruments ORDER BY symbol');
  return rows.map(parseInstrumentRow);
}

/**
 * Delete an instrument by con_id.
 *
 * @param {number} conId - Contract ID to delete
 * @returns {boolean} True if deleted
 */
function remove(conId) {
  if (!Number.isInteger(conId)) {
    throw new Error('con_id must be an integer');
  }

  const result = db.run('DELETE FROM instruments WHERE con_id = ?', [conId]);
  return result.changes > 0;
}

/**
 * Create a contract reference object.
 * This is a lightweight reference that can be passed around.
 *
 * @param {number} conId - Contract ID
 * @param {string} symbol - Display symbol (for logging/display only)
 * @returns {Object} Contract reference
 */
function createRef(conId, symbol) {
  if (!Number.isInteger(conId)) {
    throw new Error('con_id must be an integer');
  }

  return Object.freeze({
    conId,
    symbol,
    toString() {
      return `${symbol}(${conId})`;
    }
  });
}

/**
 * Validate that a value is a valid con_id.
 *
 * @param {*} value - Value to check
 * @param {string} [name='con_id'] - Name for error message
 * @throws {Error} If not a valid con_id
 */
function assertConId(value, name = 'con_id') {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got: ${value}`);
  }
}

/**
 * Parse an instrument database row.
 *
 * @param {Object} row - Database row
 * @returns {Object} Parsed instrument
 */
function parseInstrumentRow(row) {
  return {
    id: row.id,
    conId: row.con_id,
    symbol: row.symbol,
    secType: row.sec_type,
    exchange: row.exchange,
    currency: row.currency,
    multiplier: row.multiplier,
    tickSizeCents: row.tick_size_cents,
    marginRequirement: row.margin_requirement,
    shortable: row.shortable === 1,
    tradingHours: row.trading_hours ? JSON.parse(row.trading_hours) : null,
    lastUpdated: row.last_updated
  };
}

/**
 * Get count of instruments.
 *
 * @returns {number} Instrument count
 */
function count() {
  const row = db.queryOne('SELECT COUNT(*) as count FROM instruments');
  return row ? row.count : 0;
}

module.exports = {
  getByConId,
  exists,
  upsert,
  getMany,
  getAll,
  remove,
  createRef,
  assertConId,
  count
};
