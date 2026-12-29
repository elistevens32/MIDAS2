'use strict';

/**
 * Level bounce: support/resistance reversals on SPY's 5-minute chart, trading
 * shares long and short.
 *
 * From Eli's notes on another trader's setup (2026-12-29): 5-minute view, EMA
 * lines, support and resistance from the daily chart, one or two indicators,
 * both directions, risk $500 to make $1,000. The entry rule itself is MIDAS's
 * reading of those notes, in lib/level-signal.js.
 *
 * Synchronous, and no clock: time comes from context.timestamp.
 */

const clock = require('../core/clock'); // date conversion only
const marketDay = require('../core/market-day');
const signal = require('./lib/level-signal');

const MIN = 60000;
const FIVE_MIN = 5 * MIN;
const SESSION_START_MIN = 9 * 60 + 30;
const SESSION_MINUTES = 390;
const SIGNAL_MAX_AGE_MS = MIN; // act on a 5-minute bar only while it is fresh

const Phase = Object.freeze({ FLAT: 'FLAT', ENTERING: 'ENTERING', HOLDING: 'HOLDING', EXITING: 'EXITING' });

const DEFAULTS = Object.freeze({
  maxTradesPerDay: 3,
  firstEntryMinute: 15, // minutes after the open
  lastEntryMinutesToClose: 60,
  exitMinutesToClose: 15,
  entryTimeoutMs: 3 * MIN,
  rewardRisk: 2,
  riskDollars: 500
});

function createInitialState() {
  return { phase: Phase.FLAT, day: null, tradesToday: 0, lastBar: 0 };
}

/** Complete regular-session 5-minute bars from 1-minute bars, oldest first. */
function fiveMinuteBars(minuteBars, asOf) {
  const buckets = new Map();
  for (const b of minuteBars) {
    const open = marketDay.startOfDay(b.openTime) + SESSION_START_MIN * MIN;
    if (b.openTime < open || b.openTime >= open + SESSION_MINUTES * MIN) continue;
    const at = Math.floor(b.openTime / FIVE_MIN) * FIVE_MIN;
    if (at + FIVE_MIN > asOf) continue;
    if (!buckets.has(at)) buckets.set(at, []);
    buckets.get(at).push(b);
  }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([openTime, list]) => {
    list.sort((a, b) => a.openTime - b.openTime);
    return {
      openTime,
      open: list[0].open,
      high: Math.max(...list.map(b => b.high)),
      low: Math.min(...list.map(b => b.low)),
      close: list[list.length - 1].close,
      volume: list.reduce((n, b) => n + b.volume, 0)
    };
  });
}

/** Look for an entry on the newest closed 5-minute bar. */
function findEntry(context, day, p) {
  const bars = fiveMinuteBars(context.bars['1m'] || [], context.timestamp);
  const newest = bars[bars.length - 1];
  if (!newest) return { bar: 0, entry: null };
  const dayStart = marketDay.startOfDate(day);
  const fresh = newest.openTime >= dayStart && context.timestamp - (newest.openTime + FIVE_MIN) <= SIGNAL_MAX_AGE_MS;
  if (!fresh) return { bar: newest.openTime, entry: null };

  const session = bars.filter(b => b.openTime >= dayStart);
  const earlier = bars.filter(b => b.openTime < dayStart);
  const previousDay = earlier.length ? marketDay.marketDate(earlier[earlier.length - 1].openTime) : null;
  const previous = earlier.filter(b => marketDay.marketDate(b.openTime) === previousDay);
  // Daily bars are stamped midnight UTC of their date
  const daily = (context.bars['1d'] || [])
    .filter(b => clock.toDate(b.openTime).toISOString().slice(0, 10) < day)
    .sort((a, b) => a.openTime - b.openTime);
  if (daily.length < 5) return { bar: newest.openTime, entry: null };

  const levels = signal.sessionLevels(daily, previous);
  return { bar: newest.openTime, entry: signal.entrySignal({ bars, session, levels }, p) };
}

function lastPrice(context) {
  const bars = context.bars['1m'] || [];
  return bars.reduce((a, b) => (!a || b.openTime > a.openTime ? b : a), null);
}

