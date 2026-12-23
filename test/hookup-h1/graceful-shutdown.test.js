'use strict';

/**
 * H1.2 exit criterion: SIGTERM while an order is in flight. Shutdown stops
 * new entries at once, still lets exits out, waits for IBKR to acknowledge
 * the order in flight, then closes connections and exits 0.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const shutdown = require('../../src/safety/shutdown');
const shutdownWiring = require('../../src/safety/shutdown-wiring');
const orderGateway = require('../../src/broker/order-gateway');
const { startHarness, stopHarness, ACCOUNT } = require('../mocks/hookup-harness');

const tick = (ms) => new Promise(r => setTimeout(r, ms));

describe('H1.2 graceful shutdown', () => {
  let h;
  let calls;
  beforeEach(async () => {
    h = await startHarness();
    calls = [];
    shutdownWiring.install({
      installSignals: false,
      drainTimeoutMs: 3000,
      pollIntervalMs: 20,
      stopIntake: () => calls.push('stopIntake'),
      closeConnections: async () => calls.push('closeConnections'),
      exit: (code) => calls.push(`exit:${code}`)
    });
  });
  afterEach(() => {
    shutdownWiring.uninstall();
    if (!db.isInitialized()) db.initDb({ path: require('path').join(h.tmp, 'h.db') });
    stopHarness(h);
  });

  it('SIGTERM during an open order: entries blocked, exits allowed, waits for the ack, then exits 0', async () => {
    h.mock.holdAcks = true;
    const entry = h.submitSingle({ qty: 5, action: 'BUY', orderType: 'LMT', limit: 500, isEntry: true });
    assert.strictEqual(h.lastResult.submitted, true);
    assert.strictEqual(shutdownWiring.countUnacknowledged(), 1);

    const done = shutdown.initiateShutdown({ reason: 'signal:SIGTERM', signal: 'SIGTERM' });
    await tick(60);
    assert.strictEqual(shutdown.getState(), 'draining', 'waiting for the order in flight');
    assert.deepStrictEqual(calls, ['stopIntake']);

    // New entry: refused at the gateway (the order manager would also refuse a
    // second order on the same contract, so ask the gateway directly).
    const gw = orderGateway.getGateway(ACCOUNT);
    assert.throws(() => gw._assertCanPlace({ clientOrderId: 'x1', symbol: 'SPY', action: 'BUY', isEntry: true }),
      (err) => err.code === 'ENTRY_BLOCKED' && err.blocker === 'shutdown');
    // Exits and protective children: still allowed.
    assert.doesNotThrow(() => gw._assertCanPlace({ clientOrderId: 'x2', symbol: 'SPY', action: 'SELL', isExit: true }));
    assert.doesNotThrow(() => gw._assertCanPlace({ clientOrderId: 'x3', symbol: 'SPY', action: 'SELL', isProtective: true }));

    h.mock.releaseAcks();
    const result = await done;
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.drainResult.drained, true);
    assert.deepStrictEqual(calls, ['stopIntake', 'closeConnections', 'exit:0']);
    assert.strictEqual(db.isInitialized(), false, 'database closed');
    assert.ok(entry);
  });

  it('nothing in flight: shuts down at once; working GTC stops stay at IBKR', async () => {
    h.submitBracket({ qty: 10 });
    const workingAtIbkr = h.mock.workingOrders().length;
    assert.strictEqual(workingAtIbkr, 2);
    const result = await shutdown.initiateShutdown({ reason: 'signal:SIGINT' });
    assert.strictEqual(result.success, true);
    assert.strictEqual(h.mock.workingOrders().length, 2, 'protective orders are not cancelled');
    assert.ok(calls.includes('exit:0'));
  });
});
