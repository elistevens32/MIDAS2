'use strict';

/**
 * The daily report as HTML, plain text and CSV.
 *
 * The page and the email share one HTML body. Mail apps drop <style> blocks
 * and scripts, so every style is inline and the layout is tables.
 */

const { duration } = require('./watch');

const ET = 'America/New_York';
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

const plain = cents => usd.format((cents || 0) / 100);
const signed = cents => (cents > 0 ? '+' : '') + plain(cents);
const pct = (x, digits = 1) => `${x.toFixed(digits)}%`;
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const timeET = ts => new Date(ts).toLocaleTimeString('en-US', { timeZone: ET, hour: 'numeric', minute: '2-digit' });
const longDate = date => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
const shortDate = date => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const GREEN = '#1e7e34';
const RED = '#c82333';
const MUTED = '#6c757d';
const FONT = 'font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;';
const color = cents => (cents > 0 ? `color:${GREEN};` : cents < 0 ? `color:${RED};` : '');
const TH = `padding:6px 8px;font-size:12px;font-weight:600;color:${MUTED};border-bottom:2px solid #dee2e6;white-space:nowrap;`;
const TD = 'padding:6px 8px;font-size:13px;border-bottom:1px solid #eef0f3;white-space:nowrap;font-variant-numeric:tabular-nums;';

/** A table: columns are [title, 'left'|'right'], cells are strings (escaped) or { html }. */
function table(columns, rows) {
  const cell = (c, i, style, tag) => {
    const value = c && typeof c === 'object' ? c : { text: c };
    return `<${tag} style="${style}text-align:${columns[i][1]};${value.style || ''}">${esc(value.text)}</${tag}>`;
  };
  return '<div style="overflow-x:auto;"><table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;">'
    + `<tr>${columns.map((c, i) => cell(c[0], i, TH, 'th')).join('')}</tr>`
    + rows.map(r => `<tr>${r.map((c, i) => cell(c, i, TD, 'td')).join('')}</tr>`).join('')
    + '</table></div>';
}

const h2 = text => `<h2 style="font-size:16px;margin:24px 0 8px;">${esc(text)}</h2>`;
const note = text => `<p style="font-size:12px;color:${MUTED};margin:6px 0;">${esc(text)}</p>`;
const money = cents => ({ text: signed(cents), style: color(cents) });

/** 'none' or 'partial' when the strategies were not watching (all) the session. */
const blind = report => (report.watch && report.watch.status !== 'full' ? report.watch.status : null);
const watchedOf = w => `${duration(w.watchedMinutes)} of ${duration(w.sessionMinutes)}`;

function headline(report) {
  if (!report.tradingDay) return `The market was closed${report.holiday ? ` for ${report.holiday}` : ''}.`;
  const t = report.total.today;
  if (report.total.strategies === 0) return 'No strategy is running yet. Only plumbing tests are listed below.';
  const result = t.trades === 0 ? 'No trades closed.'
    : `${signed(t.netCents)} net on ${plural(t.trades, 'trade')}, after ${plain(t.commissionCents)} in commissions.`;
  if (blind(report) === 'none') return `Problem: the strategies could not watch the market. ${result}`;
  if (blind(report)) return `Problem: not every strategy had live prices all day (least: ${watchedOf(report.watch)}). ${result}`;
  if (t.trades > 0 || !report.watch) return result;
  const n = Object.keys(report.watch.byInstance).length;
  return `${result} ${plural(n, 'strategy', 'strategies')} watched the market all day.`;
}

function subject(report) {
  const day = shortDate(report.date);
  if (!report.tradingDay) return `MIDAS ${day}: no trades`;
  const { trades, netCents } = report.total.today;
  const problem = blind(report) === 'none' ? 'PROBLEM, strategies could not watch the market, '
    : blind(report) ? `PROBLEM, live prices for only ${watchedOf(report.watch)}, ` : '';
  return `MIDAS ${day}: ${problem}${trades === 0 ? 'no trades' : `${signed(netCents)} net, ${plural(trades, 'trade')}`}`;
}

function ratio(value, all, min) {
  return value === null ? { text: all.days < min ? `day ${all.days} of ${min}` : 'n/a', style: `color:${MUTED};` } : value.toFixed(2);
}

