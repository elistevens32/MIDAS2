'use strict';

/**
 * H5.6 Calendar (docs/HOOKUP_PLAN_V2.md).
 *
 * Exit criterion: the 2026-12-24 half day closes at 13:00 New York.
 *
 * No IBKR contract hours are stored (as in the real database today), so the
 * hours come from the static NYSE calendar loaded by the real calendar_fetch
 * handler (and at startup). The Bell, the session-relative scheduler
 * expressions, staleness and gap repair all follow it.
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
const resolver = require('../../src/scheduler/expression-resolver');
const { createIBKRProvider } = require('../../src/broker/ibkr-session-provider');
const dataQuality = require('../../src/data/data-quality');
const data = require('../../src/scheduler/handlers/data');

const NY = (y, m, d, hh, mm) => Date.UTC(y, m - 1, d, hh + 5, mm); // EST in December
const SPY = 756733;

describe('H5.6 calendar: the 2026-12-24 half day', () => {
  let dbPath;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-h5-cal-${Date.now()}-${process.pid}.db`);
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
    delete process.env.MIDAS_HOOKUP_H5_CALENDAR;
    dataQuality.reset();
    db.run('DELETE FROM trading_calendar');
    db.run('DELETE FROM calendar_discrepancies');
    db.run('UPDATE instruments SET trading_hours = NULL');
    bell.clearCache();
    clock.setTestTime(Date.UTC(2026, 11, 27, 6, 0)); // Sunday, the task's slot
    dataQuality.wire({ getIbkr: () => null });
  });

  it('without a calendar the Bell would keep 12-24 open until 16:00', () => {
    assert.strictEqual(bell.getSession('SPY', NY(2026, 12, 24, 10, 0)).close, NY(2026, 12, 24, 16, 0));
  });

  it('the real calendar_fetch handler loads the static calendar; 12-24 closes at 13:00', async () => {
    const r = await data.calendarFetch({ timestamp: clock.now() });
    assert.strictEqual(r.static.success, true);
    assert.ok(r.static.stored >= 20);
    assert.strictEqual(r.ibkr.skipped, true); // no IBKR hours stored yet

    const row = db.queryOne("SELECT status, close_time FROM trading_calendar WHERE exchange = 'NYSE' AND date = '2026-12-24'");
    assert.deepStrictEqual({ ...row }, { status: 'early_close', close_time: '13:00' });

    const s = bell.getSession('SPY', NY(2026, 12, 24, 10, 0));
    assert.strictEqual(s.open, NY(2026, 12, 24, 9, 30));
    assert.strictEqual(s.close, NY(2026, 12, 24, 13, 0));
    assert.strictEqual(s.isHalfDay, true);
    assert.strictEqual(bell.isHoliday('SPY', NY(2026, 12, 25, 10, 0)), true);
    assert.strictEqual(bell.getSession('SPY', NY(2026, 12, 23, 10, 0)).close, NY(2026, 12, 23, 16, 0));

    // Bell phases around the early close
    assert.strictEqual(bell.getPhase('SPY', NY(2026, 12, 24, 12, 45)).phase, 'close');
    assert.strictEqual(bell.getPhase('SPY', NY(2026, 12, 24, 13, 5)).phase, 'afterHours');
    assert.strictEqual(bell.msUntilClose('SPY', NY(2026, 12, 24, 12, 0)), 60 * 60 * 1000);

    // Scheduled tasks relative to the close (session_close_warning, session_close)
    assert.strictEqual(resolver.resolve('close-30m', { symbol: 'SPY', timestamp: NY(2026, 12, 24, 9, 0) }).resolved, NY(2026, 12, 24, 12, 30));
    assert.strictEqual(resolver.resolve('close+0m', { symbol: 'SPY', timestamp: NY(2026, 12, 24, 9, 0) }).resolved, NY(2026, 12, 24, 13, 0));

    // Staleness stops judging at 13:00; gap repair checks 09:30-13:00 only
    assert.strictEqual(dataQuality.marketState(NY(2026, 12, 24, 12, 0)).open, true);
    assert.strictEqual(dataQuality.marketState(NY(2026, 12, 24, 13, 30)).open, false);
    const windows = dataQuality.recentSessionWindows(NY(2026, 12, 28, 9, 15));
    assert.deepStrictEqual(windows.map(w => [w.start, w.end, w.isHalfDay]), [
      [NY(2026, 12, 24, 9, 30), NY(2026, 12, 24, 13, 0), true],
      [NY(2026, 12, 23, 9, 30), NY(2026, 12, 23, 16, 0), false]
    ]);
  });

  it('loaded at startup, before the first calendar_fetch', async () => {
    dataQuality.reset();
    db.run('DELETE FROM scheduled_tasks');
    dataQuality.wire({ startup: true, getIbkr: () => null });
    await new Promise(r => setImmediate(r));
    assert.strictEqual(bell.getSession('SPY', NY(2026, 12, 24, 10, 0)).close, NY(2026, 12, 24, 13, 0));
  });

  // SPY liquidHours from the paper Gateway on 2026-12-29: the overnight session is listed too
  const WITH_OVERNIGHT = '20261229:0930-20261229:1600;20261230:0930-20261230:1600;20261231:0930-20261231:1600;' +
    '20261231:2100-20270101:0000;20270103:2100-20270104:2000';

  it('overnight hours never replace the regular session, and rows stored from them are removed', async () => {
    clock.setTestTime(NY(2026, 12, 29, 17, 0));
    db.run('UPDATE instruments SET trading_hours = ? WHERE con_id = ?', [JSON.stringify({ liquidHours: WITH_OVERNIGHT }), SPY]);
    for (const [date, status, open, close] of [
      ['2026-12-28', 'open', '21:00', '20:00'], ['2026-12-31', 'early_close', '21:00', '00:00'], ['2027-01-03', 'open', '21:00', '20:00']
    ]) {
      db.run(`INSERT INTO trading_calendar (date, exchange, status, open_time, close_time, source, fetched_at)
              VALUES (?, 'NYSE', ?, ?, ?, 'ibkr', 0)`, [date, status, open, close]);
    }

    const r = await dataQuality.fetchCalendars();
    assert.strictEqual(r.removed, 3);
    assert.strictEqual(r.ibkr.stored, 3);
    const row = date => db.queryOne("SELECT status, open_time, close_time FROM trading_calendar WHERE exchange = 'NYSE' AND date = ?", [date]);
    assert.deepStrictEqual({ ...row('2026-12-31') }, { status: 'open', open_time: '09:30', close_time: '16:00' });
    assert.ok(!row('2026-12-28'));
    assert.ok(!row('2027-01-03'));
    assert.strictEqual((await dataQuality.fetchCalendars()).removed, 0);

    for (const day of [28, 29, 30, 31]) {
      const s = bell.getSession('SPY', NY(2026, 12, day, 10, 0));
      assert.deepStrictEqual([s.open, s.close, s.isHalfDay], [NY(2026, 12, day, 9, 30), NY(2026, 12, day, 16, 0), false], `12-${day}`);
    }
    assert.strictEqual(resolver.resolve('open+0m', { symbol: 'SPY', timestamp: NY(2026, 12, 31, 8, 0) }).resolved, NY(2026, 12, 31, 9, 30));
    assert.strictEqual(bell.isHoliday('SPY', NY(2027, 1, 1, 10, 0)), true);
    assert.strictEqual(bell.getSession('SPY', NY(2027, 1, 3, 12, 0)).open, null); // Sunday
    assert.strictEqual(bell.getSession('SPY', NY(2027, 1, 4, 10, 0)).open, NY(2027, 1, 4, 9, 30));
    for (const w of dataQuality.recentSessionWindows(NY(2026, 12, 29, 17, 0), 4)) assert.ok(w.start < w.end);
  });

  it('early closes and closed days count with overnight hours around them', () => {
    const { parseTradingHours } = require('../../src/broker/ibkr-session-provider');
    const p = parseTradingHours('20261224:0930-20261224:1300;20261224:2000-20261225:0350;20261225:CLOSED;20261225:2000-20261226:0350;' +
      '20261228:0930-20261228:1200,20261228:1300-20261228:1600');
    assert.deepStrictEqual(p['2026-12-24'], { openHour: 9, openMin: 30, closeHour: 13, closeMin: 0, halfDay: true });
    assert.deepStrictEqual(p['2026-12-25'], { closed: true });
    assert.deepStrictEqual(p['2026-12-28'], { openHour: 9, openMin: 30, closeHour: 16, closeMin: 0, halfDay: false });
  });

  it('IBKR hours win over the static calendar; a difference is recorded', async () => {
    // IBKR (contract refresh) says 12-31 closes early; the static file says a regular day
    db.run('UPDATE instruments SET trading_hours = ? WHERE con_id = ?', [
      JSON.stringify({ liquidHours: '20261224:0930-20261224:1300;20261225:CLOSED;20261231:0930-20261231:1300', timeZoneId: 'US/Eastern' }),
      SPY
    ]);
    const r = await data.calendarFetch({ timestamp: clock.now() });
    assert.strictEqual(r.ibkr.success, true);
    assert.strictEqual(r.discrepancies, 1);
    const d = db.queryOne("SELECT date, other_source, resolution FROM calendar_discrepancies");
    assert.deepStrictEqual({ ...d }, { date: '2026-12-31', other_source: 'nyse_static', resolution: 'ibkr_wins' });
    assert.strictEqual(db.queryOne("SELECT source FROM trading_calendar WHERE date = '2026-12-31'").source, 'ibkr');
    assert.strictEqual(bell.getSession('SPY', NY(2026, 12, 31, 10, 0)).close, NY(2026, 12, 31, 13, 0));
  });

  it('h5_calendar switched off: the Bell ignores the calendar table', async () => {
    await data.calendarFetch({ timestamp: clock.now() });
    process.env.MIDAS_HOOKUP_H5_CALENDAR = 'false';
    bell.clearCache();
    assert.strictEqual(bell.getSession('SPY', NY(2026, 12, 24, 10, 0)).close, NY(2026, 12, 24, 16, 0));
    const r = await data.calendarFetch({ timestamp: clock.now() });
    assert.strictEqual(r, undefined); // pre-H5 stub
    delete process.env.MIDAS_HOOKUP_H5_CALENDAR;
  });
});
