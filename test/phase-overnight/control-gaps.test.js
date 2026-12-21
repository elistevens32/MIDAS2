'use strict';

/**
 * One test per CONTROL_STRATEGY_GAPS exit-criteria box that can be proven
 * without IB Gateway, run through the real pipeline against the mock
 * Gateway. Boxes that need a real Gateway (or Telegram) are listed in
 * docs/CONTROL_STRATEGY_GAPS.md as "needs Gateway" / "not wired".
 */

const { describe, it, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const harness = require('../../src/strategies/test-harness');
const { SeededRandom } = require('../../src/control/control-random');
const recovery = require('../../src/control/harness-recovery');
const { startControlSession, stopControlSession, INSTANCE } = require('../mocks/control-session');

let s;
afterEach(() => { if (s) stopControlSession(s); s = null; });

function cycles() {
  return db.query('SELECT * FROM control_cycles WHERE instance_id = ? ORDER BY id', [INSTANCE]);
}

describe('BUG 1: the PRNG advances per cycle', () => {
  it('hold durations vary across 20 cycles and the seed reproduces the sequence', () => {
    const holds = (seed) => Array.from({ length: 20 }, (_, n) => 30000 + Math.floor(new SeededRandom(`${seed}:${n}`).next() * 30000));
    const a = holds('s1');
    assert.ok(new Set(a).size > 15, 'durations do not vary');
    assert.deepStrictEqual(holds('s1'), a, 'same seed, different sequence');
    assert.notDeepStrictEqual(holds('s2'), a);
  });

  it('every recorded cycle carries the seed and its intended hold (recomputable)', async () => {
    s = await startControlSession();
    for (let i = 0; i < 360; i++) s.step();
    const done = cycles().filter(c => c.outcome !== 'in_progress');
    assert.ok(done.length >= 10);
    for (const c of done) {
      const expected = 30000 + Math.floor(new SeededRandom(`${c.seed}:${c.cycle_number - 1}`).next() * 30000);
      assert.strictEqual(c.intended_hold_ms, expected, `cycle ${c.cycle_number}`);
    }
    assert.ok(new Set(done.map(c => c.intended_hold_ms)).size > 5);
  });
});

describe('BUG 2: flips complete both legs', () => {
  it('ten flips complete across a session, each one cycle with two legs', async () => {
    s = await startControlSession();
    for (let i = 0; i < 4000; i++) s.step();
    const flips = cycles().filter(c => c.flip_leg === 2);
    assert.ok(flips.length >= 10, `only ${flips.length} flips`);
    for (const f of flips) {
      assert.strictEqual(f.outcome, 'completed', `flip cycle ${f.cycle_number}: ${f.checks_failed}`);
      assert.strictEqual(f.tripwires_armed, 4, 'two brackets, one per leg');
    }
  });

  it('both legs get independently derived hold durations', () => {
    const s0 = harness.createInitialState({ seed: 'x', timestamp: 0, flipEveryN: 1, cooldownMs: 1 });
    const ctx = (state, t, qty) => ({ state, timestamp: t, position: { quantity: qty }, pendingQuantity: 0,
      session: { phase: 'regularHours', minutesToClose: 200 } });
    let r = harness.evaluate(ctx(s0, 1000, 0));          // cycle 0 opens (not a flip)
    r = harness.evaluate(ctx(r.nextState, 100000, 10)); // close
    r = harness.evaluate(ctx(r.nextState, 101000, 0));  // idle
    r = harness.evaluate(ctx(r.nextState, 102000, 0));  // cycle 1 opens, flip
    const leg1 = r.nextState.holdDurationMs;
    r = harness.evaluate(ctx(r.nextState, 200000, 10)); // flip starts
    assert.strictEqual(r.nextState.exitType, 'flip');
    assert.notStrictEqual(r.nextState.flipHoldDurationMs, leg1);
  });
});

describe('BUG 3: flat while HOLDING is not always "stopped out"', () => {
  it('an entry still working does not end the cycle (delayed fill)', async () => {
    s = await startControlSession();
    s.mock.setFillMode('delayed');
    for (let i = 0; i < 120; i++) s.step();
    // With delayed fills every entry is pending for one bar; cycles still complete
    const done = cycles().filter(c => c.outcome !== 'in_progress');
    assert.ok(done.length >= 3);
    for (const c of done) assert.strictEqual(c.outcome, 'completed', `cycle ${c.cycle_number}: ${c.outcome}`);
    const decisions = db.query(`SELECT COUNT(*) n FROM decision_log WHERE outcome = 'order_in_flight'`)[0].n;
    assert.ok(decisions > 0, 'pendingQuantity never seen while an entry was working');
  });

  it('a rejected entry records entry_failed, not stopped_out', async () => {
    s = await startControlSession({ params: { maxConsecutiveFailures: 10 } });
    s.mock.setFillMode('reject');
    for (let i = 0; i < 60; i++) s.step();
    const done = cycles().filter(c => c.outcome !== 'in_progress');
    assert.ok(done.length >= 1);
    assert.ok(done.every(c => c.outcome === 'entry_failed'), JSON.stringify(done.map(c => c.outcome)));
  });

  it('a stop that fires records stopped_out (tight-stop scenario)', async () => {
    s = await startControlSession({ params: { stopOffsetPercent: 0.0005, targetOffsetPercent: 0.04 } });
    for (let i = 0; i < 720; i++) s.step();
    const outcomes = cycles().map(c => c.outcome);
    assert.ok(outcomes.includes('stopped_out'), `no stop fired: ${[...new Set(outcomes)]}`);
  });
});

describe('BUG 4: stuck states time out and halt the harness', () => {
  it('a close that never fills times out, records the phase, and the harness stops', async () => {
    s = await startControlSession({ params: { stateTimeoutMs: 120000 } });
    for (let i = 0; i < 6; i++) s.step(); // first entry fills
    s.mock.setFillMode('delayed');
    s.mock._fillDelayed = () => {}; // exits never fill from here on
    for (let i = 0; i < 80; i++) s.step();
    const stuck = cycles().find(c => c.outcome === 'timeout');
    assert.ok(stuck, `no timeout: ${cycles().map(c => c.outcome)}`);
    assert.ok(stuck.stuck_in_phase, 'phase that hung not recorded');
    assert.strictEqual(s.state().phase, 'STUCK');
    const before = cycles().length;
    for (let i = 0; i < 40; i++) s.step();
    assert.strictEqual(cycles().length, before, 'harness kept cycling after a timeout');
  });
});

describe('BUG 5: session end', () => {
  it('no cycle outside regular hours', async () => {
    s = await startControlSession({ startUtc: Date.UTC(2026, 11, 21, 13, 0, 0) }); // 8:00 New York
    for (let i = 0; i < 300; i++) s.step(); // until 8:25
    assert.strictEqual(cycles().length, 0);
  });
});

describe('MISSING 1: cycle-level circuit breaker', () => {
  it('3 consecutive failed cycles stop the harness and record why', async () => {
    s = await startControlSession({ params: { maxConsecutiveFailures: 3 } });
    s.mock.setFillMode('reject');
    for (let i = 0; i < 200; i++) s.step();
    const failed = cycles().filter(c => c.outcome === 'entry_failed');
    assert.strictEqual(failed.length, 3, `expected exactly 3 failed cycles, got ${failed.length}`);
    assert.strictEqual(s.state().phase, 'STUCK');
    assert.strictEqual(s.state().stuckInPhase, 'circuit_breaker');
    const ev = db.query(`SELECT * FROM events WHERE type = 'control_harness_circuit_breaker'`);
    assert.strictEqual(ev.length, 1);
  });
});

describe('MISSING 2: restart mid-cycle', () => {
  it('records interrupted and parks the harness until the position is resolved', async () => {
    s = await startControlSession();
    for (let i = 0; i < 6; i++) s.step(); // a cycle is HOLDING
    assert.strictEqual(s.state().phase, 'HOLDING');
    const tmp = s.tmp;
    stopControlSession(s, { keepDb: true });

    s = await startControlSession({ dbDir: tmp, startUtc: Date.UTC(2026, 11, 21, 15, 2, 0) });
    const last = cycles()[cycles().length - 1];
    assert.strictEqual(last.outcome, 'interrupted');
    // MIDAS still shows the position: parked, no new cycle opens
    assert.strictEqual(s.state().phase, 'STUCK');
    assert.strictEqual(s.state().stuckInPhase, 'restart_unreconciled');
    const n = cycles().length;
    for (let i = 0; i < 30; i++) s.step();
    assert.strictEqual(cycles().length, n);
    // Operator reset refuses while a position is open
    assert.strictEqual(recovery.resetHarness(INSTANCE).reset, false);
  });
});
