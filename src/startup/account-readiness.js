'use strict';

/**
 * Account readiness after every connect (startup and reconnect).
 *
 * Hookup Plan V2, H1.1: crash recovery runs BEFORE reconciliation.
 *
 *   1. Ask IBKR for all open orders and today's executions. Both answers flow
 *      through the event dispatcher to the order manager as well, so order
 *      statuses and fills MIDAS missed while it was down (or disconnected)
 *      are applied before anything is compared.
 *   2. crashRecovery.performRecovery() with a resolver: every in-flight
 *      journal entry is checked against IBKR. An order that is still open is
 *      alive; one that filled or was cancelled is closed in the journal; one
 *      IBKR no longer knows is cancelled locally. Only entries that cannot be
 *      checked (IBKR did not answer) are orphans: marked unknown, alerted.
 *   3. Reconciliation of positions (safety/startup-reconciliation).
 *
 * The result says whether the account passed (recovery without orphans and a
 * successful reconciliation). H1.10 uses it to open the entry gate.
 *
 * Switch: hookup.h1 / hookup.h1_crash_recovery in config/system.yaml. When
 * off, only reconciliation runs (the behaviour before H1).
 */

const db = require('../core/db');
const clock = require('../core/clock');
const hookup = require('../core/hookup');
const crashRecovery = require('../safety/crash-recovery');
const startupReconciliation = require('../safety/startup-reconciliation');
const { dispatcher, EventType } = require('../broker/event-dispatcher');

const DEFAULT_TIMEOUT_MS = 15000;

// ─────────────────────────────────────────────────────────────────────────
// Entry gate (Hookup H1.10): per account, closed until crash recovery and
// reconciliation have both passed. Enforced by the order gateway as the
// entry blocker 'startup_gate'; exits, protective orders and cancels pass.
// An account the orchestrator never closed (tests, scripts) is open.
// ─────────────────────────────────────────────────────────────────────────
const gates = new Map(); // accountId -> { open, reason, since }
let blockerInstalled = false;

function installGateBlocker() {
  if (blockerInstalled) return;
  require('../broker/order-gateway').addEntryBlocker('startup_gate', (accountId) => {
    if (!isOn('entry_gate')) return null;
    const g = gates.get(accountId);
    return g && !g.open ? g.reason : null;
  });
  blockerInstalled = true;
}

function closeGate(accountId, reason) {
  installGateBlocker();
  const prev = gates.get(accountId);
  gates.set(accountId, { open: false, reason, since: clock.now() });
  if (!prev || prev.open) console.warn(`[Gate:${accountId}] entries CLOSED: ${reason}`);
}

function openGate(accountId, reason) {
  installGateBlocker();
  const prev = gates.get(accountId);
  gates.set(accountId, { open: true, reason, since: clock.now() });
  if (prev && !prev.open) console.log(`[Gate:${accountId}] entries OPEN: ${reason}`);
}

function getGate(accountId) {
  const g = gates.get(accountId);
  return g ? { ...g } : { open: true, reason: 'never closed', since: null };
}

function resetGates() {
  gates.clear();
  if (blockerInstalled) require('../broker/order-gateway').removeEntryBlocker('startup_gate');
  blockerInstalled = false;
}
// Request ids for reqExecutions; kept away from market-data request ids.
let nextExecReqId = 9100000;

const LOCAL_TO_JOURNAL = Object.freeze({
  filled: 'filled',
  cancelled: 'cancelled',
  rejected: 'rejected',
  inactive: 'rejected'
});

function isOn(step) {
  return hookup.isEnabled('h1') && hookup.isEnabled(`h1_${step}`);
}

/**
 * Today's executions for an account (IBKR reqExecutions). The order manager
 * sees the same execDetails events and applies any it has not recorded.
 */
