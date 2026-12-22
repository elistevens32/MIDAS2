'use strict';

/**
 * H1.3 exit criterion: the watchdog finds a naked position and blocks new
 * entries on that account (through the trading-mode policy); the cause clears
 * once the position is protected again. Plus the scheduled-task loader that
 * runs it.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const tradingModes = require('../../src/safety/trading-modes');
const orderManager = require('../../src/orders/order-manager');
const watchdogWiring = require('../../src/safety/watchdog-wiring');
const taskConfig = require('../../src/scheduler/task-config');
const handlers = require('../../src/scheduler/handlers');
const { startHarness, stopHarness, useFixedSession, taskYamlWith, ACCOUNT, SPY } = require('../mocks/hookup-harness');

function nakedCause() {
  return db.queryOne("SELECT * FROM mode_causes WHERE cause_key = 'naked_position' AND cleared_at IS NULL");
}

describe('H1.3 watchdog', () => {
  let h;
  beforeEach(async () => {
    h = await startHarness();
    watchdogWiring.reset();
  });
  afterEach(() => {
    watchdogWiring.reset();
    delete process.env.MIDAS_HOOKUP_H1_WATCHDOG;
    stopHarness(h);
  });

  it('naked position: reduce_only for the account, alert queued; cleared once a stop is working', async () => {
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(h.position(), 5);

    let r = await watchdogWiring.runOnce();
    assert.strictEqual(r.checks.naked_position.ok, true, 'inside the 10 s grace period');

    h.advance(11);
    r = await watchdogWiring.runOnce();
    assert.strictEqual(r.checks.naked_position.ok, false);
    const cause = nakedCause();
    assert.ok(cause, 'naked_position raised through the policy');
    assert.strictEqual(cause.mode, 'reduce_only');
    assert.strictEqual(cause.account_id, ACCOUNT);
    assert.strictEqual(tradingModes.isActionAllowed('open').allowed, false, 'entries blocked');
    assert.strictEqual(tradingModes.isActionAllowed('close').allowed, true, 'exits never blocked');
    assert.ok(db.queryOne("SELECT 1 FROM outbox WHERE alert_key = 'watchdog:naked_position'"));

    // Protect it: a working stop.
    const stop = orderManager.submit([{ clientOrderId: 'wd-stop-1', symbol: 'SPY', conId: SPY, action: 'SELL',
      quantity: 5, orderType: 'STP', stopPriceCents: 58000, tif: 'GTC', isProtective: true, bracketRole: 'stop',
      decisionPriceCents: 59000, decisionTime: clock.now() }], { accountId: ACCOUNT, instanceId: h.instance });
    assert.strictEqual(stop.submitted, true, JSON.stringify(stop));
    r = await watchdogWiring.runOnce();
    assert.strictEqual(r.checks.naked_position.ok, true);
    assert.deepStrictEqual(r.cleared, [ACCOUNT]);
    assert.strictEqual(nakedCause(), undefined);
  });

  it('a bracket position is not naked', async () => {
    h.submitBracket({ qty: 10 });
    h.advance(60);
    const r = await watchdogWiring.runOnce();
    assert.strictEqual(r.checks.naked_position.ok, true);
    assert.strictEqual(nakedCause(), undefined);
  });

  it('an order IBKR never acknowledged: alert after 2 minutes, no mode change', async () => {
    h.mock.holdAcks = true;
    h.submitSingle({ qty: 1, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    h.advance(121);
    const r = await watchdogWiring.runOnce();
    assert.strictEqual(r.checks.inflight_timeout.ok, false);
    assert.ok(db.queryOne("SELECT 1 FROM outbox WHERE alert_key = 'watchdog:inflight_timeout'"));
    assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
  });

  it('switch off: no checks', async () => {
    process.env.MIDAS_HOOKUP_H1_WATCHDOG = 'false';
    const r = await watchdogWiring.runOnce();
    assert.strictEqual(r.skipped, true);
  });

  it('task loader: watchdog_check is off in the repo YAML; enabled, it gets a next run time', () => {
    useFixedSession();
    const repo = taskConfig.readTasks().find(t => t.id === 'watchdog_check');
    assert.strictEqual(repo.enabled, false, 'off until Eli switches it on');

    const file = taskYamlWith(['watchdog_check']);
    const r = taskConfig.loadFromConfig({ file, handlers: handlers.handlers });
    assert.ok(r.ok, r.error);
    assert.deepStrictEqual(r.enabled, ['watchdog_check']);
    assert.deepStrictEqual(r.noHandler, []);
    const row = db.queryOne("SELECT * FROM scheduled_tasks WHERE id = 'watchdog_check'");
    assert.strictEqual(row.enabled, 1);
    assert.ok(row.next_run_at > clock.now() - 1, 'next run time set, not overdue');
  });

  it('watchdog_check task handler runs one pass (no repeat in tests)', async () => {
    const r = await handlers.handlers.watchdog_check({ repeat: false });
    assert.ok(r.checks);
  });
});
