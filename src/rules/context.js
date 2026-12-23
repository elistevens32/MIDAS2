'use strict';

/**
 * Rules context - Hookup Plan V2, H3.5
 *
 * The rules in rules/*.js read fields the pipeline context does not have
 * (session phase, minutes to close, today's trade count, last exit, data age).
 * build() adds them to a copy of the pipeline context. Every lookup fails
 * soft: a missing field makes the rule that needs it pass (the rules are
 * written that way), and the gap is listed in `missing` for the decision log.
 *
 * instance.attribution comes from logging/attribution (H6, hookup.h6); not
 * filled yet: dataQuality gaps/backfill (H5).
 */

const clock = require('../core/clock');
const db = require('../core/db');

const NY = 'America/New_York';

// Bell phase -> rule vocabulary (rules/session-phase.js)
const PHASE_MAP = Object.freeze({
  preOpen: 'pre_market',
  openingDrive: 'open',
  midday: 'core',
  powerHour: 'core',
  close: 'close',
  afterHours: 'post_market',
  closed: 'closed'
});

let bell = null;
function getBell() {
  if (!bell) bell = require('../scheduler/bell');
  return bell;
}

const categoryCache = new Map();

/**
 * New York calendar date (YYYY-MM-DD) for a timestamp.
 */
function nyDate(ts) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: NY, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(new Date(ts));
  const get = t => parts.find(p => p.type === t).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * Epoch ms of a New York wall-clock time (date YYYY-MM-DD, time HH:MM).
 */
function nyToEpoch(date, hhmm) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = hhmm.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // Offset of New York at that instant (EST -5h / EDT -4h)
  const shown = new Intl.DateTimeFormat('en-US', {
    timeZone: NY, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }).formatToParts(new Date(guess));
  const g = t => Number(shown.find(p => p.type === t).value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'));
  return guess + (guess - asUtc);
}

function startOfNyDay(ts) {
  return nyToEpoch(nyDate(ts), '00:00');
}

function getCategory(instanceId) {
  if (categoryCache.has(instanceId)) return categoryCache.get(instanceId);
  let category = null;
  try {
    const row = db.queryOne('SELECT category FROM strategy_instances WHERE id = ?', [instanceId]);
    category = row ? row.category : null;
  } catch (err) { category = null; }
  if (category) categoryCache.set(instanceId, category);
  return category;
}

function getSession(symbol, now, closePhaseMinutes, missing) {
  try {
    const b = getBell();
    if (typeof b.hasProvider === 'function' && !b.hasProvider()) {
      missing.push('session');
      return undefined;
    }
    const boundaries = closePhaseMinutes ? { closeStartMinutes: closePhaseMinutes } : {};
    const p = b.getPhase(symbol, now, boundaries);
    const msToClose = b.msUntilClose(symbol, now);
    return {
      phase: PHASE_MAP[p.phase] || p.phase,
      bellPhase: p.phase,
      minutesToClose: msToClose === null || msToClose === undefined ? undefined : msToClose / 60000,
      marketEvents: getMarketEvents(now, missing)
    };
  } catch (err) {
    missing.push(`session (${err.message})`);
    return undefined;
  }
}

function getMarketEvents(now, missing) {
  try {
    const rows = db.query('SELECT date, type, name, event_time FROM market_events WHERE date = ?', [nyDate(now)]);
    return rows
      .filter(r => r.event_time && /^\d{2}:\d{2}$/.test(r.event_time))
      .map(r => ({ type: r.type, name: r.name, timestamp: nyToEpoch(r.date, r.event_time) }));
  } catch (err) {
    missing.push('marketEvents');
    return [];
  }
}

function getTodayTradeCount(instanceId, now, missing) {
  try {
    const row = db.queryOne(`
      SELECT COUNT(DISTINCT order_id) AS n FROM fills
      WHERE instance_id = ? AND is_entry = 1 AND busted_at IS NULL AND filled_at >= ?
    `, [instanceId, startOfNyDay(now)]);
    return row ? row.n : 0;
  } catch (err) {
    missing.push('todayTradeCount');
    return undefined;
  }
}

/**
 * Attribution for the instance-drawdown rule (H6): cents, `drawdown` is the
 * current drawdown from the net equity peak of closed round trips.
 * undefined (rule fails open) when hookup.h6 is off or attribution fails.
 */
function getAttribution(instanceId, missing) {
  try {
    if (!require('../core/hookup').isEnabled('h6')) return undefined;
    return require('../logging/attribution').getRuleAttribution(instanceId);
  } catch (err) {
    missing.push('attribution');
    return undefined;
  }
}

function getLastExit(instanceId, missing) {
  try {
    const row = db.queryOne(`
      SELECT order_id, SUM(COALESCE(realized_pnl_cents, 0)) AS pnl_cents, MAX(filled_at) AS ts
      FROM fills
      WHERE instance_id = ? AND is_entry = 0 AND busted_at IS NULL
      GROUP BY order_id
      ORDER BY ts DESC
      LIMIT 1
    `, [instanceId]);
    if (!row) return undefined;
    return { orderId: row.order_id, pnl: row.pnl_cents / 100, pnlCents: row.pnl_cents, timestamp: row.ts };
  } catch (err) {
    missing.push('lastExit');
    return undefined;
  }
}

/**
 * Build the context the rules see.
 *
 * @param {Object} context - Pipeline context (src/pipeline/context-builder)
 * @param {Object} [options]
 * @param {number} [options.closePhaseMinutes] - length of the "close" phase
 * @returns {Object} rules context (a new object; the pipeline context is not changed)
 */
function build(context, options = {}) {
  const now = clock.now();
  const missing = [];
  const instanceId = context.instanceId;

  const dataQuality = {};
  if (context.lastBar && Number.isFinite(context.lastBar.timestampMs)) {
    dataQuality.dataAgeMs = Math.max(0, now - context.lastBar.timestampMs);
  } else {
    missing.push('dataAgeMs');
  }

  const category = context.category || getCategory(instanceId);
  if (!category) missing.push('category');

  return {
    ...context,
    timestamp: now,
    category,
    session: getSession(context.symbol, now, options.closePhaseMinutes, missing),
    instance: {
      id: instanceId,
      todayTradeCount: getTodayTradeCount(instanceId, now, missing),
      lastExit: getLastExit(instanceId, missing),
      attribution: getAttribution(instanceId, missing),
      config: context.params || {}
    },
    dataQuality,
    missing
  };
}

function reset() {
  categoryCache.clear();
  bell = null;
}

function _setBell(b) {
  bell = b;
}

module.exports = {
  build,
  reset,
  nyDate,
  nyToEpoch,
  startOfNyDay,
  PHASE_MAP,
  _setBell
};
