'use strict';

/**
 * Daily report: how each strategy did on one market day, and since it started.
 *
 * Built from stored fills through logging/attribution, on demand, so a
 * commission that arrives late corrects the report. Nothing here talks to IBKR.
 *
 * Conventions (to-do-plans/MULTI_STRATEGY_PLAN.md, section 6):
 *   - P&L is net of commissions and counts closed round trips on the New York
 *     market day of the exit. Slippage is already inside the fill prices.
 *   - Daily return = the day's net P&L / virtual capital ($25,000 a strategy
 *     unless config/strategies/defaults.yaml says otherwise for its instance).
 *     Days without a trade count as zero.
 *   - Sharpe = mean / standard deviation of daily returns x sqrt(252), with a
 *     risk-free rate of 0. Calmar = annualized mean return / max drawdown.
 *     Both are null under 20 trading days: they mean nothing on a few days.
 *   - Drawdown is measured on closed trades, from the highest point of net P&L.
 *   - The Control test harness checks the plumbing. It is reported apart and
 *     never counted in the totals.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const db = require('../core/db');
const clock = require('../core/clock');
const marketDay = require('../core/market-day');
const attribution = require('../logging/attribution');
const watch = require('./watch');

const MIN_DAYS_FOR_RATIOS = 20;
const TRADING_DAYS_PER_YEAR = 252;
const TEST_STRATEGIES = ['test-harness', 'control-random'];
const DEFAULT_CAPITAL = 25000;

let capitalCache = null;
let calendarCache = null;

function readYaml(...parts) {
  return yaml.load(fs.readFileSync(path.join(__dirname, '..', '..', 'config', ...parts), 'utf8')) || {};
}

/** Virtual capital of a strategy instance, in cents (config/strategies/defaults.yaml). */
function virtualCapitalCents(instanceId) {
  if (capitalCache === null) {
    try { capitalCache = readYaml('strategies', 'defaults.yaml'); } catch (err) { capitalCache = {}; /* no file */ }
  }
  const own = Number((capitalCache.virtual_capital_by_instance || {})[instanceId]);
  return Math.round((own || Number(capitalCache.virtual_capital) || DEFAULT_CAPITAL) * 100);
}

function calendar() {
  if (!calendarCache) {
    const doc = readYaml('market-calendar.yaml');
    const dateOf = v => (v instanceof Date ? v.toISOString().slice(0, 10) : String(v));
    calendarCache = {
      closed: new Map((doc.closed || []).map(d => [dateOf(d.date), d.name])),
      early: new Map((doc.early_close || []).map(d => [dateOf(d.date), d.close]))
    };
  }
  return calendarCache;
}

function isTradingDay(date) {
  const day = marketDay.weekday(date);
  return day !== 0 && day !== 6 && !calendar().closed.has(date);
}

/** Trading days from `from` to `to`, both included. */
function tradingDays(from, to) {
  const out = [];
  for (let d = from; d <= to; d = marketDay.addDays(d, 1)) if (isTradingDay(d)) out.push(d);
  return out;
}

/** Open and close of a trading day. */
function sessionOf(date) {
  const at = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return marketDay.startOfDate(date) + (h * 60 + m) * 60000; };
  return { open: at('09:30'), close: at(calendar().early.get(date) || '16:00') };
}

/** The newest trading day whose session has closed by `ts`. */
function lastClosedDay(ts) {
  let date = marketDay.marketDate(ts);
  for (let i = 0; i < 15; i++, date = marketDay.addDays(date, -1)) {
    if (!isTradingDay(date)) continue;
    if (ts >= sessionOf(date).close) return date;
  }
  return date;
}

/** First dates of the week (Monday), month and quarter that contain a date. */
function periodStarts(date) {
  const [y, m] = date.split('-').map(Number);
  const q = Math.floor((m - 1) / 3) * 3 + 1;
  return {
    week: marketDay.addDays(date, -((marketDay.weekday(date) + 6) % 7)),
    month: `${date.slice(0, 7)}-01`,
    quarter: `${y}-${String(q).padStart(2, '0')}-01`
  };
}

const sum = (list, pick) => list.reduce((t, x) => t + pick(x), 0);

