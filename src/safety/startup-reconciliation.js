'use strict';

/**
 * Broker reconciliation on connect (startup and every reconnect).
 *
 * Added 2026-12-22. Before this, startup step 9 only logged "skipped": MIDAS
 * never compared its own position records with IBKR, so after a restart or a
 * Gateway drop it could trade on positions that did not match the broker.
 *
 * What it does, per account, whenever that account's connection is READY:
 *   1. Ask IBKR for positions (reqPositions) and open orders (reqAllOpenOrders).
 *   2. Read MIDAS's open positions for the account from the positions table.
 *   3. Run reconciler.checkPositions (working orders widen the allowed range).
 *   4. Record the run; send each break through break-classifier, which records
 *      it and, for a genuine break, raises genuine_reconciliation_break for the
 *      ACCOUNT (registry RECON-008: reduce_only, account scope).
 *
 * The broker is truth: local state is never changed here (Standing Constraint #13).
 * A failure to fetch from IBKR is logged and recorded, never thrown into startup.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const reconciler = require('./reconciler');
const breakClassifier = require('./break-classifier');
const { dispatcher, EventType } = require('../broker/event-dispatcher');

const DEFAULT_TIMEOUT_MS = 15000;

/**
 * Collect events of one type until the matching *End event, then resolve.
 */
function collectUntilEnd(accountId, eventType, endType, request, timeoutMs) {
  return new Promise((resolve, reject) => {
    const items = [];
    const onItem = (event) => items.push(event);
    const cleanup = () => {
      clearTimeout(timer);
      dispatcher.off(accountId, eventType, onItem);
      dispatcher.off(accountId, endType, onEnd);
    };
    const onEnd = () => { cleanup(); resolve(items); };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`timed out after ${timeoutMs}ms waiting for ${endType}`));
    }, timeoutMs);

    dispatcher.on(accountId, eventType, onItem);
    dispatcher.on(accountId, endType, onEnd);
    try {
      request();
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}

/**
 * Fetch positions and open orders for one account from IBKR.
 *
 * @returns {{ positions: Array<{conId, symbol, quantity}>, workingOrders: Object }}
 */
async function fetchBrokerState(accountId, ib, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const positionEvents = await collectUntilEnd(
    accountId, EventType.POSITION, EventType.POSITION_END,
    () => ib.reqPositions(), timeoutMs
  );
  try { ib.cancelPositions(); } catch (e) { /* subscription may already be closed */ }

  const positions = positionEvents
    .filter(e => !e.account || e.account === accountId)
    .map(e => ({
      conId: e.contract && e.contract.conId,
      symbol: e.contract && e.contract.symbol,
      quantity: Number(e.position) || 0
    }))
    .filter(p => p.conId != null);

  const orderEvents = await collectUntilEnd(
    accountId, EventType.OPEN_ORDER, EventType.OPEN_ORDER_END,
    () => ib.reqAllOpenOrders(), timeoutMs
  );

  // Working orders by conId: remaining quantity of orders still able to fill.
  const DONE = new Set(['Filled', 'Cancelled', 'ApiCancelled', 'Inactive']);
  const workingOrders = {};
  for (const e of orderEvents) {
    const order = e.order || {};
    const conId = e.contract && e.contract.conId;
    if (conId == null) continue;
    if (order.account && order.account !== accountId) continue;
    const status = e.orderState && e.orderState.status;
    if (status && DONE.has(status)) continue;
    const qty = Math.abs(Number(order.totalQuantity) || 0) - Math.abs(Number(order.filledQuantity) || 0);
    if (qty <= 0) continue;
    const w = workingOrders[conId] || (workingOrders[conId] = { buyQty: 0, sellQty: 0 });
    if (String(order.action).toUpperCase() === 'BUY') w.buyQty += qty; else w.sellQty += qty;
  }

  return { positions, workingOrders, openOrderCount: orderEvents.length };
}

/**
 * MIDAS's open positions for an account, summed per contract across instances
 * (IBKR reports one net position per contract per account).
 */
function getLocalPositions(accountId) {
  return db.query(`
    SELECT con_id, MAX(symbol) AS symbol, SUM(quantity) AS quantity
    FROM positions
    WHERE account_id = ? AND closed_at IS NULL
    GROUP BY con_id
    HAVING SUM(quantity) != 0
  `, [accountId]);
}

/**
 * Reconcile one account against IBKR. Never throws.
 *
 * @param {string} accountId
 * @param {Object} ib - connected IBApi client for this account
 * @param {Object} [options]
 * @param {string} [options.trigger] - 'startup' | 'reconnect' (for logs)
 * @param {number} [options.timeoutMs]
 * @returns {Promise<Object>} { ok, accountId, breaks, error? }
 */
async function reconcileAccount(accountId, ib, { trigger = 'startup', timeoutMs } = {}) {
  const tag = `[Reconcile:${accountId}]`;
  try {
    const broker = await fetchBrokerState(accountId, ib, { timeoutMs });
    const localPositions = getLocalPositions(accountId);

    const result = reconciler.runAllChecks({
      accountId,
      positions: {
        brokerPositions: broker.positions,
        localPositions,
        workingOrders: broker.workingOrders
      }
    });

    const processed = result.allBreaks.map(brk => breakClassifier.processBreak(brk));

    reconciler.completeReconciliation(result.reconciliationId, {
      outcome: result.totalBreaks === 0 ? 'clean' : 'breaks_found',
      detail: {
        trigger,
        brokerPositions: broker.positions,
        localPositions,
        openOrders: broker.openOrderCount,
        breaks: processed.map(p => ({ breakId: p.breakId, classification: p.classification, action: p.action }))
      }
    });

    const brokerSummary = broker.positions.filter(p => p.quantity !== 0)
      .map(p => `${p.symbol || p.conId} ${p.quantity}`).join(', ') || 'flat';
    if (result.totalBreaks === 0) {
      console.log(`${tag} ${trigger}: clean. IBKR positions: ${brokerSummary}; MIDAS positions: ${localPositions.length}; open orders: ${broker.openOrderCount}`);
    } else {
      console.error(`${tag} ${trigger}: ${result.totalBreaks} BREAK(S). IBKR: ${brokerSummary}; MIDAS: ` +
        (localPositions.map(p => `${p.symbol || p.con_id} ${p.quantity}`).join(', ') || 'flat'));
      for (const p of processed) {
        console.error(`${tag}   break #${p.breakId}: ${p.classification} -> ${p.action}`);
      }
    }

    return { ok: true, accountId, trigger, breaks: result.totalBreaks, processed, brokerPositions: broker.positions, localPositions };
  } catch (err) {
    console.error(`${tag} ${trigger}: reconciliation FAILED: ${err.message}`);
    try {
      const id = reconciler.recordReconciliation({ accountId, startedAt: clock.now(), breaksFound: 0 });
      reconciler.completeReconciliation(id, { outcome: 'failed', detail: { trigger, error: err.message } });
    } catch (e) { /* recording is best effort */ }
    return { ok: false, accountId, trigger, error: err.message };
  }
}

module.exports = {
  reconcileAccount,
  fetchBrokerState,
  collectUntilEnd,
  getLocalPositions,
  DEFAULT_TIMEOUT_MS
};
