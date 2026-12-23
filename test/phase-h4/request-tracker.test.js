'use strict';

/**
 * H4.8 Request tracker: requests made on a supervisor's IBApi are tracked until
 * IBKR answers; one never answered alerts; an error answer is not a hang; a
 * disconnect clears pending requests; a new connection is tapped too.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const { EventName } = require('@stoqey/ib');
const { freshDb } = require('../helpers/h4-db');
const clock = require('../../src/core/clock');
const h4 = require('../../src/startup/h4-wiring');
const notifications = require('../../src/notifications');
const settingsLoader = require('../../src/notifications/settings');
const requestTap = require('../../src/broker/request-tap');
const hookup = require('../../src/core/hookup');

function fakeIb() {
  const ib = new EventEmitter();
  ib.calls = [];
  for (const m of ['reqPositions', 'reqAllOpenOrders', 'reqContractDetails', 'reqHistoricalData', 'reqAccountSummary', 'reqExecutions']) {
    ib[m] = function (...args) { this.calls.push(m); };
  }
  return ib;
}

let sup;
let db;
const T0 = Date.UTC(2026, 11, 22, 18, 0);

before(() => {
  db = freshDb();
  h4._reset();
  notifications.reset();
  process.env.MIDAS_HOOKUP_H4_PROBE = 'false';
  hookup._reset();
  h4.start({ settings: settingsLoader.load({ env: {} }), noPolling: true });
  notifications.stop();
  clock.setTestTime(T0);
  sup = new EventEmitter();
  sup.isReady = () => true;
  sup.ib = fakeIb();
  h4.attachSupervisors([{ accountId: 'DUTEST1', adapter: { supervisor: sup } }]);
});

after(() => {
  delete process.env.MIDAS_HOOKUP_H4_PROBE;
  hookup._reset();
  clock.resetToLive();
  h4._reset();
  notifications.reset();
});

function pending() {
  return requestTap.getStatus().DUTEST1.pending;
}

test('answered requests are completed and still reach IBKR', () => {
  sup.ib.reqPositions();
  sup.ib.reqContractDetails(7, { symbol: 'SPY' });
  sup.ib.reqHistoricalData(8, { symbol: 'SPY' }, '', '1 D', '1 min', 'TRADES', 1, 1, true);
  assert.deepStrictEqual(sup.ib.calls, ['reqPositions', 'reqContractDetails', 'reqHistoricalData']);
  assert.strictEqual(pending(), 3);
  sup.ib.emit(EventName.positionEnd);
  sup.ib.emit(EventName.contractDetailsEnd, 7);
  sup.ib.emit(EventName.historicalData, 8, 'finished-20261222-20261222', -1, -1, -1, -1, -1, -1, -1);
  assert.strictEqual(pending(), 0);
  assert.strictEqual(requestTap.getStatus().DUTEST1.metrics.requestsCompleted, 3);
});

test('an error with the request id is an answer, not a hang', () => {
  sup.ib.reqContractDetails(9, { symbol: 'NOPE' });
  sup.ib.emit(EventName.error, new Error('No security definition'), 200, 9);
  assert.strictEqual(pending(), 0);
});

test('a request IBKR never answers raises a warning alert', () => {
  sup.ib.reqAllOpenOrders();
  clock.setTestTime(T0 + 16000);
  requestTap._checkNow(); // the trackers also check every second
  const rows = db.prepare("SELECT alert_key, message FROM outbox WHERE alert_key LIKE 'ibkr.request_timeout%'").all();
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].alert_key, 'ibkr.request_timeout:openOrders');
  const ev = db.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'ibkr_request_timeout'").get();
  assert.strictEqual(ev.n, 1);
});

test('a disconnect clears pending requests; the next connection is tapped', () => {
  sup.ib.reqPositions();
  assert.strictEqual(pending(), 1);
  sup.emit('disconnected', {});
  assert.strictEqual(pending(), 0);
  sup.ib = fakeIb();
  sup.emit('connected', {});
  sup.ib.reqPositions();
  assert.strictEqual(pending(), 1);
  sup.ib.emit(EventName.positionEnd);
  assert.strictEqual(pending(), 0);
});
