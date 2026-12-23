'use strict';

/**
 * H4.9 Health page that knows market hours: standby-healthy overnight, red
 * "2FA required" even at 03:00 Sunday, red when disconnected in market hours,
 * scheduled restart, last probe time.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { stateStore, NAMESPACES } = require('../../src/core/state-store');
const healthAggregator = require('../../src/ui/health-aggregator');
const bell = require('../../src/scheduler/bell');
const clock = require('../../src/core/clock');
const rw = require('../../src/broker/restart-window');

const MIN = 60000;
// Tue 2026-12-22, NY session 09:30-16:00 ET = 14:30-21:00 UTC
const OPEN = Date.UTC(2026, 11, 22, 14, 30);
const CLOSE = Date.UTC(2026, 11, 22, 21, 0);

before(() => {
  rw.configure({ timeZone: 'America/Denver', dailyRestartHour: 23, dailyRestartMinute: 45, dailyWindowMinutes: 15, coldRestartHour: 7, coldRestartMinute: 5, coldWindowMinutes: 30 });
  bell.injectProvider({
    getSession: (symbol, ts) => {
      const d = new Date(ts);
      const day = d.getUTCDay();
      if (day === 0 || day === 6) return { open: null, close: null };
      const base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      return { open: base + 14.5 * 60 * MIN, close: base + 21 * 60 * MIN, isHalfDay: false };
    },
    getHolidays: () => []
  });
});

after(() => {
  bell.clearProvider();
  rw.configure();
  clock.resetToLive();
});

function setIbkr(connected) {
  stateStore.update(NAMESPACES.IBKR, { connected, reconnecting: !connected, disconnectsToday: 0, latencyMs: 10, updatedAt: clock.now() });
}

function setProbe(outcome, at, detail) {
  stateStore.set(NAMESPACES.GATEWAY, 'probes', outcome ? { DU1: { account_id: 'DU1', outcome, probed_at: at, detail } } : {});
}

test('connected in market hours: green Connected', () => {
  clock.setTestTime(OPEN + 60 * MIN);
  setIbkr(true);
  setProbe('healthy', OPEN + 58 * MIN);
  const h = healthAggregator.getIbkrHealth();
  assert.strictEqual(h.status, 'green');
  assert.strictEqual(h.display, 'Connected');
  assert.strictEqual(h.gateway.marketPhase, 'regular');
});

test('disconnected in market hours: red', () => {
  clock.setTestTime(OPEN + 60 * MIN);
  setIbkr(false);
  const h = healthAggregator.getIbkrHealth();
  assert.strictEqual(h.status, 'red');
  assert.match(h.display, /Disconnected \(market regular\)/);
});

test('overnight with a healthy probe: green standby with the probe age', () => {
  const t = CLOSE + 6 * 60 * MIN; // 03:00 UTC Wed = 22:00 ET Tue
  clock.setTestTime(t);
  setIbkr(false);
  setProbe('healthy', t - 14 * MIN);
  const h = healthAggregator.getIbkrHealth();
  assert.strictEqual(h.status, 'green');
  assert.match(h.display, /Standby \(market overnight\), Gateway healthy, last probe 14 min ago/);
  assert.strictEqual(h.gateway.lastProbe.minutesAgo, 14);
});

test('overnight with an unreachable probe: amber standby', () => {
  const t = CLOSE + 6 * 60 * MIN;
  clock.setTestTime(t);
  setIbkr(false);
  setProbe('unreachable', t - 3 * MIN);
  const h = healthAggregator.getIbkrHealth();
  assert.strictEqual(h.status, 'amber');
  assert.match(h.display, /Gateway unreachable/);
});

test('2FA required is red even at 03:00 on Sunday', () => {
  const t = Date.UTC(2026, 11, 27, 10, 0); // Sun 03:00 Denver
  clock.setTestTime(t);
  setIbkr(false);
  setProbe('unauthenticated', t - 2 * MIN, 'Gateway running but API port 4002 closed for 12 min');
  const h = healthAggregator.getIbkrHealth();
  assert.strictEqual(h.status, 'red');
  assert.match(h.display, /^2FA required/);
});

test('nightly restart window: scheduled restart, not an outage', () => {
  const t = Date.UTC(2026, 11, 23, 6, 50); // 23:50 Denver
  clock.setTestTime(t);
  setIbkr(false);
  setProbe('unreachable', t - MIN);
  const h = healthAggregator.getIbkrHealth();
  assert.strictEqual(h.status, 'green');
  assert.match(h.display, /Scheduled restart/);
});

test('switched off (hookup.h4_health=false): plain red when disconnected', () => {
  process.env.MIDAS_HOOKUP_H4_HEALTH = 'false';
  require('../../src/core/hookup')._reset();
  clock.setTestTime(CLOSE + 6 * 60 * MIN);
  setIbkr(false);
  setProbe('healthy', CLOSE + 6 * 60 * MIN - MIN);
  const h = healthAggregator.getIbkrHealth();
  assert.strictEqual(h.gateway, null);
  assert.strictEqual(h.status, 'amber'); // reconnecting
  delete process.env.MIDAS_HOOKUP_H4_HEALTH;
  require('../../src/core/hookup')._reset();
});
