'use strict';

/**
 * H4.7 Clock drift: the supervisor heartbeat (IBKR server time) feeds
 * clock-drift; two samples beyond 5 s raise system_clock_drift (reduce_only via
 * the trading-mode policy) and alert; back within 2 s clears both.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const { freshDb } = require('../helpers/h4-db');
const clock = require('../../src/core/clock');
const h4 = require('../../src/startup/h4-wiring');
const notifications = require('../../src/notifications');
const settingsLoader = require('../../src/notifications/settings');
const clockDrift = require('../../src/broker/clock-drift');
const tradingModes = require('../../src/safety/trading-modes');
const probe = require('../../src/broker/gateway-probe');

const T0 = Date.UTC(2026, 11, 22, 18, 0);
let sup;

before(() => {
  freshDb();
  h4._reset();
  notifications.reset();
  clockDrift.reset();
  h4.start({ settings: settingsLoader.load({ env: {} }), noPolling: true });
  notifications.stop();
  sup = new EventEmitter();
  sup.isReady = () => true;
  process.env.MIDAS_HOOKUP_H4_PROBE = 'false';
  require('../../src/core/hookup')._reset();
  h4.attachSupervisors([{ accountId: 'DUTEST1', adapter: { supervisor: sup } }]);
});

after(() => {
  delete process.env.MIDAS_HOOKUP_H4_PROBE;
  require('../../src/core/hookup')._reset();
  probe.stop();
  clock.resetToLive();
  h4._reset();
  notifications.reset();
});

function beat(localMs, serverMs) {
  clock.setTestTime(localMs);
  sup.emit('heartbeat', { accountId: 'DUTEST1', serverTime: Math.floor(serverMs / 1000) });
}

function outboxKeys() {
  return require('../../src/core/db').query('SELECT alert_key FROM outbox').map(r => r.alert_key);
}

test('in step: nothing happens', () => {
  beat(T0, T0);
  beat(T0 + 30000, T0 + 30000 - 1000);
  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
  assert.strictEqual(clockDrift.getStatus().alertRaised, false);
});

test('one drifted sample is not enough; two in a row raise reduce_only and alert', () => {
  beat(T0 + 60000, T0 + 60000 - 8000);
  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
  beat(T0 + 90000, T0 + 90000 - 8000);
  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');
  const causes = tradingModes.getActiveCauses().map(c => c.cause_key);
  assert.deepStrictEqual(causes, ['system_clock_drift']);
  assert.ok(outboxKeys().includes('clock.drift'));
});

test('back within 2 s clears the cause', () => {
  beat(T0 + 120000, T0 + 120000 - 500);
  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
  assert.ok(outboxKeys().includes('clock.drift.cleared'));
});
