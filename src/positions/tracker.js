'use strict';

/**
 * Position Tracker
 *
 * MIDAS's own record of positions, built from its fills. One row per
 * (account_id, instance_id, symbol) — the UNIQUE key of the positions table
 * since migration 201. A closed position keeps its row (closed_at set,
 * quantity 0); reopening reuses it.
 *
 * SIGNED QUANTITY (Standing Constraint 9): negative = short.
 * Money in integer cents (Standing Constraint 6).
 *
 * This is the LOCAL view. The broker's view comes from reqPositions and is
 * compared by the reconciler; this module never asks IBKR anything.
 *
 * Rewritten 2026-12-21: the previous version read and wrote columns that
 * never existed in the positions table (avg_cost_cents, last_updated).
 */

const db = require('../core/db');
const clock = require('../core/clock');

const FLAT = Object.freeze({ quantity: 0, avgCostCents: 0, realizedPnlCents: 0, unrealizedPnlCents: 0 });

function rowToPosition(row) {
  if (!row) return null;
  return {
    id: row.id,
    accountId: row.account_id,
    instanceId: row.instance_id,
    symbol: row.symbol,
    conId: row.con_id,
    quantity: row.quantity,
    avgCostCents: row.avg_entry_cents,
    avgEntryCents: row.avg_entry_cents,
    realizedPnlCents: row.realized_pnl_cents,
    unrealizedPnlCents: row.unrealized_pnl_cents,
    openedAt: row.opened_at,
    closedAt: row.closed_at
  };
}

/**
 * Get a position.
 *
 * With instanceId: that instance's position in the contract.
 * Without: the net quantity across every instance (account-wide view).
 *
 * @param {number} conId
 * @param {string} [instanceId]
 * @param {string} [accountId]
 * @returns {Object|null}
 */
function getPosition(conId, instanceId, accountId) {
  if (instanceId && conId == null) {
    // Instance-wide net quantity (any contract)
    const row = db.queryOne(
      `SELECT COALESCE(SUM(quantity), 0) AS quantity FROM positions WHERE instance_id = ?
       ${accountId ? 'AND account_id = ?' : ''}`,
      accountId ? [instanceId, accountId] : [instanceId]
    );
    return { instanceId, quantity: row ? row.quantity : 0 };
  }

  if (instanceId) {
    const row = db.queryOne(
      `SELECT * FROM positions WHERE con_id = ? AND instance_id = ?
         ${accountId ? 'AND account_id = ?' : ''}
       ORDER BY id DESC LIMIT 1`,
      accountId ? [conId, instanceId, accountId] : [conId, instanceId]
    );
    return rowToPosition(row);
  }

  const row = db.queryOne(
    `SELECT COALESCE(SUM(quantity), 0) AS quantity FROM positions
     WHERE con_id = ? ${accountId ? 'AND account_id = ?' : ''}`,
    accountId ? [conId, accountId] : [conId]
  );
  if (!row || row.quantity === 0) return null;
  return { conId, quantity: row.quantity };
}

/**
 * All positions, optionally filtered.
 *
 * @param {Object} [options]
 * @param {string} [options.accountId]
 * @param {boolean} [options.includeFlat=false]
 */
function getAllPositions({ accountId, includeFlat = false } = {}) {
  const where = [];
  const params = [];
  if (accountId) { where.push('account_id = ?'); params.push(accountId); }
  if (!includeFlat) where.push('quantity != 0');
  const sql = `SELECT * FROM positions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id`;
  return db.query(sql, params).map(rowToPosition);
}

/**
 * Apply one execution to the position it belongs to.
 *
 * @param {Object} fill
 * @param {string} fill.accountId
 * @param {string} fill.instanceId
 * @param {string} fill.symbol
 * @param {number} fill.conId
 * @param {string} fill.action - 'BUY' or 'SELL'
 * @param {number} fill.quantity - Unsigned shares in this execution
 * @param {number} fill.priceCents - Execution price in cents
 * @param {string} [fill.orderId] - orders.id of the order that filled
 * @returns {Object} { position, event, realizedPnlCents }
 */