function fetchExecutions(accountId, ib, timeoutMs) {
  const reqId = nextExecReqId++;
  return new Promise((resolve, reject) => {
    const items = [];
    const onItem = (e) => { if (e.reqId === reqId || e.reqId == null) items.push(e); };
    const onEnd = (e) => {
      if (e && e.reqId != null && e.reqId !== reqId) return;
      cleanup();
      resolve(items);
    };
    const cleanup = () => {
      clearTimeout(timer);
      dispatcher.off(accountId, EventType.EXEC_DETAILS, onItem);
      dispatcher.off(accountId, EventType.EXEC_DETAILS_END, onEnd);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out after ${timeoutMs}ms waiting for execDetailsEnd`));
    }, timeoutMs);
    dispatcher.on(accountId, EventType.EXEC_DETAILS, onItem);
    dispatcher.on(accountId, EventType.EXEC_DETAILS_END, onEnd);
    try {
      ib.reqExecutions(reqId, { acctCode: accountId });
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}

/**
 * Index IBKR's open orders by orderRef (our client order id) and order id.
 */
function indexOpenOrders(accountId, events) {
  const DONE = new Set(['Filled', 'Cancelled', 'ApiCancelled', 'Inactive']);
  const byRef = new Map();
  const byId = new Map();
  for (const e of events) {
    const order = e.order || {};
    if (order.account && order.account !== accountId) continue;
    const status = e.orderState && e.orderState.status;
    if (status && DONE.has(status)) continue;
    if (order.orderRef) byRef.set(order.orderRef, e);
    if (e.orderId != null) byId.set(Number(e.orderId), e);
  }
  return { byRef, byId };
}

function setLocalStatus(order, status, reason) {
  // Through the order state machine (H2.1) like every status change
  const r = require('../orders/order-manager').setStatus(order, status, 'crash_recovery');
  if (r.success) {
    db.run('UPDATE orders SET reject_reason = COALESCE(?, reject_reason), last_updated = ? WHERE id = ?',
      [reason, clock.now(), order.id]);
  }
  return r;
}

/**
 * Decide what happened to one in-flight journal entry. Called after IBKR's
 * open orders and executions have been replayed into the order manager.
 */
function resolveEntry(accountId, entry, open) {
  const order = db.queryOne('SELECT * FROM orders WHERE client_order_id = ?', [entry.client_order_id]);

  if (!order) {
    // The order row is written before anything is sent (order-manager.submit),
    // so a journal entry without a row never reached IBKR.
    return { outcome: 'rejected', detail: 'never sent: no order row (stopped before submission)' };
  }

  if (LOCAL_TO_JOURNAL[order.status]) {
    return { outcome: LOCAL_TO_JOURNAL[order.status], detail: `order is ${order.status}` };
  }

  const live = open.byRef.get(order.client_order_id) ||
    (order.broker_order_id != null ? open.byId.get(Number(order.broker_order_id)) : null);
  if (live) return { outcome: 'submitted', detail: 'open at IBKR' };

  if (order.broker_order_id == null) {
    setLocalStatus(order, 'rejected', 'never sent to IBKR (crash recovery)');
    return { outcome: 'rejected', detail: 'never sent: no IBKR order id' };
  }

  // Sent, not open at IBKR, and no execution today finished it: IBKR
  // cancelled or expired it while MIDAS was not listening.
  setLocalStatus(order, 'cancelled', 'not open at IBKR after reconnect (crash recovery)');
  return { outcome: order.filled_quantity > 0 ? 'cancelled' : 'expired', detail: 'not open at IBKR' };
}

/**
 * Crash recovery for one account against IBKR. Never throws.
 *
 * @returns {Promise<Object>} { ok, orphans, resolved, executions, error? }
 */
async function recoverAccount(accountId, ib, { trigger = 'startup', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const tag = `[Recovery:${accountId}]`;
  let openEvents;
  let executions;
  try {
    openEvents = await startupReconciliation.collectUntilEnd(
      accountId, EventType.OPEN_ORDER, EventType.OPEN_ORDER_END,
      () => ib.reqAllOpenOrders(), timeoutMs
    );
    executions = await fetchExecutions(accountId, ib, timeoutMs);
  } catch (err) {
    if (trigger !== 'startup' && trigger !== 'reconnect') {
      // A scheduled check that cannot read IBKR proves nothing either way:
      // leave the journal alone (no orphan alarms for live stops).
      console.warn(`${tag} ${trigger}: could not read IBKR orders (${err.message}); skipped`);
      return { ok: false, trigger, orphans: 0, resolved: [], error: err.message, skipped: true };
    }
    // Cannot compare with IBKR: every in-flight entry stays ambiguous.
    const r = crashRecovery.performRecovery({ accountId });
    console.error(`${tag} ${trigger}: could not read IBKR orders (${err.message}); ${r.orphansFound} orphan(s)`);
    // With nothing in flight there is nothing to resolve: still a pass.
    return { ok: r.orphansFound === 0, trigger, orphans: r.orphansFound, resolved: [], error: err.message };
  }

  const open = indexOpenOrders(accountId, openEvents);
  const r = crashRecovery.performRecovery({
    accountId,
    resolve: (entry) => resolveEntry(accountId, entry, open)
  });

  const closed = r.resolved.filter(x => x.outcome !== 'submitted');
  if (r.orphansFound > 0) {
    console.error(`${tag} ${trigger}: ${r.orphansFound} ORPHAN order(s) could not be resolved; entries stay blocked`);
  } else if (closed.length > 0) {
    console.log(`${tag} ${trigger}: resolved ${closed.length} order(s) from IBKR (` +
      closed.map(x => `${x.clientOrderId}=${x.outcome}`).join(', ') + ')');
  }
  return {
    ok: r.orphansFound === 0,
    trigger,
    orphans: r.orphansFound,
    resolved: r.resolved,
    executions: executions.length,
    openOrders: openEvents.length
  };
}

/**
 * Break classifiers for reconciliation. None were registered before Hookup
 * H1.6, so every difference was genuine. 'expected' claims a difference that
 * a fill MIDAS just booked explains (safety/expectations). Switch:
 * hookup.h1_expectations.
 */
function ensureClassifiers() {
  if (!isOn('expectations')) return;
  const breakClassifier = require('../safety/break-classifier');
  if (breakClassifier.getClassifiers().some(c => c.name === 'expected')) return;
  breakClassifier.registerClassifier(require('../safety/classifiers/expected'));
}

/**
 * Everything that must pass before an account may open positions:
 * crash recovery (if switched on), then reconciliation.
 *
 * @returns {Promise<Object>} { passed, recovery, reconciliation }
 */
async function prepareAccount(accountId, ib, { trigger = 'startup', timeoutMs } = {}) {
  ensureClassifiers();
  // A fresh connection: no entries until this check has passed.
  const freshConnection = trigger === 'startup' || trigger === 'reconnect';
  if (freshConnection && isOn('entry_gate')) closeGate(accountId, `${trigger}: crash recovery and reconciliation running`);
  let recovery = null;
  if (isOn('crash_recovery')) {
    recovery = await recoverAccount(accountId, ib, { trigger, timeoutMs });
  }
  // Modifications in flight when MIDAS stopped or the connection dropped
  // (Hookup H2.8): alert and close them; IBKR's openOrder replay and
  // reconciliation tell what the orders really are.
  let modifications = null;
  if (freshConnection && hookup.isEnabled('h2') && hookup.isEnabled('h2_modifications')) {
    modifications = require('../orders/replace-tracker').checkUnresolvedOnStartup({ accountId, resolve: true }).length;
  }
  const reconciliation = await startupReconciliation.reconcileAccount(accountId, ib, { trigger, timeoutMs });
  const protection = isOn('protective_check') ? verifyProtection(accountId) : null;
  const passed = (!recovery || recovery.ok) && reconciliation.ok;
  if (isOn('entry_gate')) {
    if (passed) {
      openGate(accountId, `${trigger}: crash recovery and reconciliation passed`);
    } else if (freshConnection || !getGate(accountId).open) {
      const why = recovery && !recovery.ok
        ? `${recovery.orphans} orphan order(s)${recovery.error ? ` (${recovery.error})` : ''}`
        : `reconciliation failed (${reconciliation.error || 'unknown'})`;
      closeGate(accountId, `${trigger}: ${why}; retried by the next scheduled reconciliation or reconnect`);
    }
  }
  return { accountId, trigger, passed, recovery, modifications, reconciliation, protection, gate: getGate(accountId) };
}

/**
 * Every open position of this account must still have a working protective
 * stop (Hookup H1.7, tif.verifyOvernightPositions). Runs after recovery, so
 * local order statuses already reflect what IBKR reported. A missing stop
 * raises naked_position through the policy (reduce_only for the account).
 *
 * @returns {{ ok: boolean, missing: Array }}
 */
function verifyProtection(accountId) {
  const tif = require('../orders/tif');
  const r = tif.verifyOvernightPositions();
  const missing = (r.issues || []).filter(i => {
    const p = db.queryOne('SELECT account_id FROM positions WHERE id = ?', [i.positionId]);
    return p && p.account_id === accountId;
  });
  if (missing.length > 0) {
    require('../safety/trading-mode-policy').applyPolicy({
      detectorId: 'naked_position',
      resource: accountId,
      sourceModule: 'account-readiness',
      detail: `${missing.length} open position(s) without a working stop after reconnect: ` +
        missing.map(m => `${m.symbol} ${m.quantity}`).join(', '),
      clearCondition: 'Every open position has a working stop (watchdog clears it)'
    });
    console.error(`[Readiness:${accountId}] ${missing.length} position(s) WITHOUT a protective stop`);
  }
  return { ok: missing.length === 0, missing };
}

/**
 * Accounts whose IBKR connection is ready now: [{ accountId, ib }].
 * Tests replace the source with setReadyAccountsProvider().
 */
let readyAccountsProvider = null;

function setReadyAccountsProvider(fn) {
  readyAccountsProvider = fn;
}

function readyAccounts() {
  if (readyAccountsProvider) return readyAccountsProvider();
  const out = [];
  let adapters;
  try {
    adapters = require('../broker/adapter-registry').getAllAdapters();
  } catch (err) {
    return out;
  }
  for (const [accountId, adapter] of adapters) {
    const sup = adapter && adapter.supervisor;
    if (!sup || !sup.ib) continue;
    const ready = sup.connectionManager && typeof sup.connectionManager.isReady === 'function'
      ? sup.connectionManager.isReady() : false;
    if (ready) out.push({ accountId, ib: sup.ib });
  }
  return out;
}

module.exports = {
  prepareAccount,
  closeGate,
  openGate,
  getGate,
  resetGates,
  ensureClassifiers,
  verifyProtection,
  readyAccounts,
  setReadyAccountsProvider,
  recoverAccount,
  resolveEntry,
  fetchExecutions,
  isOn,
  DEFAULT_TIMEOUT_MS
};
