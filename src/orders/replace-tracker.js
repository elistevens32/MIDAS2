'use strict';

/**
 * Replace Tracker - Phase 13.4
 *
 * MIDAS-owned pending-replace state.
 * One in-flight modification per order, reconciled on next status.
 *
 * Key invariants:
 * - An order has at most one modification in flight
 * - Second reprice while one pending is REFUSED, not queued
 * - Fill arriving during modification reconciled against in-flight state
 * - Pending-replace state persists across restart
 * - Unresolved in-flight modification at startup raises alert
 */

const db = require('../core/db');
const clock = require('../core/clock');

// Configuration
const DEFAULT_CONFIG = {
  modificationTimeoutMs: 10000  // 10 seconds to confirm
};

let config = { ...DEFAULT_CONFIG };
let modSeq = 0;

/**
 * Configure the tracker.
 *
 * @param {Object} newConfig - Configuration
 */
function configure(newConfig) {
  config = { ...config, ...newConfig };
}

/**
 * Request a modification (reprice) for an order.
 *
 * @param {Object} params - Modification parameters
 * @returns {Object} Request result
 */
function requestModification(params) {
  const {
    clientOrderId,
    newLimitPriceCents,
    newStopPriceCents,
    newQuantity,
    reason
  } = params;

  const now = clock.now();

  // Check for existing in-flight modification
  const existingMod = getInFlightModification(clientOrderId);

  if (existingMod) {
    // REFUSE - do not queue, do not silently drop
    logModificationRefused(clientOrderId, existingMod, reason);

    return {
      success: false,
      reason: 'modification_in_flight',
      existingModification: existingMod,
      clientOrderId
    };
  }

  // Create modification record
  const modificationId = `mod-${clientOrderId}-${now}-${++modSeq}`;

  db.run(`
    INSERT INTO order_modifications (
      id, order_id, requested_limit_cents, requested_stop_cents, requested_quantity,
      reason, requested_at, timeout_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    modificationId,
    clientOrderId,
    newLimitPriceCents || null,
    newStopPriceCents || null,
    newQuantity || null,
    reason,
    now,
    now + config.modificationTimeoutMs
  ]);

  // Update order with pending modification
  db.run(`
    UPDATE orders
    SET pending_replace_at = ?,
        pending_replace_id = ?,
        last_updated = ?
    WHERE client_order_id = ?
  `, [now, modificationId, now, clientOrderId]);

  // Log modification request
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'modification_requested',
    'replace-tracker',
    JSON.stringify({
      modificationId,
      clientOrderId,
      newLimitPriceCents,
      newStopPriceCents,
      newQuantity,
      reason
    }),
    now
  ]);

  return {
    success: true,
    modificationId,
    clientOrderId,
    timeoutAt: now + config.modificationTimeoutMs
  };
}

/**
 * Confirm a modification was applied.
 *
 * @param {Object} params - Confirmation parameters
 * @returns {Object} Confirmation result
 */
function confirmModification(params) {
  const {
    clientOrderId,
    confirmedLimitPriceCents,
    confirmedStopPriceCents,
    confirmedQuantity
  } = params;

  const now = clock.now();

  const inFlight = getInFlightModification(clientOrderId);

  if (!inFlight) {
    // No pending modification - this is unexpected
    logUnexpectedConfirmation(clientOrderId);
    return {
      success: false,
      reason: 'no_pending_modification',
      clientOrderId
    };
  }

  // Check if confirmed values match requested values
  const requestedPrice = inFlight.requested_limit_cents;
  const requestedQty = inFlight.requested_quantity;

  const requestedStop = inFlight.requested_stop_cents;
  const priceMatches = (!requestedPrice ||
    Math.abs(requestedPrice - confirmedLimitPriceCents) < 1) &&
    (!requestedStop || Math.abs(requestedStop - confirmedStopPriceCents) < 1);
  const qtyMatches = !requestedQty || requestedQty === confirmedQuantity;

  if (!priceMatches || !qtyMatches) {
    // Broker changed values - broker-originated modification
    logBrokerOriginatedChange(clientOrderId, inFlight, {
      confirmedLimitPriceCents,
      confirmedQuantity
    });
  }

  // Mark modification as confirmed
  db.run(`
    UPDATE order_modifications
    SET confirmed_at = ?,
        confirmed_limit_cents = ?,
        confirmed_stop_cents = ?,
        confirmed_quantity = ?,
        values_match = ?
    WHERE id = ?
  `, [
    now,
    confirmedLimitPriceCents || null,
    confirmedStopPriceCents || null,
    confirmedQuantity || null,
    priceMatches && qtyMatches ? 1 : 0,
    inFlight.id
  ]);

  // Clear pending state on order
  db.run(`
    UPDATE orders
    SET pending_replace_at = NULL,
        pending_replace_id = NULL,
        limit_price_cents = COALESCE(?, limit_price_cents),
        stop_price_cents = COALESCE(?, stop_price_cents),
        quantity = COALESCE(?, quantity),
        last_updated = ?
    WHERE client_order_id = ?
  `, [confirmedLimitPriceCents ?? null, confirmedStopPriceCents ?? null, confirmedQuantity ?? null, now, clientOrderId]);

  // Log confirmation
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'modification_confirmed',
    'replace-tracker',
    JSON.stringify({
      modificationId: inFlight.id,
      clientOrderId,
      valuesMatch: priceMatches && qtyMatches,
      requested: { price: requestedPrice, stop: requestedStop, quantity: requestedQty },
      confirmed: { price: confirmedLimitPriceCents, stop: confirmedStopPriceCents, quantity: confirmedQuantity }
    }),
    now
  ]);

  return {
    success: true,
    modificationId: inFlight.id,
    clientOrderId,
    valuesMatch: priceMatches && qtyMatches
  };
}

/**
 * Handle a fill arriving while modification is in flight.
 *
 * The fill is reconciled against the in-flight state.
 *
 * @param {string} clientOrderId - Client order ID
 * @param {Object} fill - Fill details
 * @returns {Object} Reconciliation result
 */
function reconcileFillDuringModification(clientOrderId, fill) {
  const now = clock.now();

  const inFlight = getInFlightModification(clientOrderId);

  if (!inFlight) {
    // No pending modification - normal fill handling
    return { reconciled: false, reason: 'no_pending_modification' };
  }

  // Mark modification as superseded by fill
  db.run(`
    UPDATE order_modifications
    SET superseded_at = ?,
        superseded_by = 'fill'
    WHERE id = ?
  `, [now, inFlight.id]);

  // Clear pending state
  db.run(`
    UPDATE orders
    SET pending_replace_at = NULL,
        pending_replace_id = NULL,
        last_updated = ?
    WHERE client_order_id = ?
  `, [now, clientOrderId]);

  // Log reconciliation
  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'modification_superseded_by_fill',
    'replace-tracker',
    JSON.stringify({
      modificationId: inFlight.id,
      clientOrderId,
      fill
    }),
    now
  ]);

  return {
    reconciled: true,
    modificationSuperseded: inFlight.id
  };
}

/**
 * Check for timed-out modifications and raise alerts.
 *
 * @returns {Array} Timed out modifications
 */
function checkTimeouts() {
  const now = clock.now();

  const timedOut = db.query(`
    SELECT * FROM order_modifications
    WHERE confirmed_at IS NULL
    AND superseded_at IS NULL
    AND timeout_at <= ?
  `, [now]);

  for (const mod of timedOut) {
    // Mark as timed out
    db.run(`
      UPDATE order_modifications
      SET timed_out_at = ?
      WHERE id = ?
    `, [now, mod.id]);

    // Raise alert
    db.run(`
      INSERT INTO outbox (channel, severity, message, alert_key, created_at)
      VALUES (?, ?, ?, ?, ?)
    `, [
      'telegram',
      'warning',
      `Modification timeout: ${mod.order_id} - modification ${mod.id} not confirmed`,
      `modification_timeout:${mod.id}`,
      now
    ]);

    // Clear pending state on order
    db.run(`
      UPDATE orders
      SET pending_replace_at = NULL,
          pending_replace_id = NULL,
          last_updated = ?
      WHERE client_order_id = ?
    `, [now, mod.order_id]);
  }

  return timedOut;
}

/**
 * IBKR refused a modification (error while it was in flight). The order keeps
 * working with its previous values; the modification is closed and alerted.
 * (Hookup H2.8)
 */
function failModification(clientOrderId, reason) {
  const now = clock.now();
  const inFlight = getInFlightModification(clientOrderId);
  if (!inFlight) return { failed: false, reason: 'no_pending_modification' };
  db.run(`
    UPDATE order_modifications
    SET superseded_at = ?, superseded_by = 'rejected', failed_reason = ?
    WHERE id = ?
  `, [now, reason, inFlight.id]);
  db.run(`
    UPDATE orders SET pending_replace_at = NULL, pending_replace_id = NULL, last_updated = ?
    WHERE client_order_id = ?
  `, [now, clientOrderId]);
  db.run(`
    INSERT INTO events (type, source, detail, created_at) VALUES (?, ?, ?, ?)
  `, ['modification_rejected', 'replace-tracker',
    JSON.stringify({ modificationId: inFlight.id, clientOrderId, reason }), now]);
  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at) VALUES (?, ?, ?, ?, ?)
  `, ['telegram', 'warning', `Modification refused by IBKR: ${clientOrderId} - ${reason}`,
    `modification_rejected:${inFlight.id}`, now]);
  return { failed: true, modificationId: inFlight.id };
}

