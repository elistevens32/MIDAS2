'use strict';

/**
 * H5.5 Contract details (docs/HOOKUP_PLAN_V2.md).
 *
 * The real contract_refresh handler asks a fake IBKR client for contract
 * details (answered through the real event dispatcher); broker/contract-details
 * stores them through core/contract-ref; the session provider and the Bell
 * then use IBKR's regular-session hours: 2026-12-24 closes at 13:00.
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
const { createIBKRProvider, parseTradingHours } = require('../../src/broker/ibkr-session-provider');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');
const contractRef = require('../../src/core/contract-ref');
const dataQuality = require('../../src/data/data-quality');
const data = require('../../src/scheduler/handlers/data');

const ACCOUNT = 'DUR448597';
const SPY = 756733;
const NOW = Date.UTC(2026, 11, 22, 11, 0); // Tue 06:00 New York, the task's slot

// IBKR's current format: date:time-date:time
const LIQUID = '20261222:0930-20261222:1600;20261223:0930-20261223:1600;20261224:0930-20261224:1300;20261225:CLOSED;20261226:CLOSED';
const TRADING = '20261222:0400-20261222:2000;20261223:0400-20261223:2000;20261224:0400-20261224:1300;20261225:CLOSED;20261226:CLOSED';

function spyDetails(conId = SPY) {
  return {
    contract: { conId, symbol: 'SPY', secType: 'STK', exchange: 'SMART', primaryExch: 'ARCA', currency: 'USD' },
    minTick: 0.01,
    tradingHours: TRADING,
    liquidHours: LIQUID,
    timeZoneId: 'US/Eastern'
  };
}

function fakeIb({ answers = {}, errors = {} } = {}) {
  const requests = [];
  return {
    requests,
    reqContractDetails(reqId, contract) {
      requests.push({ reqId, contract });
      setImmediate(() => {
        if (errors[contract.symbol]) {
          dispatcher.dispatch(ACCOUNT, EventType.ERROR, { reqId, code: errors[contract.symbol], error: new Error('No security definition has been found') });
          return;
        }
        for (const cd of (answers[contract.symbol] || [])) {
          dispatcher.dispatch(ACCOUNT, EventType.CONTRACT_DETAILS, { reqId, contractDetails: cd });
        }
        dispatcher.dispatch(ACCOUNT, EventType.CONTRACT_DETAILS_END, { reqId });
      });
    }
  };
}

describe('H5.5 contract refresh', () => {
  let dbPath;
  let alerts;
  let ib;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h5-contract-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    bell.injectProvider(createIBKRProvider());
  });

  after(() => {
    dataQuality.reset();
    clock.resetToLive();
    bell.clearProvider();
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  beforeEach(() => {
    delete process.env.MIDAS_HOOKUP_H5_CONTRACTS;
    dataQuality.reset();
    bell.clearCache();
    clock.setTestTime(NOW);
    db.run('DELETE FROM watchlist');
    db.run('UPDATE strategy_instances SET enabled = 0');
    db.run("INSERT INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at) VALUES (?, 'SPY', ?, 'trade', 1, 0)", [ACCOUNT, SPY]);
    db.run('UPDATE instruments SET trading_hours = NULL, last_updated = 0');
    alerts = [];
    ib = fakeIb({ answers: { SPY: [spyDetails()] } });
    dataQuality.wire({ getIbkr: () => ({ accountId: ACCOUNT, ib }), sendAlert: a => alerts.push(a) });
  });

  it('parses IBKR hours in both the current and the old format', () => {
    const cur = parseTradingHours(LIQUID);
    assert.deepStrictEqual(cur['2026-12-24'], { openHour: 9, openMin: 30, closeHour: 13, closeMin: 0, halfDay: true });
    assert.strictEqual(cur['2026-12-23'].halfDay, false);
    assert.deepStrictEqual(cur['2026-12-25'], { closed: true });
    const old = parseTradingHours('20241224:0930-1300;20241225:CLOSED');
    assert.strictEqual(old['2024-12-24'].closeHour, 13);
  });

  it('before a refresh the Bell assumes a normal day on 12-24 (no hours stored)', () => {
    const s = bell.getSession('SPY', Date.UTC(2026, 11, 24, 15, 0));
    assert.strictEqual(s.close, Date.UTC(2026, 11, 24, 21, 0));
  });

  it('the real handler refreshes SPY; the Bell then closes 12-24 at 13:00 and 12-25 is a holiday', async () => {
    assert.strictEqual(dataQuality.contractsNeedRefresh(), true);
    const r = await data.contractRefresh({ timestamp: NOW });
    assert.strictEqual(r.ran, true);
    assert.strictEqual(r.results.SPY.result, 'success');

    // asked by conId, so the answer is unambiguous
    assert.strictEqual(ib.requests[0].contract.conId, SPY);
    assert.strictEqual(ib.requests[0].contract.exchange, 'SMART');

    const inst = contractRef.getByConId(SPY);
    assert.strictEqual(inst.tickSizeCents, 1);
    assert.strictEqual(inst.tradingHours.liquidHours, LIQUID);
    assert.strictEqual(inst.tradingHours.timeZoneId, 'US/Eastern');
    assert.strictEqual(dataQuality.contractsNeedRefresh(), false);

    const halfDay = bell.getSession('SPY', Date.UTC(2026, 11, 24, 15, 0));
    assert.strictEqual(halfDay.open, Date.UTC(2026, 11, 24, 14, 30)); // 09:30 New York, regular hours not 04:00
    assert.strictEqual(halfDay.close, Date.UTC(2026, 11, 24, 18, 0)); // 13:00 New York
    assert.strictEqual(halfDay.isHalfDay, true);
    assert.strictEqual(bell.getPhase('SPY', Date.UTC(2026, 11, 24, 18, 5)).phase, 'afterHours');
    assert.strictEqual(bell.isHoliday('SPY', Date.UTC(2026, 11, 25, 15, 0)), true);
    assert.strictEqual(bell.getSession('SPY', Date.UTC(2026, 11, 23, 15, 0)).close, Date.UTC(2026, 11, 23, 21, 0));
  });

  it('an ambiguous or unknown symbol is not stored; the old details stay and an alert is sent', async () => {
    db.run("INSERT INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at) VALUES (?, 'ZZZZ', 999999, 'watch', 1, 0)", [ACCOUNT]);
    db.run(`INSERT OR REPLACE INTO strategy_instances (id, strategy_name, category, account_id, symbols, timeframes, params, enabled, created_at)
            VALUES ('h5-cd', 'control', 'dayTrade', ?, '["DUAL"]', '["1m"]', '{}', 1, 0)`, [ACCOUNT]);
    ib = fakeIb({
      answers: { SPY: [spyDetails()], DUAL: [spyDetails(111), spyDetails(222)] },
      errors: { ZZZZ: 200 }
    });
    const r = await dataQuality.refreshContracts({ reason: 'test' });
    assert.strictEqual(r.results.SPY.result, 'success');
    assert.strictEqual(r.results.DUAL.result, 'ambiguous');
    assert.strictEqual(r.results.ZZZZ.result, 'not_found');
    assert.strictEqual(contractRef.getByConId(111), null);
    assert.ok(alerts.some(a => a.alertKey === 'contracts:refresh_failed'));
    db.run("DELETE FROM watchlist WHERE symbol = 'ZZZZ'");
    db.run("UPDATE strategy_instances SET enabled = 0 WHERE id = 'h5-cd'");
  });

  it('no IBKR connection: nothing changes, recorded', async () => {
    dataQuality.wire({ getIbkr: () => null });
    const r = await data.contractRefresh({ timestamp: NOW });
    assert.strictEqual(r.ran, false);
    assert.strictEqual(contractRef.getByConId(SPY).tradingHours, null);
  });

  it('h5_contracts switched off: the pre-H5 stub runs (no IBKR request)', async () => {
    process.env.MIDAS_HOOKUP_H5_CONTRACTS = 'false';
    const r = await data.contractRefresh({ timestamp: NOW });
    assert.strictEqual(r, undefined);
    assert.strictEqual(ib.requests.length, 0);
    delete process.env.MIDAS_HOOKUP_H5_CONTRACTS;
  });

  it('the data-quality tasks are loaded from scheduled-tasks.yaml', () => {
    db.run('DELETE FROM scheduled_tasks');
    const r = dataQuality.loadScheduledTasks();
    assert.deepStrictEqual(r.loaded.sort(), ['bar_retention_cleanup', 'calendar_fetch', 'contract_refresh', 'preopen_check', 'stale_data_check']);
    const rows = db.query('SELECT id, next_run_at FROM scheduled_tasks ORDER BY id');
    assert.strictEqual(rows.length, 5);
    assert.ok(rows.every(row => row.next_run_at > 0));

    process.env.MIDAS_HOOKUP_H5_CONTRACTS = 'false';
    db.run('DELETE FROM scheduled_tasks');
    assert.ok(!dataQuality.loadScheduledTasks().loaded.includes('contract_refresh'));
    delete process.env.MIDAS_HOOKUP_H5_CONTRACTS;
  });
});
