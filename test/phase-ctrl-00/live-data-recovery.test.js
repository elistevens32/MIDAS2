'use strict';

/**
 * The session start against a Gateway that behaves like the real one
 * (2026-12-29): reqMarketDataType gets no answer, the type comes with each
 * reqMktData, and an account without live data gets errors 10089 and 420.
 *
 * - no live data: fail at once, ask for no bars, evaluate nothing
 * - live data later in the day: the retry starts the session
 * - a runner that goes quiet is started again
 * - session_deferred / session_never_started from an earlier day are cleared
 * - one failed day does not block the next
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const bell = require('../../src/scheduler/bell');
const migrations = require('../../src/core/migrations');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');
const { dispatcher } = require('../../src/broker/event-dispatcher');
const enforcer = require('../../src/triage/enforcer');
const registry = require('../../src/trading/session-runner-registry');
const session = require('../../src/scheduler/handlers/session');
const { MockIBGateway } = require('../mocks/mock-ib-gateway');
const { useFixedSession } = require('../mocks/hookup-harness');

const ACCOUNT = 'DU0000021';
const MIN = 60000;
const OPEN = Date.UTC(2026, 11, 30, 14, 30);
const NEXT_OPEN = OPEN + 1440 * MIN;

describe('session start on a Gateway that behaves like the real one', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-live-'));
  const realGetAdapter = adapterRegistry.getAdapter;
  const supervisor = new EventEmitter();
  let mock;
  let connected = true;
  const at = ts => clock.setTestTime(ts);
  const bar = ts => { at(ts + 5000); mock.pushBar(ts / 1000, 700); };
  const runner = () => registry.getRunner(ACCOUNT);
  const active = () => enforcer.getActiveCauses({ resource: ACCOUNT }).map(c => c.cause_key).sort();

  before(() => {
    at(OPEN);
    db.initDb({ path: path.join(tmp, 'live.db') });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    db.run('UPDATE accounts SET enabled = 0');
    accountRegistry.createAccount({ id: ACCOUNT, type: 'paper', gatewayHost: '127.0.0.1', gatewayPort: 4002,
      clientId: 78, enabled: true, displayName: 'Paper (mock)', accentColour: '#4CAF50' });
    accountRegistry.invalidateCache();
    db.run("INSERT INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at) VALUES (?, 'SPY', 756733, 'trade', 1, ?)", [ACCOUNT, OPEN]);
    useFixedSession();
    mock = new MockIBGateway({ managedAccounts: [ACCOUNT], price: 700, noLiveData: true });
    dispatcher.registerIBKRListeners(ACCOUNT, mock);
    adapterRegistry.getAdapter = (accountId) => ({ accountId, supervisor, isConnected: () => connected, getApi: () => mock });
    mock.connect();
  });

  after(async () => {
    await session.sessionClose({ timestamp: clock.now() });
    registry.reset();
    require('../../src/broker/account-summary').reset();
    adapterRegistry.getAdapter = realGetAdapter;
    dispatcher.unregisterIBKRListeners(mock);
    bell.clearProvider();
    db.closeDb();
    clock.resetToLive();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('without live data: refused at once, no bars asked for', async () => {
    for (const cause of ['session_deferred', 'session_never_started']) enforcer.raiseModeCause(cause, { resource: ACCOUNT, detail: 'left from an earlier day' });
    const started = process.hrtime.bigint();
    await session.sessionOpen({ timestamp: OPEN });
    assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 5000, 'does not wait for the timeout');

    assert.deepStrictEqual(mock.callsOf('reqMarketDataType')[0].args, [1], 'asks for live data');
    const probe = mock.callsOf('reqMktData');
    assert.strictEqual(probe.length, 1);
    assert.strictEqual(probe[0].args[1].symbol, 'SPY');
    assert.deepStrictEqual(mock.callsOf('cancelMktData').map(c => c.args[0]), [probe[0].args[0]], 'probe cancelled');
    assert.strictEqual(mock.callsOf('reqRealTimeBars').length, 0);
    assert.strictEqual(runner().state, 'error');
    assert.match(runner().marketDataGate.failureReason, /10089/);
    assert.deepStrictEqual(active(), ['session_deferred', 'session_never_started'], 'nothing started, nothing cleared');
  });

  it('delayed quotes do not pass either', async () => {
    mock.noLiveData = false;
    mock.marketDataTypeValue = 3;
    at(OPEN + 3 * MIN);
    assert.strictEqual((await session.retrySession())[0].state, 'error');
    assert.strictEqual(mock.callsOf('reqRealTimeBars').length, 0);
  });

  it('a live answer to another request does not pass the check', async () => {
    const gate = runner().marketDataGate;
    gate.registerHandlers();
    const check = gate.check(null, { request: (id) => { mock.emit('marketDataType', id + 1, 1); mock.emit('error', new Error('Farm OK'), 2104, id); mock.emit('marketDataType', id, 3); } });
    assert.strictEqual((await check).passed, false);
  });

  it('live data that arrives mid-morning starts the session and clears the old causes', async () => {
    mock.marketDataTypeValue = 1;
    at(OPEN + 60 * MIN);
    assert.strictEqual((await session.retrySession())[0].state, 'awaiting_bars');
    bar(OPEN + 60 * MIN);
    assert.strictEqual(runner().state, 'running');
    assert.deepStrictEqual(active(), []);
    assert.strictEqual(mock.barSubs.size, 1);
    assert.deepStrictEqual(await session.retrySession(), [], 'a healthy runner is left alone');
  });

  it('a runner that gets no bars any more is started again, once IBKR is connected', async () => {
    at(OPEN + 65 * MIN);
    connected = false;
    assert.deepStrictEqual(await session.retrySession(), []);
    connected = true;
    const [r] = await session.retrySession();
    assert.strictEqual(r.why, 'no 5-second bars');
    assert.strictEqual(mock.barSubs.size, 1, 'the old subscription is gone');
    bar(OPEN + 66 * MIN);
    assert.strictEqual(runner().state, 'running');
  });

  it('nothing is retried after the close, and a failed day does not block the next', async () => {
    mock.noLiveData = true;
    at(OPEN + 100 * MIN);
    await session.retrySession();
    assert.strictEqual(runner().state, 'error');
    at(OPEN + 391 * MIN);
    assert.deepStrictEqual(await session.retrySession(), []);
    await session.sessionClose({ timestamp: clock.now() });
    assert.strictEqual(runner().state, 'stopped');

    mock.noLiveData = false;
    at(NEXT_OPEN);
    await session.sessionOpen({ timestamp: NEXT_OPEN });
    bar(NEXT_OPEN);
    assert.strictEqual(runner().state, 'running');
    await session.sessionClose({ timestamp: clock.now() });
  });

  it('a connection that comes back after the close starts nothing', async () => {
    connected = false;
    at(NEXT_OPEN);
    await session.sessionOpen({ timestamp: NEXT_OPEN });
    assert.deepStrictEqual(active(), ['session_deferred']);
    await session.sessionClose({ timestamp: clock.now() });
    connected = true;
    supervisor.emit('ready');
    await new Promise(r => setImmediate(r));
    assert.strictEqual(runner().state, 'stopped');
  });
});