function stats(trades) {
  const wins = trades.filter(t => t.netPnLCents > 0);
  const losses = trades.filter(t => t.netPnLCents <= 0);
  const net = sum(trades, t => t.netPnLCents);
  const gross = sum(trades, t => t.grossPnLCents);
  let equity = 0;
  let peak = 0;
  let maxDrawdown = 0;
  for (const t of trades) {
    equity += t.netPnLCents;
    peak = Math.max(peak, equity);
    maxDrawdown = Math.max(maxDrawdown, peak - equity);
  }
  return {
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? wins.length / trades.length : null,
    netCents: net,
    grossCents: gross,
    commissionCents: sum(trades, t => t.commissionCents),
    slippageCents: sum(trades, t => t.slippageCents),
    avgWinCents: wins.length ? Math.round(sum(wins, t => t.netPnLCents) / wins.length) : null,
    avgLossCents: losses.length ? Math.round(sum(losses, t => t.netPnLCents) / losses.length) : null,
    maxDrawdownCents: maxDrawdown,
    drawdownCents: peak - equity
  };
}

/** Sharpe and Calmar from daily net P&L; null values under the minimum sample. */
function ratios(dailyCents, capitalCents, maxDrawdownCents) {
  const days = dailyCents.length;
  if (days < MIN_DAYS_FOR_RATIOS) return { days, sharpe: null, calmar: null };
  const r = dailyCents.map(c => c / capitalCents);
  const mean = sum(r, x => x) / days;
  const sd = Math.sqrt(sum(r, x => (x - mean) ** 2) / (days - 1));
  return {
    days,
    sharpe: sd > 0 ? (mean / sd) * Math.sqrt(TRADING_DAYS_PER_YEAR) : null,
    calmar: maxDrawdownCents > 0 ? (mean * TRADING_DAYS_PER_YEAR) / (maxDrawdownCents / capitalCents) : null
  };
}

/** One strategy (or the total) from its closed trades up to the report day. */
function section(allTrades, date, capitalCents) {
  const at = t => marketDay.marketDate(t.exitAt);
  const from = periodStarts(date);
  const since = (start) => sum(allTrades.filter(t => at(t) >= start), t => t.netPnLCents);
  const today = allTrades.filter(t => at(t) === date);

  let daily = [];
  if (allTrades.length) {
    const byDay = new Map();
    for (const t of allTrades) byDay.set(at(t), (byDay.get(at(t)) || 0) + t.netPnLCents);
    const days = new Set([...tradingDays(at(allTrades[0]), date), ...byDay.keys()]);
    daily = [...days].sort().map(d => byDay.get(d) || 0);
  }
  const all = stats(allTrades);
  return {
    today: stats(today),
    netCents: { week: since(from.week), month: since(from.month), quarter: since(from.quarter), all: all.netCents },
    all: {
      ...all,
      firstDay: allTrades.length ? at(allTrades[0]) : null,
      returnPct: (all.netCents / capitalCents) * 100,
      maxDrawdownPct: (all.maxDrawdownCents / capitalCents) * 100,
      ...ratios(daily, capitalCents, all.maxDrawdownCents)
    }
  };
}

function blockedEntries(instanceId, range) {
  const rows = db.query(`
    SELECT outcome, COUNT(*) AS n FROM decision_log
    WHERE instance_id = ? AND created_at >= ? AND created_at < ? AND outcome LIKE 'blocked%'
    GROUP BY outcome ORDER BY n DESC
  `, [instanceId, range.since, range.until]);
  return { total: sum(rows, r => r.n), byOutcome: rows };
}

/** Things that make the day's numbers less certain, in plain words. */
function dataNotes(range, todayTrades) {
  const notes = [];
  const missing = db.queryOne(
    'SELECT COUNT(*) AS n FROM fills WHERE filled_at >= ? AND filled_at < ? AND commission_cents IS NULL AND COALESCE(busted_at, 0) = 0',
    [range.since, range.until]).n;
  if (missing) notes.push(`${missing} fill(s) have no commission from IBKR yet, so net P&L is too high until it arrives.`);

  const off = todayTrades.filter(t => t.ibkrDeltaCents !== null && Math.abs(t.ibkrDeltaCents) > 1);
  if (off.length) notes.push(`${off.length} trade(s) differ from IBKR's own P&L, by ${(sum(off, t => Math.abs(t.ibkrDeltaCents)) / 100).toFixed(2)} dollars in all.`);

  const gaps = db.query("SELECT detail FROM events WHERE type = 'process_gap' AND created_at >= ? AND created_at < ?", [range.since, range.until])
    .map((r) => { try { return JSON.parse(r.detail); } catch (e) { return {}; } })
    .filter(g => g.matters);
  if (gaps.length) notes.push(`MIDAS was not running ${gaps.length} time(s) during trading, ${Math.round(sum(gaps, g => g.gapMs || 0) / 60000)} minutes in all.`);
  return notes;
}

