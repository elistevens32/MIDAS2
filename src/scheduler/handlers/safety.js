'use strict';

/**
 * Safety task handlers (Hookup Plan V2, H1): watchdog and wind-down.
 */

const WATCHDOG_REPEAT_MS = 30000;
let secondPass = null;

/**
 * watchdog_check: every minute, plus a second pass 30 s later, so the
 * watchdog runs every 30 s on a minute-resolution scheduler.
 */
async function watchdogCheck(context = {}) {
  const watchdogWiring = require('../../safety/watchdog-wiring');
  const result = await watchdogWiring.runOnce();
  // Modifications IBKR never confirmed (Hookup H2.8): alert, unblock the order.
  const hookup = require('../../core/hookup');
  if (hookup.isEnabled('h2') && hookup.isEnabled('h2_modifications')) {
    result.modificationTimeouts = require('../../orders/replace-tracker').checkTimeouts().length;
  }
  if (!result.skipped && context.repeat !== false) {
    if (secondPass) clearTimeout(secondPass);
    secondPass = setTimeout(() => {
      secondPass = null;
      if (require('../../safety/shutdown').isShuttingDown()) return;
      watchdogWiring.runOnce().catch(err => console.error(`[WATCHDOG] second pass failed: ${err.message}`));
    }, WATCHDOG_REPEAT_MS);
    // Never keeps the process alive (shutdown, tests)
    if (secondPass.unref) secondPass.unref();
  }
  if (result.causesRaised && result.causesRaised.length > 0) {
    console.warn(`[WATCHDOG] ${result.causesRaised.map(c => c.detail).join('; ')}`);
  }
  return result;
}

const CHASE_INTERVAL_MS = 60 * 1000;

/**
 * chase_orders (every minute, Hookup H2.9): reprice unfilled entry limits
 * toward the market within the slippage cap, or cancel and abandon them.
 * Not while the instance may not open positions (reduce_only, wind_down):
 * then nothing is repriced (the entry blockers refuse it anyway).
 */
async function chaseOrders() {
  const hookup = require('../../core/hookup');
  if (!(hookup.isEnabled('h2') && hookup.isEnabled('h2_chaser'))) {
    return { skipped: true, reason: 'hookup.h2_chaser is off' };
  }
  const chaser = require('../../orders/chaser');
  const orderManager = require('../../orders/order-manager');
  const tradingModes = require('../../safety/trading-modes');
  const db = require('../../core/db');
  chaser.configure({ chaseIntervalMs: CHASE_INTERVAL_MS });

  const mayOpen = (order) => {
    try {
      return tradingModes.isActionAllowed('open', {
        id: order.instance_id, accountId: order.account_id, symbols: [order.symbol]
      }).allowed !== false;
    } catch (err) {
      return false;
    }
  };

  const results = chaser.chaseOnce({
    marketPrice: (conId) => orderManager.lastPriceCents(conId),
    modify: (clientOrderId, changes, reason) => {
      const order = orderManager.getOrder(clientOrderId);
      if (!mayOpen(order)) return { success: false, reason: 'entries_not_allowed' };
      return orderManager.modifyWorkingOrder(clientOrderId, changes, reason);
    },
    cancel: (order, reason) => {
      const children = db.query(
        `SELECT * FROM orders WHERE parent_id = ? AND account_id = ?
           AND status IN ('pending', 'submitted', 'presubmitted', 'chasing', 'unknown')`,
        [order.client_order_id, order.account_id]);
      orderManager.requestCancel(order.account_id, [order, ...children], reason);
    }
  });
  return { results, repriced: results.filter(r => r.action === 'reprice').length,
    abandoned: results.filter(r => r.action === 'abandon').length };
}

/**
 * wind_down_start (close-15m): no new entries; force flatten at close-3m.
 */
async function windDownStart() {
  return require('../../safety/wind-down-wiring').startEndOfDay();
}

/**
 * wind_down_tick (every minute): complete when flat, force flatten when the
 * grace period has expired.
 */
async function windDownTick() {
  return require('../../safety/wind-down-wiring').tick();
}

// ─────────────────────────────────────────────────────────────────────────
// Scheduled reconciliation (Hookup H1.7). The existing handlers in
// reconciliation.js only counted local rows; these compare with IBKR first,
// then run the old handler for its summary. Switch: hookup.h1_scheduled_reconcile.
// ─────────────────────────────────────────────────────────────────────────

function scheduledReconcileOn() {
  const hookup = require('../../core/hookup');
  return hookup.isEnabled('h1') && hookup.isEnabled('h1_scheduled_reconcile');
}

/**
 * For every account connected now: recovery of orders (statuses and fills
 * IBKR has that MIDAS missed), reconciliation of positions, protective-stop
 * check. A pass reopens the entry gate if it was closed (H1.10).
 */
async function reconcileWithIbkr(trigger) {
  const accountReadiness = require('../../startup/account-readiness');
  const results = [];
  for (const { accountId, ib } of accountReadiness.readyAccounts()) {
    const r = await accountReadiness.prepareAccount(accountId, ib, { trigger });
    results.push({
      accountId,
      passed: r.passed,
      orphans: r.recovery ? r.recovery.orphans : null,
      breaks: r.reconciliation.breaks ?? null,
      error: r.reconciliation.error || (r.recovery && r.recovery.error) || null,
      missingStops: r.protection ? r.protection.missing.length : null
    });
  }
  if (results.length === 0) console.warn(`[RECONCILE] ${trigger}: no account connected to IBKR; nothing compared`);
  return results;
}

function withIbkr(trigger, legacy) {
  return async function scheduledReconcile(context = {}) {
    let ibkr = null;
    if (scheduledReconcileOn()) ibkr = await reconcileWithIbkr(trigger);
    const local = await legacy(context);
    return { ibkr, local };
  };
}

const reconciliation = require('./reconciliation');
const reconcilePositions = withIbkr('scheduled', reconciliation.positions);
const reconcileOrders = withIbkr('scheduled_orders', reconciliation.orders);
const postSessionReconcile = withIbkr('post_session', reconciliation.postSessionReconcile);

module.exports = {
  chaseOrders,
  watchdogCheck,
  windDownStart,
  windDownTick,
  reconcilePositions,
  reconcileOrders,
  postSessionReconcile,
  reconcileWithIbkr
};
