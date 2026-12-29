'use strict';

/**
 * Support/resistance and volume-at-price levels from closed bars.
 *
 * Pure functions: no clock, no I/O. Prices are integer cents, times UTC ms.
 * Bars may come in any order (the bar store returns newest first); every
 * function that returns bars returns them oldest first.
 */

const { toNewYorkParts } = require('../../assay/strategy-context');

const MIN = 60000;
const DAY = 24 * 60 * MIN;
const OPEN_MINUTE = 9 * 60 + 30;
const CLOSE_MINUTE = 16 * 60;

/**
 * Regular-hours bars grouped by New York trading day.
 *
 * @returns {Array<{open: number, bars: Object[]}>} oldest day first; `open` is
 *   the 09:30 timestamp, bars oldest first
 */
function sessions(bars) {
  const offsets = new Map(); // UTC day -> New York minutes behind UTC
  const byOpen = new Map();
  for (const b of bars) {
    const utcDay = Math.floor(b.openTime / DAY);
    if (!offsets.has(utcDay)) {
      const noon = utcDay * DAY + 17 * 60 * MIN; // regular hours: past any clock change
      const ny = toNewYorkParts(noon);
      offsets.set(utcDay, 17 * 60 - (ny.hour * 60 + ny.minute));
    }
    const open = utcDay * DAY + (OPEN_MINUTE + offsets.get(utcDay)) * MIN;
    if (b.openTime < open || b.openTime >= open + (CLOSE_MINUTE - OPEN_MINUTE) * MIN) continue;
    if (!byOpen.has(open)) byOpen.set(open, []);
    byOpen.get(open).push(b);
  }
  return [...byOpen.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([open, list]) => ({ open, bars: list.sort((a, b) => a.openTime - b.openTime) }));
}

/** Combine bars into larger ones aligned to the clock (e.g. 1m into 5m). */
function combine(bars, minutes) {
  const size = minutes * MIN;
  const out = [];
  for (const b of [...bars].sort((x, y) => x.openTime - y.openTime)) {
    const openTime = Math.floor(b.openTime / size) * size;
    const last = out[out.length - 1];
    if (last && last.openTime === openTime) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume += b.volume;
    } else {
      out.push({ openTime, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
    }
  }
  return out;
}

/** Volume-weighted average price of the bars, or null without volume. */
function vwap(bars) {
  let pv = 0;
  let v = 0;
  for (const b of bars) {
    pv += ((b.high + b.low + b.close) / 3) * b.volume;
    v += b.volume;
  }
  return v > 0 ? pv / v : null;
}

/** Average high-low range of the last `n` bars, or null without bars. */
function averageRange(bars, n) {
  const last = bars.slice(-n);
  return last.length ? last.reduce((t, b) => t + b.high - b.low, 0) / last.length : null;
}

function extremes(bars) {
  return { high: Math.max(...bars.map(b => b.high)), low: Math.min(...bars.map(b => b.low)) };
}

/**
 * Volume at price: each bar's volume spread evenly over the price bins it
 * touched.
 *
 * @returns {{binCents: number, bins: Map<number, number>, total: number}}
 *   bin k covers [k * binCents, (k + 1) * binCents)
 */
function volumeProfile(bars, binCents) {
  const bins = new Map();
  let total = 0;
  for (const b of bars) {
    if (!(b.volume > 0)) continue;
    const lo = Math.floor(b.low / binCents);
    const hi = Math.floor(b.high / binCents);
    const share = b.volume / (hi - lo + 1);
    for (let k = lo; k <= hi; k++) bins.set(k, (bins.get(k) || 0) + share);
    total += b.volume;
  }
  return { binCents, bins, total };
}

/**
 * Point of control (price with the most volume) and the value area around it
 * that holds `fraction` of the volume, grown toward the heavier side.
 *
 * @returns {{poc: number, low: number, high: number}|null} cents
 */
function valueArea(profile, fraction = 0.7) {
  const { bins, binCents, total } = profile;
  if (!(total > 0)) return null;
  const keys = [...bins.keys()].sort((a, b) => a - b);
  let poc = keys[0];
  for (const k of keys) if (bins.get(k) > bins.get(poc)) poc = k;
  let lo = poc;
  let hi = poc;
  let sum = bins.get(poc);
  while (sum < fraction * total && (lo > keys[0] || hi < keys[keys.length - 1])) {
    const up = hi < keys[keys.length - 1] ? bins.get(hi + 1) || 0 : -1;
    const down = lo > keys[0] ? bins.get(lo - 1) || 0 : -1;
    if (up >= down) { hi++; sum += up; } else { lo--; sum += down; }
  }
  return { poc: Math.round((poc + 0.5) * binCents), low: lo * binCents, high: (hi + 1) * binCents };
}

/** Average volume per bin between two prices; prices never traded count as 0. */
function averageVolumeBetween(profile, fromCents, toCents) {
  const lo = Math.floor(Math.min(fromCents, toCents) / profile.binCents);
  const hi = Math.floor(Math.max(fromCents, toCents) / profile.binCents);
  let sum = 0;
  for (let k = lo; k <= hi; k++) sum += profile.bins.get(k) || 0;
  return sum / (hi - lo + 1);
}

module.exports = { sessions, combine, vwap, averageRange, extremes, volumeProfile, valueArea, averageVolumeBetween };
