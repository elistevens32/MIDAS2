'use strict';

const { describe, it } = require('node:test');
const assert = require('assert');
const levels = require('../../src/strategies/lib/levels');
const breakout = require('../../src/strategies/thin-air-breakout');
const fade = require('../../src/strategies/value-edge-fade');
const loader = require('../../src/assay/strategy-loader');
const sizer = require('../../src/risk/position-sizer');
const orderBuilder = require('../../src/orders/order-builder');

const MIN = 60000;
const OPEN = Date.UTC(2026, 11, 29, 14, 30); // Tuesday 09:30 New York
const bar = (openTime, open, high, low, close, volume = 100) => ({ openTime, open, high, low, close, volume });

/** A quiet session: price swings between 700.00 and 704.00, most volume near 702.00. */
function quietDay(open) {
  return Array.from({ length: 390 }, (_, i) => {
    const mid = Math.round(70200 + 200 * Math.sin(i / 20));
    return bar(open + i * MIN, mid, mid + 10, mid - 10, mid, 1000 + (Math.abs(mid - 70200) < 80 ? 3000 : 0));
  });
}
const history = [...quietDay(OPEN - 4 * 1440 * MIN), ...quietDay(OPEN - 1440 * MIN)];

/** Today, one 1-minute bar per price. */
const day = closes => closes.map((c, i) => {
  const o = i ? closes[i - 1] : c;
  return bar(OPEN + i * MIN, o, Math.max(o, c) + 3, Math.min(o, c) - 3, c, 1000);
});

function ctx(minutes, over = {}) {
  const last = minutes[minutes.length - 1];
  const timestamp = over.timestamp || last.openTime + MIN;
  return {
    timestamp,
    bars: { '1m': [...history, ...minutes].reverse() },
    position: { quantity: 0 },
    pendingQuantity: 0,
    state: {},
    params: {},
    session: { phase: 'regularHours', minutesToClose: 390 - (timestamp - OPEN) / MIN },
    ...over
  };
}

const flatThenBreak = day([...Array.from({ length: 40 }, (_, i) => 70200 + 60 * (i % 2)), 70300, 70380, 70430, 70460, 70480]);

describe('levels', () => {
  it('splits New York sessions across the clock change and drops extended hours', () => {
    const summer = Date.UTC(2026, 9, 30, 13, 30); // EDT
    const winter = Date.UTC(2026, 10, 2, 14, 30); // EST
    const s = levels.sessions([winter - MIN, winter, summer - MIN, summer, summer + 389 * MIN, summer + 390 * MIN].map(t => bar(t, 1, 1, 1, 1)));
    assert.deepStrictEqual(s.map(x => [x.open, x.bars.length]), [[summer, 2], [winter, 1]]);
  });

  it('volume profile keeps the total; the value area holds 70% around the busiest price', () => {
    const profile = levels.volumeProfile([bar(0, 100, 109, 100, 105, 100), bar(1, 105, 105, 105, 105, 900)], 1);
    assert.ok(Math.abs([...profile.bins.values()].reduce((a, b) => a + b) - 1000) < 1e-6);
    const v = levels.valueArea(profile);
    assert.deepStrictEqual([v.low, v.high], [105, 106]);
    assert.strictEqual(levels.averageVolumeBetween(profile, 200, 210), 0);
  });

  it('combines newest-first minutes into 5-minute bars', () => {
    const five = levels.combine(day([1000, 1010, 1020, 990, 1005, 1100]).reverse(), 5);
    assert.strictEqual(five.length, 2);
    assert.deepStrictEqual([five[0].open, five[0].high, five[0].low, five[0].close, five[0].volume], [1000, 1023, 987, 1005, 5000]);
  });
});

describe('thin-air-breakout', () => {
  it('buys a close above the opening high into thin volume, with a bracket', () => {
    const r = breakout.evaluate(ctx(flatThenBreak));
    assert.strictEqual(r.targetPosition, 1);
    assert.match(r.reason, /Broke (opening high|prior-day high)/);
    assert.ok(r.bracket.stopPriceCents < 70480 && r.bracket.targetPriceCents > 70480);
    const risk = 70480 - r.bracket.stopPriceCents;
    assert.ok(Math.abs(r.bracket.targetPriceCents - 70480 - 2 * risk) <= 1);
  });

  it('skips the same break when the volume ahead is heavy', () => {
    const heavy = history.map(b => ({ ...b, open: b.open + 300, high: b.high + 300, low: b.low + 300, close: b.close + 300 }));
    const c = ctx(flatThenBreak);
    c.bars['1m'] = [...heavy, ...flatThenBreak].reverse();
    assert.strictEqual(breakout.evaluate(c).targetPosition, 0);
  });
});

