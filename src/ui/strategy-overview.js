'use strict';

/**
 * Numbers for the strategy dashboards, polled every few seconds.
 *
 *   getOverview(account)  one line per strategy instance: position, today's and
 *                         all-time net P&L, trades, drawdown; plus trading
 *                         mode, IBKR connection and totals
 *   listTrades(...)       closed round trips, newest first, across instances
 *
 * Everything comes from the database through logging/attribution. An
 * instance's ledger is rebuilt only when its fills changed (a new fill, a
 * commission that arrived later, a busted fill) or the market day rolled over,
 * so polling stays cheap with many strategies.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const marketDay = require('../core/market-day');
const attribution = require('../logging/attribution');

const cache = new Map(); // instanceId -> { key, trades, today, all }

function fillKeys() {
  const rows = db.query(`
    SELECT o.instance_id AS id, MAX(f.id) AS last, COUNT(f.commission_cents) AS commissions,
           COUNT(f.realized_pnl_cents) AS pnls, COUNT(f.busted_at) AS busted
    FROM fills f JOIN orders o ON f.order_id = o.id
    GROUP BY o.instance_id
  `);
  return new Map(rows.map(r => [r.id, `${r.last}|${r.commissions}|${r.pnls}|${r.busted}`]));
}

function numbersFor(instanceId, fillKey, today) {
  const key = `${fillKey || 'none'}|${today}`;
  const hit = cache.get(instanceId);
  if (hit && hit.key === key) return hit;
  const { since, until } = marketDay.dayRange(today);
  const entry = {
    key,
    trades: attribution.getTrades(instanceId),
    today: attribution.getForInstance(instanceId, { since, until }),
    all: attribution.getForInstance(instanceId)
  };
  cache.set(instanceId, entry);
  return entry;
}

function summarize(a) {
  return {
    netPnLCents: a.netPnLCents || 0,
    trades: a.tradeCount || 0,
    wins: a.winCount || 0,
    losses: a.lossCount || 0,
    winRate: a.tradeCount ? a.winRate : null,
    commissionCents: a.commissionCents || 0,
    maxDrawdownCents: a.maxDrawdownCents || 0
  };
}

function positionsByInstance(accountId) {
  const orderManager = require('../orders/order-manager');
  const out = new Map();
  for (const p of require('../positions/tracker').getAllPositions({ accountId })) {
    // Last bar close, only if it is less than 15 minutes old
    const last = orderManager.lastPriceCents(p.conId);
    const list = out.get(p.instanceId) || [];
    list.push({
      symbol: p.symbol,
      quantity: p.quantity,
      avgEntryCents: p.avgEntryCents,
      lastPriceCents: last,
      unrealizedCents: last === null ? null : (last - p.avgEntryCents) * p.quantity,
      openedAt: p.openedAt
    });
    out.set(p.instanceId, list);
  }
  return out;
}

function instanceRows(accountId) {
  return db.query(
    'SELECT id, strategy_name, enabled, circuit_state FROM strategy_instances WHERE account_id = ? ORDER BY strategy_name, id',
    [accountId]
  );
}

function connectionOf(accountId) {
  try {
    const status = require('../broker/connection-status').get();
    const mine = status && status.accounts && status.accounts[accountId];
    return (mine && (mine.status || mine)) || (status && status.status) || 'unknown';
  } catch (err) {
    return 'unknown';
  }
}

/** @param {{id: string}} account */
function getOverview(account) {
  const tradingModes = require('../safety/trading-modes');
  const now = clock.now();
  const today = marketDay.marketDate(now);
  const keys = fillKeys();
  const positions = positionsByInstance(account.id);

  const instances = instanceRows(account.id).map((row) => {
    const n = numbersFor(row.id, keys.get(row.id), today);
    return {
      id: row.id,
      strategyName: row.strategy_name,
      enabled: row.enabled === 1,
      circuitState: row.circuit_state,
      positions: positions.get(row.id) || [],
      today: summarize(n.today),
      allTime: summarize(n.all),
      version: n.key
    };
  });

  const sum = (pick) => instances.reduce((t, i) => t + pick(i), 0);
  const causes = tradingModes.getActiveCauses({ accountId: account.id });
  return {
    at: now,
    marketDate: today,
    mode: tradingModes.getCurrentMode({ accountId: account.id }),
    causes: causes.map(c => ({ key: c.cause_key, mode: c.mode, detail: c.detail })),
    connection: connectionOf(account.id),
    noTrade: String(process.env.MIDAS_NO_TRADE || '').toLowerCase() === 'true',
    totals: {
      today: { netPnLCents: sum(i => i.today.netPnLCents), trades: sum(i => i.today.trades) },
      allTime: { netPnLCents: sum(i => i.allTime.netPnLCents), trades: sum(i => i.allTime.trades) },
      openPositions: sum(i => i.positions.length)
    },
    instances
  };
}

/**
 * Closed round trips, newest first.
 *
 * @param {{id: string}} account
 * @param {Object} [options] - { instanceId, since, until, limit = 100 }
 */
function listTrades(account, { instanceId, since, until, limit = 100 } = {}) {
  const today = marketDay.marketDate(clock.now());
  const keys = fillKeys();
  const rows = instanceRows(account.id).filter(r => !instanceId || r.id === instanceId);
  const trades = [];
  for (const row of rows) {
    if (!keys.has(row.id)) continue;
    for (const t of numbersFor(row.id, keys.get(row.id), today).trades) {
      if (since && t.exitAt < since) continue;
      if (until && t.exitAt >= until) continue;
      trades.push({
        instanceId: row.id,
        strategyName: row.strategy_name,
        symbol: t.symbol,
        side: t.isLong ? 'long' : 'short',
        quantity: t.quantity,
        entryAt: t.entryAt,
        exitAt: t.exitAt,
        entryPriceCents: t.entryPrice,
        exitPriceCents: t.exitPrice,
        grossPnLCents: t.grossPnLCents,
        commissionCents: t.commissionCents,
        netPnLCents: t.netPnLCents,
        forcedExit: t.forcedExit
      });
    }
  }
  trades.sort((a, b) => b.exitAt - a.exitAt);
  return {
    totalCount: trades.length,
    netPnLCents: trades.reduce((s, t) => s + t.netPnLCents, 0),
    trades: trades.slice(0, limit)
  };
}

function _reset() {
  cache.clear();
}

module.exports = { getOverview, listTrades, _reset };
