'use strict';

/**
 * Exposure Reservation Ledger - Phase 12.2 / Phase 4 Multi-Account
 *
 * THE MOST IMPORTANT THING IN THIS PHASE.
 *
 * Without this, limits are breachable while every individual check
 * behaves correctly:
 * 1. Instance A passes risk gate, order submitted (in flight, not filled)
 * 2. Instance B evaluates 50ms later, reads positions (A not a position yet)
 * 3. Both pass max_concurrent_positions
 * 4. Both fill. Limit breached. Neither check was wrong.
 *
 * The fix: Reserve exposure BEFORE order submission.
 * All limit checks evaluate against (filled + reserved), never filled alone.
 *
 * Phase 4 Multi-Account Enhancement:
 * - All reservations are scoped to an account
 * - A paper reservation cannot release a live reservation
 * - Each account has independent exposure limits
 *
 * Lifecycle:
 * - reserve(): On risk gate approval, BEFORE order submission
 * - release(): On fill, rejection, cancellation, or chaser abandonment
 * - partialFill(): Convert reservation proportionally
 * - expireStale(): Order fate was never determined (loud alert)
 */

const db = require('../core/db');
const clock = require('../core/clock');
const accountRegistry = require('../core/account-registry');

// Default reservation expiry (2 minutes)
const DEFAULT_EXPIRY_MS = 120000;

// In-memory cache for fast lookups during evaluation
let reservationCache = new Map();

// Configuration
let config = {
  expiryMs: DEFAULT_EXPIRY_MS
};

/**
 * Configure the ledger.
 *
 * @param {Object} newConfig - Configuration
 */
function configure(newConfig) {
  if (newConfig.expiryMs !== undefined) {
    config.expiryMs = newConfig.expiryMs;
  }
}

/**
 * Reserve exposure on risk gate approval.
 *
 * Called BEFORE order submission.
 * The reservation holds the slot until the order's fate is known.
 *
 * CRITICAL (Phase 4): accountId is REQUIRED. A reservation without an account
 * is a bug that could allow cross-account interference.
 *
 * @param {Object} params - Reservation parameters
 * @param {string} params.accountId - Account ID (REQUIRED)
 * @param {string} params.instanceId - Instance ID
 * @param {string} params.symbol - Symbol
 * @param {number} params.signedQuantity - Signed quantity (negative for short)
 * @param {number} params.notionalCents - Notional value in cents
 * @param {string} params.clientOrderId - Client order ID
 * @returns {string} Reservation ID
 */
