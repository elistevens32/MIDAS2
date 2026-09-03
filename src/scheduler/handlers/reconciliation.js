'use strict';

/**
 * Reconciliation Handlers - Phase 1 TIER 1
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

module.exports = {
  positions
};
