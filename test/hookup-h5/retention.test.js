'use strict';

/**
 * H5.4 Retention (docs/HOOKUP_PLAN_V2.md).
 *
 * The real bar_retention_cleanup handler purges through data/retention
 * instead of the flat 90-day SQL; the SQL runs only when switched off.
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const dataQuality = require('../../src/data/data-quality');
const data = require('../../src/scheduler/handlers/data');

const { SEEDED_ACCOUNT: ACCOUNT } = require('../helpers/seeded-account');
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 27, 7, 0); // Sunday 07:00 UTC, the task's slot

function addBar(symbol, timeframe, ageDays) {
  const t = NOW - ageDays * DAY;
  db.run(`INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
          VALUES (?, 1, ?, ?, 100, 100, 100, 100, 1, 'live', 0)`, [symbol, timeframe, t - (t % 60000)]);
}

function has(symbol, timeframe, ageDays) {
  const t = NOW - ageDays * DAY;
  return !!db.queryOne('SELECT 1 FROM bars WHERE symbol = ? AND timeframe = ? AND open_time = ?', [symbol, timeframe, t - (t % 60000)]);
}

describe('H5.4 retention', () => {
  let dbPath;
  let alerts;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h5-ret-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
  });

  after(() => {
    dataQuality.reset();
    clock.resetToLive();
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  beforeEach(() => {
    delete process.env.MIDAS_HOOKUP_H5_RETENTION;
    dataQuality.reset();
    clock.setTestTime(NOW);
    alerts = [];
    dataQuality.wire({ sendAlert: a => alerts.push(a) });
    db.run('DELETE FROM bars');
    db.run('DELETE FROM watchlist');
    db.run('UPDATE strategy_instances SET enabled = 0');
    db.run("INSERT INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at) VALUES (?, 'SPY', 756733, 'trade', 1, 0)", [ACCOUNT]);
    // An instance that needs 60 days of 1m bars
    db.run(`INSERT OR REPLACE INTO strategy_instances (id, strategy_name, category, account_id, symbols, timeframes, params, enabled, created_at)
            VALUES ('h5-ret', 'control', 'dayTrade', ?, '["QQQ"]', '["1m","5s"]', '{"warmupBars": 86400}', 1, 0)`, [ACCOUNT]);

    for (const sym of ['SPY', 'QQQ', 'IWM']) {
      addBar(sym, '1m', 5);
      addBar(sym, '1m', 45);
      addBar(sym, '1m', 120);
      addBar(sym, '1d', 120);
      addBar(sym, '1d', 800);
    }
  });

  it('requirements come from enabled instances and the watchlist', () => {
    const req = dataQuality.retentionRequirements();
    const qqq = req.filter(r => r.symbol === 'QQQ');
    assert.deepStrictEqual(qqq.map(r => [r.timeframe, r.warmupBars]), [['1m', 86400]]); // 5s is not stored
    assert.ok(req.some(r => r.symbol === 'SPY' && r.timeframe === '1d'));
    assert.ok(!req.some(r => r.symbol === 'IWM'));
  });

  it('the real handler purges by timeframe window and look-back, not a flat 90 days', async () => {
    await data.barRetentionCleanup({ timestamp: NOW });

    // SPY (watchlist): 1m kept 30 days, 1d kept 730 days
    assert.ok(has('SPY', '1m', 5));
    assert.ok(!has('SPY', '1m', 45));
    assert.ok(!has('SPY', '1m', 120));
    assert.ok(has('SPY', '1d', 120), 'daily bars outlive the old flat 90 days');
    assert.ok(!has('SPY', '1d', 800));

    // QQQ: the instance needs 60 days of 1m bars, so the purge is refused
    assert.ok(has('QQQ', '1m', 45));
    assert.ok(has('QQQ', '1m', 120));

    // IWM: nothing uses it; kept and reported, never silently deleted
    assert.ok(has('IWM', '1m', 120));
    assert.ok(alerts.some(a => a.alertKey === 'retention:orphaned_symbols'));

    const ev = db.queryOne("SELECT detail FROM events WHERE type = 'bar_retention_cleanup' ORDER BY id DESC LIMIT 1");
    const detail = JSON.parse(ev.detail);
    assert.strictEqual(detail.via, 'data/retention');
    assert.strictEqual(detail.deletedCount, 3);
    assert.ok(detail.refused.includes('QQQ 1m'));
    assert.ok(detail.orphaned.includes('IWM'));
  });

  it('switched off: the pre-H5 flat 90-day SQL runs instead (not both)', async () => {
    process.env.MIDAS_HOOKUP_H5_RETENTION = 'false';
    await data.barRetentionCleanup({ timestamp: NOW });
    assert.ok(!has('SPY', '1d', 120));
    assert.ok(!has('IWM', '1m', 120));
    assert.ok(has('SPY', '1m', 45));
    const ev = JSON.parse(db.queryOne("SELECT detail FROM events WHERE type = 'bar_retention_cleanup' ORDER BY id DESC LIMIT 1").detail);
    assert.strictEqual(ev.via, undefined);
    delete process.env.MIDAS_HOOKUP_H5_RETENTION;
  });
});
