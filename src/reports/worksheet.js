'use strict';

/**
 * The daily report as a workbook, attached to the email:
 *   Summary       each strategy today and since it started, and the total
 *   Trades today  one row per trade closed on the report day
 *   All trades    the same, since each strategy started
 *   Daily P&L     one row per strategy and trading day, with a running total
 * Definitions are those of daily-report.js. Times are New York time.
 */

const dailyReport = require('./daily-report');
const render = require('./render');
const xlsx = require('./xlsx');

const MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const filename = report => `midas-report-${report.date}.xlsx`;

const usd = cents => ({ v: cents === null || cents === undefined ? null : cents / 100, s: 'usd' });
const percent = x => ({ v: x, s: 'percent' });
const ratio = x => ({ v: x, s: 'ratio' });
const header = names => names.map(v => ({ v, s: 'header' }));

const ET_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
});

/** A spreadsheet date (days since 1899-12-30) showing New York wall time. */
function timeET(ts) {
  const p = Object.fromEntries(ET_PARTS.formatToParts(ts).map(x => [x.type, Number(x.value)]));
  return { v: Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 86400000 + 25569, s: 'dateTime' };
}

const label = (id, isTest) => (isTest ? `${id} (plumbing test)` : id);

function summary(report) {
  const today = (name, s, blocked, watched) => [
    name, s.trades, s.wins, s.losses, percent(s.winRate), usd(s.grossCents), usd(s.commissionCents), usd(s.netCents),
    usd(s.avgWinCents), usd(s.avgLossCents), usd(-s.maxDrawdownCents), blocked, watched
  ];
  const longer = (name, s) => [
    name, s.all.firstDay, s.all.days || null, s.all.trades, percent(s.all.winRate), usd(s.netCents.week), usd(s.netCents.month),
    usd(s.netCents.quarter), usd(s.netCents.all), usd(s.capitalCents), percent(s.all.returnPct / 100), usd(-s.all.maxDrawdownCents),
    ratio(s.all.sharpe), ratio(s.all.calmar)
  ];
  const real = report.strategies.filter(s => !s.isTest);
  const tests = report.strategies.filter(s => s.isTest);
  const watched = s => (report.watch ? report.watch.byInstance[s.id] : undefined);
  const named = s => label(s.id, s.isTest);
  return [
    [{ v: `MIDAS daily report, ${render.longDate(report.date)}`, s: 'title' }],
    [render.headline(report)],
    [],
    header(['Today', 'Trades', 'Won', 'Lost', 'Win rate', 'Gross P&L', 'Commissions', 'Net P&L', 'Average win', 'Average loss', 'Max drawdown', 'Blocked entries', `Minutes watched${report.watch ? ` (of ${report.watch.sessionMinutes})` : ''}`]),
    ...real.map(s => today(named(s), s.today, s.blocked.total, watched(s))),
    today('All strategies', report.total.today, real.reduce((n, s) => n + s.blocked.total, 0)),
    ...tests.map(s => today(named(s), s.today, s.blocked.total)),
    [],
    header(['Since start', 'First trade closed', 'Trading days', 'Trades', 'Win rate', 'This week', 'This month', 'This quarter', 'Net P&L', 'Virtual capital', 'Return', 'Max drawdown', 'Sharpe', 'Calmar']),
    ...real.map(s => longer(named(s), s)),
    longer('All strategies', report.total),
    ...tests.map(s => longer(named(s), s)),
    [],
    ...report.notes.map(n => [{ v: `Check: ${n}`, s: 'note' }]),
    [{ v: `Paper trading. P&L is net of commissions, on closed trades. Returns use the virtual capital shown for each strategy. Plumbing tests are not in the totals. Sharpe and Calmar appear after ${report.minDaysForRatios} trading days.`, s: 'note' }]
  ];
}

const TRADE_WIDTHS = [30, 9, 7, 8, 20, 20, 10, 11, 11, 12, 13, 12, 12, 13, 13];

function tradeRows(trades) {
  return [
    header(['Strategy', 'Symbol', 'Side', 'Shares', 'Opened (ET)', 'Closed (ET)', 'Minutes', 'Entry', 'Exit', 'Gross P&L', 'Commissions', 'Net P&L', 'Slippage', 'IBKR net P&L', 'Forced exit']),
    ...trades.map(t => [
      label(t.instanceId, t.isTest), t.symbol, t.isLong ? 'long' : 'short', t.quantity, timeET(t.entryAt), timeET(t.exitAt),
      Math.round((t.exitAt - t.entryAt) / 6000) / 10, usd(t.entryPrice), usd(t.exitPrice), usd(t.grossPnLCents),
      usd(t.commissionCents), usd(t.netPnLCents), usd(t.slippageCents), usd(t.ibkrRealizedPnLCents), t.forcedExit ? 'yes' : null
    ])
  ];
}

function dailyRows(days) {
  return [
    header(['Date', 'Strategy', 'Trades', 'Won', 'Lost', 'Gross P&L', 'Commissions', 'Net P&L', 'Running net P&L']),
    ...days.map(d => [d.date, label(d.instanceId, d.isTest), d.trades, d.wins, d.losses, usd(d.grossCents), usd(d.commissionCents), usd(d.netCents), usd(d.cumulativeCents)])
  ];
}

/** @returns {Buffer} the .xlsx file for a report from daily-report.build() */
function build(report) {
  const { trades, days } = dailyReport.history(report);
  return xlsx.workbook([
    { name: 'Summary', rows: summary(report), widths: [30, 18, 13, 9, 10, 12, 13, 13, 13, 15, 14, 15, 24, 9] },
    { name: 'Trades today', rows: tradeRows(report.trades), widths: TRADE_WIDTHS, freezeRows: 1 },
    { name: 'All trades', rows: tradeRows(trades), widths: TRADE_WIDTHS, freezeRows: 1 },
    { name: 'Daily P&L', rows: dailyRows(days), widths: [12, 30, 8, 7, 7, 12, 13, 12, 16], freezeRows: 1 }
  ]);
}

module.exports = { build, filename, MIME };