function reserve({ accountId, instanceId, symbol, signedQuantity, notionalCents, clientOrderId }) {
  // Phase 4: Require accountId
  if (!accountId) {
    throw new Error('accountId is required for exposure reservation');
  }

  // Validate account exists
  if (!accountRegistry.accountExists(accountId)) {
    throw new Error(`Account not found: ${accountId}`);
  }

  const now = clock.now();
  const reservationId = `res-${clientOrderId}`;
  const expiresAt = now + config.expiryMs;

  db.run(`
    INSERT INTO exposure_reservations
    (id, account_id, instance_id, symbol, quantity, notional_cents, order_id, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [reservationId, accountId, instanceId, symbol, signedQuantity, notionalCents, clientOrderId, now, expiresAt]);

  // Update cache
  reservationCache.set(reservationId, {
    id: reservationId,
    accountId,
    instanceId,
    symbol,
    quantity: signedQuantity,
    notionalCents,
    clientOrderId,
    createdAt: now,
    expiresAt
  });

  return reservationId;
}

/**
 * Release reservation on fill, rejection, cancellation, or abandonment.
 *
 * Phase 4 CRITICAL: When accountId is provided, validates the reservation
 * belongs to that account before releasing. This prevents a paper fill
 * from releasing a live reservation.
 *
 * @param {string} reservationId - Reservation ID
 * @param {string} reason - Release reason
 * @param {string} [accountId] - Account ID for validation (Phase 4)
 * @returns {boolean} True if released
 * @throws {Error} If accountId mismatch (Phase 4 safety)
 */
function release(reservationId, reason, accountId = null) {
  const now = clock.now();

  // Phase 4: Validate account ownership if accountId provided
  if (accountId) {
    const reservation = db.queryOne(`
      SELECT account_id FROM exposure_reservations
      WHERE id = ? AND released_at IS NULL
    `, [reservationId]);

    if (reservation && reservation.account_id !== accountId) {
      // CRITICAL: Cross-account release attempt detected
      throw new Error(
        `CRITICAL: Cross-account release attempt! ` +
        `Reservation ${reservationId} belongs to account ${reservation.account_id}, ` +
        `but release was attempted by account ${accountId}`
      );
    }
  }

  const result = db.run(`
    UPDATE exposure_reservations
    SET released_at = ?, release_reason = ?
    WHERE id = ? AND released_at IS NULL
  `, [now, reason, reservationId]);

  // Update cache
  reservationCache.delete(reservationId);

  return result.changes > 0;
}

/**
 * Release reservation by client order ID.
 *
 * Phase 4: Pass accountId for cross-account release prevention.
 *
 * @param {string} clientOrderId - Client order ID
 * @param {string} reason - Release reason
 * @param {string} [accountId] - Account ID for validation (Phase 4)
 * @returns {boolean} True if released
 */
function releaseByOrderId(clientOrderId, reason, accountId = null) {
  const reservationId = `res-${clientOrderId}`;
  return release(reservationId, reason, accountId);
}

/**
 * Convert partial fill proportionally.
 *
 * A 100-share reservation with 40-share fill leaves 60-share reservation.
 *
 * @param {string} reservationId - Reservation ID
 * @param {number} filledQuantity - Filled quantity (positive)
 */
function partialFill(reservationId, filledQuantity) {
  const reservation = db.queryOne(`
    SELECT * FROM exposure_reservations WHERE id = ? AND released_at IS NULL
  `, [reservationId]);

  if (!reservation) {
    return;
  }

  const originalQty = Math.abs(reservation.quantity);
  const remainingQty = originalQty - Math.abs(filledQuantity);

  if (remainingQty <= 0) {
    // Fully filled
    release(reservationId, 'filled');
    return;
  }

  // Reduce reservation proportionally
  const sign = reservation.quantity > 0 ? 1 : -1;
  const ratio = remainingQty / originalQty;

  db.run(`
    UPDATE exposure_reservations
    SET quantity = ?, notional_cents = CAST(notional_cents * ? AS INTEGER)
    WHERE id = ?
  `, [sign * remainingQty, ratio, reservationId]);

  // Update cache
  const cached = reservationCache.get(reservationId);
  if (cached) {
    cached.quantity = sign * remainingQty;
    cached.notionalCents = Math.floor(cached.notionalCents * ratio);
  }
}

/**
 * Get all active reservations, optionally filtered by account.
 *
 * Used by limit checks to calculate filled + reserved.
 *
 * Phase 4: When accountId is provided, returns only that account's reservations.
 * This is CRITICAL for per-account limit enforcement.
 *
 * @param {string} [accountId] - Optional account ID filter
 * @returns {Object} Active reservations summary
 */
function getActiveReservations(accountId = null) {
  const now = clock.now();

  let sql = `
    SELECT * FROM exposure_reservations
    WHERE released_at IS NULL AND expires_at > ?
  `;
  const params = [now];

  if (accountId) {
    sql += ` AND account_id = ?`;
    params.push(accountId);
  }

  const rows = db.query(sql, params);

  const bySymbol = {};
  const byInstance = {};
  const byAccount = {};
  let totalNotionalCents = 0;

  for (const row of rows) {
    // By symbol
    bySymbol[row.symbol] = (bySymbol[row.symbol] || 0) + row.quantity;

    // By instance
    if (!byInstance[row.instance_id]) {
      byInstance[row.instance_id] = { count: 0, notionalCents: 0 };
    }
    byInstance[row.instance_id].count++;
    byInstance[row.instance_id].notionalCents += Math.abs(row.notional_cents);

    // By account (Phase 4)
    if (!byAccount[row.account_id]) {
      byAccount[row.account_id] = { count: 0, notionalCents: 0 };
    }
    byAccount[row.account_id].count++;
    byAccount[row.account_id].notionalCents += Math.abs(row.notional_cents);

    totalNotionalCents += Math.abs(row.notional_cents);
  }

  return {
    count: rows.length,
    totalNotionalCents,
    bySymbol,
    byInstance,
    byAccount,
    reservations: rows
  };
}

/**
 * Get count of active reservations for an account.
 *
 * Fast check for max_concurrent_positions.
 *
 * Phase 4: When accountId is provided, returns only that account's count.
 *
 * @param {string} [accountId] - Optional account ID filter
 * @returns {number} Active reservation count
 */
function getActiveCount(accountId = null) {
  const now = clock.now();

  let sql = `
    SELECT COUNT(*) as count FROM exposure_reservations
    WHERE released_at IS NULL AND expires_at > ?
  `;
  const params = [now];

  if (accountId) {
    sql += ` AND account_id = ?`;
    params.push(accountId);
  }

  const result = db.queryOne(sql, params);

  return result ? result.count : 0;
}

/**
 * Get total reserved exposure in cents for an account.
 *
 * Phase 4: When accountId is provided, returns only that account's total.
 *
 * @param {string} [accountId] - Optional account ID filter
 * @returns {number} Total notional cents
 */
function getTotalExposureCents(accountId = null) {
  const now = clock.now();

  let sql = `
    SELECT SUM(ABS(notional_cents)) as total FROM exposure_reservations
    WHERE released_at IS NULL AND expires_at > ?
  `;
  const params = [now];

  if (accountId) {
    sql += ` AND account_id = ?`;
    params.push(accountId);
  }

  const result = db.queryOne(sql, params);

  return result ? (result.total || 0) : 0;
}

/**
 * Check if a symbol has an active reservation for an account.
 *
 * Phase 4: When accountId is provided, checks only that account.
 *
 * @param {string} symbol - Symbol
 * @param {string} [accountId] - Optional account ID filter
 * @returns {boolean} True if has reservation
 */
function hasReservation(symbol, accountId = null) {
  const now = clock.now();

  let sql = `
    SELECT 1 FROM exposure_reservations
    WHERE symbol = ? AND released_at IS NULL AND expires_at > ?
  `;
  const params = [symbol, now];

  if (accountId) {
    sql += ` AND account_id = ?`;
    params.push(accountId);
  }

  sql += ` LIMIT 1`;

  const result = db.queryOne(sql, params);

  return !!result;
}

/**
 * Expire stale reservations, optionally for a specific account.
 *
 * An expired reservation means an order's fate was never determined.
 * This is a loud alert condition.
 *
 * Phase 4: When accountId is provided, only expires that account's reservations.
 *
 * @param {string} [accountId] - Optional account ID filter
 * @returns {Array} Expired reservations
 */
function expireStale(accountId = null) {
  const now = clock.now();

  let sql = `
    SELECT * FROM exposure_reservations
    WHERE released_at IS NULL AND expires_at <= ?
  `;
  const params = [now];

  if (accountId) {
    sql += ` AND account_id = ?`;
    params.push(accountId);
  }

  const expired = db.query(sql, params);

  for (const reservation of expired) {
    // Release with account validation for safety
    release(reservation.id, 'expired', reservation.account_id);

    // Log loud alert (will be picked up by outbox)
    db.run(`
      INSERT INTO outbox (channel, severity, message, alert_key, created_at)
      VALUES (?, ?, ?, ?, ?)
    `, [
      'telegram',
      'warning',
      `Exposure reservation expired — order fate unknown: ${reservation.order_id} (account: ${reservation.account_id})`,
      `reservation_expired:${reservation.id}`,
      now
    ]);
  }

  return expired;
}

/**
 * Reconcile reservations against broker orders on startup.
 *
 * Orphaned reservations (no matching broker order) are released and logged.
 *
 * Phase 4: When accountId is provided, only reconciles that account's reservations.
 * This is important because each account's orders come from its own adapter.
 *
 * @param {Array} brokerOrders - Active broker orders
 * @param {string} [accountId] - Optional account ID filter
 * @returns {Object} Reconciliation result
 */
function reconcileOnStartup(brokerOrders, accountId = null) {
  let sql = `SELECT * FROM exposure_reservations WHERE released_at IS NULL`;
  const params = [];

  if (accountId) {
    sql += ` AND account_id = ?`;
    params.push(accountId);
  }

  const active = db.query(sql, params);

  const brokerOrderIds = new Set(brokerOrders.map(o => o.clientOrderId));
  const orphaned = [];

  for (const reservation of active) {
    if (!brokerOrderIds.has(reservation.order_id)) {
      // No matching broker order - orphaned
      // Use account validation for safety
      release(reservation.id, 'orphaned', reservation.account_id);
      orphaned.push(reservation);
    }
  }

  // Rebuild cache from database
  rebuildCache();

  return {
    checked: active.length,
    orphaned: orphaned.length,
    orphanedReservations: orphaned,
    accountId: accountId || 'all'
  };
}

/**
 * Rebuild in-memory cache from database.
 *
 * Phase 4: Cache now includes accountId for each reservation.
 */
function rebuildCache() {
  reservationCache.clear();

  const now = clock.now();
  const active = db.query(`
    SELECT * FROM exposure_reservations
    WHERE released_at IS NULL AND expires_at > ?
  `, [now]);

  for (const row of active) {
    reservationCache.set(row.id, {
      id: row.id,
      accountId: row.account_id,
      instanceId: row.instance_id,
      symbol: row.symbol,
      quantity: row.quantity,
      notionalCents: row.notional_cents,
      clientOrderId: row.order_id,
      createdAt: row.created_at,
      expiresAt: row.expires_at
    });
  }
}

/**
 * Get reservation by ID.
 *
 * @param {string} reservationId - Reservation ID
 * @returns {Object|null} Reservation or null
 */
function getReservation(reservationId) {
  return db.queryOne(`
    SELECT * FROM exposure_reservations WHERE id = ?
  `, [reservationId]);
}

/**
 * Get reservation by client order ID.
 *
 * @param {string} clientOrderId - Client order ID
 * @returns {Object|null} Reservation or null
 */
function getReservationByOrderId(clientOrderId) {
  return getReservation(`res-${clientOrderId}`);
}

/**
 * Reset all state (for testing).
 */
function reset() {
  reservationCache.clear();
  config = {
    expiryMs: DEFAULT_EXPIRY_MS
  };
}

module.exports = {
  configure,
  reserve,
  release,
  releaseByOrderId,
  partialFill,
  getActiveReservations,
  getActiveCount,
  getTotalExposureCents,
  hasReservation,
  expireStale,
  reconcileOnStartup,
  rebuildCache,
  getReservation,
  getReservationByOrderId,
  reset
};