/**
 * @param {string} [date] - YYYY-MM-DD; default the last closed trading day
 * @returns {object} the report (see config notes above for the definitions)
 */
function build(date = lastClosedDay(clock.now())) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Bad report date ${date}`);
  const range = marketDay.dayRange(date);

  const rows = db.query(`
    SELECT si.id, si.strategy_name, si.version, si.enabled,
           EXISTS (SELECT 1 FROM fills f JOIN orders o ON o.id = f.order_id WHERE o.instance_id = si.id AND f.filled_at < ?) AS traded
    FROM strategy_instances si ORDER BY si.strategy_name, si.id
  `, [range.until]);

  const strategies = [];
  const realTrades = [];
  const dayTrades = [];
  for (const row of rows) {
    if (!row.enabled && !row.traded) continue;
    const trades = attribution.getTrades(row.id).filter(t => t.exitAt < range.until);
    const isTest = TEST_STRATEGIES.includes(row.strategy_name);
    const capitalCents = virtualCapitalCents(row.id);
    const today = trades.filter(t => t.exitAt >= range.since);
    if (!isTest) realTrades.push(...trades);
    dayTrades.push(...today.map(t => ({ ...t, instanceId: row.id, isTest })));
    strategies.push({
      id: row.id,
      name: row.strategy_name,
      version: row.version,
      enabled: row.enabled === 1,
      isTest,
      capitalCents,
      ...section(trades, date, capitalCents),
      blocked: blockedEntries(row.id, range)
    });
  }
  // Best net profit first: Eli's first metric
  strategies.sort((a, b) => a.isTest - b.isTest || b.today.netCents - a.today.netCents || a.id.localeCompare(b.id));
  realTrades.sort((a, b) => a.exitAt - b.exitAt);
  dayTrades.sort((a, b) => a.exitAt - b.exitAt);

  const real = strategies.filter(s => !s.isTest);
  const totalCapitalCents = sum(real, s => s.capitalCents);
  const active = real.filter(s => s.enabled).map(s => s.id);
  let watched = null;
  if (isTradingDay(date)) {
    const { open, close } = sessionOf(date);
    watched = watch.build(active, { open, until: Math.min(close, clock.now()) });
  }
  // Positions are current, so only a report on the newest day can show them
  const isLatest = date === lastClosedDay(clock.now()) || date === marketDay.marketDate(clock.now());
  return {
    date,
    generatedAt: clock.now(),
    tradingDay: isTradingDay(date),
    holiday: calendar().closed.get(date) || null,
    earlyClose: calendar().early.get(date) || null,
    minDaysForRatios: MIN_DAYS_FOR_RATIOS,
    total: { strategies: real.length, capitalCents: totalCapitalCents, ...section(realTrades, date, totalCapitalCents || virtualCapitalCents()) },
    strategies,
    trades: dayTrades,
    openPositions: isLatest
      ? db.query('SELECT instance_id AS instanceId, symbol, quantity, avg_entry_cents AS avgEntryCents, opened_at AS openedAt FROM positions WHERE quantity != 0 ORDER BY instance_id, symbol')
      : null,
    watch: watched,
    notes: [...watch.notes(watched, active, range), ...dataNotes(range, dayTrades)]
  };
}

/**
 * Everything behind a report, for the worksheet: each strategy's closed trades
 * up to the report day, and its result on every trading day since its first
 * trade (days without a trade count as zero).
 */
function history(report) {
  const { until } = marketDay.dayRange(report.date);
  const trades = [];
  const days = [];
  for (const s of report.strategies) {
    const own = attribution.getTrades(s.id).filter(t => t.exitAt < until)
      .map(t => ({ ...t, instanceId: s.id, isTest: s.isTest, date: marketDay.marketDate(t.exitAt) }));
    trades.push(...own);
    if (!own.length) continue;
    const dates = new Set([...tradingDays(own[0].date, report.date), ...own.map(t => t.date)]);
    let cumulativeCents = 0;
    for (const date of [...dates].sort()) {
      const day = stats(own.filter(t => t.date === date));
      cumulativeCents += day.netCents;
      days.push({ date, instanceId: s.id, isTest: s.isTest, ...day, cumulativeCents });
    }
  }
  trades.sort((a, b) => a.exitAt - b.exitAt);
  days.sort((a, b) => a.date.localeCompare(b.date));
  return { trades, days };
}

function _reset() {
  capitalCache = null;
  calendarCache = null;
}

module.exports = {
  build, history, stats, ratios, periodStarts, tradingDays, isTradingDay, lastClosedDay, virtualCapitalCents,
  MIN_DAYS_FOR_RATIOS, _reset
};
