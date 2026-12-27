'use strict';

/**
 * Chart history: past bars for the dashboard charts.
 *
 * The bar store only holds what MIDAS captured live, and IBKR refuses live
 * 5-second bars without a paid subscription (error 420), so the charts were
 * empty. When a chart is opened, this asks IBKR for past bars of that symbol
 * and timeframe in the background, again every 6 hours, and more often while
 * the market is open and the newest bar is old. The page polls and draws them
 * when they arrive.
 *
 * These bars are for display only and stay in memory. They never enter the
 * `bars` table, so strategies, gap checks and last-price lookups do not see
 * them. Read-only at IBKR; requests share the backfill pacing (60 per 10
 * minutes, 10 s apart). Switch: hookup.chart_history.
 */

const db = require('../core/db');
const clock = require('../core/clock');
const barStore = require('./bar-store');

const MIN = 60000;

// IBKR bar size and duration for about 300 to 400 bars, all hours.
const REQUESTS = Object.freeze({
  '1m': { barSize: '1 min', duration: '1 D' },
  '5m': { barSize: '5 mins', duration: '2 D' },
  '15m': { barSize: '15 mins', duration: '1 W' },
  '30m': { barSize: '30 mins', duration: '2 W' },
  '1h': { barSize: '1 hour', duration: '1 M' },
  '1d': { barSize: '1 day', duration: '1 Y' }
});

const RETRY_AFTER_ERROR_MS = 15 * MIN;
const RETRY_NO_CONNECTION_MS = MIN;
const RELOAD_AFTER_MS = 6 * 60 * MIN;

const cache = new Map(); // "SPY|5m" -> { bars, status, error, attemptAt, retryAt }
const inFlight = new Map();

function defaults() {
  const dataQuality = require('./data-quality');
  return {
    getIbkr: dataQuality.getIbkr,
    fetchBars: dataQuality.fetchBars,
    paced: dataQuality.pacedRequest,
    isOpen: (symbol, ts) => {
      const bell = require('../scheduler/bell');
      return bell.hasProvider() && bell.isOpen(symbol, ts);
    }
  };
}
let deps = null;

function isEnabled() {
  return require('../core/hookup').isEnabled('chart_history');
}

function conIdFor(symbol) {
  for (const sql of [
    'SELECT con_id FROM watchlist WHERE symbol = ? AND con_id IS NOT NULL LIMIT 1',
    'SELECT con_id FROM instruments WHERE symbol = ? LIMIT 1',
    'SELECT con_id FROM fills WHERE symbol = ? AND con_id IS NOT NULL ORDER BY id DESC LIMIT 1'
  ]) {
    const row = db.queryOne(sql, [symbol]);
    if (row) return row.con_id;
  }
  return null;
}

/**
 * Stored bars plus history bars that do not overlap any stored bar, oldest
 * first. A stored bar always wins.
 */
function merge(stored, history, tfMs) {
  const out = [...stored].sort((a, b) => a.openTime - b.openTime);
  const own = out.map(b => b.openTime);
  let i = 0;
  for (const h of [...history].sort((a, b) => a.openTime - b.openTime)) {
    while (i < own.length && own[i] + tfMs <= h.openTime) i++;
    if (i < own.length && own[i] < h.openTime + tfMs) continue;
    out.push(h);
  }
  return out.sort((a, b) => a.openTime - b.openTime);
}

/**
 * Closed bars for a chart, oldest first, with the state of the history load.
 * Starts a background load when needed; never waits for IBKR.
 *
 * @returns {{ bars: Array, history: { status: string, error: string|null } }}
 *   status: off | not_needed | loading | loaded | failed | unknown_symbol
 */
function getBars({ symbol, timeframe, count, asOf }) {
  const now = clock.now();
  const at = asOf || now;
  const tfMs = barStore.getTimeframeMs(timeframe);
  const stored = barStore.getClosedBarsAsOf({ symbol, timeframe, asOf: at, count });
  const key = `${symbol}|${timeframe}`;
  const entry = cache.get(key);
  const history = entry ? entry.bars.filter(b => b.openTime + tfMs <= at) : [];
  const bars = merge(stored, history, tfMs).slice(-count);

  let status = 'off';
  if (isEnabled()) status = asOf ? 'not_needed' : ensure({ symbol, timeframe, bars, now, tfMs, key });
  const after = cache.get(key);
  return { bars, history: { status, error: status === 'failed' && after ? after.error : null } };
}

function ensure({ symbol, timeframe, bars, now, tfMs, key }) {
  if (inFlight.has(key)) return 'loading';
  deps = deps || defaults();
  const entry = cache.get(key);
  const newest = bars.length ? bars[bars.length - 1].openTime : 0;
  const stale = timeframe !== '1d' && deps.isOpen(symbol, now) && now - newest > 2 * tfMs + MIN;
  const loaded = Boolean(entry && entry.loadedAt && now - entry.loadedAt < RELOAD_AFTER_MS);

  if (loaded && !stale) return 'loaded';
  if (entry && now < entry.retryAt) return entry.error ? 'failed' : 'loaded';

  const conId = conIdFor(symbol);
  if (!conId) return 'unknown_symbol';
  const p = load({ symbol, conId, timeframe, tfMs, key }).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return 'loading';
}

async function load({ symbol, conId, timeframe, tfMs, key }) {
  const entry = cache.get(key) || { bars: [], loadedAt: null };
  const fail = (error, retryMs) => {
    Object.assign(entry, { error, retryAt: clock.now() + retryMs });
    cache.set(key, entry);
  };
  try {
    const conn = deps.getIbkr();
    if (!conn) return fail('MIDAS is not connected to IBKR', RETRY_NO_CONNECTION_MS);
    let bars = null;
    const r = await deps.paced(symbol, conId, async () => {
      bars = await deps.fetchBars({
        accountId: conn.accountId, ib: conn.ib, symbol, conId, timeframe,
        endTime: clock.now(), ...REQUESTS[timeframe]
      });
    });
    if (!r.success || !bars) return fail(r.error || r.reason || 'no answer', RETRY_AFTER_ERROR_MS);
    const byTime = new Map(entry.bars.map(b => [b.openTime, b]));
    for (const b of bars) byTime.set(b.openTime, b);
    const kept = [...byTime.values()].sort((a, b) => a.openTime - b.openTime).slice(-1000);
    // The next refresh of a chart that stays open: once per bar, at most once a minute
    cache.set(key, { bars: kept, error: null, loadedAt: clock.now(), retryAt: clock.now() + Math.max(MIN, tfMs) });
  } catch (err) {
    fail(err.message, RETRY_AFTER_ERROR_MS);
  }
}

/** Wait for loads in progress (tests). */
async function _settle() {
  await Promise.all(inFlight.values());
}

function _reset(overrides) {
  cache.clear();
  inFlight.clear();
  deps = overrides ? { ...defaults(), ...overrides } : null;
}

module.exports = { getBars, merge, conIdFor, isEnabled, REQUESTS, _settle, _reset };
