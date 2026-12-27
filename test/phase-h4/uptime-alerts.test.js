'use strict';

/**
 * Sleep, freeze and battery alerts, and clock drift right after a wake.
 */

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const { freshDb } = require('../helpers/h4-db');
const clock = require('../../src/core/clock');
const db = require('../../src/core/db');
const wakeMonitor = require('../../src/core/wake-monitor');
const powerMonitor = require('../../src/core/power-monitor');
const uptime = require('../../src/notifications/uptime-alerts');
const clockDrift = require('../../src/broker/clock-drift');
const { PHASE } = require('../../src/notifications/alert-policy');

const MIN = 60000;
const T0 = Date.UTC(2026, 11, 28, 16, 0);

let wall, mono, phase, positions, power, sent, resets;
const time = { wallMs: () => wall, monotonicMs: () => mono };

function run(ms) { wall += ms; mono += ms; return wakeMonitor.checkNow(); }
function sleep(ms) { wall += ms; mono += 100; return wakeMonitor.checkNow(); }

function startUptime() {
  uptime._reset();
  wakeMonitor._reset({ time });
  powerMonitor._reset();
  uptime.start({
    alert: (key, text, severity) => sent.push({ key, text, severity }),
    marketPhase: () => phase,
    hasOpenPositions: () => positions,
    resetConnections: () => { resets++; },
    power: { reader: async () => power }
  });
}

beforeEach(async () => {
  freshDb();
  wall = T0; mono = 1000000; phase = PHASE.REGULAR; positions = false; sent = []; resets = 0;
  power = { source: 'ac', percent: 100 };
  clock.setTestTime(T0);
  startUptime();
  await powerMonitor.check();
});

after(() => {
  uptime._reset(); wakeMonitor._reset(); powerMonitor._reset(); clockDrift.reset(); clock.resetToLive(); db.closeDb();
});

test('normal ticks are not gaps, and neither is a clock set back', () => {
  for (let i = 0; i < 20; i++) assert.strictEqual(run(5000), null);
  wall -= 30000;
  assert.strictEqual(run(5000), null);
  assert.deepStrictEqual(sent, []);
});

test('sleep and freeze are told apart and alert during market hours', () => {
  assert.strictEqual(sleep(20 * MIN).kind, 'sleep');
  assert.strictEqual(sent[0].key, 'uptime.sleep');
  assert.strictEqual(sent[0].severity, 'error');
  assert.match(sent[0].text, /slept for 20 min/);
  assert.strictEqual(resets, 1, 'dead sockets are dropped');
  run(16 * MIN); // 16 minutes with a running process clock: a freeze
  assert.strictEqual(sent[1].key, 'uptime.freeze');
});

test('many short sleeps give one alert per 15 minutes, with a total', () => {
  for (let i = 0; i < 10; i++) { sleep(2 * MIN); run(5000); }
  assert.ok(sent.length <= 2, `sent ${sent.length}`);
  assert.match(sent[1].text, /gaps since the last alert/);
  assert.strictEqual(db.query("SELECT 1 FROM events WHERE type = 'process_gap'").length, 10, 'every gap is in the event log');
});

test('closed market and flat: logged, not sent; an open position makes it matter', () => {
  phase = PHASE.OVERNIGHT;
  sleep(60 * MIN);
  assert.strictEqual(sent.length, 0);
  assert.strictEqual(db.query("SELECT 1 FROM events WHERE type = 'process_gap'").length, 1);
  positions = true;
  sleep(60 * MIN);
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].text, /position is open/);
});

test('battery: alerts while it matters, hourly, then says power is back', async () => {
  phase = PHASE.OVERNIGHT;
  power = { source: 'battery', percent: 80 };
  await powerMonitor.check();
  assert.strictEqual(sent.length, 0, 'nothing overnight while flat');
  phase = PHASE.PREMARKET;
  await powerMonitor.check();
  await powerMonitor.check();
  assert.deepStrictEqual(sent.map(s => s.key), ['uptime.battery']);
  clock.advanceTestTime(61 * MIN);
  power = { source: 'battery', percent: 55 };
  await powerMonitor.check();
  assert.strictEqual(sent.length, 2);
  power = { source: 'battery', percent: 18 };
  await powerMonitor.check();
  await powerMonitor.check();
  assert.deepStrictEqual(sent.slice(2).map(s => [s.key, s.severity]), [['uptime.battery.low', 'critical']]);
  power = { source: 'ac', percent: 18 };
  await powerMonitor.check();
  await powerMonitor.check();
  assert.deepStrictEqual(sent.slice(3).map(s => s.key), ['uptime.power']);
});

test('pmset output', () => {
  const on = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1234)\t87%; discharging; 4:10 remaining present: true\n";
  assert.deepStrictEqual(powerMonitor.parsePmset(on), { source: 'battery', percent: 87 });
  assert.deepStrictEqual(powerMonitor.parsePmset(on.replace('Battery Power', 'AC Power')), { source: 'ac', percent: 87 });
  assert.deepStrictEqual(powerMonitor.parsePmset("Now drawing from 'AC Power'\n"), { source: 'none', percent: null });
  assert.strictEqual(powerMonitor.parsePmset('').source, 'unknown');
});

test('a machine without a battery stops checking; a failed read changes nothing', async () => {
  power = { source: 'battery', percent: 90 };
  await powerMonitor.check();
  power = { source: 'unknown', percent: null };
  await powerMonitor.check();
  assert.strictEqual(powerMonitor.getStatus().source, 'battery');
  assert.deepStrictEqual(sent.map(s => s.key), ['uptime.battery']);
  power = { source: 'none', percent: null };
  await powerMonitor.check();
  assert.strictEqual(powerMonitor.getStatus().running, false);
});

test('clock drift ignores the stale IBKR time read right after a wake, then works again', () => {
  clockDrift.reset();
  const drifts = [];
  const sup = new EventEmitter();
  clockDrift.watchSupervisor(sup, { onDrift: r => drifts.push(r) });
  const beat = (serverMs) => { clock.setTestTime(wall); sup.emit('heartbeat', { serverTime: Math.floor(serverMs / 1000) }); };

  const before = wall;
  wall += 30 * MIN; mono += 100; // asleep; no monitor tick yet
  beat(before);
  beat(before);
  assert.strictEqual(drifts.length, 0);

  run(5000); for (let i = 0; i < 12; i++) run(5000);
  beat(wall - 9000); run(5000);
  beat(wall - 9000);
  assert.strictEqual(drifts.length, 1, 'real drift is still reported');
});
