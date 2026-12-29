'use strict';

/**
 * What every 5-minute day trading strategy shares: when to look for a signal,
 * and how a position ends.
 *
 * MIDAS evaluates every 5 seconds. A signal is only looked for once per
 * completed 5-minute bar, built from closed 1-minute bars. One signal sends
 * one entry: if it is blocked or rejected it is not tried again. The stop and
 * target sit at IBKR as a bracket; this module adds the time exit and the
 * exit before the close.
 *
 * Pure: time comes from context.timestamp only.
 */

const levels = require('./levels');

const MIN = 60000;
const BAR = 5 * MIN;
const SIGNAL_WINDOW_MS = MIN; // a bar that closed longer ago (restart, late data) is not traded

const SHARED_DEFAULTS = Object.freeze({
  maxTradesPerSide: 1,
  minPriorSessions: 1,
  minSessionBars: 300,   // 1-minute bars a prior session needs to count
  flatBeforeCloseMinutes: 10
});

/**
 * @param {Object} s
 * @param {string} s.name
 * @param {Object} s.defaults - parameter defaults (instance params override)
 * @param {Function} s.decide - ({ today, prior, params }) => signal or null
 */
function strategy({ name, defaults, decide }) {
  const allDefaults = Object.freeze({ ...SHARED_DEFAULTS, ...defaults });

  function evaluate(context) {
    const p = { ...allDefaults, ...context.params };
    const now = context.timestamp;
    const quantity = context.position.quantity;
    const s = { lastBarEnd: 0, sessionOpen: 0, longs: 0, shorts: 0, trade: null, ...context.state };

    if (s.trade) {
      if (quantity !== 0 || context.pendingQuantity !== 0) return manage(s, p, context);
      s.trade = null; // stopped, target hit, closed, or never filled
    } else if (quantity !== 0) {
      // A position this state does not know (lost state): close it
      return { targetPosition: 0, nextState: s };
    }

    const flat = { targetPosition: 0, nextState: s };
    const barEnd = Math.floor(now / BAR) * BAR;
    if (context.session.phase !== 'regularHours' || barEnd === s.lastBarEnd || now - barEnd >= SIGNAL_WINDOW_MS) return flat;

    const minutes = context.bars['1m'] || [];
    const all = levels.sessions(minutes.filter(b => b.openTime < barEnd));
    const current = all[all.length - 1];
    // Wait until the bar's last minute is in; past the window it is skipped
    if (!current || current.bars[current.bars.length - 1].openTime !== barEnd - MIN) return flat;
    s.lastBarEnd = barEnd;
    if (current.open !== s.sessionOpen) Object.assign(s, { sessionOpen: current.open, longs: 0, shorts: 0 });

    const sinceOpen = (barEnd - current.open) / MIN;
    if (sinceOpen < p.firstEntryMinute || sinceOpen > p.lastEntryMinute) return flat;
    if (current.bars[0].openTime !== current.open) return flat; // today's start is missing

    const prior = all.slice(0, -1).filter(x => x.bars.length >= p.minSessionBars);
    if (prior.length < p.minPriorSessions) return flat;

    const signal = decide({ today: levels.combine(current.bars, 5), prior, params: p });
    if (!signal) return flat;
    const count = signal.side === 1 ? 'longs' : 'shorts';
    if (s[count] >= p.maxTradesPerSide) return flat;
    s[count]++;
    s.trade = { side: signal.side, at: barEnd, exiting: false, reason: signal.reason };
    return {
      targetPosition: signal.side,
      nextState: s,
      bracket: { stopPriceCents: signal.stopCents, targetPriceCents: signal.targetCents },
      reason: signal.reason
    };
  }

  return {
    evaluate,
    createInitialState: () => ({ lastBarEnd: 0, sessionOpen: 0, longs: 0, shorts: 0, trade: null }),
    metadata: { name, category: 'dayTrade' },
    defaults: allDefaults,
    decide
  };
}

function manage(s, p, context) {
  const trade = { ...s.trade };
  if (!trade.exiting && context.timestamp - trade.at >= p.maxHoldMinutes * MIN) trade.exiting = 'time limit';
  if (!trade.exiting && context.session.minutesToClose <= p.flatBeforeCloseMinutes) trade.exiting = 'market close';
  return {
    targetPosition: trade.exiting ? 0 : trade.side,
    nextState: { ...s, trade },
    reason: trade.exiting ? `Exit: ${trade.exiting}` : `Holding: ${trade.reason}`
  };
}

module.exports = { strategy, SHARED_DEFAULTS };
