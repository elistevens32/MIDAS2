'use strict';

/**
 * ConnectionSupervisor reconnect regression test (2026-12-21)
 *
 * Bug: on a Gateway disconnect the supervisor moved DISCONNECTED -> RECONNECTING,
 * which the state table did not allow. The error was thrown inside the socket
 * handler and killed MIDAS. Also, every reconnect stacked another copy of the
 * supervisor's dispatcher handlers.
 *
 * This drives the real ConnectionSupervisor with a fake IBApi through several
 * drop/reconnect cycles, including duplicate disconnect events, and checks it
 * comes back to READY each time without throwing or double-counting.
 */

const { describe, it, after } = require('node:test');
const assert = require('assert');
const EventEmitter = require('events');
const Module = require('module');

// Fake IBApi: emits 'connected' when connect() is called; the test drives the rest.
const clients = [];
let refuseConnects = 0; // >0: the next N connect() calls fail like a downed Gateway
class FakeIBApi extends EventEmitter {
  constructor(opts) { super(); this.opts = opts; clients.push(this); }
  connect() {
    if (refuseConnects > 0) {
      refuseConnects--;
      // What @stoqey/ib reports when nothing listens on the port: error 502, no 'connected'.
      setImmediate(() => this.emit('error', new Error('connect ECONNREFUSED 127.0.0.1:4002'), 502, -1));
    } else {
      setImmediate(() => this.emit('connected'));
    }
    return this;
  }
  disconnect() { /* old client is discarded; no events */ }
  reqCurrentTime() {}
  reqMarketDataType() {}
  reqManagedAccts() {}
  reqIds() {}
}

// Swap IBApi in @stoqey/ib before the supervisor loads it.
const ibPath = require.resolve('@stoqey/ib');
const realIb = require('@stoqey/ib');
const fakeIb = Object.assign({}, realIb, { IBApi: FakeIBApi });
require.cache[ibPath] = new Module(ibPath);
require.cache[ibPath].exports = fakeIb;
require.cache[ibPath].loaded = true;

const { ConnectionSupervisor } = require('../../src/broker/connection-supervisor');
const { ConnectionState } = require('../../src/broker/connection-manager');

const wait = (ms) => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, ms, label) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await wait(20);
  }
  throw new Error(`timed out waiting for ${label}`);
}

// Finish the API handshake on the newest fake client.
async function handshake(sup) {
  const c = clients[clients.length - 1];
  await waitFor(() => sup.connectionManager.getState() === ConnectionState.HANDSHAKING
    || sup.connectionManager.getState() === ConnectionState.CONNECTED, 2000, 'connected');
  c.emit('server', 193, '20261221 21:00:00 MST');
  c.emit('nextValidId', 1);
  c.emit('managedAccounts', 'DURTEST01');
  await waitFor(() => sup.connectionManager.isReady(), 2000, 'READY');
}

describe('ConnectionSupervisor reconnect after Gateway disconnect', () => {
  const sup = new ConnectionSupervisor(
    { id: 'DURTEST01', type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002, clientId: 91 }
  );

  after(() => { try { sup.disconnect(); } catch (e) { /* ignore */ } });

  it('reconnects to READY after three drops, with duplicate disconnect events', async () => {
    sup.connect().catch(() => {});
    await handshake(sup);

    for (let cycle = 1; cycle <= 3; cycle++) {
      const before = sup.disconnectsToday;
      const c = clients[clients.length - 1];

      // Gateway goes away: socket error + close can both report a disconnect.
      assert.doesNotThrow(() => c.emit('disconnected'));
      assert.doesNotThrow(() => c.emit('disconnected'));

      assert.strictEqual(sup.connectionManager.getState(), ConnectionState.RECONNECTING,
        `cycle ${cycle}: should be RECONNECTING after the drop`);
      assert.ok(sup.reconnectTimer, `cycle ${cycle}: a reconnect is scheduled`);
      // Handlers must not stack: one disconnect event handled once per client.
      assert.strictEqual(sup.disconnectsToday - before, 1,
        `cycle ${cycle}: one real disconnect counted once`);

      const clientCount = clients.length;
      await waitFor(() => clients.length > clientCount, 15000, `cycle ${cycle} reconnect attempt`);
      await handshake(sup);
      assert.ok(sup.connectionManager.isReady(), `cycle ${cycle}: READY again`);
    }
  });

  it('keeps retrying while Gateway is down, then reconnects (no crash on ECONNREFUSED)', async () => {
    assert.ok(sup.connectionManager.isReady(), 'starts READY');
    refuseConnects = 3;
    const c = clients[clients.length - 1];
    const before = sup.disconnectsToday;
    assert.doesNotThrow(() => c.emit('disconnected'));

    // 3 refused attempts, then the 4th connects. Backoff grows, so allow time.
    const start = clients.length;
    await waitFor(() => clients.length >= start + 4, 40000, '4 reconnect attempts');
    await handshake(sup);
    assert.ok(sup.connectionManager.isReady(), 'READY after Gateway came back');
    assert.strictEqual(refuseConnects, 0);
    assert.strictEqual(sup.disconnectsToday - before, 1, 'refused retries are not counted as disconnects');
  });
});
