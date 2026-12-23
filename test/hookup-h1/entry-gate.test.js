'use strict';

/**
 * H1.10: the order gateway refuses entries on an account until crash
 * recovery and reconciliation have both passed; exits always pass.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const orderGateway = require('../../src/broker/order-gateway');
const accountReadiness = require('../../src/startup/account-readiness');
const handlers = require('../../src/scheduler/handlers');
const { startHarness, stopHarness, ACCOUNT } = require('../mocks/hookup-harness');

const T = { trigger: 'startup', timeoutMs: 500 };

describe('H1.10 entry gate', () => {
  let h;
  beforeEach(async () => {
    h = await startHarness();
  });
  afterEach(() => {
    accountReadiness.setReadyAccountsProvider(null);
    delete process.env.MIDAS_HOOKUP_H1_ENTRY_GATE;
    stopHarness(h);
  });

  it('closed at startup: entries refused, exits allowed; open once recovery and reconciliation pass', async () => {
    accountReadiness.closeGate(ACCOUNT, 'startup: waiting for the IBKR connection'); // orchestrator step 4
    h.submitSingle({ qty: 1, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(h.lastResult.submitted, false);
    assert.strictEqual(h.lastResult.code, 'ENTRY_BLOCKED');
    assert.doesNotThrow(() => orderGateway.getGateway(ACCOUNT)._assertCanPlace({ clientOrderId: 'x', isExit: true }));

    const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, T);
    assert.strictEqual(r.passed, true);
    assert.strictEqual(r.gate.open, true);
    h.submitSingle({ qty: 1, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(h.lastResult.submitted, true, JSON.stringify(h.lastResult));
  });

  it('recovery cannot reach IBKR: gate stays closed; the next scheduled reconciliation that passes opens it', async () => {
    h.submitBracket({ qty: 10 });
    h.kill();
    h.mock.silentExecutions = true;
    h.restartMidas();
    const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, T);
    assert.strictEqual(r.passed, false);
    assert.strictEqual(r.gate.open, false);
    assert.match(r.gate.reason, /orphan/);

    h.mock.silentExecutions = false;
    accountReadiness.setReadyAccountsProvider(() => [{ accountId: ACCOUNT, ib: h.mock }]);
    await handlers.handlers.reconcile_positions({ timestamp: h.now });
    assert.strictEqual(accountReadiness.getGate(ACCOUNT).open, true);
  });

  it('reconnect closes the gate while the check runs', async () => {
    await accountReadiness.prepareAccount(ACCOUNT, h.mock, T);
    let seenClosed = null;
    const origReq = h.mock.reqAllOpenOrders.bind(h.mock);
    h.mock.reqAllOpenOrders = () => { seenClosed = !accountReadiness.getGate(ACCOUNT).open; origReq(); };
    await accountReadiness.prepareAccount(ACCOUNT, h.mock, { ...T, trigger: 'reconnect' });
    assert.strictEqual(seenClosed, true);
    assert.strictEqual(accountReadiness.getGate(ACCOUNT).open, true);
  });

  it('a failed scheduled check does not close an open gate, and marks no live stop as an orphan', async () => {
    const ids = h.submitBracket({ qty: 10 });
    await accountReadiness.prepareAccount(ACCOUNT, h.mock, T);
    h.mock.silentExecutions = true;
    const r = await accountReadiness.prepareAccount(ACCOUNT, h.mock, { ...T, trigger: 'scheduled' });
    assert.strictEqual(r.passed, false);
    assert.strictEqual(r.gate.open, true);
    assert.strictEqual(h.journal(ids.stop).outcome, 'submitted', 'not marked unknown');
  });

  it('switch off: never blocks', async () => {
    process.env.MIDAS_HOOKUP_H1_ENTRY_GATE = 'false';
    accountReadiness.closeGate(ACCOUNT, 'test');
    h.submitSingle({ qty: 1, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(h.lastResult.submitted, true);
  });
});
