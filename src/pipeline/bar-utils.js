'use strict';

/**
 * Bar helpers shared by the risk gate, sizer and order builder.
 *
 * bar-store.getClosedBarsAsOf() returns bars NEWEST FIRST with camelCase
 * fields in cents ({ openTime, close, ... }). The gate, sizer and builder
 * used to read bars[length - 1].close_cents / .open_time, i.e. the OLDEST
 * bar and fields that do not exist: prices silently fell back to $100 and
 * the data-freshness check compared against undefined and always passed.
 */

function barOpenTime(bar) {
  if (!bar) return null;
  const t = bar.openTime ?? bar.open_time;
  return Number.isFinite(t) ? t : null;
}

function barCloseCents(bar) {
  if (!bar) return null;
  const c = bar.close_cents ?? bar.close;
  return Number.isInteger(c) && c > 0 ? c : null;
}

/**
 * The most recent bar in an array, whatever its order.
 * @param {Object[]} bars
 * @returns {Object|null}
 */
function latestBar(bars) {
  if (!Array.isArray(bars) || bars.length === 0) return null;
  let best = null;
  for (const b of bars) {
    const t = barOpenTime(b);
    if (t === null) continue;
    if (!best || t > barOpenTime(best)) best = b;
  }
  // No timestamps at all (hand-built fixtures): bar-store order is newest first
  return best || bars[0];
}

/**
 * Latest 1-minute bar in a pipeline context as { openTime, closeCents }.
 */
function latestM1(context) {
  const bar = latestBar(context && context.bars && context.bars.m1);
  if (!bar) return null;
  return { openTime: barOpenTime(bar), closeCents: barCloseCents(bar) };
}

module.exports = { latestBar, latestM1, barOpenTime, barCloseCents };
