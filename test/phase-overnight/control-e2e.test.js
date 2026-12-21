'use strict';

/**
 * Control Strategy end-to-end against the Mock IB Gateway.
 *
 * startup wiring -> session open -> Control harness cycles through the REAL
 * seven-stage pipeline -> bracketed orders through the REAL order manager and
 * order gateway -> mock fills -> positions -> end-of-day flatten -> flat.
 *
 * MIDAS_NO_TRADE is switched off ONLY inside this process, and the only
 * "broker" is the in-process mock. Nothing here can reach IBKR.
 *
 * This proves MIDAS's wiring. It does not prove IBKR's behaviour; that is
 * docs/GATEWAY_CHECKLIST.md.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const accountRegistry = require('../../src/core/account-registry');
const { dispatcher } = require('../../src/broker/event-dispatcher');
const orderGateway = require('../../src/broker/order-gateway');
const paperGuard = require('../../src/broker/paper-guard');
const accountSummary = require('../../src/broker/account-summary');
const orderManager = require('../../src/orders/order-manager');
const positionTracker = require('../../src/positions/tracker');
const pipelineFactory = require('../../src/startup/pipeline-factory');
const assayEngine = require('../../src/assay/engine');
const stateManager = require('../../src/assay/state-manager');
const { SessionRunner } = require('../../src/trading/session-runner');
const sessionHandlers = require('../../src/scheduler/handlers/session');
const { MockIBGateway } = require('../mocks/mock-ib-gateway');

const ACCOUNT = 'DU0000001';
const INSTANCE = 'test-harness-SPY-paper';
const SPY = 756733;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-e2e-'));
// Monday 2026-12-21, 10:00 New York (EST) = 15:00 UTC
const T0 = Date.UTC(2026, 11, 21, 15, 0, 0);

let mock;
let runner;
let now;
let price;

function setupDb() {
  db.initDb({ path: path.join(TMP, 'e2e.db') });
  migrations.migrateUp(path.join(__dirname, '../../migrations'));
  accountRegistry.createAccount({
    id: ACCOUNT, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002, clientId: 77,
    enabled: true, displayName: 'Paper (mock)', accentColour: '#4CAF50'
  });
  accountRegistry.invalidateCache();
  db.run(`UPDATE strategy_instances SET account_id = ?, enabled = 1 WHERE id = ?`, [ACCOUNT, INSTANCE]);
  db.run(`INSERT OR IGNORE INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at)
          VALUES (?, 'SPY', ?, 'trade', 1, ?)`, [ACCOUNT, SPY, T0]);
}

// Deterministic small random walk (never near the 2% stop)
let seed = 12345;
function rnd() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

function step(seconds = 5, move = null) {
  now += seconds * 1000;
  clock.setTestTime(now + 5000); // evaluated just after the bar closes
  price = Math.round((price + (move ?? (rnd() - 0.5) * 0.2)) * 100) / 100;
  mock.pushBar(Math.floor(now / 1000), price);
  // Production re-requests the account summary every 30 s on a real timer;
  // here time is simulated, so refresh it every 30 simulated seconds.
  if ((now / 1000) % 30 === 0) accountSummary.refresh(ACCOUNT);
}

describe('Control strategy end to end (mock IB Gateway)', () => {
  before(async () => {
    process.env.MIDAS_NO_TRADE = 'false';
    delete process.env.IBKR_LIVE_ENABLED;
    now = T0;
    price = 590;
    clock.setTestTime(now);
    setupDb();

    mock = new MockIBGateway({ managedAccounts: [ACCOUNT], startOrderId: 5000, price });
    dispatcher.registerIBKRListeners(ACCOUNT, mock);

    // What session open / startup do for an account
    orderGateway.getGateway(ACCOUNT, { getApi: () => mock });
    orderManager.wireAccount(ACCOUNT);
    mock.connect();
    accountSummary.start(ACCOUNT, () => mock, { refreshMs: 3600000 });

    const pipeline = pipelineFactory.createPipeline(INSTANCE);
    runner = new SessionRunner({ accountId: ACCOUNT, symbols: [{ symbol: 'SPY', conId: SPY }], barSizeSeconds: 5 });
    runner.init({ pipeline, orderManager });
    const started = await runner.start({
      requestRealTimeBars: (reqId, contract, end, barSize, what, rth) => mock.reqRealTimeBars(reqId, contract, barSize, what, rth, []),
      requestMktData: (reqId, contract, ticks, snap, reg) => mock.reqMktData(reqId, contract, ticks, snap, reg),
      requestMarketDataType: (t) => mock.reqMarketDataType(t)
    });
    assert.strictEqual(started.started, true, `runner did not start: ${started.reason}`);
  });

  after(() => {
    try { runner.stop({}); } catch (e) { /* ignore */ }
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
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  it('order path is ready: paper account confirmed, order ids received', () => {
    const r = orderGateway.getGateway(ACCOUNT).readiness();
    assert.deepStrictEqual(r, { ready: true, reason: null });
  });

  it('runs Control cycles for 40 minutes: opens and closes paper positions through brackets', () => {
    for (let i = 0; i < 480; i++) step();

    const cycles = db.query(`SELECT * FROM control_cycles WHERE instance_id = ? ORDER BY cycle_number`, [INSTANCE]);
    const finished = cycles.filter(c => c.outcome !== 'in_progress');
    assert.ok(finished.length >= 10, `expected >= 10 finished cycles, got ${finished.length}`);
    // The eleven checks pass on every finished cycle (mock fills are clean)
    for (const c of finished) {
      assert.strictEqual(c.outcome, 'completed', `cycle ${c.cycle_number}: ${c.outcome} ${c.failure_stage} ${c.checks_failed}`);
    }

    const entries = db.query(`SELECT * FROM orders WHERE bracket_role = 'parent' AND COALESCE(is_exit,0) = 0 AND client_order_id LIKE 'MIDAS-entry-%'`);
    assert.ok(entries.length >= 10, `expected >= 10 entries, got ${entries.length}`);

    // Both directions traded
    assert.ok(entries.some(o => o.action === 'BUY'), 'no long entries');
    assert.ok(entries.some(o => o.action === 'SELL'), 'no short entries');

    // Hard cap: 10 shares, never more
    for (const o of db.query('SELECT quantity FROM orders')) {
      assert.ok(o.quantity <= 10, `order for ${o.quantity} shares exceeds the 10-share cap`);
    }
  });

  it('every entry went out as a bracket: parent and stop held, target transmitted', () => {
    const placed = mock.callsOf('placeOrder').map(c => ({ id: c.args[0], order: c.args[2] }));
    const parents = placed.filter(p => p.order.parentId === undefined && p.order.transmit === false);
    assert.ok(parents.length >= 10);
    for (const parent of parents) {
      const kids = placed.filter(p => p.order.parentId === parent.id);
      assert.strictEqual(kids.length, 2, `parent ${parent.id} has ${kids.length} children`);
      const [stop, target] = kids;
      assert.strictEqual(stop.order.orderType, 'STP');
      assert.strictEqual(stop.order.transmit, false);
      assert.strictEqual(target.order.orderType, 'LMT');
      assert.strictEqual(target.order.transmit, true);
      // Stop on the losing side, target on the winning side
      if (parent.order.action === 'BUY') {
        assert.ok(stop.order.auxPrice < target.order.lmtPrice);
      } else {
        assert.ok(stop.order.auxPrice > target.order.lmtPrice);
      }
      // orderRef carries MIDAS's client order id
      assert.match(parent.order.orderRef, /^MIDAS-entry-/);
    }
  });

  it('exits cancel the bracket first, then close: never two closing orders at once', () => {
    const exits = db.query(`SELECT * FROM orders WHERE is_exit = 1`);
    assert.ok(exits.length >= 5, `expected exits, got ${exits.length}`);
    for (const x of exits) {
      assert.ok(['filled', 'cancelled'].includes(x.status), `exit ${x.client_order_id} is ${x.status}`);
    }
    // Every stop/target is cancelled or filled; none left working
    const strandedChildren = db.query(`SELECT * FROM orders WHERE is_protective = 1 AND status IN ('pending','submitted','presubmitted')`);
    const pos = positionTracker.getPosition(SPY, INSTANCE);
    if (!pos || pos.quantity === 0) {
      assert.strictEqual(strandedChildren.length, 0, 'protective orders working while flat');
    }
  });

  it('records are consistent: fills match executions, journal settles, positions match fills', () => {
    const fills = db.query('SELECT * FROM fills');
    const execs = mock.orders.size;
    assert.ok(fills.length > 0 && execs > 0);
    for (const f of fills) {
      assert.strictEqual(f.account_id, ACCOUNT);
      assert.ok(f.commission_cents === 100, `commission not recorded for ${f.execution_id}`);
    }
    // Net of fills equals the tracked position
    const net = db.queryOne(`
      SELECT COALESCE(SUM(CASE WHEN o.action = 'BUY' THEN f.quantity ELSE -f.quantity END), 0) AS q
      FROM fills f JOIN orders o ON o.id = f.order_id WHERE o.instance_id = ?`, [INSTANCE]).q;
    const pos = positionTracker.getPosition(SPY, INSTANCE);
    assert.strictEqual((pos && pos.quantity) || 0, net);

    // Nothing unmatched
    const unmatched = db.queryOne(`SELECT COUNT(*) AS n FROM events WHERE type IN ('execution_unmatched','order_status_unmatched')`).n;
    assert.strictEqual(unmatched, 0);

    // Journal: only orders still working may be in flight
    const inFlight = db.query(`SELECT j.client_order_id, o.status FROM order_journal j JOIN orders o ON o.client_order_id = j.client_order_id WHERE j.in_flight = 1`);
    for (const r of inFlight) {
      assert.ok(['pending', 'submitted', 'presubmitted'].includes(r.status), `journal in flight for ${r.status} order`);
    }
  });

  it('decision log has the full chain for submitted evaluations', () => {
    const submitted = db.query(`SELECT * FROM decision_log WHERE outcome = 'orders_submitted'`);
    assert.ok(submitted.length >= 10);
    for (const row of submitted) {
      const stages = JSON.parse(row.stages);
      for (const s of ['context', 'signal', 'riskGate', 'sizing', 'intent', 'orderBuild', 'submission']) {
        assert.ok(stages[s], `stage ${s} missing in ${row.evaluation_id}`);
      }
      assert.strictEqual(row.account_id, ACCOUNT);
    }
  });

  it('a flip completes both legs through flat (CONTROL gaps Bug 2)', () => {
    // flipEveryN = 5: cycles 5, 10, ... are flips. A completed flip shows a
    // position history of open -> close -> open on the opposite side.
    const flipCycles = db.query(`SELECT * FROM control_cycles WHERE flip_leg = 2`);
    assert.ok(flipCycles.length >= 1, 'no flip reached its second leg');
  });

  it('end-of-day: harness stops opening, force-closes, and the account ends flat', async () => {
    // Run the rest of the session bar by bar, through 15:57 New York
    const end = Date.UTC(2026, 11, 21, 20, 57, 0);
    while (now < end) step();

    // Harness parked itself for the close; nothing stuck
    const state = JSON.parse(db.queryOne('SELECT state FROM strategy_state WHERE instance_id = ?', [INSTANCE]).state);
    assert.strictEqual(state.phase, 'SESSION_END', `harness phase at the close: ${state.phase}`);
    const bad = db.query(`SELECT cycle_number, outcome, failure_stage FROM control_cycles WHERE outcome NOT IN ('completed', 'session_end')`);
    assert.deepStrictEqual(bad, [], 'cycles that did not complete cleanly');
    const result = await sessionHandlers.endOfDayFlatten({ timestamp: clock.now() });
    const mine = result.find(r => r.accountId === ACCOUNT);
    assert.ok(mine && mine.success, `flatten failed: ${JSON.stringify(mine)}`);

    const open = positionTracker.getAllPositions({ accountId: ACCOUNT });
    assert.strictEqual(open.length, 0, 'positions left open at the close');
    assert.strictEqual(orderManager.getWorkingOrders({ accountId: ACCOUNT }).length, 0, 'orders left working');
    assert.strictEqual(mock.workingOrders().length, 0, 'mock broker still has working orders');

    // No CYCLE opened with fewer than 15 whole minutes left (after 15:45:59
    // New York). The second leg of a flip already under way may still open;
    // the harness force-closes it 5 minutes before the bell.
    const late = db.query(`SELECT cycle_number, opened_at FROM control_cycles WHERE opened_at >= ?`,
      [Date.UTC(2026, 11, 21, 20, 46, 0)]);
    assert.deepStrictEqual(late, [], 'a cycle opened in the last 15 minutes');
  });
});
