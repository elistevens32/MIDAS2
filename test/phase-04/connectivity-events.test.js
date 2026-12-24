'use strict';

/**
 * IBKR connectivity messages, end to end (Hookup Plan V2, H0.2 exit test).
 *
 * Real ConnectionSupervisor (fake IBApi swapped in through require.cache),
 * real event dispatcher, triage enforcer, trading modes, subscription manager
 * and startup reconciliation, on a temp database with all migrations.
 *
 *   1100 -> account goes reduce_only
 *   1101 -> market data re-subscribed, reconciled with IBKR, back to normal
 *   1102 -> back to normal, no re-subscribe
 *   socket drop + reconnect while 1100 is active -> re-subscribed, normal
 *   hookup.h0 off -> logged only
 *   2103 -> farm-health marks the farm broken
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const EventEmitter = require('events');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { SEEDED_ACCOUNT: ACCOUNT } = require('../helpers/seeded-account');
const SPY = 756733;

// ── Fake IBApi ─────────────────────────────────────────────────────────────
const clients = [];
class FakeIBApi extends EventEmitter {
  constructor(opts) {
    super();
    this.opts = opts;
    this.historicalRequests = [];
    this.positionRequests = 0;
    clients.push(this);
  }
  connect() { setImmediate(() => this.emit('connected')); return this; }
  disconnect() {}
  reqCurrentTime() {}
  reqMarketDataType() {}
  reqManagedAccts() {}
  reqIds() {}
  // Account is flat at IBKR, no working orders.
  reqPositions() { this.positionRequests++; setImmediate(() => this.emit('positionEnd')); }
  cancelPositions() {}
  reqAllOpenOrders() { setImmediate(() => this.emit('openOrderEnd')); }
  reqHistoricalData(...args) { this.historicalRequests.push(args); }
  cancelHistoricalData() {}
}

const ibPath = require.resolve('@stoqey/ib');
const realIb = require('@stoqey/ib');
require.cache[ibPath] = new Module(ibPath);
require.cache[ibPath].exports = Object.assign({}, realIb, { IBApi: FakeIBApi });
require.cache[ibPath].loaded = true;

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const hookup = require('../../src/core/hookup');
const breakClassifier = require('../../src/safety/break-classifier');
const tradingModes = require('../../src/safety/trading-modes');
const subscriptionManager = require('../../src/data/subscription-manager');
const { ConnectionSupervisor } = require('../../src/broker/connection-supervisor');
const { ConnectionState } = require('../../src/broker/connection-manager');
const { wireConnectivityEvents } = require('../../src/broker/connectivity-events');

const wait = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, ms, label) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return;
    await wait(20);
  }
  throw new Error(`timed out waiting for ${label}`);
}

const newest = () => clients[clients.length - 1];

async function handshake(sup) {
  const c = newest();
  await waitFor(() => [ConnectionState.HANDSHAKING, ConnectionState.CONNECTED]
    .includes(sup.connectionManager.getState()), 2000, 'connected');
  c.emit('server', 193, '20261222 21:00:00 EST');
  c.emit('nextValidId', 1);
  c.emit('managedAccounts', ACCOUNT);
  await waitFor(() => sup.connectionManager.isReady(), 2000, 'READY');
}

// What @stoqey/ib emits for an IBKR system message.
function ibkrMessage(code, text) {
  newest().emit('error', new Error(text), code, -1);
}

const mode = () => tradingModes.getCurrentMode({ accountId: ACCOUNT });
const activeConnectionLost = () => db.query(
  "SELECT resource, mode FROM mode_causes WHERE cause_key = 'connection_lost' AND cleared_at IS NULL");
const reconciliationCount = () =>
  db.queryOne('SELECT COUNT(*) AS n FROM reconciliations WHERE account_id = ?', [ACCOUNT]).n;

describe('IBKR 1100 / 1101 / 1102 drive trading mode, re-subscribe and reconcile', () => {
  let dbPath;
  let sup;
  let wiring;
  const historical = [];

  before(async () => {
    dbPath = path.join(os.tmpdir(), `midas-conn-events-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    breakClassifier.clearClassifiers();
    delete process.env.MIDAS_HOOKUP_H0;
    hookup._reset();

    subscriptionManager.reset();
    subscriptionManager.init({ requestHistoricalData: (req) => historical.push(req) });
    subscriptionManager.subscribe({ symbol: 'SPY', conId: SPY, instanceId: 'test-instance' });
    assert.strictEqual(historical.length, 1, 'initial subscription requested');

    sup = new ConnectionSupervisor(
      { id: ACCOUNT, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002, clientId: 92 });
    wiring = wireConnectivityEvents(ACCOUNT, sup);
    sup.connect().catch(() => {});
    await handshake(sup);
  });

  after(() => {
    try { wiring.unwire(); } catch (e) { /* ignore */ }
    try { sup.disconnect(); } catch (e) { /* ignore */ }
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
    delete process.env.MIDAS_HOOKUP_H0;
    hookup._reset();
  });

  it('starts normal; the first READY does not re-subscribe', () => {
    assert.strictEqual(mode(), 'normal');
    assert.strictEqual(historical.length, 1);
  });

  it('1100 -> reduce_only; 1101 -> re-subscribes, reconciles, back to normal', async () => {
    const reconBefore = reconciliationCount();

    ibkrMessage(1100, 'Connectivity between IB and Trader Workstation has been lost.');
    await waitFor(() => mode() === 'reduce_only', 2000, 'reduce_only after 1100');
    const causes = activeConnectionLost();
    assert.strictEqual(causes.length, 1);
    assert.strictEqual(causes[0].resource, ACCOUNT);
    // The API socket is still up: no socket reconnect for 1100.
    assert.ok(sup.connectionManager.isReady());
    const clientCount = clients.length;

    ibkrMessage(1101, 'Connectivity between IB and Trader Workstation has been restored - data lost.');
    await waitFor(() => mode() === 'normal', 3000, 'normal after 1101');

    assert.strictEqual(historical.length, 2, 're-subscribed SPY bars');
    assert.strictEqual(historical[1].contract.conId, SPY);
    assert.strictEqual(reconciliationCount(), reconBefore + 1, 'reconciled with IBKR');
    const row = db.queryOne('SELECT outcome, detail FROM reconciliations WHERE account_id = ? ORDER BY id DESC LIMIT 1', [ACCOUNT]);
    assert.strictEqual(row.outcome, 'clean');
    assert.strictEqual(JSON.parse(row.detail).trigger, 'connectivity_restored');
    assert.strictEqual(activeConnectionLost().length, 0);
    assert.strictEqual(clients.length, clientCount, 'no socket reconnect');
  });

  it('1100 then 1102 (data kept) -> back to normal without re-subscribing', async () => {
    const before = historical.length;
    const reconBefore = reconciliationCount();
    ibkrMessage(1100, 'Connectivity between IB and Trader Workstation has been lost.');
    await waitFor(() => mode() === 'reduce_only', 2000, 'reduce_only');
    ibkrMessage(1102, 'Connectivity between IB and Trader Workstation has been restored - data maintained.');
    await waitFor(() => mode() === 'normal', 2000, 'normal after 1102');
    assert.strictEqual(historical.length, before);
    assert.strictEqual(reconciliationCount(), reconBefore);
  });

  it('1100 then a socket drop and reconnect -> re-subscribed, back to normal', async () => {
    ibkrMessage(1100, 'Connectivity between IB and Trader Workstation has been lost.');
    await waitFor(() => mode() === 'reduce_only', 2000, 'reduce_only');
    const before = historical.length;
    const count = clients.length;
    newest().emit('disconnected');
    await waitFor(() => clients.length > count, 15000, 'reconnect attempt');
    await handshake(sup);
    await waitFor(() => mode() === 'normal', 2000, 'normal after reconnect');
    assert.strictEqual(historical.length, before + 1, 're-subscribed after reconnect');
  });

  it('2103 farm down feeds farm-health', async () => {
    ibkrMessage(2103, 'Market data farm connection is broken:usfarm');
    const farm = () => sup.getFarmHealth().getAllFarms().find(f => f.name === 'usfarm');
    assert.ok(farm(), 'usfarm tracked');
    assert.strictEqual(farm().status, 'broken');
    ibkrMessage(2104, 'Market data farm connection is OK:usfarm');
    assert.strictEqual(farm().status, 'ok');
  });

  it('hookup.h0 off -> 1100 is logged only', async () => {
    process.env.MIDAS_HOOKUP_H0 = 'false';
    hookup._reset();
    try {
      ibkrMessage(1100, 'Connectivity between IB and Trader Workstation has been lost.');
      await wait(100);
      assert.strictEqual(mode(), 'normal');
      assert.strictEqual(activeConnectionLost().length, 0);
    } finally {
      delete process.env.MIDAS_HOOKUP_H0;
      hookup._reset();
    }
  });

  it('disconnect() clears the heartbeat and the scheduled reconnect (resource registry)', async () => {
    const resourceRegistry = require('../../src/core/resource-registry');
    const s = new ConnectionSupervisor(
      { id: 'DURTIMER1', type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002, clientId: 93 });
    s.connect().catch(() => {});
    await handshake(s);
    const mine = () => resourceRegistry.listTimers().filter(t => t.name.includes('DURTIMER1'));
    await waitFor(() => mine().length >= 1, 2000, 'heartbeat registered');
    newest().emit('disconnected'); // schedules a reconnect
    assert.ok(s.reconnectTimer, 'reconnect scheduled');
    s.disconnect();
    assert.deepStrictEqual(mine(), [], 'no timers left after disconnect()');
  });
});
