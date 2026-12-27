'use strict';

/**
 * Trade messages for Telegram (Eli, 2026-12-23).
 *
 *   - Trade Log topic: one message per execution, sent once IBKR's
 *     commissionReport has landed, so it carries the commission and, on a
 *     closing fill, IBKR's realized P&L (net of both commissions).
 *   - Daily Summary topic: per strategy instance, the day's closed round
 *     trips, net P&L after commissions (logging/attribution), fills and open
 *     positions.
 *
 * Both are built from the database only and queued through notifications.post(),
 * which never throws and is silent when notifications are not started.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const { escapeHtml } = require('./telegram');

const MARKET_TZ = 'America/New_York';

function dollars(cents, { sign = false } = {}) {
  if (cents === null || cents === undefined) return 'n/a';
  const n = Number(cents) / 100;
  const abs = Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (n < 0) return `-$${abs}`;
  return `${sign && n > 0 ? '+' : ''}$${abs}`;
}

function marketTime(ts) {
  return new Date(ts).toLocaleTimeString('en-US', { timeZone: MARKET_TZ, hour: 'numeric', minute: '2-digit', second: '2-digit' }) + ' ET';
}

/** YYYY-MM-DD of a timestamp in New York. */
function marketDate(ts) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat('en-US', { timeZone: MARKET_TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ts))) parts[p.type] = p.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** UTC ms of 00:00 New York time on the market date of ts. */
function marketDayStart(ts) {
  const [y, m, d] = marketDate(ts).split('-').map(Number);
  // Try both possible offsets (EST -5h, EDT -4h); keep the one that maps back to the same date at 00:00.
  for (const offsetH of [4, 5]) {
    const guess = Date.UTC(y, m - 1, d, offsetH, 0, 0);
    const hour = new Intl.DateTimeFormat('en-US', { timeZone: MARKET_TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date(guess));
    if (marketDate(guess) === `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` && Number(hour) === 0) return guess;
  }
  return Date.UTC(y, m - 1, d, 5, 0, 0);
}

function strategyLabel(row) {
  const name = row.strategy_name || null;
  const id = row.instance_id || null;
  if (name && id && name !== id) return `${name} (${id})`;
  return name || id || 'no strategy';
}

/**
 * Load one fill with its order and strategy.
 */
function loadFill(executionId) {
  return db.queryOne(`
    SELECT f.execution_id, f.quantity, f.price_cents, f.commission_cents,
           f.realized_pnl_cents, f.filled_at,
           COALESCE(f.symbol, o.symbol) AS symbol,
           COALESCE(f.instance_id, o.instance_id) AS instance_id,
           o.action, o.client_order_id, o.quantity AS order_quantity,
           o.filled_quantity, o.is_exit, o.is_protective,
           si.strategy_name
    FROM fills f
    JOIN orders o ON f.order_id = o.id
    LEFT JOIN strategy_instances si ON si.id = COALESCE(f.instance_id, o.instance_id)
    WHERE f.execution_id = ?
  `, [executionId]);
}

/**
 * HTML text for one fill.
 */
function formatFill(row) {
  const action = String(row.action || '').toUpperCase();
  const icon = action === 'SELL' ? '🔻' : '🔺';
  const lines = [
    `${icon} <b>${escapeHtml(action)} ${row.quantity} ${escapeHtml(row.symbol || '?')} @ ${dollars(row.price_cents)}</b>`,
    `Strategy: ${escapeHtml(strategyLabel(row))}`,
    `Time: ${marketTime(row.filled_at)}`
  ];
  if (row.order_quantity && row.filled_quantity < row.order_quantity) {
    lines.push(`Partial: ${row.filled_quantity} of ${row.order_quantity} filled`);
  }
  if (String(row.client_order_id || '').startsWith('MIDAS-flat-')) lines.push('Forced close (flatten)');
  else if (row.is_protective) lines.push('Stop or target');
  lines.push(`Commission: ${dollars(row.commission_cents)}`);
  if (row.realized_pnl_cents !== null && row.realized_pnl_cents !== undefined) {
    const pnlIcon = row.realized_pnl_cents >= 0 ? '✅' : '❌';
    lines.push(`${pnlIcon} Closed P&amp;L: <b>${dollars(row.realized_pnl_cents, { sign: true })}</b> (net, IBKR)`);
  }
  return lines.join('\n');
}

/**
 * Queue the Trade Log message for an execution. Call after the commission
 * report is recorded. Never throws.
 *
 * @returns {{queued: boolean, reason: string}}
 */
function notifyFill(executionId) {
  try {
    const notifications = require('./index');
    if (!notifications.isInitialized()) return { queued: false, reason: 'not_initialized' };
    const row = loadFill(executionId);
    if (!row) return { queued: false, reason: 'fill_not_found' };
    return notifications.post('trade_log', `fill:${executionId}`, formatFill(row));
  } catch (err) {
    console.error(`[Notifications] trade log message for ${executionId} failed: ${err.message}`);
    return { queued: false, reason: 'error' };
  }
}

/**
 * Per-instance numbers for one market day.
 *
 * @param {number} timestamp - any time on the market day
 * @returns {{date, instances: Array}}
 */
function buildDailySummary(timestamp) {
  const attribution = require('../logging/attribution');
  const since = marketDayStart(timestamp);
  const until = since + 24 * 60 * 60 * 1000;

  const active = db.query(`
    SELECT o.instance_id, si.strategy_name, COUNT(f.id) AS fills,
           COALESCE(SUM(f.commission_cents), 0) AS commission_cents
    FROM fills f
    JOIN orders o ON f.order_id = o.id
    LEFT JOIN strategy_instances si ON si.id = o.instance_id
    WHERE f.filled_at >= ? AND f.filled_at < ?
      AND (f.busted_at IS NULL OR f.busted_at = 0)
    GROUP BY o.instance_id
  `, [since, until]);
  const byId = new Map(active.map(r => [r.instance_id, r]));

  // Also report instances that hold a position overnight but traded nothing today.
  const holding = db.query(`
    SELECT p.instance_id, si.strategy_name FROM positions p
    LEFT JOIN strategy_instances si ON si.id = p.instance_id
    WHERE p.quantity != 0
  `);
  for (const h of holding) {
    if (!byId.has(h.instance_id)) byId.set(h.instance_id, { instance_id: h.instance_id, strategy_name: h.strategy_name, fills: 0, commission_cents: 0 });
  }

  const instances = [];
  for (const r of byId.values()) {
    if (!r.instance_id) {
      instances.push({ ...r, trades: 0, wins: 0, losses: 0, netPnLCents: null, openPositions: [] });
      continue;
    }
    const a = attribution.getForInstance(r.instance_id, { since, until });
    instances.push({
      instance_id: r.instance_id,
      strategy_name: r.strategy_name,
      fills: r.fills,
      commission_cents: r.commission_cents,
      trades: a.tradeCount || 0,
      wins: a.winCount || 0,
      losses: a.lossCount || 0,
      netPnLCents: a.netPnLCents || 0,
      openPositions: a.openPositions || []
    });
  }
  instances.sort((x, y) => String(x.instance_id).localeCompare(String(y.instance_id)));
  return { date: marketDate(timestamp), instances };
}

/**
 * HTML text for the day.
 */
function formatDailySummary(summary) {
  const lines = [`📅 <b>MIDAS daily summary, ${summary.date}</b>`];
  if (summary.instances.length === 0) {
    lines.push('No fills today and no open positions.');
    return lines.join('\n');
  }
  let total = 0;
  for (const s of summary.instances) {
    lines.push('');
    lines.push(`<b>${escapeHtml(strategyLabel(s))}</b>`);
    if (s.netPnLCents === null) {
      lines.push(`Fills: ${s.fills} (no strategy on the orders; P&amp;L not computed)`);
      continue;
    }
    total += s.netPnLCents;
    lines.push(`Net P&amp;L: <b>${dollars(s.netPnLCents, { sign: true })}</b> after commissions`);
    lines.push(`Closed trades: ${s.trades} (${s.wins} won, ${s.losses} lost); fills: ${s.fills}; commissions today: ${dollars(s.commission_cents)}`);
    if (s.openPositions.length) {
      lines.push('Open: ' + s.openPositions.map(p => `${escapeHtml(p.symbol)} ${p.quantity} @ ${dollars(p.avgPriceCents)}`).join(', '));
    } else {
      lines.push('Open: flat');
    }
  }
  lines.push('');
  lines.push(`<b>Total net P&amp;L: ${dollars(total, { sign: true })}</b>`);
  return lines.join('\n').slice(0, 4000);
}

/**
 * Queue the Daily Summary message. Never throws.
 */
function notifyDailySummary(timestamp = clock.now()) {
  try {
    const notifications = require('./index');
    if (!notifications.isInitialized()) return { queued: false, reason: 'not_initialized' };
    const summary = buildDailySummary(timestamp);
    return notifications.post('daily_summary', `daily_summary:${summary.date}`, formatDailySummary(summary));
  } catch (err) {
    console.error(`[Notifications] daily summary message failed: ${err.message}`);
    return { queued: false, reason: 'error' };
  }
}

module.exports = {
  formatFill,
  notifyFill,
  buildDailySummary,
  formatDailySummary,
  notifyDailySummary,
  marketDate,
  marketDayStart,
  dollars
};
