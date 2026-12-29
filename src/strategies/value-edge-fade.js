'use strict';

/**
 * Value Edge Fade: trades back into yesterday's value area after a failed
 * push out of it. Meant for range days.
 *
 * Levels: yesterday's volume at price. The value area is the band that held
 * 70% of the volume; its top is resistance, its bottom is support, and the
 * price with the most volume (point of control) is the magnet between them.
 *
 * Short: within the last `probeBars` 5-minute bars price traded above the top
 *   by at least `probeRanges` average bar ranges, and this bar closes back
 *   below the top, and down on the bar.
 *   Stop above the high of the push, target the point of control.
 * Long: the mirror image at the bottom.
 * Skipped when the target is less than `minReward` times the risk away.
 */

const levels = require('./lib/levels');
const dayTrade = require('./lib/day-trade');

const DEFAULTS = Object.freeze({
  binFraction: 0.0002,  // price bin, as a fraction of price (15 cents at $735)
  valueFraction: 0.7,
  probeBars: 3,
  probeRanges: 0.1,
  stopRanges: 0.25,
  minStopRanges: 0.75,
  minReward: 1,
  firstEntryMinute: 15, // minutes after the open
  lastEntryMinute: 330,
  maxHoldMinutes: 120
});

/**
 * @param {Object} m - { today, prior, params }: today's 5-minute bars so far
 *   and the earlier sessions ({ open, bars }), all oldest first
 * @returns {Object|null} { side, stopCents, targetCents, reason }
 */
function decide({ today, prior, params: p }) {
  const yesterday = prior[prior.length - 1];
  const bar = today[today.length - 1];
  const bin = Math.max(1, Math.round(bar.close * p.binFraction));
  const value = levels.valueArea(levels.volumeProfile(yesterday.bars, bin), p.valueFraction);
  const range = levels.averageRange([...levels.combine(yesterday.bars, 5).slice(-14), ...today], 14);
  if (!value || !range) return null;
  const probe = levels.extremes(today.slice(-p.probeBars));

  if (bar.close < value.high && bar.close < bar.open && probe.high >= value.high + p.probeRanges * range) {
    const risk = Math.max(probe.high + p.stopRanges * range - bar.close, p.minStopRanges * range);
    if (bar.close - value.poc < p.minReward * risk) return null;
    return { side: -1, stopCents: Math.round(bar.close + risk), targetCents: value.poc, reason: `Failed push above value ${(value.high / 100).toFixed(2)}, target POC ${(value.poc / 100).toFixed(2)}` };
  }
  if (bar.close > value.low && bar.close > bar.open && probe.low <= value.low - p.probeRanges * range) {
    const risk = Math.max(bar.close - (probe.low - p.stopRanges * range), p.minStopRanges * range);
    if (value.poc - bar.close < p.minReward * risk) return null;
    return { side: 1, stopCents: Math.round(bar.close - risk), targetCents: value.poc, reason: `Failed push below value ${(value.low / 100).toFixed(2)}, target POC ${(value.poc / 100).toFixed(2)}` };
  }
  return null;
}

module.exports = dayTrade.strategy({ name: 'value-edge-fade', defaults: DEFAULTS, decide });
