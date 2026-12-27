'use strict';

/**
 * Live dashboard data: overview, trade list, chart markers and position lines,
 * served by the real routers from fills booked by the real order manager; and
 * the browser script that draws them, in a minimal page.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');

const fx = require('../helpers/h6-harness-fixture');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const marketDay = require('../../src/core/market-day');
const overview = require('../../src/ui/strategy-overview');

const TODAY = Date.UTC(2026, 11, 22, 15, 0); // 10:00 New York
let server, base;

const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };
const commission = (...shares) => shares.reduce((s, n) => s + Math.round(fx.ibkrCommission(n) * 100), 0);

describe('live dashboard', () => {
  before(() => {
    fx.setup();
    overview._reset();
    fx.setTime(TODAY - 24 * 3600 * 1000);
    fx.cycle({ direction: 'long', qty: 100, entry: 450, exit: 449 }); // yesterday, -$100
    fx.setTime(TODAY);
    fx.cycle({ direction: 'short', qty: 100, entry: 450, exit: 448 }); // today, +$200
    fx.fill(fx.submitOrder({ action: 'BUY', quantity: 10, decisionPriceCents: 45000 }), 10, 450); // open long
    db.run("INSERT INTO orders (id, account_id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, stop_price_cents, tif, status, last_updated, bracket_role, is_protective) VALUES ('s1', ?, 's1', ?, 'SPY', 756733, 'SELL', 10, 'STP', 44100, 'GTC', 'presubmitted', ?, 'stop', 1)",
      [fx.ACCOUNT, fx.INSTANCE, clock.now()]);
    const app = express();
    app.use(express.json());
    app.set('views', path.join(__dirname, '../../views'));
    app.set('view engine', 'ejs');
    app.use((req, res, next) => { res.locals.user = { username: 'test' }; res.locals.messages = {}; res.locals.phase = 0; next(); });
    app.use('/strategies', require('../../routes/strategies'));
    app.use('/chart-data', require('../../routes/chart-data'));
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => { server.close(); overview._reset(); fx.teardown(); });

  it('overview: today and all time net of commissions, position, totals', async () => {
    const { status, body } = await get('/strategies/api/paper/overview');
    assert.strictEqual(status, 200);
    const i = body.instances.find(x => x.id === fx.INSTANCE);
    assert.strictEqual(i.today.netPnLCents, 20000 - commission(100, 100));
    assert.strictEqual(i.allTime.netPnLCents, 10000 - commission(100, 100, 100, 100));
    assert.strictEqual(i.today.trades, 1);
    assert.strictEqual(i.positions[0].quantity, 10);
    assert.strictEqual(i.positions[0].unrealizedCents, null, 'no recent price, so no guess');
    assert.strictEqual(body.totals.today.netPnLCents, i.today.netPnLCents);
    assert.strictEqual(body.instances.length, 4, 'idle strategies are listed too');
  });

  it('a late commission changes the numbers although no fill was added', async () => {
    const before = (await get('/strategies/api/paper/overview')).body.instances.find(x => x.id === fx.INSTANCE);
    const last = db.queryOne('SELECT MAX(id) AS id FROM fills WHERE is_entry = 0').id;
    const { commission_cents: c } = db.queryOne('SELECT commission_cents FROM fills WHERE id = ?', [last]);
    db.run('UPDATE fills SET commission_cents = NULL WHERE id = ?', [last]);
    const without = (await get('/strategies/api/paper/overview')).body.instances.find(x => x.id === fx.INSTANCE);
    assert.strictEqual(without.today.netPnLCents, before.today.netPnLCents + c);
    db.run('UPDATE fills SET commission_cents = ? WHERE id = ?', [c, last]);
    const again = (await get('/strategies/api/paper/overview')).body.instances.find(x => x.id === fx.INSTANCE);
    assert.strictEqual(again.today.netPnLCents, before.today.netPnLCents);
  });

  it('trades: newest first, by strategy or all, with a limit', async () => {
    const { body } = await get('/strategies/api/paper/trades?limit=1');
    assert.strictEqual(body.totalCount, 2);
    assert.strictEqual(body.trades.length, 1);
    assert.deepStrictEqual([body.trades[0].side, body.trades[0].grossPnLCents], ['short', 20000]);
    assert.strictEqual((await get('/strategies/api/paper/trades?instanceId=harness-QQQ')).body.totalCount, 0);
    assert.strictEqual((await get('/strategies/api/other/trades')).status, 400);
  });

  it('chart markers: entries and exits with the right side, on their bar', async () => {
    const { status, body } = await get(`/chart-data/fills/SPY?timeframe=5m&since=${TODAY - 1000}&instanceId=${fx.INSTANCE}`);
    assert.strictEqual(status, 200, body.error);
    assert.deepStrictEqual(body.markers.map(m => [m.text, m.direction, m.shape]),
      [['S', 'short', 'arrowDown'], ['X', 'short', 'arrowUp'], ['L', 'long', 'arrowUp']]);
    for (const m of body.markers) assert.strictEqual(m.time % 300, 0);
    const daily = await get(`/chart-data/fills/SPY?timeframe=1d&since=${TODAY - 1000}`);
    assert.strictEqual(daily.body.markers[0].time, '2026-12-22');
  });

  it('position lines: entry and the working stop', async () => {
    const { status, body } = await get('/chart-data/positions/SPY');
    assert.strictEqual(status, 200, body.error);
    assert.deepStrictEqual(body.positions, [{ instanceId: fx.INSTANCE, quantity: 10, avgPrice: 450, side: 'long', stopPrice: 441, targetPrice: null }]);
  });

  it('the paper page shows the enabled account, and its scripts parse', async () => {
    const res = await fetch(`${base}/strategies/paper`);
    const html = await res.text();
    assert.strictEqual(res.status, 200, html.slice(0, 500));
    assert.match(html, /data-instance-id="harness-SPY"/);
    for (const id of ['dash-summary', 'trade-list-body', 'history-note', 'no-data-reason']) assert.ok(html.includes(`id="${id}"`), id);
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    assert.ok(inline.some(s => s.includes('new StrategyDashboard(')));
    for (const s of inline) assert.doesNotThrow(() => new vm.Script(s));
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(__dirname, '../../public/js/strategy-chart.js'), 'utf8')));
  });

  it('the page script draws the summary, panel and trade list', async () => {
    const page = fakePage(['dash-summary', 'dash-causes', 'trade-list-body', 'trade-list-summary', 'trade-scope', 'trade-list-strategy-head',
      'panel-position', 'panel-today-pnl', 'panel-unrealized', 'panel-stop']);
    const window = {};
    let refreshed = 0;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../public/js/paper-dashboard.js'), 'utf8'), {
      window, document: page.document, CSS: { escape: s => s }, Intl, Date, console, setInterval: () => 0, clearInterval() {},
      encodeURIComponent, fetch: (u) => fetch(base + u)
    });
    const d = new window.StrategyDashboard({
      accountType: 'paper',
      getInstance: () => ({ id: fx.INSTANCE }),
      getChart: () => ({ refresh: async () => { refreshed++; }, levelsFor: () => ({ stopPrice: 441, targetPrice: null }) })
    });
    await d.tick();
    assert.strictEqual(page.text('panel-position'), '+10 SPY');
    assert.strictEqual(page.text('panel-today-pnl'), '+$197.98');
    assert.strictEqual(page.text('panel-unrealized'), 'no recent price');
    assert.strictEqual(page.text('panel-stop'), '$441.00');
    assert.match(page.text('dash-summary'), /Today, net\+\$197\.98/);
    assert.match(page.text('trade-list-summary'), /^2 closed · net/);
    assert.match(page.text('trade-list-body'), /SPYshort100\$450\.00\$448\.00/);
    assert.strictEqual(refreshed, 1);
    await d.tick();
    assert.strictEqual(refreshed, 1, 'nothing changed, so the chart is left alone');
  });
});

it('market days follow New York, in winter and summer', () => {
  assert.strictEqual(marketDay.marketDate(Date.UTC(2026, 11, 23, 4, 59)), '2026-12-22');
  assert.strictEqual(marketDay.startOfDate('2026-12-22'), Date.UTC(2026, 11, 22, 5));
  assert.strictEqual(marketDay.startOfDate('2026-07-01'), Date.UTC(2026, 6, 1, 4));
  const r = marketDay.dayRange('2026-11-01'); // clocks go back
  assert.strictEqual(r.until - r.since, 25 * 3600 * 1000);
  assert.strictEqual(marketDay.addDays('2026-12-31', 1), '2027-01-01');
});

/** Just enough DOM for paper-dashboard.js. */
function fakePage(ids) {
  class El {
    constructor() { this.children = []; this.own = ''; this.style = {}; this.dataset = {}; this.classList = { toggle() {} }; }
    set textContent(t) { this.own = String(t); this.children = []; }
    get textContent() { return this.own + this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); }
    append(...c) { this.children.push(...c); }
    replaceChildren(...c) { this.own = ''; this.children = c; }
    addEventListener() {}
    querySelector() { return null; }
  }
  const byId = Object.fromEntries(ids.map(id => [id, new El()]));
  return {
    text: id => byId[id].textContent,
    document: {
      hidden: false, addEventListener() {}, getElementById: id => byId[id] || null, querySelector: () => null,
      createElement: () => new El(), createTextNode: t => t
    }
  };
}
