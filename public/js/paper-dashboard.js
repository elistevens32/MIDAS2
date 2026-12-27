'use strict';

/**
 * Live parts of the strategy dashboard: the summary strip, the numbers beside
 * each strategy, the side panel and the trade list. Polls the overview every
 * 5 seconds while the tab is visible, and reloads trades and chart markers
 * only when a strategy's fills changed.
 *
 * Needs on the page: #dash-summary, #dash-causes, #trade-list-body,
 * #trade-list-summary, #trade-scope, and .strategy-item[data-instance-id].
 */

class StrategyDashboard {
  /**
   * @param {object} o
   * @param {string} o.accountType
   * @param {() => object|null} o.getInstance - the selected strategy
   * @param {() => StrategyChart|null} o.getChart
   */
  constructor(o) {
    this.o = o;
    this.overview = null;
    this.versions = '';
    this.scope = 'one'; // 'one' strategy or 'all'
    this.pollMs = 5000;
    this.chartMs = 15000;
    this.lastChartAt = 0;
    this.stopped = false;

    document.getElementById('trade-scope')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-scope]');
      if (!btn) return;
      this.scope = btn.dataset.scope;
      for (const b of e.currentTarget.querySelectorAll('[data-scope]')) b.classList.toggle('active', b === btn);
      this.loadTrades();
    });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.tick(); });
  }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), this.pollMs);
  }

  /** Call after another strategy is selected. */
  instanceChanged() {
    this.renderPanel();
    if (this.scope === 'one') this.loadTrades();
  }

  async getJson(url) {
    const res = await fetch(url, { headers: { Accept: 'application/json' } });
    if (res.redirected && res.url.includes('/login')) {
      this.stopped = true;
      clearInterval(this.timer);
      throw new Error('Signed out. Reload the page to sign in.');
    }
    if (!res.ok) throw new Error(`MIDAS answered ${res.status}`);
    return res.json();
  }

  async tick() {
    if (this.stopped || document.hidden || this.busy) return;
    this.busy = true;
    try {
      this.overview = await this.getJson(`/strategies/api/${this.o.accountType}/overview`);
      this.renderSummary();
      this.renderSidebar();
      this.renderPanel();
      const versions = this.overview.instances.map(i => i.version).join(';');
      const changed = versions !== this.versions;
      this.versions = versions;
      if (changed) await this.loadTrades();
      if (changed || Date.now() - this.lastChartAt > this.chartMs) {
        this.lastChartAt = Date.now();
        const chart = this.o.getChart();
        if (chart) await chart.refresh();
      }
    } catch (err) {
      this.renderError(err.message);
    } finally {
      this.busy = false;
    }
  }

  async loadTrades() {
    const body = document.getElementById('trade-list-body');
    if (!body) return;
    const inst = this.o.getInstance();
    const all = this.scope === 'all';
    if (!all && !inst) return;
    const q = all ? '' : `&instanceId=${encodeURIComponent(inst.id)}`;
    try {
      const data = await this.getJson(`/strategies/api/${this.o.accountType}/trades?limit=100${q}`);
      // The selection may have changed while this was loading
      if (all !== (this.scope === 'all') || (!all && this.o.getInstance()?.id !== inst.id)) return;
      this.renderTrades(data, all);
    } catch (err) {
      this.renderError(err.message);
    }
  }

  // ─── Rendering (textContent only: names come from the database) ──────────

  renderSummary() {
    const o = this.overview;
    const box = document.getElementById('dash-summary');
    if (!box) return;
    const ready = o.connection === 'ready';
    const items = [
      ['Today, net', money(o.totals.today.netPnLCents), tone(o.totals.today.netPnLCents)],
      ['All time, net', money(o.totals.allTime.netPnLCents), tone(o.totals.allTime.netPnLCents)],
      ['Trades today', String(o.totals.today.trades), ''],
      ['Open positions', String(o.totals.openPositions), ''],
      ['Mode', o.noTrade ? 'no trading' : o.mode.replace(/_/g, ' '), o.mode === 'normal' && !o.noTrade ? 'positive' : 'negative'],
      ['IBKR', ready ? 'connected' : o.connection.replace(/_/g, ' '), ready ? 'positive' : 'negative'],
      ['Updated', timeOf(o.at), '']
    ];
    box.replaceChildren(...items.map(([label, value, cls]) => {
      const d = el('div', 'dash-stat');
      d.append(el('span', 'dash-stat-label', label), el('span', `dash-stat-value ${cls}`, value));
      return d;
    }));

    const causes = document.getElementById('dash-causes');
    if (causes) {
      const reasons = o.causes.map(c => c.detail || c.key);
      if (o.noTrade) reasons.unshift('MIDAS_NO_TRADE is on, so no orders are sent.');
      causes.className = 'alert alert-warning py-2 small';
      causes.textContent = reasons.length ? `New entries are limited: ${reasons.join(' · ')}` : '';
      causes.style.display = reasons.length ? 'block' : 'none';
    }
  }

  renderSidebar() {
    for (const i of this.overview.instances) {
      const item = document.querySelector(`.strategy-item[data-instance-id="${CSS.escape(i.id)}"]`);
      if (!item) continue;
      let line = item.querySelector('.strategy-live');
      if (!line) {
        line = el('div', 'strategy-live small');
        item.append(line);
      }
      const pos = i.positions.length
        ? i.positions.map(p => `${p.quantity > 0 ? '+' : ''}${p.quantity} ${p.symbol}`).join(', ')
        : 'flat';
      line.replaceChildren(
        el('span', `panel-value ${tone(i.today.netPnLCents)}`, money(i.today.netPnLCents)),
        document.createTextNode(` today · ${i.today.trades} trades · ${pos}`)
      );
      item.classList.toggle('disabled', !i.enabled);
    }
  }

  renderPanel() {
    const inst = this.o.getInstance();
    const i = inst && this.overview && this.overview.instances.find(x => x.id === inst.id);
    if (!i) return;
    const p = i.positions[0];
    const set = (id, text, cls = '') => {
      const e = document.getElementById(id);
      if (e) { e.textContent = text; e.className = `panel-value ${cls}`; }
    };
    const more = i.positions.length > 1 ? ` (+${i.positions.length - 1})` : '';
    set('panel-position', p ? `${p.quantity > 0 ? '+' : ''}${p.quantity} ${p.symbol}${more}` : 'Flat', p ? (p.quantity > 0 ? 'positive' : 'negative') : '');
    set('panel-entry', p ? price(p.avgEntryCents) : '--');
    const known = i.positions.length > 0 && i.positions.every(x => x.unrealizedCents !== null);
    const open = known ? i.positions.reduce((s, x) => s + x.unrealizedCents, 0) : null;
    set('panel-unrealized', open === null ? (p ? 'no recent price' : '--') : money(open), open === null ? '' : tone(open));
    set('panel-today-pnl', money(i.today.netPnLCents), tone(i.today.netPnLCents));
    set('panel-trades', String(i.today.trades));
    set('panel-winrate', i.allTime.winRate === null ? '--' : `${Math.round(i.allTime.winRate * 100)}%`);
    set('panel-all-pnl', money(i.allTime.netPnLCents), tone(i.allTime.netPnLCents));
    set('panel-drawdown', i.allTime.maxDrawdownCents ? money(-i.allTime.maxDrawdownCents) : '$0.00');
    const chart = this.o.getChart();
    const lines = chart && p ? chart.levelsFor(i.id) : null;
    set('panel-stop', lines && lines.stopPrice ? `$${lines.stopPrice.toFixed(2)}` : '--');
    set('panel-target', lines && lines.targetPrice ? `$${lines.targetPrice.toFixed(2)}` : '--');
  }

  renderTrades(data, showStrategy) {
    const body = document.getElementById('trade-list-body');
    const head = document.getElementById('trade-list-strategy-head');
    if (head) head.style.display = showStrategy ? '' : 'none';
    const summary = document.getElementById('trade-list-summary');
    if (summary) {
      const shown = data.trades.length < data.totalCount ? `, newest ${data.trades.length} shown` : '';
      summary.textContent = `${data.totalCount} closed${shown} · net ${money(data.netPnLCents)}`;
    }
    if (data.trades.length === 0) {
      const tr = el('tr');
      const td = el('td', 'text-center text-muted py-4', 'No closed trades yet.');
      td.colSpan = 9;
      tr.append(td);
      body.replaceChildren(tr);
      return;
    }
    body.replaceChildren(...data.trades.map((t) => {
      const tr = el('tr');
      tr.append(el('td', '', dateTime(t.exitAt)));
      if (showStrategy) tr.append(el('td', '', t.instanceId));
      tr.append(
        el('td', '', t.symbol),
        el('td', '', t.side + (t.forcedExit ? ' (flattened)' : '')),
        el('td', 'text-right', String(t.quantity)),
        el('td', 'text-right', price(t.entryPriceCents)),
        el('td', 'text-right', price(t.exitPriceCents)),
        el('td', 'text-right', price(t.commissionCents)),
        el('td', `text-right panel-value ${tone(t.netPnLCents)}`, money(t.netPnLCents)),
        el('td', 'text-right', held(t.exitAt - t.entryAt))
      );
      return tr;
    }));
  }

  renderError(message) {
    const causes = document.getElementById('dash-causes');
    if (!causes) return;
    causes.className = 'alert alert-danger py-2 small';
    causes.textContent = `Live numbers stopped updating: ${message}`;
    causes.style.display = 'block';
  }
}

function el(tag, cls = '', text = null) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== null) e.textContent = text;
  return e;
}

const ET = 'America/New_York';
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const price = cents => usd.format(cents / 100);
const money = cents => (cents > 0 ? '+' : '') + usd.format(cents / 100);
const tone = cents => (cents > 0 ? 'positive' : cents < 0 ? 'negative' : '');
const timeOf = ts => `${new Date(ts).toLocaleTimeString('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit', second: '2-digit' })} ET`;
const dateTime = ts => new Date(ts).toLocaleString('en-US', { timeZone: ET, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });

function held(ms) {
  const s = Math.round(ms / 1000);
  if (s < 90) return `${s} s`;
  const m = Math.round(s / 60);
  return m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

window.StrategyDashboard = StrategyDashboard;
