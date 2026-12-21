'use strict';

/**
 * Shared setup for Control tests against the mock Gateway: temp database,
 * paper account, enabled Control instance, gateway, order events, equity
 * feed, pipeline and session runner. Time is simulated with clock test time.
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
const accountSummary = require('../../src/broker/account-summary');
const orderManager = require('../../src/orders/order-manager');
const pipelineFactory = require('../../src/startup/pipeline-factory');
const assayEngine = require('../../src/assay/engine');
const stateManager = require('../../src/assay/state-manager');
const { SessionRunner } = require('../../src/trading/session-runner');
const { MockIBGateway } = require('./mock-ib-gateway');

const ACCOUNT = 'DU0000003';
const INSTANCE = 'test-harness-SPY-paper';
const SPY = 756733;
let nextStartOrderId = 7000; // each (re)start uses fresh ids, as a new Gateway session would

async function startControlSession({ startUtc = Date.UTC(2026, 11, 21, 15, 0, 0), params = {}, dbDir } = {}) {
  process.env.MIDAS_NO_TRADE = 'false';
  delete process.env.IBKR_LIVE_ENABLED;
  const tmp = dbDir || fs.mkdtempSync(path.join(os.tmpdir(), 'midas-ctl-'));
  const s = { tmp, now: startUtc, price: 590, seed: 99 };
  clock.setTestTime(s.now);

  const dbPath = path.join(tmp, 'ctl.db');
  const fresh = !fs.existsSync(dbPath);
  db.initDb({ path: dbPath });
  if (fresh) {
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    accountRegistry.createAccount({ id: ACCOUNT, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002,
      clientId: 79, enabled: true, displayName: 'P', accentColour: '#000' });
    db.run(`INSERT OR IGNORE INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at)
            VALUES (?, 'SPY', ?, 'trade', 1, ?)`, [ACCOUNT, SPY, startUtc]);
  }
  accountRegistry.invalidateCache();
  const row = db.queryOne('SELECT params FROM strategy_instances WHERE id = ?', [INSTANCE]);
  const merged = { ...JSON.parse(row.params || '{}'), ...params };
  db.run('UPDATE strategy_instances SET account_id = ?, enabled = 1, params = ? WHERE id = ?',
    [ACCOUNT, JSON.stringify(merged), INSTANCE]);

  s.mock = new MockIBGateway({ managedAccounts: [ACCOUNT], startOrderId: (nextStartOrderId += 5000), price: s.price });
  dispatcher.registerIBKRListeners(ACCOUNT, s.mock);
  orderGateway.getGateway(ACCOUNT, { getApi: () => (s.mock.connected ? s.mock : null) });
  orderManager.wireAccount(ACCOUNT);
  s.mock.connect();
  accountSummary.start(ACCOUNT, () => s.mock, { refreshMs: 3600000 });

  s.pipeline = pipelineFactory.createPipeline(INSTANCE);
  s.runner = new SessionRunner({ accountId: ACCOUNT, symbols: [{ symbol: 'SPY', conId: SPY }], barSizeSeconds: 5 });
  s.runner.init({ pipeline: s.pipeline, orderManager });
  const started = await s.runner.start({
    requestRealTimeBars: (reqId, contract) => s.mock.reqRealTimeBars(reqId, contract),
    requestMktData: (reqId, contract) => s.mock.reqMktData(reqId, contract),
    requestMarketDataType: (t) => s.mock.reqMarketDataType(t)
  });
  if (!started.started) throw new Error(`runner did not start: ${started.reason}`);

  s.step = (seconds = 5, move = null) => {
    s.now += seconds * 1000;
    clock.setTestTime(s.now + 5000);
    s.seed = (s.seed * 1103515245 + 12345) & 0x7fffffff;
    const drift = move ?? ((s.seed / 0x7fffffff) - 0.5) * 0.2;
    s.price = Math.round((s.price + drift) * 100) / 100;
    s.mock.pushBar(Math.floor(s.now / 1000), s.price);
    if ((s.now / 1000) % 30 === 0) accountSummary.refresh(ACCOUNT);
  };
  s.state = () => JSON.parse(db.queryOne('SELECT state FROM strategy_state WHERE instance_id = ?', [INSTANCE]).state);
  return s;
}

/** Tear down in-process wiring. keepDb leaves the database for a "restart". */
function stopControlSession(s, { keepDb = false } = {}) {
  try { s.runner.stop({}); } catch (e) { /* ignore */ }
  accountSummary.reset();
  orderManager.reset();
  orderGateway.reset();
  paperGuard.reset();
  pipelineFactory.reset();
  assayEngine.reset();
  stateManager.reset();
  dispatcher.unregisterIBKRListeners(s.mock);
  db.closeDb();
  clock.resetToLive();
  process.env.MIDAS_NO_TRADE = 'true';
  if (!keepDb) fs.rmSync(s.tmp, { recursive: true, force: true });
}

module.exports = { startControlSession, stopControlSession, ACCOUNT, INSTANCE, SPY };
