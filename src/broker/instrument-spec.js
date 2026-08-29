'use strict';

/**
 * Instrument Specification - Phase 5.2
 *
 * Maintains instrument details keyed on conId (IBKR contract ID).
 * The symbol is just a display label - conId is the true identity.
 *
 * Critical invariants:
 * - Keyed on conId, not symbol
 * - Resolving a symbol to conId happens once at contract-details fetch
 * - Ambiguous resolution (multiple contracts) refuses trading
 * - Failed resolution refuses trading for that symbol; others continue
 *
 * Standing Constraints applied:
 * - #27: Contract identity is con_id. symbol is a label and is never a key.
 */

const db = require('../core/db');
const clock = require('../core/clock');

/**
 * Get an instrument by conId.
 *
 * @param {number} conId - IBKR contract ID
 * @returns {Object|null} Instrument details or null if not found
 */
function getByConId(conId) {
  return db.queryOne(
    'SELECT * FROM instruments WHERE con_id = ?',
    [conId]
  );
}

/**
 * Get an instrument by symbol (display lookup only).
 * WARNING: Symbol is not a unique key; use conId for trading.
 *
 * @param {string} symbol - Trading symbol
 * @returns {Object|null} Instrument details or null if not found
 */
function getBySymbol(symbol) {
  return db.queryOne(
    'SELECT * FROM instruments WHERE symbol = ?',
    [symbol]
  );
}

/**
 * Get all tradeable instruments.
 *
 * @returns {Array<Object>} All instruments
 */
function getAll() {
  return db.query(
    'SELECT * FROM instruments ORDER BY symbol'
  );
}

/**
 * Get all enabled instruments (tradeable).
 *
 * @returns {Array<Object>} Enabled instruments
 */
function getEnabled() {
  // For now all instruments are enabled
  return getAll();
}

/**
 * Store or update instrument details from contract details response.
 *
 * @param {Object} details - Contract details from IBKR
 * @param {number} details.conId - Contract ID (required, the true identity)
 * @param {string} details.symbol - Symbol (display label)
 * @param {string} details.secType - Security type
 * @param {string} details.exchange - Exchange
 * @param {string} details.currency - Currency
 * @param {number} details.multiplier - Contract multiplier
 * @param {number} details.minTick - Minimum tick size in dollars
 * @param {number} [details.marginRequirement] - Margin requirement ratio
 * @param {boolean} details.shortable - Whether shortable
 * @param {string} details.tradingHours - Trading hours string from IBKR
 * @returns {Object} Result with id and action (insert/update)
 */
function upsertFromContractDetails(details) {
  const now = clock.now();

  // Convert min tick to cents
  const tickSizeCents = Math.round(details.minTick * 100);

  // Check if exists
  const existing = getByConId(details.conId);

  if (existing) {
    db.run(`
      UPDATE instruments SET
        symbol = ?,
        sec_type = ?,
        exchange = ?,
        currency = ?,
        multiplier = ?,
        tick_size_cents = ?,
        margin_requirement = ?,
        shortable = ?,
        trading_hours = ?,
        last_updated = ?
      WHERE con_id = ?
    `, [
      details.symbol,
      details.secType || 'STK',
      details.exchange,
      details.currency || 'USD',
      details.multiplier || 1,
      tickSizeCents,
      details.marginRequirement || null,
      details.shortable ? 1 : 0,
      details.tradingHours ? JSON.stringify(details.tradingHours) : null,
      now,
      details.conId
    ]);

    return { id: existing.id, action: 'update', conId: details.conId };
  }

  const result = db.run(`
    INSERT INTO instruments (
      con_id, symbol, sec_type, exchange, currency, multiplier,
      tick_size_cents, margin_requirement, shortable, trading_hours, last_updated
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    details.conId,
    details.symbol,
    details.secType || 'STK',
    details.exchange,
    details.currency || 'USD',
    details.multiplier || 1,
    tickSizeCents,
    details.marginRequirement || null,
    details.shortable ? 1 : 0,
    details.tradingHours ? JSON.stringify(details.tradingHours) : null,
    now
  ]);

  return { id: result.lastInsertRowid, action: 'insert', conId: details.conId };
}

/**
 * Remove an instrument (for testing).
 *
 * @param {number} conId - Contract ID
 * @returns {boolean} True if removed
 */
function remove(conId) {
  const result = db.run(
    'DELETE FROM instruments WHERE con_id = ?',
    [conId]
  );
  return result.changes > 0;
}

/**
 * Clear all instruments (for testing).
 */
function clearAll() {
  db.run('DELETE FROM instruments');
}

/**
 * Check if an instrument is tradeable.
 *
 * @param {number} conId - Contract ID
 * @returns {Object} { tradeable, reason }
 */
function isTradeable(conId) {
  const instrument = getByConId(conId);

  if (!instrument) {
    return { tradeable: false, reason: 'Instrument not found' };
  }

  // For now all stored instruments are tradeable
  return { tradeable: true, reason: null };
}

/**
 * Get the tick size for an instrument.
 *
 * @param {number} conId - Contract ID
 * @returns {number|null} Tick size in cents or null if not found
 */
function getTickSize(conId) {
  const instrument = getByConId(conId);
  return instrument ? instrument.tick_size_cents : null;
}

/**
 * Get the multiplier for an instrument.
 *
 * @param {number} conId - Contract ID
 * @returns {number|null} Multiplier or null if not found
 */
function getMultiplier(conId) {
  const instrument = getByConId(conId);
  return instrument ? instrument.multiplier : null;
}

/**
 * Check if all configured instruments are loaded.
 *
 * @param {Array<string>} configuredSymbols - Symbols from config
 * @returns {Object} { complete, missing, loaded }
 */
function checkCompleteness(configuredSymbols) {
  const loaded = getAll().map(i => i.symbol);
  const missing = configuredSymbols.filter(s => !loaded.includes(s));

  return {
    complete: missing.length === 0,
    missing,
    loaded
  };
}

/**
 * Get instrument count.
 *
 * @returns {number} Number of instruments
 */
function count() {
  const row = db.queryOne('SELECT COUNT(*) as cnt FROM instruments');
  return row.cnt;
}

/**
 * Get stale instruments (not updated recently).
 *
 * @param {number} maxAgeMs - Maximum age in milliseconds
 * @returns {Array<Object>} Stale instruments
 */
function getStale(maxAgeMs) {
  const cutoff = clock.now() - maxAgeMs;
  return db.query(
    'SELECT * FROM instruments WHERE last_updated < ?',
    [cutoff]
  );
}

module.exports = {
  getByConId,
  getBySymbol,
  getAll,
  getEnabled,
  upsertFromContractDetails,
  remove,
  clearAll,
  isTradeable,
  getTickSize,
  getMultiplier,
  checkCompleteness,
  count,
  getStale
};
