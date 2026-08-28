'use strict';

/**
 * Position Tracker - Phase 9.5
 *
 * Tracks positions with SIGNED QUANTITY (Standing Constraint 9).
 * Negative quantity = short position.
 *
 * Realized and unrealized P&L tracked separately.
 * Position state persisted to database and State Store.
 */

const db = require('../core/db');
const clock = require('../core/clock');

/**
 * Get position for a contract.
 *
 * @param {number} conId - Contract ID
 * @returns {Object|null} Position or null if flat
 */
function getPosition(conId) {
  const row = db.queryOne(
    'SELECT * FROM positions WHERE con_id = ?',
    [conId]
  );

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    conId: row.con_id,
    symbol: row.symbol,
    quantity: row.quantity, // SIGNED: negative = short
    avgCostCents: row.avg_cost_cents,
    realizedPnlCents: row.realized_pnl_cents,
    unrealizedPnlCents: row.unrealized_pnl_cents,
    openedAt: row.opened_at,
    lastUpdated: row.last_updated
  };
}

/**
 * Get all positions.
 *
 * @param {Object} options - Query options
 * @param {boolean} [options.includeFlat=false] - Include zero-quantity positions
 * @returns {Array<Object>} Positions
 */
function getAllPositions({ includeFlat = false } = {}) {
  let sql = 'SELECT * FROM positions';
  if (!includeFlat) {
    sql += ' WHERE quantity != 0';
  }
  sql += ' ORDER BY last_updated DESC';

  const rows = db.query(sql);

  return rows.map(row => ({
    id: row.id,
    conId: row.con_id,
    symbol: row.symbol,
    quantity: row.quantity,
    avgCostCents: row.avg_cost_cents,
    realizedPnlCents: row.realized_pnl_cents,
    unrealizedPnlCents: row.unrealized_pnl_cents,
    openedAt: row.opened_at,
    lastUpdated: row.last_updated
  }));
}

/**
 * Update position from fill.
 *
 * @param {Object} fill - Fill details
 * @param {number} fill.conId - Contract ID
 * @param {string} fill.symbol - Symbol
 * @param {string} fill.action - BUY or SELL
 * @param {number} fill.quantity - Fill quantity (always positive)
 * @param {number} fill.priceCents - Fill price in cents
 * @param {number} fill.commissionCents - Commission in cents
 * @returns {Object} Update result
 */
function updateFromFill(fill) {
  const now = clock.now();

  // Get current position
  const current = getPosition(fill.conId);

  // Calculate signed delta
  // BUY adds to position, SELL subtracts
  const signedDelta = fill.action === 'BUY' ? fill.quantity : -fill.quantity;

  if (!current) {
    // New position
    return createPosition({
      conId: fill.conId,
      symbol: fill.symbol,
      quantity: signedDelta,
      avgCostCents: fill.priceCents,
      commissionCents: fill.commissionCents,
      timestamp: now
    });
  }

  // Calculate new position
  const oldQty = current.quantity;
  const newQty = oldQty + signedDelta;

  // Determine if this is reducing or adding to position
  const isReducing = (oldQty > 0 && signedDelta < 0) || (oldQty < 0 && signedDelta > 0);

  let newAvgCostCents = current.avgCostCents;
  let realizedPnl = 0;

  if (isReducing) {
    // Reducing position - realize P&L
    const closedQty = Math.min(Math.abs(oldQty), Math.abs(signedDelta));
    realizedPnl = calculateRealizedPnl(
      closedQty,
      current.avgCostCents,
      fill.priceCents,
      oldQty > 0 ? 'long' : 'short'
    );

    // If flipping through zero, update avg cost for new direction
    if ((oldQty > 0 && newQty < 0) || (oldQty < 0 && newQty > 0)) {
      newAvgCostCents = fill.priceCents;
    }
  } else if (newQty !== 0) {
    // Adding to position - update average cost
    const totalCost = (Math.abs(oldQty) * current.avgCostCents) +
      (Math.abs(signedDelta) * fill.priceCents);
    newAvgCostCents = Math.round(totalCost / Math.abs(newQty));
  }

  // Update position
  db.run(`
    UPDATE positions
    SET quantity = ?,
        avg_cost_cents = ?,
        realized_pnl_cents = realized_pnl_cents + ?,
        last_updated = ?
    WHERE con_id = ?
  `, [newQty, newAvgCostCents, realizedPnl, now, fill.conId]);

  // Record history
  recordHistory(fill.conId, 'fill', {
    fillAction: fill.action,
    fillQty: fill.quantity,
    fillPrice: fill.priceCents,
    oldQty,
    newQty,
    realizedPnl
  }, now);

  return {
    updated: true,
    conId: fill.conId,
    oldQuantity: oldQty,
    newQuantity: newQty,
    realizedPnlCents: realizedPnl,
    isFlat: newQty === 0
  };
}

/**
 * Create new position.
 */