/**
 * Check for unresolved modifications on startup and raise alerts.
 *
 * @returns {Array} Unresolved modifications
 */
function checkUnresolvedOnStartup({ accountId = null, resolve = false } = {}) {
  const now = clock.now();

  // Find modifications that were pending when system stopped
  const unresolved = accountId
    ? db.query(`
      SELECT m.* FROM order_modifications m JOIN orders o ON o.client_order_id = m.order_id
      WHERE m.confirmed_at IS NULL AND m.superseded_at IS NULL AND m.timed_out_at IS NULL
        AND o.account_id = ?
    `, [accountId])
    : db.query(`
      SELECT * FROM order_modifications
      WHERE confirmed_at IS NULL
      AND superseded_at IS NULL
      AND timed_out_at IS NULL
    `);

  for (const mod of unresolved) {
    // Raise alert
    db.run(`
      INSERT INTO outbox (channel, severity, message, alert_key, created_at)
      VALUES (?, ?, ?, ?, ?)
    `, [
      'telegram',
      'warning',
      `Unresolved modification found at startup: ${mod.order_id} - modification ${mod.id}`,
      `unresolved_modification:${mod.id}`,
      now
    ]);
    // resolve: close it so the order is not blocked forever; the order's
    // real values come from IBKR (reconciliation after recovery).
    if (resolve) {
      db.run('UPDATE order_modifications SET timed_out_at = ? WHERE id = ?', [now, mod.id]);
      db.run(`UPDATE orders SET pending_replace_at = NULL, pending_replace_id = NULL, last_updated = ?
              WHERE client_order_id = ?`, [now, mod.order_id]);
    }
  }

  return unresolved;
}

