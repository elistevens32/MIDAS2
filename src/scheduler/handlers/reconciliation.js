'use strict';

/**
 * Reconciliation Handlers - Phase 1 TIER 1 + TIER 2
 *
 * Handlers for position and order reconciliation.
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 */

const clock = require('../../core/clock');
const db = require('../../core/db');
const eventLog = require('../../core/event-log');

/**
 * Reconcile Positions - verify positions match IBKR.
 *
 * This handler reads current positions from the database and
 * will (when wired) compare against IBKR's position data.
 *
 * CRITICAL: This is a READ-ONLY operation. It does NOT place orders
 * to correct discrepancies. That would require MIDAS_NO_TRADE=false.
 */
async function positions(context) {
  const { timestamp } = context;

  console.log('[RECONCILE] Starting position reconciliation');

  // Query local positions
  const localPositions = db.query(`
    SELECT account_id, symbol, quantity, avg_entry_cents, opened_at
    FROM positions
    WHERE quantity != 0
    ORDER BY account_id, symbol
  `);

  const summary = {
    timestamp,
    localPositionCount: localPositions.length,
    accounts: new Set(localPositions.map(p => p.account_id)).size,
    symbols: new Set(localPositions.map(p => p.symbol)).size
  };

  console.log(`[RECONCILE] Found ${summary.localPositionCount} local positions`);
  console.log(`[RECONCILE] Across ${summary.accounts} accounts, ${summary.symbols} symbols`);

  // Log the reconciliation
  eventLog.logEvent('position_reconciliation', 'scheduler', {
    ...summary,
    positions: localPositions.map(p => ({
      account: p.account_id,
      symbol: p.symbol,
      quantity: p.quantity
    }))
  });

  // Update last reconciliation timestamp
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'last_position_reconciliation',
    JSON.stringify({
      timestamp,
      positionCount: summary.localPositionCount
    }),
    timestamp
  ]);

  // Future: request positions from IBKR and compare
  // const ibkrPositions = await connectionManager.requestPositions(accountId);
  // const discrepancies = comparePositions(localPositions, ibkrPositions);
  // if (discrepancies.length > 0) {
  //   eventLog.logEvent('position_discrepancy', 'reconciliation', { discrepancies });
  //   // Raise mode cause if significant
  // }

  return {
    success: true,
    positionCount: summary.localPositionCount
  };
}

/**
 * Post-Session Reconcile - comprehensive reconciliation after market close.
 *
 * Called at close+5m to perform full reconciliation against broker.
 * TIER 2 handler.
 */
async function postSessionReconcile(context) {
  const { timestamp } = context;

  console.log('[RECONCILE] Post-session reconciliation starting');

  // Query all accounts with positions
  const accounts = db.query(`
    SELECT DISTINCT account_id FROM positions WHERE quantity != 0
  `);

  // Query today's orders
  const today = new Date(timestamp);
  const startOfDay = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
    0, 0, 0, 0
  );

  const todaysOrders = db.query(`
    SELECT
      COUNT(*) as total,
      SUM(CASE WHEN status = 'filled' THEN 1 ELSE 0 END) as filled,
      SUM(CASE WHEN status IN ('submitted', 'pending') THEN 1 ELSE 0 END) as open
    FROM orders
    WHERE last_updated >= ?
  `, [startOfDay]);

  const summary = {
    timestamp,
    accountsWithPositions: accounts.length,
    todaysOrders: todaysOrders[0] || { total: 0, filled: 0, open: 0 }
  };

  // Warn if orders still open after close
  if (summary.todaysOrders.open > 0) {
    console.warn(`[RECONCILE] ${summary.todaysOrders.open} orders still open after session close`);
  }

  eventLog.logEvent('post_session_reconcile', 'scheduler', summary);

  // Store reconciliation result
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'post_session_reconcile',
    JSON.stringify(summary),
    timestamp
  ]);

  console.log(`[RECONCILE] Post-session complete: ${summary.accountsWithPositions} accounts, ${summary.todaysOrders.total} orders today`);
}

/**
 * Reconcile Orders - verify order states match IBKR.
 *
 * Called every 30 minutes during market hours to check for orphaned orders.
 * TIER 2 handler.
 */
async function orders(context) {
  const { timestamp } = context;

  console.log('[RECONCILE] Starting order reconciliation');

  // Query working orders (should be in sync with broker)
  const workingOrders = db.query(`
    SELECT id, symbol, action, quantity, status, perm_id, last_updated
    FROM orders
    WHERE status IN ('pending', 'submitted', 'presubmitted')
    ORDER BY last_updated DESC
  `);

  // Check for stale working orders (older than 1 hour)
  const staleThreshold = timestamp - (60 * 60 * 1000);
  const staleOrders = workingOrders.filter(o => o.last_updated < staleThreshold);

  const summary = {
    timestamp,
    workingCount: workingOrders.length,
    staleCount: staleOrders.length
  };

  if (staleOrders.length > 0) {
    console.warn(`[RECONCILE] ${staleOrders.length} stale working orders detected`);

    eventLog.logEvent('stale_orders_detected', 'reconciliation', {
      timestamp,
      orders: staleOrders.map(o => ({
        id: o.id,
        symbol: o.symbol,
        action: o.action,
        status: o.status,
        ageMinutes: Math.round((timestamp - o.last_updated) / 60000)
      }))
    });
  }

  eventLog.logEvent('order_reconciliation', 'scheduler', summary);

  // Store last reconciliation
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'last_order_reconciliation',
    JSON.stringify(summary),
    timestamp
  ]);

  // Future: query broker for order statuses and compare
}

module.exports = {
  positions,
  postSessionReconcile,
  orders
};
