'use strict';

/**
 * H4.6 Restart window: IBC restarts Gateway at 23:45 LOCAL time (America/Denver
 * on this Mac), with daylight saving time; the supervisor does not count those
 * disconnects; the scheduler tasks follow local time.
 */

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/h4-db');
const rw = require('../../src/broker/restart-window');
const orchestrator = require('../../src/startup/orchestrator');
const clock = require('../../src/core/clock');
const db = require('../../src/core/db');
const connectionHandlers = require('../../src/scheduler/handlers/connection');

const DENVER = { timeZone: 'America/Denver', dailyRestartHour: 23, dailyRestartMinute: 45, dailyWindowMinutes: 15,
  coldRestartHour: 7, coldRestartMinute: 5, coldWindowMinutes: 30 };

beforeEach(() => {
  freshDb();
  rw.configure(DENVER);
  clock.resetToLive();
});

after(() => {
  rw.configure();
  clock.resetToLive();
});

test('daily window is 23:45 Denver time in winter (06:45 UTC) and summer (05:45 UTC)', () => {
  // 2026-12-22 23:50 MST = 2026-12-23 06:50 UTC
  const winter = Date.UTC(2026, 11, 23, 6, 50);
  const w = rw.getWindowStatus(winter);
  assert.strictEqual(w.inWindow, true);
  assert.strictEqual(w.type, rw.WINDOW_TYPE.DAILY);
  assert.strictEqual(w.windowStart, Date.UTC(2026, 11, 23, 6, 45));
  assert.strictEqual(w.windowEnd, Date.UTC(2026, 11, 23, 7, 0));

  // 2026-07-01 23:46 MDT = 2026-07-02 05:46 UTC
  assert.strictEqual(rw.getWindowStatus(Date.UTC(2026, 6, 2, 5, 46)).inWindow, true);
  // 23:45 UTC (the old assumption) is 16:45 in Denver: not a restart
  assert.strictEqual(rw.getWindowStatus(Date.UTC(2026, 11, 22, 23, 46)).inWindow, false);
});

test('cold restart window only on Sunday local time', () => {
  // Sunday 2026-12-27 07:10 MST = 14:10 UTC
  const sunday = rw.getWindowStatus(Date.UTC(2026, 11, 27, 14, 10));
  assert.strictEqual(sunday.type, rw.WINDOW_TYPE.COLD);
  assert.strictEqual(sunday.status, rw.STATUS.AWAITING_2FA);
  // Monday same local time: nothing
  assert.strictEqual(rw.getWindowStatus(Date.UTC(2026, 11, 28, 14, 10)).inWindow, false);
});

test('window crossing local midnight keeps the day it started', () => {
  rw.configure({ ...DENVER, dailyRestartHour: 23, dailyRestartMinute: 55, dailyWindowMinutes: 15 });
  // 00:05 MST Dec 23 = 07:05 UTC
  const w = rw.getWindowStatus(Date.UTC(2026, 11, 23, 7, 5));
  assert.strictEqual(w.inWindow, true);
  assert.strictEqual(w.windowStart, Date.UTC(2026, 11, 23, 6, 55));
});

test('orchestrator.isInRestartWindow uses restart-window', () => {
  clock.setTestTime(Date.UTC(2026, 11, 23, 6, 50));
  const r = orchestrator.isInRestartWindow();
  assert.strictEqual(r.inWindow, true);
  assert.strictEqual(r.type, 'daily_restart');
  assert.strictEqual(r.endsAt, Date.UTC(2026, 11, 23, 7, 0));
  clock.setTestTime(Date.UTC(2026, 11, 23, 18, 0));
  assert.strictEqual(orchestrator.isInRestartWindow().inWindow, false);
});

test('supervisor does not count a disconnect inside the restart window', () => {
  const { ConnectionSupervisor } = require('../../src/broker/connection-supervisor');
  const sup = new ConnectionSupervisor({ id: 'DUTEST1', type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002, clientId: 1 });
  const events = [];
  sup.on('disconnected', e => events.push(e));
  sup._scheduleReconnect = () => {};
  sup.connectionManager.isReady = () => true;
  sup.connectionManager.getState = () => 'disconnected';

  clock.setTestTime(Date.UTC(2026, 11, 23, 6, 47)); // 23:47 Denver
  sup._handleDisconnected({});
  assert.strictEqual(sup.disconnectsToday, 0);
  assert.strictEqual(events[0].expectedRestart, 'daily');

  clock.setTestTime(Date.UTC(2026, 11, 23, 18, 0)); // 11:00 Denver
  sup._handleDisconnected({});
  assert.strictEqual(sup.disconnectsToday, 1);
  assert.strictEqual(events[1].expectedRestart, null);
});

function events(type) {
  return db.query('SELECT detail FROM events WHERE type = ?', [type]).map(r => JSON.parse(r.detail));
}

test('scheduler restart tasks follow local time', async () => {
  // 23:41 Denver: pending; 23:30: not yet
  await connectionHandlers.gatewayRestartPending({ timestamp: Date.UTC(2026, 11, 23, 6, 30) });
  assert.strictEqual(events('gateway_restart_pending').length, 0);
  await connectionHandlers.gatewayRestartPending({ timestamp: Date.UTC(2026, 11, 23, 6, 41) });
  assert.strictEqual(events('gateway_restart_pending').length, 1);

  // Window ends 00:00 Denver (07:00 UTC); verify runs at 07:02 UTC
  await connectionHandlers.gatewayRestartVerify({ timestamp: Date.UTC(2026, 11, 23, 6, 55) });
  assert.strictEqual(events('gateway_restart_failed').length, 0, 'still inside the window');
  await connectionHandlers.gatewayRestartVerify({ timestamp: Date.UTC(2026, 11, 23, 7, 2) });
  assert.strictEqual(events('gateway_restart_failed').length, 1);

  // Cold restart Sunday 07:05 Denver (14:05 UTC): heads-up 25-30 min before, once
  await connectionHandlers.coldRestartPending({ timestamp: Date.UTC(2026, 11, 27, 13, 30) });
  await connectionHandlers.coldRestartPending({ timestamp: Date.UTC(2026, 11, 27, 13, 35) });
  await connectionHandlers.coldRestartPending({ timestamp: Date.UTC(2026, 11, 27, 13, 40) });
  assert.strictEqual(events('cold_restart_pending').length, 1);
});
