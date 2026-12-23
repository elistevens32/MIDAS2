'use strict';

/**
 * H4.4 Healthchecks.io: the healthcheck_ping task pings all six subsystems
 * (success or /fail) through the configured URLs; nothing is sent when not
 * configured; a broker outage inside the restart window is not a failure.
 */

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/h4-db');
const h4 = require('../../src/startup/h4-wiring');
const notifications = require('../../src/notifications');
const healthchecks = require('../../src/notifications/healthchecks');
const settingsLoader = require('../../src/notifications/settings');
const health = require('../../src/scheduler/handlers/health');
const rw = require('../../src/broker/restart-window');

let pinged;
let db;

beforeEach(() => {
  db = freshDb();
  h4._reset();
  notifications.reset();
  healthchecks.reset();
  pinged = [];
  rw.configure({ timeZone: 'America/Denver', dailyRestartHour: 23, dailyRestartMinute: 45, dailyWindowMinutes: 15, coldRestartHour: 7, coldRestartMinute: 5, coldWindowMinutes: 30 });
});

afterEach(() => {
  h4._reset();
  notifications.reset();
  healthchecks.reset();
  rw.configure();
});

function startWith(env) {
  h4.start({
    settings: settingsLoader.load({ env }),
    noPolling: true,
    healthchecksRequest: async (url) => { pinged.push(url); return { statusCode: 200 }; }
  });
  notifications.stop();
}

test('not configured: the task sends nothing', async () => {
  startWith({});
  await health.healthcheckPing({ timestamp: Date.now() });
  assert.strictEqual(pinged.length, 0);
});

test('ping key: six checks pinged, auto-created; broker down on a Tuesday is /fail', async () => {
  startWith({ HEALTHCHECKS_PING_KEY: 'k3y' });
  const tuesdayNoon = Date.UTC(2026, 11, 22, 19, 0);
  await health.healthcheckPing({ timestamp: tuesdayNoon });
  assert.strictEqual(pinged.length, 6);
  assert.ok(pinged.includes('https://hc-ping.com/k3y/midas-process?create=1'));
  assert.ok(pinged.includes('https://hc-ping.com/k3y/midas-broker/fail?create=1'), 'no IBKR connection in this test');
  assert.ok(pinged.includes('https://hc-ping.com/k3y/midas-database?create=1'));
});

test('broker not connected inside the nightly restart window is not a failure', async () => {
  startWith({ HEALTHCHECKS_PING_KEY: 'k3y' });
  await health.healthcheckPing({ timestamp: Date.UTC(2026, 11, 23, 6, 50) }); // 23:50 Denver
  assert.ok(pinged.includes('https://hc-ping.com/k3y/midas-broker?create=1'));
});

test('an alert stuck in the outbox for over 10 minutes fails the notifications check', () => {
  startWith({ HEALTHCHECKS_PING_KEY: 'k3y' });
  const now = Date.UTC(2026, 11, 22, 19, 0);
  db.prepare('INSERT INTO outbox (channel, severity, message, alert_key, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('telegram', 'error', 'x', 'k', now - 11 * 60 * 1000);
  const h = health.subsystemHealth(now);
  assert.strictEqual(h.notifications.ok, false);
  assert.strictEqual(h.process.ok, true);
});

test('explicit HC_*_URL for one subsystem pings only that one', async () => {
  startWith({ HC_PROCESS_URL: 'https://hc-ping.com/uuid-1' });
  await health.healthcheckPing({ timestamp: Date.now() });
  assert.deepStrictEqual(pinged, ['https://hc-ping.com/uuid-1']);
});