function createPosition({ conId, symbol, quantity, avgCostCents, commissionCents, timestamp }) {
  db.run(`
    INSERT INTO positions (
      con_id, symbol, quantity, avg_cost_cents, realized_pnl_cents, unrealized_pnl_cents,
      opened_at, last_updated
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    conId, symbol, quantity, avgCostCents, -(commissionCents || 0), 0, timestamp, timestamp
  ]);

  recordHistory(conId, 'open', { quantity, avgCostCents }, timestamp);

  return {
    created: true,
    conId,
    quantity
  };
}

/**
 * Calculate realized P&L.
 */
function calculateRealizedPnl(closedQty, avgCostCents, exitPriceCents, direction) {
  const costBasis = closedQty * avgCostCents;
  const exitValue = closedQty * exitPriceCents;

  if (direction === 'long') {
    return exitValue - costBasis;
  } else {
    return costBasis - exitValue;
  }
}

/**
 * Update unrealized P&L from market price.
 *
 * @param {number} conId - Contract ID
 * @param {number} currentPriceCents - Current market price
 */
function updateUnrealizedPnl(conId, currentPriceCents) {
  const position = getPosition(conId);
  if (!position || position.quantity === 0) {
    return;
  }

  let unrealizedPnl;
  if (position.quantity > 0) {
    // Long position
    unrealizedPnl = (currentPriceCents - position.avgCostCents) * position.quantity;
  } else {
    // Short position
    unrealizedPnl = (position.avgCostCents - currentPriceCents) * Math.abs(position.quantity);
  }

  const now = clock.now();
  db.run(`
    UPDATE positions
    SET unrealized_pnl_cents = ?, last_updated = ?
    WHERE con_id = ?
  `, [unrealizedPnl, now, conId]);
}

/**
 * Sync position with broker.
 *
 * @param {Object} brokerPosition - Position from IBKR
 */
function syncWithBroker(brokerPosition) {
  const now = clock.now();
  const current = getPosition(brokerPosition.conId);

  if (!current) {
    // Create from broker data
    db.run(`
      INSERT INTO positions (
        con_id, symbol, quantity, avg_cost_cents, realized_pnl_cents, unrealized_pnl_cents,
        opened_at, last_updated
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      brokerPosition.conId,
      brokerPosition.symbol,
      brokerPosition.quantity,
      brokerPosition.avgCostCents,
      0,
      brokerPosition.unrealizedPnlCents || 0,
      now,
      now
    ]);

    recordHistory(brokerPosition.conId, 'sync_create', brokerPosition, now);
    return { created: true };
  }

  // Check for mismatch
  if (current.quantity !== brokerPosition.quantity) {
    recordHistory(brokerPosition.conId, 'sync_mismatch', {
      local: current.quantity,
      broker: brokerPosition.quantity
    }, now);

    // Update to match broker (broker is truth)
    db.run(`
      UPDATE positions
      SET quantity = ?, avg_cost_cents = ?, unrealized_pnl_cents = ?, last_updated = ?
      WHERE con_id = ?
    `, [
      brokerPosition.quantity,
      brokerPosition.avgCostCents,
      brokerPosition.unrealizedPnlCents || 0,
      now,
      brokerPosition.conId
    ]);

    return { synced: true, hadMismatch: true };
  }

  return { synced: true, hadMismatch: false };
}

/**
 * Record position history.
 */
function recordHistory(conId, eventType, detail, timestamp) {
  db.run(`
    INSERT INTO position_history (con_id, event_type, detail, created_at)
    VALUES (?, ?, ?, ?)
  `, [conId, eventType, JSON.stringify(detail), timestamp]);
}

/**
 * Get position history.
 *
 * @param {number} conId - Contract ID
 * @param {number} limit - Maximum records
 * @returns {Array<Object>} History entries
 */
function getHistory(conId, limit = 100) {
  const rows = db.query(`
    SELECT * FROM position_history
    WHERE con_id = ?
    ORDER BY created_at DESC
    LIMIT ?
  `, [conId, limit]);

  return rows.map(row => ({
    ...row,
    detail: JSON.parse(row.detail)
  }));
}

/**
 * Check for naked positions (positions with no protective orders).
 *
 * @returns {Array<Object>} Naked positions
 */
function getNakedPositions() {
  // Get positions without tripwires
  const rows = db.query(`
    SELECT p.*
    FROM positions p
    LEFT JOIN tripwires t ON p.con_id = t.con_id AND t.fired_at IS NULL AND t.disarmed_at IS NULL
    WHERE p.quantity != 0
    GROUP BY p.con_id
    HAVING COUNT(t.id) = 0
  `);

  return rows.map(row => ({
    conId: row.con_id,
    symbol: row.symbol,
    quantity: row.quantity
  }));
}

module.exports = {
  // Queries
  getPosition,
  getAllPositions,
  getHistory,
  getNakedPositions,

  // Updates
  updateFromFill,
  updateUnrealizedPnl,
  syncWithBroker
};
