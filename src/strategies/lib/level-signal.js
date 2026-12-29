'use strict';

/**
 * Level signal: pure price/volume maths for the level-bounce strategy.
 *
 * No clock, no database, no IBKR. Bars are { openTime, open, high, low,
 * close, volume } in any one price unit (MIDAS uses cents), oldest first.
 */

/** Exponential moving average of closes; null until `period` values exist. */
function ema(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let e = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) e += k * (values[i] - e);
  return e;
}

/** Average true range over the last `period` bars. */
function atr(bars, period) {
  if (bars.length < period + 1) return null;
  let sum = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const prev = bars[i - 1].close;
    sum += Math.max(bars[i].high, prev) - Math.min(bars[i].low, prev);
  }
  return sum / period;
}

/** Volume-weighted average price of the bars given (one session). */
function vwap(bars) {
  let pv = 0;
  let v = 0;
  for (const b of bars) {
    pv += ((b.high + b.low + b.close) / 3) * b.volume;
    v += b.volume;
  }
  return v > 0 ? pv / v : null;
}

/**
 * Volume at price: each bar's volume is spread evenly over its range.
 * Returns the busiest price (poc) and the band holding 70% of the volume.
 */
function volumeProfile(bars, buckets = 50) {
  if (bars.length === 0) return null;
  const lo = Math.min(...bars.map(b => b.low));
  const hi = Math.max(...bars.map(b => b.high));
  if (!(hi > lo)) return null;
  const size = (hi - lo) / buckets;
  const vol = new Array(buckets).fill(0);
  const at = p => Math.min(buckets - 1, Math.max(0, Math.floor((p - lo) / size)));
  for (const b of bars) {
    const from = at(b.low);
    const to = at(b.high);
    for (let i = from; i <= to; i++) vol[i] += b.volume / (to - from + 1);
  }
  const total = vol.reduce((a, b) => a + b, 0);
  if (!(total > 0)) return null;
  const poc = vol.indexOf(Math.max(...vol));
  let a = poc;
  let z = poc;
  let held = vol[poc];
  while (held < total * 0.7 && (a > 0 || z < buckets - 1)) {
    const below = a > 0 ? vol[a - 1] : -1;
    const above = z < buckets - 1 ? vol[z + 1] : -1;
    if (above >= below) {
      z += 1;
      held += vol[z];
    } else {
      a -= 1;
      held += vol[a];
    }
  }
  return { poc: lo + (poc + 0.5) * size, low: lo + a * size, high: lo + (z + 1) * size };
}

/** Swing highs and lows of the daily chart (`wing` lower/higher days each side). */
function dailyPivots(daily, wing = 2) {
  const out = [];
  for (let i = wing; i < daily.length - wing; i++) {
    const around = daily.slice(i - wing, i).concat(daily.slice(i + 1, i + 1 + wing));
    if (around.every(b => b.high < daily[i].high)) out.push(daily[i].high);
    if (around.every(b => b.low > daily[i].low)) out.push(daily[i].low);
  }
  return out;
}

/**
 * Support/resistance prices for a session: daily swings and the previous
 * day's high and low, plus the previous day's volume-at-price levels.
 * Levels closer together than `mergePct` become one, at their average.
 */
function sessionLevels(daily, previousSession, { lookbackDays = 60, mergePct = 0.0015 } = {}) {
  const days = daily.slice(-lookbackDays);
  if (days.length === 0) return [];
  const last = days[days.length - 1];
  const raw = dailyPivots(days).map(price => ({ price, kind: 'daily' }));
  raw.push({ price: last.high, kind: 'daily' }, { price: last.low, kind: 'daily' });
  const p = volumeProfile(previousSession || []);
  if (p) [p.poc, p.low, p.high].forEach(price => raw.push({ price, kind: 'volume' }));
  raw.sort((a, b) => a.price - b.price);

  const merged = [];
  for (const r of raw) {
    const m = merged[merged.length - 1];
    if (m && (r.price - m.price) / m.price <= mergePct) {
      m.price = (m.price * m.touches + r.price) / (m.touches + 1);
      m.touches += 1;
      if (!m.kinds.includes(r.kind)) m.kinds.push(r.kind);
    } else {
      merged.push({ price: r.price, touches: 1, kinds: [r.kind] });
    }
  }
  return merged;
}

/**
 * The entry decision on the newest closed 5-minute bar.
 *
 * Long: this bar or one of the two before it dipped to a level, and this bar
 * is an up bar closing above the level, the fast EMA and the session VWAP,
 * with the fast EMA over the slow EMA. Short: the mirror image at resistance.
 *
 * @param {Object} a
 * @param {Object[]} a.bars - closed 5-minute bars, prior days included
 * @param {Object[]} a.session - the bars of `bars` that belong to today
 * @param {Object[]} a.levels - from sessionLevels
 * @returns {{side: 'long'|'short', level: number, stop: number, atr: number}|null}
 */
function entrySignal({ bars, session, levels }, opts = {}) {
  const { fast = 9, slow = 21, atrPeriod = 14, touchAtr = 0.25, stopAtr = 1, touchBars = 3 } = opts;
  if (session.length < touchBars) return null;
  const closes = bars.map(b => b.close);
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  const a = atr(bars, atrPeriod);
  const w = vwap(session);
  if (f === null || s === null || !a || w === null) return null;

  const bar = session[session.length - 1];
  const recent = session.slice(-touchBars);
  const up = f > s && bar.close > w && bar.close > f && bar.close > bar.open;
  const down = f < s && bar.close < w && bar.close < f && bar.close < bar.open;
  if (!up && !down) return null;

  const extreme = up ? Math.min(...recent.map(b => b.low)) : Math.max(...recent.map(b => b.high));
  let best = null;
  for (const { price } of levels) {
    const touched = Math.abs(extreme - price) <= touchAtr * a;
    const held = up ? bar.close > price : bar.close < price;
    if (!touched || !held) continue;
    if (!best || Math.abs(bar.close - price) < Math.abs(bar.close - best.level)) {
      best = {
        side: up ? 'long' : 'short',
        level: price,
        stop: up ? Math.min(extreme, price) - stopAtr * a : Math.max(extreme, price) + stopAtr * a,
        atr: a
      };
    }
  }
  return best;
}

module.exports = { ema, atr, vwap, volumeProfile, dailyPivots, sessionLevels, entrySignal };