function watchCell(s, report) {
  const n = report.watch ? report.watch.byInstance[s.id] : undefined;
  if (n === undefined) return '-';
  return { text: n ? duration(n) : 'not at all', style: n < report.watch.sessionMinutes * 0.9 ? `color:${RED};` : '' };
}

function strategyTables(list, report) {
  const today = table(
    [['Strategy', 'left'], ['Net P&L', 'right'], ['Trades', 'right'], ['Won', 'right'], ['Avg win', 'right'], ['Avg loss', 'right'], ['Commissions', 'right'], ['Max drawdown', 'right'], ['Blocked', 'right'], ['Watched', 'right']],
    list.map(s => [
      s.id, money(s.today.netCents), s.today.trades,
      s.today.winRate === null ? '-' : pct(s.today.winRate * 100, 0),
      s.today.avgWinCents === null ? '-' : signed(s.today.avgWinCents),
      s.today.avgLossCents === null ? '-' : signed(s.today.avgLossCents),
      plain(s.today.commissionCents),
      s.today.maxDrawdownCents ? plain(-s.today.maxDrawdownCents) : '-',
      s.blocked.total || '-', watchCell(s, report)
    ])
  );
  const longer = table(
    [['Strategy', 'left'], ['Week', 'right'], ['Month', 'right'], ['Quarter', 'right'], ['Since start', 'right'], ['Capital', 'right'], ['Return', 'right'], ['Trades', 'right'], ['Max drawdown', 'right'], ['Sharpe', 'right'], ['Calmar', 'right']],
    list.map(s => [
      s.id, money(s.netCents.week), money(s.netCents.month), money(s.netCents.quarter), money(s.netCents.all),
      plain(s.capitalCents), pct(s.all.returnPct, 2), s.all.trades,
      s.all.maxDrawdownCents ? `${plain(-s.all.maxDrawdownCents)} (${pct(s.all.maxDrawdownPct)})` : '-',
      ratio(s.all.sharpe, s.all, report.minDaysForRatios), ratio(s.all.calmar, s.all, report.minDaysForRatios)
    ])
  );
  return { today, longer };
}

/** The report body, without <html>: used by the page and inside the email. */
function body(report) {
  const real = report.strategies.filter(s => !s.isTest);
  const tests = report.strategies.filter(s => s.isTest);
  const t = report.total;
  const out = [`<div style="${FONT}color:#212529;line-height:1.45;">`];
  out.push(`<p style="font-size:20px;font-weight:600;margin:0 0 4px;${blind(report) ? `color:${RED};` : report.tradingDay ? color(t.today.netCents) : ''}">${esc(headline(report))}</p>`);
  if (report.earlyClose) out.push(note(`Short day: the market closed at ${report.earlyClose} New York time.`));

  // A problem explains the numbers, so it comes before them
  const checks = () => {
    if (report.notes.length) out.push(h2('Check these'), `<ul style="font-size:13px;margin:0;padding-left:20px;">${report.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>`);
  };
  if (blind(report)) checks();

  if (real.length) {
    out.push(table(
      [['All strategies', 'left'], ['Net P&L', 'right'], ['Trades', 'right'], ['Max drawdown', 'right']],
      [
        ['Today', money(t.today.netCents), t.today.trades, t.today.maxDrawdownCents ? plain(-t.today.maxDrawdownCents) : '-'],
        ['This week', money(t.netCents.week), '', ''],
        ['This month', money(t.netCents.month), '', ''],
        ['This quarter', money(t.netCents.quarter), '', ''],
        ['Since start', money(t.netCents.all), t.all.trades, t.all.maxDrawdownCents ? plain(-t.all.maxDrawdownCents) : '-']
      ]
    ));
    const tables = strategyTables(real, report);
    out.push(h2('Today by strategy'), tables.today, h2('Longer view by strategy'), tables.longer);
  }

  if (!blind(report)) checks();

  if (report.openPositions) {
    out.push(h2('Open positions'));
    out.push(report.openPositions.length
      ? table([['Strategy', 'left'], ['Symbol', 'left'], ['Shares', 'right'], ['Average entry', 'right']],
        report.openPositions.map(p => [p.instanceId, p.symbol, p.quantity, plain(p.avgEntryCents)]))
      : note('None. Every strategy is flat.'));
  }

  const trades = report.trades.filter(x => !x.isTest);
  if (trades.length) {
    const shown = trades.slice(-50);
    out.push(h2('Trades'));
    if (shown.length < trades.length) out.push(note(`The newest ${shown.length} of ${trades.length}. The rest are on the report page in MIDAS.`));
    out.push(tradeTable(shown));
  }

  if (tests.length) {
    out.push(h2('Plumbing tests, not counted above'), strategyTables(tests, report).today);
  }

  out.push(note(`Paper trading. P&L counts closed trades after commissions, on the New York day they closed. Returns use the virtual capital shown for each strategy. Sharpe and Calmar appear after ${report.minDaysForRatios} trading days. Paper fills are optimistic: real fills would be worse.`));
  out.push('</div>');
  return out.join('\n');
}