function applyFill(fill) {
  const { accountId, instanceId, symbol, conId, action, quantity, priceCents, orderId } = fill;
  if (!accountId || !instanceId || !symbol || !conId) {
    throw new Error('applyFill: accountId, instanceId, symbol and conId are required');
  }
  if (action !== 'BUY' && action !== 'SELL') throw new Error(`applyFill: bad action ${action}`);
  if (!Number.isInteger(quantity) || quantity <= 0) throw new Error(`applyFill: bad quantity ${quantity}`);
  if (!Number.isInteger(priceCents) || priceCents <= 0) throw new Error(`applyFill: bad price ${priceCents}`);

  const now = clock.now();
  const delta = action === 'BUY' ? quantity : -quantity;

  return db.transaction(() => {
    const row = db.queryOne(
      'SELECT * FROM positions WHERE account_id = ? AND instance_id = ? AND symbol = ?',
      [accountId, instanceId, symbol]
    );

    const oldQty = row ? row.quantity : 0;
    const oldAvg = row && row.quantity !== 0 ? row.avg_entry_cents : 0;
    const newQty = oldQty + delta;

    let newAvg;
    let realized = 0;
    let event;

    if (oldQty === 0) {
      event = 'open';
      newAvg = priceCents;
    } else if (Math.sign(oldQty) === Math.sign(delta)) {
      event = 'add';
      newAvg = Math.round((Math.abs(oldQty) * oldAvg + quantity * priceCents) / Math.abs(newQty));
    } else {
      // Reducing, closing or flipping through zero
      const closedQty = Math.min(Math.abs(oldQty), quantity);
      realized = (priceCents - oldAvg) * closedQty * Math.sign(oldQty);
      if (newQty === 0) {
        event = 'close';
        newAvg = oldAvg;
      } else if (Math.sign(newQty) === Math.sign(oldQty)) {
        event = 'reduce';
        newAvg = oldAvg;
      } else {
        // Flip: the remainder opens a new position at this price
        event = 'adjustment';
        newAvg = priceCents;
      }
    }

    let positionId;
    if (!row) {
      const res = db.run(`
        INSERT INTO positions (
          account_id, instance_id, symbol, con_id, quantity, avg_entry_cents,
          unrealized_pnl_cents, realized_pnl_cents, accrued_costs_cents, opened_at, closed_at
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?)
      `, [accountId, instanceId, symbol, conId, newQty, newAvg, realized, now, newQty === 0 ? now : null]);
      positionId = res.lastInsertRowid;
    } else {
      positionId = row.id;
      const reopened = oldQty === 0 && newQty !== 0;
      db.run(`
        UPDATE positions
        SET quantity = ?, avg_entry_cents = ?, realized_pnl_cents = realized_pnl_cents + ?,
            opened_at = CASE WHEN ? THEN ? ELSE opened_at END,
            closed_at = CASE WHEN ? = 0 THEN ? ELSE NULL END,
            con_id = ?
        WHERE id = ?
      `, [newQty, newAvg, realized, reopened ? 1 : 0, now, newQty, now, conId, positionId]);
    }

    db.run(`
      INSERT INTO position_history (
        account_id, position_id, event_type, quantity_delta, price_cents,
        realized_pnl_cents, order_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `, [accountId, positionId, event, delta, priceCents, realized || null, orderId || null, now]);

    return {
      position: rowToPosition(db.queryOne('SELECT * FROM positions WHERE id = ?', [positionId])),
      event,
      realizedPnlCents: realized
    };
  });
}

/**
 * Position history for a position row.
 */
function getHistory(positionId) {
  return db.query('SELECT * FROM position_history WHERE position_id = ? ORDER BY id', [positionId]);
}

function reset() {
  // Stateless (database-backed). Kept for interface compatibility.
}

module.exports = {
  FLAT,
  getPosition,
  getAllPositions,
  applyFill,
  getHistory,
  reset
};
