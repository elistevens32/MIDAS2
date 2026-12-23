'use strict';

/**
 * Shared setup for Hookup Plan V2 integration tests (H1, H2): temp database
 * with all migrations, one paper account, the mock Gateway wired through the
 * real event dispatcher, order gateway and order manager. No strategy or
 * session runner: tests drive the order manager directly.
 *
 *   const h = await startHarness();
 *   h.submitBracket({ qty: 10, entry: 590, stop: 585, target: 600 });
 *   h.kill();            // MIDAS dies: listeners gone, IBKR keeps working
 *   h.restartMidas();    // MIDAS comes back on the same database
 *   stopHarness(h);
 */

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
const orderManager = require('../../src/orders/order-manager');
const { MockIBGateway } = require('./mock-ib-gateway');

const ACCOUNT = 'DU0000003';
// Migration 337 (H0, on main) renames test-harness-SPY-paper to harness-SPY.
const INSTANCE_IDS = ['harness-SPY', 'test-harness-SPY-paper'];
let INSTANCE = INSTANCE_IDS[1];
const SPY = 756733;
let seq = 0;

function wireMidas(h) {
  dispatcher.registerIBKRListeners(ACCOUNT, h.mock);
  orderGateway.getGateway(ACCOUNT, { getApi: () => (h.mock.connected ? h.mock : null) });
  orderManager.wireAccount(ACCOUNT);
  h.alive = true;
}

function unwireMidas(h) {
  orderManager.reset();
  orderGateway.reset();
  paperGuard.reset();
  dispatcher.unregisterIBKRListeners(h.mock);
  h.alive = false;
}

async function startHarness({ startUtc = Date.UTC(2026, 11, 21, 15, 0, 0), price = 590 } = {}) {
  process.env.MIDAS_NO_TRADE = 'false';
  delete process.env.IBKR_LIVE_ENABLED;
  const h = { tmp: fs.mkdtempSync(path.join(os.tmpdir(), 'midas-hookup-')), now: startUtc, price };
  clock.setTestTime(h.now);
  db.initDb({ path: path.join(h.tmp, 'h.db') });
  migrations.migrateUp(path.join(__dirname, '../../migrations'));
  accountRegistry.createAccount({ id: ACCOUNT, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002,
    clientId: 79, enabled: true, displayName: 'P', accentColour: '#000' });
  accountRegistry.invalidateCache();
  const inst = db.queryOne(`SELECT id FROM strategy_instances WHERE id IN (${INSTANCE_IDS.map(() => '?').join(', ')})
    ORDER BY CASE id WHEN ? THEN 0 ELSE 1 END LIMIT 1`, [...INSTANCE_IDS, INSTANCE_IDS[0]]);
  INSTANCE = inst.id;
  h.instance = INSTANCE;
  db.run('UPDATE strategy_instances SET account_id = ?, enabled = 1 WHERE id = ?', [ACCOUNT, INSTANCE]);

  h.mock = new MockIBGateway({ managedAccounts: [ACCOUNT], startOrderId: 5000, price });
  wireMidas(h);
  h.mock.connect();

  h.advance = (seconds) => { h.now += seconds * 1000; clock.setTestTime(h.now); };
  h.bar = (close) => { h.advance(5); h.mock.pushBar(Math.floor(h.now / 1000), close); };

  /** Bracket: MKT entry + STP + LMT children. Returns client order ids. */
  h.submitBracket = ({ qty = 10, action = 'BUY', stop = 585, target = 600, decision = price } = {}) => {
    const n = ++seq;
    const exit = action === 'BUY' ? 'SELL' : 'BUY';
    const ids = { entry: `t-entry-${n}`, stop: `t-stop-${n}`, target: `t-target-${n}` };
    const base = { symbol: 'SPY', conId: SPY, decisionPriceCents: decision * 100, decisionTime: clock.now() };
    const orders = [
      { ...base, clientOrderId: ids.entry, action, quantity: qty, orderType: 'MKT', tif: 'DAY', isEntry: true },
      { ...base, clientOrderId: ids.stop, action: exit, quantity: qty, orderType: 'STP', stopPriceCents: stop * 100,
        tif: 'GTC', parentId: ids.entry, ocaGroup: `${ids.entry}-bracket`, isProtective: true, bracketRole: 'stop' },
      { ...base, clientOrderId: ids.target, action: exit, quantity: qty, orderType: 'LMT', limitPriceCents: target * 100,
        tif: 'GTC', parentId: ids.entry, ocaGroup: `${ids.entry}-bracket`, isProtective: true, bracketRole: 'target' }
    ];
    h.lastResult = orderManager.submit(orders, { accountId: ACCOUNT, instanceId: INSTANCE });
    return ids;
  };

  /** A single order (exit or entry) through the order manager. */
  h.submitSingle = ({ qty = 10, action = 'SELL', orderType = 'MKT', limit = null, isEntry = false, isExit = !isEntry } = {}) => {
    const id = `t-single-${++seq}`;
    const order = { clientOrderId: id, symbol: 'SPY', conId: SPY, action, quantity: qty, orderType, tif: 'DAY',
      limitPriceCents: limit != null ? limit * 100 : undefined, isEntry, isExit,
      decisionPriceCents: price * 100, decisionTime: clock.now() };
    h.lastResult = orderManager.submit([order], { accountId: ACCOUNT, instanceId: INSTANCE });
    return id;
  };

  h.order = (clientOrderId) => orderManager.getOrder(clientOrderId);
  h.position = () => {
    const row = db.queryOne(
      'SELECT COALESCE(SUM(quantity), 0) AS q FROM positions WHERE account_id = ? AND con_id = ? AND closed_at IS NULL',
      [ACCOUNT, SPY]);
    return row ? row.q : 0;
  };
  h.journal = (clientOrderId) => db.queryOne('SELECT * FROM order_journal WHERE client_order_id = ?', [clientOrderId]);

  /** MIDAS process dies: no listeners, in-memory state gone. IBKR keeps working. */
  h.kill = () => unwireMidas(h);

  /** MIDAS starts again on the same database and reconnects to the (same) Gateway. */
  h.restartMidas = () => {
    wireMidas(h);
    h.mock.restart();
  };

  return h;
}

