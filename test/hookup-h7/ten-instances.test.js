'use strict';

/**
 * Hookup H7: ten strategy instances at once on one paper account.
 *
 * Real pipelines, runner, order manager, order gateway, attribution and
 * reconciliation; the only "broker" is the in-process mock. Several instances
 * trade the same symbol, because that is where IBKR's one net position per
 * symbol could mix them up. Each instance runs the Control harness logic with
 * its own seed; this proves the wiring, not any strategy.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const hookup = require('../../src/core/hookup');
const migrations = require('../../src/core/migrations');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');
const { dispatcher } = require('../../src/broker/event-dispatcher');
const orderGateway = require('../../src/broker/order-gateway');
const paperGuard = require('../../src/broker/paper-guard');
const accountSummary = require('../../src/broker/account-summary');
const accountRouter = require('../../src/orders/account-router');
const orderManager = require('../../src/orders/order-manager');
const positionTracker = require('../../src/positions/tracker');
const attribution = require('../../src/logging/attribution');
const pipelineFactory = require('../../src/startup/pipeline-factory');
const harnessCli = require('../../src/control/harness-cli');
const assayEngine = require('../../src/assay/engine');
const stateManager = require('../../src/assay/state-manager');
const runners = require('../../src/trading/session-runner-registry');
const { MockIBGateway } = require('../mocks/mock-ib-gateway');

const ACCOUNT = 'DU0000001';
const T0 = Date.UTC(2026, 11, 21, 15, 0, 0); // Monday, 10:00 New York
const SYMBOLS = { SPY: 756733, QQQ: 320227571, IWM: 9579970 };
const TEN = ['SPY', 'SPY', 'SPY', 'SPY', 'QQQ', 'QQQ', 'QQQ', 'IWM', 'IWM', 'IWM']
  .map((symbol, i) => ({ id: `sim-${String(i + 1).padStart(2, '0')}-${symbol}`, symbol, shares: i + 1 }));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-ten-'));
const realGetAdapter = adapterRegistry.getAdapter;
let mock;
let now = T0;
let price = 590;
let seed = 7;
const barMs = [];

function addInstance(id, symbols, { strategy = 'test-harness', account = ACCOUNT, params = {} } = {}) {
  db.run(`
    INSERT INTO strategy_instances (id, strategy_name, version, category, account_id, symbols, timeframes, params,
      enabled, promotable, circuit_state, warmup_ready, created_at)
    SELECT ?, ?, version, category, ?, ?, timeframes, ?, 1, 0, 'closed', 1, ?
    FROM strategy_instances WHERE id = 'harness-SPY'`,
  [id, strategy, account, JSON.stringify(symbols), JSON.stringify(params), T0]);
}

function step() {
  now += 5000;
  clock.setTestTime(now + 5000);
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  price = Math.round((price + (seed / 0x7fffffff - 0.5) * 0.2) * 100) / 100;
  const t = process.hrtime.bigint();
  mock.pushBar(Math.floor(now / 1000), price); // one bar on each of the three symbols
  barMs.push(Number(process.hrtime.bigint() - t) / 1e6);
  if ((now / 1000) % 30 === 0) accountSummary.refresh(ACCOUNT);
}

const positionOf = (id, symbol) => {
  const p = positionTracker.getPosition(SYMBOLS[symbol], id);
  return p ? p.quantity : 0;
};

describe('ten strategy instances at once (mock IB Gateway)', () => {
  before(async () => {
    process.env.MIDAS_NO_TRADE = 'false';
    delete process.env.IBKR_LIVE_ENABLED;
    clock.setTestTime(now);
    db.initDb({ path: path.join(tmp, 'ten.db') });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    accountRegistry.createAccount({ id: ACCOUNT, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002,
      clientId: 77, enabled: true, displayName: 'Paper (mock)', accentColour: '#4CAF50' });
    accountRegistry.invalidateCache();
    db.run('UPDATE strategy_instances SET enabled = 0');
    for (const [symbol, conId] of Object.entries(SYMBOLS)) {
      db.run(`INSERT OR IGNORE INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at)
              VALUES (?, ?, ?, 'trade', 1, ?)`, [ACCOUNT, symbol, conId, T0]);
    }
    for (const t of TEN) addInstance(t.id, [t.symbol], { params: { maxShares: t.shares } });
    addInstance('sim-00-broken', ['SPY'], { strategy: 'no-such-strategy' }); // sorts first on purpose

    mock = new MockIBGateway({ managedAccounts: [ACCOUNT], startOrderId: 5000, price });
    dispatcher.registerIBKRListeners(ACCOUNT, mock);
    orderGateway.getGateway(ACCOUNT, { getApi: () => mock });
    orderManager.wireAccount(ACCOUNT);
    mock.connect();
    accountSummary.start(ACCOUNT, () => mock, { refreshMs: 3600000 });

    // The registry hands out the mock's adapter; nothing can reach IBKR.
    adapterRegistry.getAdapter = (accountId) => ({ accountId, isConnected: () => true, getApi: () => mock });

    const pipelines = Array.from(pipelineFactory.createPipelinesForAccount(ACCOUNT).values());
    // One that throws outright, ahead of the ten
    pipelines.unshift({ instanceId: 'thrower', evaluate() { throw new Error('boom'); } });
    runners.createSessionRunners([{ id: ACCOUNT }], { pipelinesByAccount: new Map([[ACCOUNT, pipelines]]), orderManager });
    await runners.handleSessionOpen(adapterRegistry.getAdapter);
    for (let i = 0; i < 360; i++) step(); // 30 simulated minutes
  });

  after(() => {
    adapterRegistry.getAdapter = realGetAdapter;
    runners.reset();
    accountSummary.reset();
    orderManager.reset();
    orderGateway.reset();
    paperGuard.reset();
    pipelineFactory.reset();
    assayEngine.reset();
    stateManager.reset();
    dispatcher.unregisterIBKRListeners(mock);
    db.closeDb();
    clock.resetToLive();
    process.env.MIDAS_NO_TRADE = 'true';
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('each instance has its own pipeline', () => {
    for (const t of TEN) assert.strictEqual(pipelineFactory.getPipeline(t.id).getStatus().instanceId, t.id);
    assert.strictEqual(runners.getRunner(ACCOUNT).getHandlerStatus().instances.length, 12); // ten, broken, thrower
  });

  it('all ten trade, only their own symbol, never above their own share cap', () => {
    for (const t of TEN) {
      const entries = db.query('SELECT DISTINCT symbol FROM orders WHERE instance_id = ?', [t.id]).map(r => r.symbol);
      assert.deepStrictEqual(entries, [t.symbol], `${t.id} ordered in ${entries}`);
      const seen = db.query('SELECT DISTINCT symbol FROM decision_log WHERE instance_id = ?', [t.id]).map(r => r.symbol);
      assert.deepStrictEqual(seen, [t.symbol]);
      const max = db.queryOne('SELECT MAX(quantity) AS q FROM orders WHERE instance_id = ?', [t.id]).q;
      assert.strictEqual(max, t.shares, `${t.id} largest order`);
      const trades = attribution.getTrades(t.id).length;
      assert.ok(trades >= 5, `${t.id} finished ${trades} trades`);
    }
  });

  it('a broken instance and one that throws do not stop the ten', () => {
    assert.strictEqual(db.queryOne("SELECT COUNT(*) AS n FROM orders WHERE instance_id = 'sim-00-broken'").n, 0);
    assert.strictEqual(runners.getRunner(ACCOUNT).metrics.errors, 360 * 3, 'the thrower failed on every bar');
  });

  it("each instance's position matches its own fills, and together they match the broker", () => {
    for (const t of TEN) {
      const net = db.queryOne(`
        SELECT COALESCE(SUM(CASE WHEN o.action = 'BUY' THEN f.quantity ELSE -f.quantity END), 0) AS q
        FROM fills f JOIN orders o ON o.id = f.order_id WHERE o.instance_id = ?`, [t.id]).q;
      assert.strictEqual(positionOf(t.id, t.symbol), net, t.id);
    }
    for (const [symbol, conId] of Object.entries(SYMBOLS)) {
      const sum = TEN.reduce((q, t) => q + (t.symbol === symbol ? positionOf(t.id, symbol) : 0), 0);
      assert.strictEqual((mock.positionsByConId.get(conId) || { position: 0 }).position, sum, symbol);
    }
    const unmatched = db.queryOne("SELECT COUNT(*) AS n FROM events WHERE type IN ('execution_unmatched','order_status_unmatched')").n;
    assert.strictEqual(unmatched, 0);
  });

  it('harness verification compares one instance, not the whole account', async () => {
    // Run on until instances on SPY hold something, so the net is not trivially zero
    for (let i = 0; i < 200 && !(positionOf('sim-01-SPY', 'SPY') && positionOf('sim-02-SPY', 'SPY')); i++) step();
    assert.ok(positionOf('sim-01-SPY', 'SPY') && positionOf('sim-02-SPY', 'SPY'), 'both hold SPY');
    harnessCli.setBrokerPositionsProvider(async () =>
      Array.from(mock.positionsByConId.values()).map(p => ({ symbol: p.contract.symbol, quantity: p.position })));
    try {
      const r = await harnessCli.endRunVerification('sim-01-SPY');
      assert.strictEqual(r.broker.available, true, r.broker.reason);
      assert.strictEqual(r.broker.allMatch, true, JSON.stringify(r.broker.mismatches));
    } finally {
      harnessCli.setBrokerPositionsProvider(null);
    }
  });

  it('keeps up: a bar on three symbols is handled far inside its five seconds', () => {
    const sorted = [...barMs].sort((a, b) => a - b);
    const p99 = sorted[Math.floor(sorted.length * 0.99)];
    console.log(`bar handling: median ${sorted[sorted.length >> 1].toFixed(1)} ms, p99 ${p99.toFixed(1)} ms`);
    assert.ok(p99 < 1000, `p99 ${p99} ms`);
  });

  it('the router refuses an entry for an account the instance was not tied to at the open', () => {
    accountRegistry.createAccount({ id: 'DU0000002', type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002,
      clientId: 78, enabled: true, displayName: 'Other', accentColour: '#000' });
    // The instance is moved in the database while MIDAS runs
    db.run("UPDATE strategy_instances SET account_id = 'DU0000002' WHERE id = 'sim-10-IWM'");
    const before = mock.callsOf('placeOrder').length;
    const r = orderManager.submit([{ clientOrderId: 'x1', conId: SYMBOLS.IWM, symbol: 'IWM', action: 'BUY', quantity: 1, orderType: 'MKT', isEntry: true }],
      { instanceId: 'sim-10-IWM', accountId: 'DU0000002', conId: SYMBOLS.IWM });
    assert.strictEqual(r.submitted, false);
    assert.strictEqual(r.reason, 'routing_violation');
    assert.strictEqual(mock.callsOf('placeOrder').length, before);
    db.run('UPDATE strategy_instances SET account_id = ? WHERE id = ?', [ACCOUNT, 'sim-10-IWM']);
  });

  it('an instance whose account has no connection gets no pipeline; the rest do', () => {
    addInstance('sim-20', ['SPY'], { account: 'DU0000002' });
    adapterRegistry.getAdapter = (id) => { throw new Error(`no adapter for ${id}`); };
    try {
      assert.strictEqual(pipelineFactory.createPipelinesForAccount('DU0000002').size, 0);
    } finally {
      adapterRegistry.getAdapter = (accountId) => ({ accountId, isConnected: () => true, getApi: () => mock });
    }
    assert.strictEqual(accountRouter.hasRouting('sim-20'), false);
    const ev = db.queryOne("SELECT detail FROM events WHERE type = 'pipeline_not_created' ORDER BY id DESC LIMIT 1");
    assert.strictEqual(JSON.parse(ev.detail).instanceId, 'sim-20');
    assert.strictEqual(pipelineFactory.createPipelinesForAccount(ACCOUNT).size, 11);
  });

  it('hookup.h7_instances off: only the first instance per account', () => {
    process.env.MIDAS_HOOKUP_H7_INSTANCES = 'false';
    hookup._reset();
    try {
      assert.deepStrictEqual(Array.from(pipelineFactory.createPipelinesForAccount(ACCOUNT).keys()), ['sim-00-broken']);
    } finally {
      delete process.env.MIDAS_HOOKUP_H7_INSTANCES;
      hookup._reset();
    }
  });

  it('Pause stops new trades on the next bar, lets the open one finish, and Start resumes', () => {
    const { id, symbol } = TEN[4];
    const entries = () => db.queryOne(
      "SELECT COUNT(*) AS n FROM orders WHERE instance_id = ? AND client_order_id LIKE 'MIDAS-entry-%' AND is_exit = 0 AND is_protective = 0", [id]).n;
    for (let i = 0; i < 100 && !positionOf(id, symbol); i++) step();
    assert.notStrictEqual(positionOf(id, symbol), 0, 'holding when paused');

    db.run('UPDATE strategy_instances SET enabled = 0 WHERE id = ?', [id]);
    const before = entries();
    for (let i = 0; i < 60; i++) {
      step();
      const stops = orderManager.getWorkingOrders({ instanceId: id, protective: true }).length;
      const closing = orderManager.getWorkingOrders({ instanceId: id, protective: false }).length;
      if (i > 0 && positionOf(id, symbol) !== 0 && stops + closing === 0) {
        // one bar between cancelling the stop and closing is by design; two is a naked position
        step();
        assert.strictEqual(positionOf(id, symbol), 0, 'left holding without a stop');
      }
    }
    assert.strictEqual(positionOf(id, symbol), 0, 'the open trade was closed by the strategy');
    assert.strictEqual(entries(), before, 'no new entry while paused');

    db.run('UPDATE strategy_instances SET enabled = 1 WHERE id = ?', [id]);
    for (let i = 0; i < 60; i++) step();
    assert.ok(entries() > before, 'trading again after Start');
  });

  it('the end-of-day flatten closes all ten', async () => {
    // Simulated time must move, or the pacer's one-second window never frees up
    const tick = setInterval(() => clock.setTestTime(clock.now() + 250), 25);
    const r = await orderManager.flattenAccount(ACCOUNT, { reason: 'end_of_day', pollMs: 50 });
    clearInterval(tick);
    assert.strictEqual(r.success, true, r.error);
    assert.strictEqual(positionTracker.getAllPositions({ accountId: ACCOUNT }).length, 0);
    assert.strictEqual(mock.workingOrders().length, 0);
    for (const p of mock.positionsByConId.values()) assert.strictEqual(p.position, 0);
  });
});
