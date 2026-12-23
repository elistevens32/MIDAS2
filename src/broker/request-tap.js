'use strict';

/**
 * Request tap (Hookup Plan V2, H4.8): every IBKR request MIDAS makes on a
 * supervisor's connection is tracked by broker/request-tracker until IBKR
 * answers, so a request IBKR never answers is noticed instead of hanging.
 *
 * Instead of changing each caller (reconciliation, account summary, bars,
 * contract details), the tap wraps the request methods on the IBApi instance
 * of each connection and listens for the matching "end" events:
 *
 *   reqPositions()             -> positionEnd
 *   reqAllOpenOrders() / reqOpenOrders() -> openOrderEnd
 *   reqAccountSummary(reqId)   -> accountSummaryEnd(reqId)
 *   reqContractDetails(reqId)  -> contractDetailsEnd(reqId)
 *   reqHistoricalData(reqId)   -> historicalData(reqId, 'finished...') or
 *                                 historicalDataUpdate(reqId)
 *   reqExecutions(reqId)       -> execDetailsEnd(reqId)
 *   error(err, code, reqId)    -> that request failed (answered, not hung)
 *
 * Timeouts come from request-tracker's DEFAULT_TIMEOUTS (15 s; historical
 * data 60 s). A timeout raises a warning alert; a disconnect clears the
 * pending requests (the reconnect path re-requests what it needs).
 */

const { EventName } = require('@stoqey/ib');
const { RequestTracker, RequestType } = require('./request-tracker');

const trackers = new Map(); // accountId -> RequestTracker
const tapped = new WeakSet();

const WRAPS = [
  { method: 'reqPositions', type: RequestType.POSITIONS, key: () => 'positions' },
  { method: 'reqAllOpenOrders', type: RequestType.OPEN_ORDERS, key: () => 'openOrders' },
  { method: 'reqOpenOrders', type: RequestType.OPEN_ORDERS, key: () => 'openOrders' },
  { method: 'reqAccountSummary', type: RequestType.ACCOUNT_SUMMARY, key: (args) => args[0] },
  { method: 'reqContractDetails', type: RequestType.CONTRACT_DETAILS, key: (args) => args[0] },
  { method: 'reqHistoricalData', type: RequestType.HISTORICAL_DATA, key: (args) => args[0] },
  { method: 'reqExecutions', type: RequestType.EXECUTIONS, key: (args) => args[0] }
];

function symbolOf(args) {
  const c = args.find(a => a && typeof a === 'object' && (a.symbol || a.localSymbol));
  return c ? (c.symbol || c.localSymbol) : undefined;
}

/**
 * Tap one IBApi instance.
 *
 * @param {object} ib - IBApi (or a fake with the same methods / events)
 * @param {RequestTracker} tracker
 */
function tapApi(ib, tracker) {
  if (!ib || tapped.has(ib)) return;
  tapped.add(ib);

  for (const w of WRAPS) {
    const original = ib[w.method];
    if (typeof original !== 'function') continue;
    ib[w.method] = function tappedRequest(...args) {
      const key = w.key(args);
      if (key !== undefined && key !== null) {
        if (tracker.getRequest(key)) tracker.cancelRequest(key, 'requested again');
        tracker.startRequest(key, w.type, { method: w.method, symbol: symbolOf(args) });
      }
      return original.apply(this, args);
    };
  }

  const complete = (key) => { if (tracker.getRequest(key)) tracker.completeRequest(key); };
  ib.on(EventName.positionEnd, () => complete('positions'));
  ib.on(EventName.openOrderEnd, () => complete('openOrders'));
  ib.on(EventName.accountSummaryEnd, (reqId) => complete(reqId));
  ib.on(EventName.contractDetailsEnd, (reqId) => complete(reqId));
  ib.on(EventName.execDetailsEnd, (reqId) => complete(reqId));
  ib.on(EventName.historicalData, (reqId, time) => {
    if (typeof time === 'string' && time.startsWith('finished')) complete(reqId);
  });
  ib.on(EventName.historicalDataUpdate, (reqId) => complete(reqId));
  ib.on(EventName.error, (err, code, reqId) => {
    if (typeof reqId === 'number' && reqId >= 0 && tracker.getRequest(reqId)) {
      tracker.failRequest(reqId, { message: err && err.message ? err.message : String(err), code });
    }
  });
}

/**
 * Track the requests made on one supervisor's connections.
 *
 * @param {string} accountId
 * @param {EventEmitter} supervisor - has .ib after 'connected'
 * @param {object} [handlers] - { onTimeout({accountId, type, timeoutMs, metadata}) }
 * @returns {RequestTracker}
 */
function watchSupervisor(accountId, supervisor, handlers = {}) {
  let tracker = trackers.get(accountId);
  if (tracker) return tracker;
  tracker = new RequestTracker({ accountId });
  trackers.set(accountId, tracker);
  tracker.on('requestTimeout', (e) => {
    if (handlers.onTimeout) handlers.onTimeout({ accountId, ...e });
  });
  tracker.start();

  const tapCurrent = () => tapApi(supervisor.ib, tracker);
  supervisor.on('connected', tapCurrent);
  supervisor.on('disconnected', () => {
    if (tracker.getPendingCount() > 0) tracker.clearAll('connection lost');
  });
  tapCurrent();
  return tracker;
}

function getStatus() {
  const out = {};
  for (const [accountId, t] of trackers) out[accountId] = { pending: t.getPendingCount(), metrics: t.getMetrics() };
  return out;
}

/** Run every tracker's timeout check now (tests; the trackers also check every second). */
function _checkNow() {
  for (const t of trackers.values()) t._checkTimeouts();
}

function stopAll() {
  for (const t of trackers.values()) t.stop();
  trackers.clear();
}

module.exports = { tapApi, watchSupervisor, getStatus, stopAll, _checkNow };
