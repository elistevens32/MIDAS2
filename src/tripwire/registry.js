'use strict';

/**
 * Tripwire Registry - Phase 9.7
 *
 * Armed conditions per position. Immutable once armed.
 *
 * CRITICAL INVARIANTS:
 * - Every open position has at least one armed tripwire
 * - Tripwires are IMMUTABLE once armed (strategy cannot modify)
 * - The ONE permitted mutation: system-initiated stop-quantity adjustment on partial fill
 * - Tripwires disarm when position closes
 *
 * MVP Types:
 * - stop (broker-enforced)
 * - target (broker-enforced)
 * - elapsed_time (MIDAS-enforced, 3-day default)
 */

const db = require('../core/db');
const { accountForInstance } = require('../core/account-resolver');
const clock = require('../core/clock');

// Registered tripwire type handlers
const typeHandlers = new Map();

// Default elapsed time (3 days in ms)
const DEFAULT_ELAPSED_TIME_MS = 3 * 24 * 60 * 60 * 1000;

/**
 * Register a tripwire type handler.
 *
 * @param {string} type - Tripwire type name
 * @param {Object} handler - Handler module
 */
function registerType(type, handler) {
  if (!handler.validate || typeof handler.validate !== 'function') {
    throw new Error(`Handler for type ${type} must have a validate function`);
  }
  typeHandlers.set(type, handler);
}

/**
 * Check if a type is registered.
 *
 * @param {string} type - Type name
 * @returns {boolean} True if registered
 */
function isTypeRegistered(type) {
  return typeHandlers.has(type);
}

/**
 * Arm a tripwire for a position.
 *
 * @param {Object} tripwire - Tripwire to arm
 * @param {string} tripwire.positionId - Position ID
 * @param {string} tripwire.instanceId - Strategy instance ID
 * @param {string} tripwire.symbol - Symbol
 * @param {number} tripwire.conId - Contract ID
 * @param {string} tripwire.type - Tripwire type
 * @param {string} tripwire.enforcedBy - 'broker' or 'midas'
 * @param {Object} tripwire.params - Type-specific parameters
 * @param {string} [tripwire.brokerOrderId] - Broker order ID if broker-enforced
 * @returns {Object} Arm result
 */