function tradeTable(trades) {
  return table(
    [['Closed (ET)', 'left'], ['Strategy', 'left'], ['Symbol', 'left'], ['Side', 'left'], ['Shares', 'right'], ['Entry', 'right'], ['Exit', 'right'], ['Net P&L', 'right']],
    trades.map(x => [timeET(x.exitAt), x.instanceId, x.symbol, x.isLong ? 'long' : 'short', x.quantity, plain(x.entryPrice), plain(x.exitPrice), money(x.netPnLCents)])
  );
}

/** A complete HTML document for the email. */
function emailHtml(report) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(subject(report))}</title></head>
<body style="margin:0;padding:16px;background:#ffffff;">
<div style="max-width:860px;margin:0 auto;">
<p style="${FONT}font-size:13px;color:${MUTED};margin:0 0 8px;">MIDAS daily report, ${esc(longDate(report.date))}</p>
${body(report)}
</div></body></html>`;
}

/** Plain-text part of the email. */
function text(report) {
  const lines = [`MIDAS daily report, ${longDate(report.date)}`, '', headline(report), ''];
  for (const s of report.strategies.filter(x => !x.isTest)) {
    lines.push(`${s.id}: ${signed(s.today.netCents)} today on ${plural(s.today.trades, 'trade')}; ${signed(s.netCents.all)} since start; max drawdown ${plain(-s.all.maxDrawdownCents)}`);
  }
  const tests = report.strategies.filter(x => x.isTest);
  if (tests.length) lines.push('', `Plumbing tests, not counted: ${tests.map(s => `${s.id} ${signed(s.today.netCents)} on ${plural(s.today.trades, 'trade')}`).join('; ')}`);
  if (report.notes.length) lines.push('', 'Check these:', ...report.notes.map(n => `- ${n}`));
  if (report.openPositions) {
    lines.push('', report.openPositions.length
      ? `Open: ${report.openPositions.map(p => `${p.instanceId} ${p.quantity} ${p.symbol} @ ${plain(p.avgEntryCents)}`).join('; ')}`
      : 'Every strategy is flat.');
  }
  return lines.join('\n');
}

/** The day's trades as CSV. */
function csv(report) {
  const cols = ['closed_at', 'opened_at', 'strategy', 'symbol', 'side', 'shares', 'entry', 'exit', 'gross', 'commission', 'net', 'ibkr_net', 'test'];
  // A leading = + - @ in a text cell would run as a formula in a spreadsheet
  const q = v => { const s = String(v ?? ''); const safe = /^[=+\-@]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
  const d = cents => (cents === null || cents === undefined ? '' : (cents / 100).toFixed(2));
  return `${[cols, ...report.trades.map(t => [
    new Date(t.exitAt).toISOString(), new Date(t.entryAt).toISOString(), t.instanceId, t.symbol, t.isLong ? 'long' : 'short', t.quantity,
    d(t.entryPrice), d(t.exitPrice), d(t.grossPnLCents), d(t.commissionCents), d(t.netPnLCents), d(t.ibkrRealizedPnLCents), t.isTest ? 'yes' : ''
  ])].map(r => r.map(q).join(',')).join('\n')}\n`;
}

module.exports = { body, emailHtml, text, csv, subject, headline, longDate };