/**
 * Get in-flight modification for an order.
 *
 * @param {string} clientOrderId - Client order ID
 * @returns {Object|null} In-flight modification or null
 */
function getInFlightModification(clientOrderId) {
  const result = db.queryOne(`
    SELECT * FROM order_modifications
    WHERE order_id = ?
    AND confirmed_at IS NULL
    AND superseded_at IS NULL
    AND timed_out_at IS NULL
  `, [clientOrderId]);
  return result || null;
}

/**
 * Log modification refused.
 */
function logModificationRefused(clientOrderId, existingMod, reason) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'modification_refused',
    'replace-tracker',
    JSON.stringify({
      clientOrderId,
      reason: 'modification_in_flight',
      existingModificationId: existingMod.id,
      attemptedReason: reason
    }),
    now
  ]);
}

/**
 * Log unexpected confirmation.
 */
function logUnexpectedConfirmation(clientOrderId) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'unexpected_modification_confirmation',
    'replace-tracker',
    JSON.stringify({ clientOrderId }),
    now
  ]);
}

/**
 * Log broker-originated value change.
 */
function logBrokerOriginatedChange(clientOrderId, requested, confirmed) {
  const now = clock.now();

  db.run(`
    INSERT INTO events (type, source, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [
    'broker_originated_change',
    'replace-tracker',
    JSON.stringify({
      clientOrderId,
      modificationId: requested.id,
      requestedPrice: requested.requested_limit_cents,
      requestedQuantity: requested.requested_quantity,
      confirmedPrice: confirmed.confirmedLimitPriceCents,
      confirmedQuantity: confirmed.confirmedQuantity
    }),
    now
  ]);

  db.run(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at)
    VALUES (?, ?, ?, ?, ?)
  `, [
    'telegram',
    'info',
    `Broker-originated change: ${clientOrderId} - values differ from requested`,
    `broker_change:${clientOrderId}`,
    now
  ]);
}

/**
 * Reset module state (for testing).
 */
function reset() {
  config = { ...DEFAULT_CONFIG };
}

module.exports = {
  failModification,
  // Configuration
  configure,
  reset,

  // Modification lifecycle
  requestModification,
  confirmModification,
  reconcileFillDuringModification,

  // Monitoring
  checkTimeouts,
  checkUnresolvedOnStartup,

  // Queries
  getInFlightModification
};
