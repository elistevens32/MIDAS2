'use strict';

/**
 * Thin Air Breakout: trades a break of support or resistance only when little
 * volume has traded on the far side. Meant for trend days.
 *
 * Levels: the high and low of the first 30 minutes, and yesterday's high and
 * low.
 * Volume at price: the last `profileSessions` sessions plus today. Prices
 * where few shares changed hands have few owners to defend them, so a break
 * into them should travel; a break into heavy volume should stall.
 *
 * Long: a 5-minute bar closes above a resistance level it was below, the close
 *   is above today's VWAP, and the band from the level to `thinRanges` average
 *   bar ranges above it holds less than `thinRatio` of the usual volume per
 *   price. Stop below the level, target `rewardRisk` times the risk.
 * Short: the mirror image below support.
 */

const levels = require('./lib/levels');
const dayTrade = require('./lib/day-trade');

const DEFAULTS = Object.freeze({
  binFraction: 0.0002,
  profileSessions: 3,
  openingMinutes: 30,
  thinRanges: 2,
  thinRatio: 0.5,
  stopRanges: 0.5,
  minStopRanges: 1,
  rewardRisk: 2,
  firstEntryMinute: 35,
  lastEntryMinute: 330,
  maxHoldMinutes: 180
});

/** @see value-edge-fade decide() */
function decide({ today, prior, params: p }) {
  const bar = today[today.length - 1];
  const previous = today[today.length - 2];
  if (!previous) return null;
  const yesterday = levels.extremes(prior[prior.length - 1].bars);
  const opening = levels.extremes(today.filter(b => b.openTime < today[0].openTime + p.openingMinutes * 60000));
  const vwap = levels.vwap(today);
  const range = levels.averageRange([...levels.combine(prior[prior.length - 1].bars, 5).slice(-14), ...today], 14);
  if (!vwap || !range) return null;

  const bin = Math.max(1, Math.round(bar.close * p.binFraction));
  const profile = levels.volumeProfile([...prior.slice(-p.profileSessions).flatMap(s => s.bars), ...today.slice(0, -1)], bin);
  const usual = profile.total / profile.bins.size;

  for (const side of [1, -1]) {
    if (side * (bar.close - vwap) <= 0) continue;
    const crossed = (side === 1 ? [['opening high', opening.high], ['prior-day high', yesterday.high]]
      : [['opening low', opening.low], ['prior-day low', yesterday.low]])
      .filter(([, level]) => side * (previous.close - level) <= 0 && side * (bar.close - level) > 0);
    for (const [name, level] of crossed) {
      const ahead = levels.averageVolumeBetween(profile, level, level + side * p.thinRanges * range);
      if (ahead >= p.thinRatio * usual) continue;
      const risk = Math.max(side * (bar.close - level) + p.stopRanges * range, p.minStopRanges * range);
      return {
        side,
        stopCents: Math.round(bar.close - side * risk),
        targetCents: Math.round(bar.close + side * p.rewardRisk * risk),
        reason: `Broke ${name} ${(level / 100).toFixed(2)}; volume ahead ${Math.round((100 * ahead) / usual)}% of usual`
      };
    }
  }
  return null;
}

module.exports = dayTrade.strategy({ name: 'thin-air-breakout', defaults: DEFAULTS, decide });