describe('value-edge-fade', () => {
  const v = levels.valueArea(levels.volumeProfile(history.slice(-390), 14));
  const push = day([...Array(15).fill(-40), -10, 10, 30, 30, 25, 20, 15, 10, 5, -5].map(d => v.high + d));

  it('shorts a failed push above value, stop above the push, target the point of control', () => {
    const r = fade.evaluate(ctx(push));
    assert.strictEqual(r.targetPosition, -1, JSON.stringify(v));
    assert.ok(r.bracket.stopPriceCents > v.high + 30);
    assert.strictEqual(r.bracket.targetPriceCents, v.poc);
  });

  it('does nothing while price stays outside value', () => {
    assert.strictEqual(fade.evaluate(ctx(push.slice(0, 20).concat(day(push.map(() => v.high + 50)).slice(20)))).targetPosition, 0);
  });
});

describe('shared day trade behaviour', () => {
  const entry = breakout.evaluate(ctx(flatThenBreak));
  const next = (over) => breakout.evaluate(ctx(flatThenBreak, { timestamp: OPEN + 45 * MIN + 5000, state: entry.nextState, ...over }));

  it('both load as valid strategies and are deterministic', () => {
    for (const name of ['thin-air-breakout', 'value-edge-fade']) assert.strictEqual(loader.load(name).name, name);
    assert.deepStrictEqual(breakout.evaluate(ctx(flatThenBreak)), entry);
  });

  it('keeps its target while the entry works and while holding', () => {
    assert.strictEqual(next({ pendingQuantity: 30 }).targetPosition, 1);
    assert.strictEqual(next({ position: { quantity: 30 } }).targetPosition, 1);
  });

  it('a blocked or stopped trade is not entered again', () => {
    const r = next({});
    assert.strictEqual(r.targetPosition, 0);
    assert.strictEqual(r.nextState.trade, null);
    assert.strictEqual(breakout.evaluate(ctx(flatThenBreak, { state: { ...r.nextState, lastBarEnd: 0 } })).targetPosition, 0, 'one long a day');
  });

  it('exits before the close and at the time limit, and stays out until flat', () => {
    const hold = { position: { quantity: 30 } };
    const close = next({ ...hold, session: { phase: 'regularHours', minutesToClose: 10 } });
    assert.strictEqual(close.targetPosition, 0);
    assert.strictEqual(next({ ...hold, state: close.nextState }).targetPosition, 0);
    assert.strictEqual(next({ ...hold, timestamp: OPEN + (45 + 180) * MIN }).targetPosition, 0);
  });

  it('closes a position it has no record of', () => {
    assert.strictEqual(breakout.evaluate(ctx(flatThenBreak, { position: { quantity: 30 } })).targetPosition, 0);
  });

  it('waits for the last minute of the bar, and ignores a bar that is over a minute old', () => {
    const missing = flatThenBreak.slice(0, -1);
    const waiting = breakout.evaluate(ctx(missing, { timestamp: OPEN + 45 * MIN }));
    assert.strictEqual(waiting.targetPosition, 0);
    assert.strictEqual(breakout.evaluate(ctx(flatThenBreak, { state: waiting.nextState, timestamp: OPEN + 45 * MIN + 5000 })).targetPosition, 1);
    assert.strictEqual(breakout.evaluate(ctx(flatThenBreak, { timestamp: OPEN + 46 * MIN })).targetPosition, 0);
  });

  it('does not trade without a full earlier session or outside regular hours', () => {
    const c = ctx(flatThenBreak);
    c.bars['1m'] = [...flatThenBreak].reverse();
    assert.strictEqual(breakout.evaluate(c).targetPosition, 0);
    assert.strictEqual(breakout.evaluate(ctx(flatThenBreak, { session: { phase: 'afterhours', minutesToClose: 0 } })).targetPosition, 0);
  });
});

describe('sizing and brackets', () => {
  const sized = (quantity, normalizedTarget, params) => sizer.calculate({
    account: { equityCents: 10000000, isValid: true }, lastPriceCents: 73500, position: { quantity }, maxShares: 30, params
  }, { normalizedTarget });

  it('maxPositionPercent lifts the 10% cap for one instance only', () => {
    assert.strictEqual(sized(0, 1, { maxPositionPercent: 0.3 }).targetShares, 30);
    assert.strictEqual(sized(0, 1, {}).targetShares, 13);
  });

  it('noAdds never buys back what a stop has sold, and still exits', () => {
    assert.strictEqual(sized(12, 1, { noAdds: true, maxPositionPercent: 0.3 }).deltaShares, 0);
    assert.strictEqual(sized(12, 0, { noAdds: true, maxPositionPercent: 0.3 }).deltaShares, -12);
  });

  it('uses the strategy bracket, and refuses one the market has passed', () => {
    const c = { symbol: 'SPY', conId: 756733, lastPriceCents: 73500, params: {} };
    const intent = { action: 'BUY', quantity: 30, isEntry: true };
    const [, stop, target] = orderBuilder.build(c, intent, { bracket: { stopPriceCents: 73400, targetPriceCents: 73700 } });
    assert.deepStrictEqual([stop.stopPriceCents, target.limitPriceCents], [73400, 73700]);
    assert.throws(() => orderBuilder.build(c, intent, { bracket: { stopPriceCents: 73550, targetPriceCents: 73700 } }));
    assert.throws(() => orderBuilder.build(c, intent, { bracket: { stopPriceCents: NaN, targetPriceCents: 73700 } }));
  });
});
