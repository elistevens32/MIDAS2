'use strict';

/**
 * Watchdog wiring (Hookup Plan V2, H1.3).
 *
 * Gives safety/watchdog its data and sends its findings through the
 * trading-mode policy (H1.5). Run by the recurring task 'watchdog_check'
 * (every minute, and again 30 s later: a 30 s cadence).
 *
 * Checks wired:
 *   naked positions   - an open MIDAS position with no working stop and no
 *                       working exit order, older than the 10 s grace period.
 *                       Policy naked_position (reduce_only for that account,
 *                       config/trading-mode-policy.yaml). Cleared here again
 *                       once the account has no naked position.
 *   in-flight timeout - an order sent to IBKR and not acknowledged for 2 min
 *                       (alert only).
 * Not wired on purpose (no double counting): connection state is owned by
 * the connection supervisor and H0's connectivity events (connection_lost);
 * stale market data is owned by data/staleness (H5, stale_market_data).
 *
 * Switch: hookup.h1_watchdog.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const hookup = require('../core/hookup');
const watchdog = require('./watchdog');
const policy = require('./trading-mode-policy');
const enforcer = require('../triage/enforcer');

const NAKED_CAUSE = 'naked_position';
let wired = false;

function enabled() {
  return hookup.isEnabled('h1') && hookup.isEnabled('h1_watchdog');
}

function positionKey(accountId, instanceId, conId) {
  return `${accountId}:${instanceId}:${conId}`;
}

function getPositions() {
  return db.query(`
    SELECT account_id, instance_id, symbol, con_id, quantity, opened_at
    FROM positions WHERE closed_at IS NULL AND quantity != 0
  `).map(p => ({
    accountId: p.account_id,
    symbol: p.symbol,
    quantity: p.quantity,
    openedAt: p.opened_at,
    entryOrderId: positionKey(p.account_id, p.instance_id, p.con_id)
  }));
}

/**
 * Orders that protect or are closing a position: working stops, and working
 * exit orders (an exit in progress is not a naked position).
 */
function getProtectingOrders() {
  return db.query(`
    SELECT account_id, instance_id, symbol, con_id, order_type, is_protective, is_exit
    FROM orders
    WHERE status IN ('pending', 'submitted', 'presubmitted', 'chasing')
      AND ((COALESCE(is_protective, 0) = 1 AND order_type IN ('STP', 'STP LMT', 'TRAIL'))
           OR COALESCE(is_exit, 0) = 1)
  `).map(o => ({
    symbol: o.symbol,
    parentId: positionKey(o.account_id, o.instance_id, o.con_id)
  }));
}

function getUnacknowledged() {
  return db.query(
    'SELECT client_order_id, submitted_at FROM order_journal WHERE in_flight = 1 AND outcome IS NULL'
  ).map(r => ({ clientOrderId: r.client_order_id, submittedAt: r.submitted_at }));
}

function raiseCause(cause) {
  const resources = cause.resources && cause.resources.length ? cause.resources : [null];
  for (const resource of resources) {
    policy.applyPolicy({
      detectorId: cause.causeId,
      detail: cause.detail,
      resource,
      sourceModule: 'watchdog',
      clearCondition: 'Every open position has a working stop (watchdog clears it)'
    });
  }
}

function wire() {
  if (wired) return false;
  watchdog.init({
    getPositions,
    getBracketOrders: getProtectingOrders,
    getInFlightOrders: getUnacknowledged,
    raiseCause
  });
  wired = true;
  return true;
}

/**
 * Clear naked_position for accounts that no longer have a naked position.
 */
function clearResolved(results) {
  const naked = results.checks && results.checks.naked_position;
  if (!naked || naked.skipped || naked.error) return [];
  const stillNaked = new Set((naked.nakedPositions || []).map(p => p.accountId));
  const cleared = [];
  for (const c of enforcer.getActiveCauses({ causeKey: NAKED_CAUSE }) || []) {
    const accountId = c.account_id || c.resource || null;
    if (c.cause_key !== NAKED_CAUSE) continue;
    if (accountId && stillNaked.has(accountId)) continue;
    if (!accountId && stillNaked.size > 0) continue;
    const r = enforcer.clearModeCause(NAKED_CAUSE, {
      resource: c.resource,
      clearedBy: 'system:watchdog',
      reason: 'every open position has a working stop again'
    });
    if (r && r.wasCleared) cleared.push(accountId);
  }
  return cleared;
}

/**
 * One watchdog pass. Used by the 'watchdog_check' task.
 */
async function runOnce() {
  if (!enabled()) return { skipped: true, reason: 'hookup.h1_watchdog is off' };
  wire();
  const results = await watchdog.runChecks();
  results.cleared = clearResolved(results);
  return results;
}

function reset() {
  wired = false;
  watchdog.reset();
}

module.exports = { wire, runOnce, reset, enabled, getPositions, getProtectingOrders, getUnacknowledged };