function arm(tripwire) {
  const now = clock.now();

  // Validate type is registered
  if (!isTypeRegistered(tripwire.type)) {
    throw new Error(`Unknown tripwire type: ${tripwire.type}. Register it first.`);
  }

  // Validate params using type handler
  const handler = typeHandlers.get(tripwire.type);
  const validation = handler.validate(tripwire.params);
  if (!validation.valid) {
    throw new Error(`Invalid params for ${tripwire.type}: ${validation.error}`);
  }

  // Check if already armed (immutability)
  const existing = db.queryOne(`
    SELECT id FROM tripwires
    WHERE position_id = ? AND type = ? AND fired_at IS NULL AND disarmed_at IS NULL
  `, [tripwire.positionId, tripwire.type]);

  if (existing) {
    throw new Error(`Tripwire ${tripwire.type} already armed for position ${tripwire.positionId}. Tripwires are IMMUTABLE.`);
  }

  // Insert tripwire
  const accountId = tripwire.accountId || accountForInstance(tripwire.instanceId);
  if (!accountId) {
    throw new Error(`Tripwire arm: no account_id for instance ${tripwire.instanceId}`);
  }

  const result = db.run(`
    INSERT INTO tripwires (
      account_id, position_id, instance_id, symbol, type, enforced_by, params, broker_order_id, armed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    accountId,
    tripwire.positionId,
    tripwire.instanceId,
    tripwire.symbol,
    tripwire.type,
    tripwire.enforcedBy,
    JSON.stringify(tripwire.params),
    tripwire.brokerOrderId || null,
    now
  ]);

  return {
    id: result.lastInsertRowid,
    tripwireId: result.lastInsertRowid, // Alias for compatibility
    armed: true,
    type: tripwire.type,
    enforcedBy: tripwire.enforcedBy,
    armedAt: now
  };
}

/**
 * Arm default tripwires for a new position.
 *
 * Every position must have at least stop, target, and elapsed_time.
 *
 * @param {Object} position - Position details
 * @param {Object} orders - Related bracket orders
 * @returns {Object} Arm results
 */
function armDefaultsForPosition(position, orders) {
  const results = [];

  // Find stop and target orders
  const stopOrder = orders.find(o => o.tripwireType === 'stop');
  const targetOrder = orders.find(o => o.tripwireType === 'target');

  // Arm stop tripwire (broker-enforced)
  if (stopOrder) {
    results.push(arm({
      positionId: position.id,
      instanceId: position.instanceId,
      symbol: position.symbol,
      conId: position.conId,
      type: 'stop',
      enforcedBy: 'broker',
      params: {
        stopPriceCents: stopOrder.stopPriceCents,
        quantity: stopOrder.quantity
      },
      brokerOrderId: stopOrder.clientOrderId
    }));
  }

  // Arm target tripwire (broker-enforced)
  if (targetOrder) {
    results.push(arm({
      positionId: position.id,
      instanceId: position.instanceId,
      symbol: position.symbol,
      conId: position.conId,
      type: 'target',
      enforcedBy: 'broker',
      params: {
        targetPriceCents: targetOrder.limitPriceCents,
        quantity: targetOrder.quantity
      },
      brokerOrderId: targetOrder.clientOrderId
    }));
  }

  // Arm elapsed_time tripwire (MIDAS-enforced, 3-day default)
  const now = clock.now();
  results.push(arm({
    positionId: position.id,
    instanceId: position.instanceId,
    symbol: position.symbol,
    conId: position.conId,
    type: 'elapsed_time',
    enforcedBy: 'midas',
    params: {
      maxDurationMs: DEFAULT_ELAPSED_TIME_MS,
      expiresAt: now + DEFAULT_ELAPSED_TIME_MS
    }
  }));

  return results;
}

/**
 * Fire a tripwire.
 *
 * @param {number} tripwireId - Tripwire ID
 * @param {string} reason - Fire reason
 * @returns {Object} Fire result
 */
function fire(tripwireId, reason) {
  const now = clock.now();

  const result = db.run(`
    UPDATE tripwires
    SET fired_at = ?, fire_reason = ?
    WHERE id = ? AND fired_at IS NULL
  `, [now, reason, tripwireId]);

  return {
    fired: result.changes > 0,
    firedAt: result.changes > 0 ? now : null
  };
}

/**
 * Disarm tripwires for a position (when position closes).
 *
 * @param {string} positionId - Position ID
 */
function disarmForPosition(positionId) {
  const now = clock.now();

  db.run(`
    UPDATE tripwires
    SET disarmed_at = ?
    WHERE position_id = ? AND fired_at IS NULL AND disarmed_at IS NULL
  `, [now, positionId]);
}

/**
 * Adjust stop quantity on partial fill.
 *
 * This is the ONE permitted mutation.
 *
 * @param {number} tripwireId - Tripwire ID
 * @param {number} newQuantity - New quantity
 */
function adjustStopQuantity(tripwireId, newQuantity) {
  const tripwire = getTripwire(tripwireId);

  if (!tripwire) {
    throw new Error(`Tripwire ${tripwireId} not found`);
  }

  if (tripwire.type !== 'stop') {
    throw new Error(`Only stop tripwires can have quantity adjusted. Got: ${tripwire.type}`);
  }

  // getTripwire returns the normalized (camelCase, parsed) row
  if (tripwire.firedAt || tripwire.disarmedAt) {
    throw new Error(`Cannot adjust fired or disarmed tripwire`);
  }

  const params = typeof tripwire.params === 'string' ? JSON.parse(tripwire.params) : { ...tripwire.params };
  params.quantity = newQuantity;

  db.run(`
    UPDATE tripwires
    SET params = ?
    WHERE id = ?
  `, [JSON.stringify(params), tripwireId]);
}

/**
 * Get tripwire by ID.
 *
 * @param {number} tripwireId - Tripwire ID
 * @returns {Object|null} Tripwire
 */
function getTripwire(tripwireId) {
  const row = db.queryOne('SELECT * FROM tripwires WHERE id = ?', [tripwireId]);
  if (!row) return null;

  return normalizeRow(row);
}

/**
 * Normalize database row to camelCase.
 */
function normalizeRow(row) {
  return {
    id: row.id,
    positionId: row.position_id,
    instanceId: row.instance_id,
    symbol: row.symbol,
    type: row.type,
    enforcedBy: row.enforced_by,
    params: typeof row.params === 'string' ? JSON.parse(row.params) : row.params,
    brokerOrderId: row.broker_order_id,
    armedAt: row.armed_at,
    firedAt: row.fired_at,
    fireReason: row.fire_reason,
    disarmedAt: row.disarmed_at
  };
}

/**
 * Get active tripwires for a position.
 *
 * @param {string} positionId - Position ID
 * @returns {Array<Object>} Active tripwires
 */
function getActiveForPosition(positionId) {
  const rows = db.query(`
    SELECT * FROM tripwires
    WHERE position_id = ? AND fired_at IS NULL AND disarmed_at IS NULL
  `, [positionId]);

  return rows.map(normalizeRow);
}

/**
 * Get all active tripwires (for watcher).
 *
 * Returns a FLAT LIST, not grouped by position.
 *
 * @returns {Array<Object>} All active tripwires
 */
function getAllActive() {
  const rows = db.query(`
    SELECT * FROM tripwires
    WHERE fired_at IS NULL AND disarmed_at IS NULL
    ORDER BY armed_at ASC
  `);

  return rows.map(normalizeRow);
}

/**
 * Get MIDAS-enforced tripwires (for watcher evaluation).
 *
 * @returns {Array<Object>} MIDAS-enforced tripwires
 */
function getMIDASEnforced() {
  const rows = db.query(`
    SELECT * FROM tripwires
    WHERE enforced_by = 'midas' AND fired_at IS NULL AND disarmed_at IS NULL
    ORDER BY armed_at ASC
  `);

  return rows.map(normalizeRow);
}

/**
 * Verify broker-enforced tripwires are still live at broker.
 *
 * @param {Function} brokerChecker - Function that checks if order is live
 * @returns {Array<Object>} Missing tripwires
 */
async function verifyBrokerEnforced(brokerChecker) {
  const rows = db.query(`
    SELECT * FROM tripwires
    WHERE enforced_by = 'broker' AND fired_at IS NULL AND disarmed_at IS NULL
  `);

  const missing = [];
  for (const row of rows) {
    const isLive = await brokerChecker(row.broker_order_id);
    if (!isLive) {
      missing.push({
        tripwireId: row.id,
        type: row.type,
        brokerOrderId: row.broker_order_id,
        positionId: row.position_id
      });
    }
  }

  return missing;
}

/**
 * Check if position has all required tripwires.
 *
 * @param {string} positionId - Position ID
 * @returns {Object} Check result
 */
function validatePositionTripwires(positionId) {
  const active = getActiveForPosition(positionId);
  const types = active.map(t => t.type);

  const hasStop = types.includes('stop');
  const hasTarget = types.includes('target');
  const hasElapsedTime = types.includes('elapsed_time');

  const valid = hasStop && hasTarget && hasElapsedTime;

  return {
    valid,
    hasStop,
    hasTarget,
    hasElapsedTime,
    missing: [
      !hasStop && 'stop',
      !hasTarget && 'target',
      !hasElapsedTime && 'elapsed_time'
    ].filter(Boolean),
    count: active.length
  };
}

/**
 * Initialize registry with default types.
 */
function init() {
  // Register built-in types
  const stopType = require('./types/stop');
  const targetType = require('./types/target');
  const elapsedTimeType = require('./types/elapsed-time');

  registerType('stop', stopType);
  registerType('target', targetType);
  registerType('elapsed_time', elapsedTimeType);
}

/**
 * Get active tripwires for a position.
 * Alias for getActiveForPosition to match test expectations.
 *
 * @param {string} positionId - Position ID
 * @returns {Array<Object>} Active tripwires
 */
function getForPosition(positionId) {
  return getActiveForPosition(positionId);
}

/**
 * Validate that position has at least one tripwire.
 *
 * @param {string} positionId - Position ID
 * @returns {Object} Validation result
 */
function validatePosition(positionId) {
  const active = getActiveForPosition(positionId);

  if (active.length === 0) {
    return {
      valid: false,
      error: `Position ${positionId} has no armed tripwires. Every position must have at least one.`
    };
  }

  return { valid: true, count: active.length };
}

/**
 * Disarm a single tripwire by ID.
 *
 * @param {number} tripwireId - Tripwire ID
 * @returns {Object} Result
 */
function disarm(tripwireId) {
  const now = clock.now();

  const result = db.run(`
    UPDATE tripwires
    SET disarmed_at = ?
    WHERE id = ? AND fired_at IS NULL AND disarmed_at IS NULL
  `, [now, tripwireId]);

  return {
    disarmed: result.changes > 0,
    disarmedAt: now
  };
}

/**
 * Reset (for testing).
 */
function reset() {
  typeHandlers.clear();
}

module.exports = {
  // Initialization
  init,

  // Type registration
  registerType,
  isTypeRegistered,

  // Arming
  arm,
  armDefaultsForPosition,

  // State changes
  fire,
  disarm,
  disarmForPosition,
  adjustStopQuantity,

  // Queries
  getTripwire,
  getForPosition,
  getActiveForPosition,
  getAllActive,
  getMIDASEnforced,
  validatePosition,
  validatePositionTripwires,

  // Verification
  verifyBrokerEnforced,

  // Testing
  reset,

  // Constants
  DEFAULT_ELAPSED_TIME_MS
};
