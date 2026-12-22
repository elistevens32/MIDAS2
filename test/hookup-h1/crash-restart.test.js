'use strict';

/**
 * H1.1 exit criterion: kill MIDAS with an open position, restart, and the
 * position and its orders are known again before trading resumes.
 * Real wiring: event dispatcher, order gateway, order manager, journal,
 * crash recovery, reconciliation. Fake IBKR: test/mocks/mock-ib-gateway.js.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const breakClassifier = require('../../src/safety/break-classifier');
const accountReadiness = require('../../src/startup/account-readiness');
const journal = require('../../src/orders/journal');
const { startHarness, stopHarness, ACCOUNT } = require('../mocks/hookup-harness');

const T = { trigger: 'startup', timeoutMs: 1000 };

describe('H1.1 crash recovery: kill MIDAS with an open position, then restart', () => {
  let h;
  beforeEach(async () => {
    h = await startHarness();
    breakClassifier.clearClassifiers(); // every break is genuine
  });
  afterEach(() => stopHarness(h));

  it('nothing happened while down: stop and target are open at IBKR, position matches, passes', async () => {
    const ids = h.submitBracket({ qty: 10 });
    assert.strictEqual(h.lastResult.submitted, true);
    assert.strictEqual(h.position(), 10);

    h.kill();
    h.restartMidas();

    const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, T);
    assert.strictEqual(r.recovery.orphans, 0);
    assert.strictEqual(r.reconciliation.breaks, 0);
    assert.strictEqual(r.passed, true);
    assert.strictEqual(h.order(ids.stop).status, 'submitted');
    assert.strictEqual(h.journal(ids.stop).outcome, 'submitted');
    assert.strictEqual(h.journal(ids.stop).in_flight, 1, 'a working stop stays in flight');
    assert.strictEqual(h.position(), 10);
  });

  it('the stop filled while MIDAS was down: the fill is applied, MIDAS is flat, passes', async () => {
    const ids = h.submitBracket({ qty: 10, stop: 585 });
    h.kill();
    h.bar(584); // stop triggers at IBKR, target is cancelled (OCA)
    assert.strictEqual(h.position(), 10, 'MIDAS did not see the fill');
    h.restartMidas();

    const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, T);
    assert.strictEqual(r.passed, true, JSON.stringify(r));
    assert.strictEqual(h.position(), 0, 'missed stop fill applied from reqExecutions');
    assert.strictEqual(h.order(ids.stop).status, 'filled');
    assert.strictEqual(h.order(ids.target).status, 'cancelled');
    assert.strictEqual(h.journal(ids.stop).in_flight, 0);
    assert.strictEqual(h.journal(ids.target).in_flight, 0);
    assert.strictEqual(r.reconciliation.breaks, 0);
  });

  it('IBKR does not answer: in-flight orders are orphans and the account does not pass', async () => {
    const ids = h.submitBracket({ qty: 10 });
    h.kill();
    h.mock.silentExecutions = true;
    h.restartMidas();

    const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, { ...T, timeoutMs: 200 });
    assert.strictEqual(r.passed, false);
    assert.ok(r.recovery.orphans >= 2, `stop and target are orphans (${r.recovery.orphans})`);
    assert.strictEqual(h.journal(ids.stop).outcome, 'unknown');
    const alert = db.queryOne("SELECT 1 FROM outbox WHERE alert_key = ?", [`orphan:${ids.stop}`]);
    assert.ok(alert, 'orphan alert queued');

    // Next connect, IBKR answers: the orphans resolve.
    h.mock.silentExecutions = false;
    const again = await accountReadiness.prepareAccount(ACCOUNT, h.mock, { ...T, trigger: 'reconnect' });
    assert.strictEqual(again.passed, true);
    assert.strictEqual(h.journal(ids.stop).outcome, 'submitted');
  });

  it('crash between journal and submit: entry never sent, resolved as rejected', async () => {
    journal.journalBeforeSubmit({ accountId: ACCOUNT, clientOrderId: 'never-sent-1', intent: { symbol: 'SPY' } });
    const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, T);
    assert.strictEqual(r.passed, true);
    assert.strictEqual(h.journal('never-sent-1').outcome, 'rejected');
  });

  it('an order MIDAS thought was working is gone at IBKR: cancelled locally', async () => {
    const id = h.submitSingle({ qty: 5, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    assert.strictEqual(h.order(id).status, 'submitted');
    h.kill();
    h.mock.orders.get(h.order(id).broker_order_id).status = 'Cancelled'; // e.g. DAY order expired
    h.restartMidas();
    const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, T);
    assert.strictEqual(r.passed, true);
    assert.strictEqual(h.order(id).status, 'cancelled');
    assert.strictEqual(h.journal(id).in_flight, 0);
  });

  it('switch off (MIDAS_HOOKUP_H1_CRASH_RECOVERY=false): only reconciliation runs', async () => {
    process.env.MIDAS_HOOKUP_H1_CRASH_RECOVERY = 'false';
    try {
      const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, T);
      assert.strictEqual(r.recovery, null);
      assert.strictEqual(r.reconciliation.ok, true);
    } finally {
      delete process.env.MIDAS_HOOKUP_H1_CRASH_RECOVERY;
    }
  });
});