/** Has the last closed minute reached the trade's stop or target? */
function chartExit(context, s) {
  const bar = lastPrice(context);
  if (!bar || bar.openTime < s.enteredAt - MIN || !s.stop) return null;
  const dir = s.direction;
  if ((bar.close - s.stop) * dir <= 0) return 'stop';
  if ((bar.close - s.goal) * dir >= 0) return 'target';
  return null;
}

/** Go for, or stay in, the trade in `s`, with its stop and target held at IBKR. */
function trade(s) {
  return {
    targetPosition: s.direction,
    shares: s.shares,
    bracket: { stopPriceCents: s.stop, targetPriceCents: s.goal },
    nextState: s
  };
}

/**
 * @param {Object} context - strategy context (assay/strategy-context)
 * @returns {{targetPosition: number, nextState: Object}}
 */
function evaluate(context) {
  const p = { ...DEFAULTS, ...context.params };
  const now = context.timestamp;
  const day = marketDay.marketDate(now);
  let s = { ...createInitialState(), ...context.state };
  if (s.day !== day) s = { ...s, day, tradesToday: 0 };

  const held = context.position.quantity;
  const pending = context.pendingQuantity;
  const { phase, minutesFromOpen, minutesToClose } = context.session;
  const flat = (reason) => ({ ...createInitialState(), day: s.day, tradesToday: s.tradesToday, lastBar: s.lastBar, lastExit: reason });

  if (s.phase === Phase.FLAT && held !== 0) {
    // A position this state does not know about (state lost): close it.
    s = { ...s, phase: Phase.EXITING, exitReason: 'unknown_position' };
  }

  if (s.phase === Phase.ENTERING) {
    if (held !== 0) s = { ...s, phase: Phase.HOLDING };
    else if (pending === 0 && now - s.enteredAt > p.entryTimeoutMs) return { targetPosition: 0, nextState: flat('entry_not_filled') };
  }

  if (s.phase === Phase.HOLDING && held === 0 && pending === 0) {
    return { targetPosition: 0, nextState: flat('closed_by_bracket') };
  }

  if (s.phase === Phase.ENTERING || s.phase === Phase.HOLDING) {
    let exit = null;
    if (phase !== 'regularHours' || minutesToClose <= p.exitMinutesToClose) exit = 'end_of_day';
    else if (s.phase === Phase.HOLDING) exit = chartExit(context, s);
    if (!exit) return trade(s);
    s = { ...s, phase: Phase.EXITING, exitReason: exit };
  }

  if (s.phase === Phase.EXITING) {
    return { targetPosition: 0, nextState: held === 0 && pending === 0 ? flat(s.exitReason) : s };
  }

  const mayEnter = phase === 'regularHours' && minutesFromOpen >= p.firstEntryMinute &&
    minutesToClose >= p.lastEntryMinutesToClose && s.tradesToday < p.maxTradesPerDay;
  // One look per 5-minute bar
  if (!mayEnter || Math.floor(now / FIVE_MIN) * FIVE_MIN - FIVE_MIN <= s.lastBar) return { targetPosition: 0, nextState: s };

  const { bar, entry } = findEntry(context, day, p);
  s = { ...s, lastBar: bar };
  if (!entry) return { targetPosition: 0, nextState: s };

  const direction = entry.side === 'long' ? 1 : -1;
  const price = lastPrice(context).close;
  const stop = Math.round(entry.stop);
  const shares = Math.floor((p.riskDollars * 100) / Math.abs(price - stop));
  if (!(shares >= 1)) return { targetPosition: 0, nextState: s }; // stop too far for the risk
  return trade({
    ...s,
    phase: Phase.ENTERING,
    side: entry.side,
    direction,
    shares,
    level: Math.round(entry.level),
    stop,
    goal: Math.round(price + (price - stop) * p.rewardRisk),
    enteredAt: now,
    tradesToday: s.tradesToday + 1
  });
}

module.exports = { evaluate, createInitialState, fiveMinuteBars, Phase, DEFAULTS };
