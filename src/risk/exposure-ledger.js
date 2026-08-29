'use strict';

/**
 * Exposure Reservation Ledger - Phase 12.2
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
 * Lifecycle:
 * - reserve(): On risk gate approval, BEFORE order submission
 * - release(): On fill, rejection, cancellation, or chaser abandonment
 * - partialFill(): Convert reservation proportionally
 * - expireStale(): Order fate was never determined (loud alert)
 */

const db = require('../core/db');
const clock = require('../core/clock');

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
 * @param {Object} params - Reservation parameters
 * @param {string} params.instanceId - Instance ID
 * @param {string} params.symbol - Symbol
 * @param {number} params.signedQuantity - Signed quantity (negative for short)
 * @param {number} params.notionalCents - Notional value in cents
 * @param {string} params.clientOrderId - Client order ID
 * @returns {string} Reservation ID
 */
function reserve({ instanceId, symbol, signedQuantity, notionalCents, clientOrderId }) {
  const now = clock.now();
  const reservationId = `res-${clientOrderId}`;
  const expiresAt = now + config.expiryMs;

  db.run(`
    INSERT INTO exposure_reservations
    (id, instance_id, symbol, quantity, notional_cents, order_id, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, [reservationId, instanceId, symbol, signedQuantity, notionalCents, clientOrderId, now, expiresAt]);

  // Update cache
  reservationCache.set(reservationId, {
    id: reservationId,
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
 * @param {string} reservationId - Reservation ID
 * @param {string} reason - Release reason
 * @returns {boolean} True if released
 */
function release(reservationId, reason) {
  const now = clock.now();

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
 * @param {string} clientOrderId - Client order ID
 * @param {string} reason - Release reason
 * @returns {boolean} True if released
 */
function releaseByOrderId(clientOrderId, reason) {
  const reservationId = `res-${clientOrderId}`;
  return release(reservationId, reason);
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
 * Get all active reservations.
 *
 * Used by limit checks to calculate filled + reserved.
 *
 * @returns {Object} Active reservations summary
 */
function getActiveReservations() {
  const now = clock.now();

  const rows = db.query(`
    SELECT * FROM exposure_reservations
    WHERE released_at IS NULL AND expires_at > ?
  `, [now]);

  const bySymbol = {};
  const byInstance = {};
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

    totalNotionalCents += Math.abs(row.notional_cents);
  }

  return {
    count: rows.length,
    totalNotionalCents,
    bySymbol,
    byInstance,
    reservations: rows
  };
}

/**
 * Get count of active reservations.
 *
 * Fast check for max_concurrent_positions.
 *
 * @returns {number} Active reservation count
 */
function getActiveCount() {
  const now = clock.now();

  const result = db.queryOne(`
    SELECT COUNT(*) as count FROM exposure_reservations
    WHERE released_at IS NULL AND expires_at > ?
  `, [now]);

  return result ? result.count : 0;
}

/**
 * Get total reserved exposure in cents.
 *
 * @returns {number} Total notional cents
 */
function getTotalExposureCents() {
  const now = clock.now();

  const result = db.queryOne(`
    SELECT SUM(ABS(notional_cents)) as total FROM exposure_reservations
    WHERE released_at IS NULL AND expires_at > ?
  `, [now]);

  return result ? (result.total || 0) : 0;
}

/**
 * Check if a symbol has an active reservation.
 *
 * @param {string} symbol - Symbol
 * @returns {boolean} True if has reservation
 */
function hasReservation(symbol) {
  const now = clock.now();

  const result = db.queryOne(`
    SELECT 1 FROM exposure_reservations
    WHERE symbol = ? AND released_at IS NULL AND expires_at > ?
    LIMIT 1
  `, [symbol, now]);

  return !!result;
}

/**
 * Expire stale reservations.
 *
 * An expired reservation means an order's fate was never determined.
 * This is a loud alert condition.
 *
 * @returns {Array} Expired reservations
 */
function expireStale() {
  const now = clock.now();

  const expired = db.query(`
    SELECT * FROM exposure_reservations
    WHERE released_at IS NULL AND expires_at <= ?
  `, [now]);

  for (const reservation of expired) {
    release(reservation.id, 'expired');

    // Log loud alert (will be picked up by outbox)
    db.run(`
      INSERT INTO outbox (channel, severity, message, alert_key, created_at)
      VALUES (?, ?, ?, ?, ?)
    `, [
      'telegram',
      'warning',
      `Exposure reservation expired — order fate unknown: ${reservation.order_id}`,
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
 * @param {Array} brokerOrders - Active broker orders
 * @returns {Object} Reconciliation result
 */
function reconcileOnStartup(brokerOrders) {
  const active = db.query(`
    SELECT * FROM exposure_reservations WHERE released_at IS NULL
  `);

  const brokerOrderIds = new Set(brokerOrders.map(o => o.clientOrderId));
  const orphaned = [];

  for (const reservation of active) {
    if (!brokerOrderIds.has(reservation.order_id)) {
      // No matching broker order - orphaned
      release(reservation.id, 'orphaned');
      orphaned.push(reservation);
    }
  }

  // Rebuild cache from database
  rebuildCache();

  return {
    checked: active.length,
    orphaned: orphaned.length,
    orphanedReservations: orphaned
  };
}

/**
 * Rebuild in-memory cache from database.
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
