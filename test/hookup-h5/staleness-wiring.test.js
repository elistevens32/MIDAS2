'use strict';

/**
 * H5.1 Staleness wiring (docs/HOOKUP_PLAN_V2.md).
 *
 * Bars arrive through the real subscription-manager path; the real
 * stale_data_check scheduler handler decides. Temp database with all
 * migrations, Bell with the real IBKR session provider (default hours).
 *
 *   - a frozen feed (no bars for any symbol) -> stale_market_data, reduce_only
 *   - one symbol silent while others update -> symbol_halted for it only
 *   - bars return -> causes cleared
 *   - outside the regular session -> nothing judged
 *   - h5_staleness switched off -> the pre-H5 check (log only)
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const bell = require('../../src/scheduler/bell');
const { createIBKRProvider } = require('../../src/broker/ibkr-session-provider');
const subscriptionManager = require('../../src/data/subscription-manager');
const barStore = require('../../src/data/bar-store');
const barEvents = require('../../src/data/bar-events');
const tradingModes = require('../../src/safety/trading-modes');
const dataQuality = require('../../src/data/data-quality');
const health = require('../../src/scheduler/handlers/health');

// 2026-12-22 (Tuesday) 10:00 New York = 15:00 UTC
const T0 = Date.UTC(2026, 11, 22, 15, 0, 0);
const MIN = 60 * 1000;

function activeCauses(key) {
  return db.query('SELECT cause_key, resource, mode FROM mode_causes WHERE cause_key = ? AND cleared_at IS NULL', [key]);
}

// Feed death is raised as the policy's stale_market_data detector
const FEED = 'stale_market_data';

let reqIds = {};

function bar(symbol, t) {
  const r = subscriptionManager.handleBar({
    reqId: reqIds[symbol],
    bar: { time: Math.floor(t / 1000), open: 500, high: 501, low: 499, close: 500.5, volume: 1000 }
  });
  assert.strictEqual(r.handled, true, `bar for ${symbol} not handled: ${r.reason}`);
}

describe('H5.1 staleness wiring', () => {
  let dbPath;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h5-stale-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    bell.injectProvider(createIBKRProvider());
  });

  after(() => {
    dataQuality.reset();
    subscriptionManager.reset();
    clock.resetToLive();
    bell.clearProvider();
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  beforeEach(() => {
    delete process.env.MIDAS_HOOKUP_H5_STALENESS;
    dataQuality.reset();
    subscriptionManager.reset();
    barStore.reset();
    db.run('DELETE FROM mode_causes');
    clock.setTestTime(T0);
    dataQuality.wire();
    subscriptionManager.init({ requestHistoricalData: () => {}, cancelHistoricalData: () => {} });
    reqIds = {};
    for (const [symbol, conId] of [['SPY', 756733], ['QQQ', 320227571]]) {
      reqIds[symbol] = subscriptionManager.subscribe({ symbol, conId, instanceId: 'test' }).requestId;
    }
  });

  it('the bar path reports to data-quality', () => {
    assert.ok(barEvents.listenerCount() >= 1);
    bar('SPY', T0 - MIN);
    assert.ok(require('../../src/data/staleness').getSymbolStatus('SPY'));
  });

  it('frozen feed: stale_market_data raised through the policy, reduce_only, entries blocked; cleared when bars return', async () => {
    bar('SPY', T0 - MIN);
    bar('QQQ', T0 - MIN);

    let r = await health.staleDataCheck({ timestamp: clock.now() });
    assert.strictEqual(r.checked, true);
    assert.strictEqual(r.feedDead, false);
    assert.strictEqual(tradingModes.getCurrentMode(), 'normal');

    clock.advanceTestTime(3 * MIN); // nothing arrives
    r = await health.staleDataCheck({ timestamp: clock.now() });
    assert.strictEqual(r.feedDead, true);
    assert.strictEqual(activeCauses(FEED).length, 1);
    assert.strictEqual(activeCauses(FEED)[0].resource, 'bar-feed');
    assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');
    assert.strictEqual(tradingModes.isActionAllowed('open').allowed, false);
    assert.strictEqual(tradingModes.isActionAllowed('close').allowed, true);
    // not reported as halted symbols
    assert.strictEqual(activeCauses('symbol_halted').length, 0);

    // a second check does not raise again
    await health.staleDataCheck({ timestamp: clock.now() });
    assert.strictEqual(db.queryOne("SELECT COUNT(*) AS n FROM mode_causes WHERE cause_key = 'stale_market_data'").n, 1);

    bar('SPY', clock.now() - MIN);
    bar('QQQ', clock.now() - MIN);
    r = await health.staleDataCheck({ timestamp: clock.now() });
    assert.strictEqual(r.feedRecovered, true);
    assert.strictEqual(activeCauses(FEED).length, 0);
    assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
  });

  it('one silent symbol while the feed is alive: that symbol is halted, not a dead feed', async () => {
    bar('SPY', T0 - MIN);
    bar('QQQ', T0 - MIN);
    for (let i = 1; i <= 3; i++) {
      clock.advanceTestTime(MIN);
      bar('SPY', clock.now() - MIN);
    }
    const r = await health.staleDataCheck({ timestamp: clock.now() });
    assert.strictEqual(r.feedDead, false);
    assert.deepStrictEqual(r.halted, ['QQQ']);
    assert.strictEqual(activeCauses(FEED).length, 0);
    const halted = activeCauses('symbol_halted');
    assert.strictEqual(halted.length, 1);
    assert.strictEqual(halted[0].resource, 'QQQ');

    bar('QQQ', clock.now() - MIN);
    const r2 = await health.staleDataCheck({ timestamp: clock.now() });
    assert.deepStrictEqual(r2.resumed, ['QQQ']);
    assert.strictEqual(activeCauses('symbol_halted').length, 0);
  });

  it('outside the regular session nothing is judged', async () => {
    bar('SPY', T0 - MIN);
    clock.setTestTime(Date.UTC(2026, 11, 22, 22, 0, 0)); // 17:00 New York
    const r = await health.staleDataCheck({ timestamp: clock.now() });
    assert.strictEqual(r.checked, false);
    assert.strictEqual(activeCauses(FEED).length, 0);

    clock.setTestTime(Date.UTC(2026, 11, 22, 14, 31, 0)); // 09:31, inside the opening grace
    const r2 = await health.staleDataCheck({ timestamp: clock.now() });
    assert.strictEqual(r2.checked, false);
    assert.strictEqual(r2.reason, 'opening_grace');
  });

  it('a stale_market_data raised elsewhere (watchdog) is not cleared by feed recovery', async () => {
    require('../../src/triage/enforcer').raiseModeCause(FEED, { detail: 'watchdog' });
    bar('SPY', T0 - MIN);
    bar('QQQ', T0 - MIN);
    clock.advanceTestTime(3 * MIN);
    await health.staleDataCheck({ timestamp: clock.now() });
    bar('SPY', clock.now() - MIN);
    bar('QQQ', clock.now() - MIN);
    const r = await health.staleDataCheck({ timestamp: clock.now() });
    assert.strictEqual(r.feedRecovered, true);
    assert.deepStrictEqual(activeCauses(FEED).map(c => c.resource), [null]);
  });

  it('h5_staleness switched off: the pre-H5 check runs instead (no cause)', async () => {
    dataQuality.reset();
    process.env.MIDAS_HOOKUP_H5_STALENESS = 'false';
    assert.strictEqual(dataQuality.isEnabled('staleness'), false);
    bar('SPY', T0 - MIN);
    clock.advanceTestTime(10 * MIN);
    const r = await health.staleDataCheck({ timestamp: clock.now() });
    assert.strictEqual(r, undefined); // legacy handler returns nothing
    assert.strictEqual(activeCauses(FEED).length, 0);
    delete process.env.MIDAS_HOOKUP_H5_STALENESS;
  });
});
