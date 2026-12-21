'use strict';

/**
 * Wire the kill switch to the real order path.
 *
 * Until now kill-switch.init() was never called, so every step recorded
 * "no_callback" as success and /kill replied "All positions flattened" while
 * doing nothing. These callbacks act on every enabled account through the
 * order manager and order gateway (so cancels always go out; closing orders
 * obey MIDAS_NO_TRADE and the paper-only guard, and a blocked close makes the
 * kill switch FAIL rather than report success).
 */

const db = require('../core/db');
const killSwitch = require('./kill-switch');

let wired = false;

function enabledAccounts() {
  return db.query("SELECT id FROM accounts WHERE enabled = 1 AND id != 'MIGRATION_PLACEHOLDER'").map(r => r.id);
}

function wire() {
  const orderManager = require('../orders/order-manager');
  const positionTracker = require('../positions/tracker');

  killSwitch.init({
    cancelChildren: async () => {
      const results = {};
      for (const accountId of enabledAccounts()) {
        results[accountId] = orderManager.cancelAllWorking(accountId, 'kill_switch').requested.length;
      }
      return results;
    },
    getCancelStatus: async () => {
      const pending = enabledAccounts()
        .reduce((n, accountId) => n + orderManager.getWorkingOrders({ accountId }).length, 0);
      return { confirmed: pending === 0, pending };
    },
    flattenPositions: async () => {
      const results = {};
      for (const accountId of enabledAccounts()) {
        results[accountId] = orderManager.closeAllPositions(accountId, 'kill_switch');
        const failed = results[accountId].filter(r => !r.submitted);
        if (failed.length > 0) {
          throw new Error(`close orders not sent on ${accountId}: ${failed.map(f => f.reason + (f.error ? ' (' + f.error + ')' : '')).join('; ')}`);
        }
      }
      return results;
    },
    getPositions: async () => positionTracker.getAllPositions()
  });
  wired = true;
  return true;
}

function isWired() {
  return wired;
}

module.exports = { wire, isWired };
