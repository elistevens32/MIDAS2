'use strict';

/**
 * Missed-transition catch-up (Hookup Plan V2, H0.3).
 *
 * handleMissedTransition must recognise Bell's in-session phases
 * (openingDrive, midday, powerHour, close). It used to check 'regularHours'
 * and 'closing', which Bell never emits, so a restart after the opening drive
 * never restarted the session. Bell's session object carries open/close
 * times, not minutesToClose, so the late-session guard must derive it.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const eventLog = require('../../src/core/event-log');
const bell = require('../../src/scheduler/bell');
const session = require('../../src/scheduler/handlers/session');

const MIN = 60 * 1000;
const OPEN = Date.UTC(2026, 11, 22, 14, 30);  // 09:30 New York
const CLOSE = Date.UTC(2026, 11, 22, 21, 0);  // 16:00 New York

describe('handleMissedTransition uses Bell phases', () => {
  let opened;
  let events;
  let realOpen;
  let realLog;

  beforeEach(() => {
    opened = [];
    events = [];
    realOpen = session.sessionOpen;
    realLog = eventLog.logEvent;
    session.sessionOpen = async (ctx) => { opened.push(ctx); };
    eventLog.logEvent = (type, source, detail) => { events.push({ type, detail }); };
  });

  afterEach(() => {
    session.sessionOpen = realOpen;
    eventLog.logEvent = realLog;
  });

  const ctx = (phase, ts) => ({
    missedTransition: true,
    phase,
    timestamp: ts,
    session: { open: OPEN, close: CLOSE, isHalfDay: false } // Bell's shape
  });

  it('covers exactly Bell\'s in-session phases', () => {
    const P = bell.PHASES;
    assert.deepStrictEqual(session.MARKET_HOURS_PHASES.sort(),
      [P.OPENING_DRIVE, P.MIDDAY, P.POWER_HOUR, P.CLOSE].sort());
    for (const p of session.MARKET_HOURS_PHASES) {
      assert.ok(Object.values(bell.PHASES).includes(p), `${p} is a Bell phase`);
    }
  });

  for (const [phase, ts] of [
    ['openingDrive', OPEN + 10 * MIN],
    ['midday', OPEN + 180 * MIN],
    ['powerHour', CLOSE - 60 * MIN]
  ]) {
    it(`restarts the session when started during ${phase}`, async () => {
      assert.strictEqual(bell.PHASES[Object.keys(bell.PHASES).find(k => bell.PHASES[k] === phase)], phase);
      await session.handleMissedTransition(ctx(phase, ts));
      assert.strictEqual(opened.length, 1);
      assert.ok(events.some(e => e.type === 'missed_transition_recovery'));
    });
  }

  it('skips during the close phase (< 30 min to close), minutes derived from Bell\'s session', async () => {
    await session.handleMissedTransition(ctx('close', CLOSE - 20 * MIN));
    assert.strictEqual(opened.length, 0);
    const skipped = events.find(e => e.type === 'missed_transition_skipped');
    assert.ok(skipped);
    assert.strictEqual(skipped.detail.minutesToClose, 20);
  });

  for (const phase of ['preOpen', 'afterHours', 'closed']) {
    it(`does nothing during ${phase}`, async () => {
      await session.handleMissedTransition(ctx(phase, OPEN - 30 * MIN));
      assert.strictEqual(opened.length, 0);
    });
  }

  it('does nothing when no transition was missed', async () => {
    await session.handleMissedTransition({ ...ctx('midday', OPEN + 180 * MIN), missedTransition: false });
    assert.strictEqual(opened.length, 0);
  });

  it('minutesToCloseOf accepts an explicit value or derives it', () => {
    assert.strictEqual(session.minutesToCloseOf({ minutesToClose: 12 }, 0), 12);
    assert.strictEqual(session.minutesToCloseOf({ close: CLOSE }, CLOSE - 45 * MIN), 45);
    assert.strictEqual(session.minutesToCloseOf(null, 0), null);
  });
});
