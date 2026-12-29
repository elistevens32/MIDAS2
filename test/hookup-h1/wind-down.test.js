'use strict';

/**
 * H1.4 exit criterion: wind-down at a simulated 15:45 New York. Entries are
 * blocked (risk gate and mode), exits still allowed, and at close-3m the
 * account is force-flattened and the wind-down completes. Real scheduler
 * task evaluation, order manager, mock IBKR.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const tradingModes = require('../../src/safety/trading-modes');
const riskGate = require('../../src/risk/gate');
const windDown = require('../../src/safety/wind-down');
const windDownWiring = require('../../src/safety/wind-down-wiring');
const recurringTasks = require('../../src/scheduler/recurring-tasks');
const taskConfig = require('../../src/scheduler/task-config');
const handlers = require('../../src/scheduler/handlers');
const { startHarness, stopHarness, useFixedSession, taskYamlWith } = require('../mocks/hookup-harness');

// Monday 2026-12-21: session 14:30-21:00 UTC (09:30-16:00 New York)
const AT = (h, m) => Date.UTC(2026, 11, 21, h, m, 0);

async function tickAt(h, ts) {
  h.now = ts;
  clock.setTestTime(ts);
  return recurringTasks.evaluateTick(ts);
}

// The scheduler ticks every minute (a missed every-minute run is skipped, not caught up).
async function ticksUntil(h, ts) {
  for (let t = h.now + 60000; t <= ts; t += 60000) await tickAt(h, t);
}

describe('H1.4 wind-down', () => {
  let h;
  beforeEach(async () => {
    h = await startHarness({ startUtc: AT(20, 40) });
    useFixedSession();
    for (const [name, fn] of Object.entries(handlers.handlers)) recurringTasks.registerHandler(name, fn);
    // Off in the repo YAML until Eli switches them on; enabled here.
    const r = taskConfig.loadFromConfig({
      file: taskYamlWith(['wind_down_start', 'wind_down_tick']), handlers: handlers.handlers, now: AT(20, 40)
    });
    assert.ok(r.ok, r.error);
  });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H1_WIND_DOWN;
    stopHarness(h);
  });

  it('15:45: entries blocked, exits allowed; 15:57: force flatten, flat, wind-down complete', async () => {
    h.submitBracket({ qty: 10 });
    assert.strictEqual(h.position(), 10);
    assert.strictEqual(tradingModes.isActionAllowed('open').allowed, true);

    await tickAt(h, AT(20, 45));
    assert.strictEqual(windDown.isActive(), true, 'wind_down_start ran at close-15m');
    assert.strictEqual(tradingModes.getCurrentMode(), 'wind_down');
    assert.strictEqual(tradingModes.isActionAllowed('open').allowed, false);
    assert.strictEqual(tradingModes.isActionAllowed('close').allowed, true);
    const gate = riskGate.check({ instanceId: h.instance, position: { quantity: 0 } }, { normalizedTarget: 1 });
    assert.strictEqual(gate.passed, false, 'risk gate blocks entries in wind_down (was let through before H1.4)');
    const exitGate = riskGate.check({ instanceId: h.instance, position: { quantity: 10 } }, { normalizedTarget: 0 });
    assert.strictEqual(exitGate.passed, true, 'exits pass');

    await ticksUntil(h, AT(20, 50));
    assert.strictEqual(windDown.isActive(), true, 'grace period still running');
    assert.strictEqual(h.position(), 10);

    await ticksUntil(h, AT(20, 57)); // close-3m: grace over, wind_down_tick force-flattens
    assert.strictEqual(h.position(), 0, 'force-flattened');
    assert.strictEqual(h.mock.workingOrders().length, 0, 'stop and target cancelled at IBKR');
    assert.strictEqual(windDown.isActive(), false, 'wind-down complete');
    assert.strictEqual(tradingModes.getCurrentMode(), 'normal', 'wind_down_active cleared');
    const ev = db.queryOne("SELECT detail FROM events WHERE type = 'wind_down' AND detail LIKE '%wind_down_completed%'");
    assert.ok(ev);
  });

  it('already flat at 15:45: the next tick completes the wind-down', async () => {
    await tickAt(h, AT(20, 45));
    assert.strictEqual(windDown.isActive(), true);
    await tickAt(h, AT(20, 46));
    assert.strictEqual(windDown.isActive(), false);
  });

  it('Control Center wind-down: started with its own grace period, flatten when it ends', async () => {
    h.submitBracket({ qty: 4 });
    const r = windDownWiring.start({ initiatedBy: 'control_center:eli', gracePeriodMs: 5 * 60000 });
    assert.strictEqual(r.success, true);
    let t = await windDownWiring.tick();
    assert.strictEqual(t.active, true);
    h.advance(301);
    t = await windDownWiring.tick();
    assert.strictEqual(t.forceFlattened, true);
    assert.strictEqual(h.position(), 0);
    assert.strictEqual(windDown.isActive(), false);
  });

  it('session-relative tasks run once a day (scheduler fix): next run is tomorrow, not now', async () => {
    await tickAt(h, AT(20, 45));
    const row = db.queryOne("SELECT next_run_at FROM scheduled_tasks WHERE id = 'wind_down_start'");
    assert.strictEqual(row.next_run_at, Date.UTC(2026, 11, 22, 20, 45, 0));
    await tickAt(h, AT(20, 47));
    const starts = db.query("SELECT 1 FROM events WHERE type = 'wind_down' AND detail LIKE '%wind_down_initiated%'");
    assert.strictEqual(starts.length, 1, 'wind_down_start did not run again');
    // taskYamlWith enabled only the wind-down tasks, so end_of_day_flatten is off here
    const eod = db.queryOne("SELECT enabled, next_run_at FROM scheduled_tasks WHERE id = 'end_of_day_flatten'");
    assert.strictEqual(eod.enabled, 0);
  });

  it('switch off: no wind-down', async () => {
    process.env.MIDAS_HOOKUP_H1_WIND_DOWN = 'false';
    await tickAt(h, AT(20, 45));
    assert.strictEqual(windDown.isActive(), false);
  });
});