/**
 * A copy of config/scheduled-tasks.yaml with exactly these task ids enabled
 * (every task is off in the repo YAML until Eli switches it on). Returns the
 * file path for taskConfig.loadFromConfig({ file }).
 */
function taskYamlWith(enabledIds) {
  const fs = require('fs');
  const os = require('os');
  const path = require('path');
  const yaml = require('js-yaml');
  const src = path.join(__dirname, '..', '..', 'config', 'scheduled-tasks.yaml');
  const doc = yaml.load(fs.readFileSync(src, 'utf8'));
  for (const t of doc.tasks) t.enabled = enabledIds.includes(t.id);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'midas-tasks-')), 'scheduled-tasks.yaml');
  fs.writeFileSync(file, yaml.dump(doc));
  return file;
}

/**
 * Regular session 14:30-21:00 UTC on weekdays (09:30-16:00 New York in
 * winter), injected into the Bell so session-relative tasks resolve.
 */
function useFixedSession({ openUtc = [14, 30], closeUtc = [21, 0] } = {}) {
  const bell = require('../../src/scheduler/bell');
  bell.injectProvider({
    getSession(symbol, ts) {
      const d = new Date(ts);
      const day = d.getUTCDay();
      if (day === 0 || day === 6) return { open: null, close: null, isHoliday: false, isHalfDay: false, source: 'weekend' };
      const base = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
      return {
        open: base + (openUtc[0] * 60 + openUtc[1]) * 60000,
        close: base + (closeUtc[0] * 60 + closeUtc[1]) * 60000,
        isHoliday: false,
        isHalfDay: false,
        source: 'test'
      };
    },
    getHolidays() { return []; }
  });
  return bell;
}

function stopHarness(h) {
  try { require('../../src/scheduler/bell').clearProvider(); } catch (e) { /* ignore */ }
  try { require('../../src/startup/account-readiness').resetGates(); } catch (e) { /* ignore */ }
  if (h.alive) unwireMidas(h);
  db.closeDb();
  clock.resetToLive();
  process.env.MIDAS_NO_TRADE = 'true';
  fs.rmSync(h.tmp, { recursive: true, force: true });
}

module.exports = {
  taskYamlWith, startHarness, stopHarness, useFixedSession, ACCOUNT, INSTANCE, SPY };
