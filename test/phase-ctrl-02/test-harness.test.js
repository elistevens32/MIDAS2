'use strict';

/**
 * Test Harness State Machine Tests - Phase 2.1
 *
 * Tests the deterministic state machine per CONTROL_STRATEGY_PLAN.md.
 *
 * Edge Cases (from plan):
 * - HOLDING with flat position, pending > 0: Entry still working
 * - HOLDING with flat position, pending = 0, never filled: entry_failed
 * - HOLDING with flat position, pending = 0, was filled: stopped_out
 * - CLOSING (flip) with position at zero: Keep emitting target
 * - CLOSING (flip) with position in target direction: Flip complete
 * - CLOSING with close order in flight: Emit targetPosition: 0 until flat
 * - Any state exceeds timeout: STUCK
 * - Near session close while IDLE: SESSION_END
 * - Near session close while HOLDING: Force close
 * - SESSION_END returns to IDLE at next session open
 */

const { describe, it, beforeEach } = require('node:test');
const assert = require('assert');
const {
  evaluate,
  createInitialState,
  getDefaultConfig,
  Phase,
  CONFIG_FIELDS
} = require('../../src/strategies/test-harness');

describe('TestHarness', () => {

  describe('Module Exports', () => {
    it('exports all required functions', () => {
      assert.strictEqual(typeof evaluate, 'function');
      assert.strictEqual(typeof createInitialState, 'function');
      assert.strictEqual(typeof getDefaultConfig, 'function');
    });

    it('exports Phase constants', () => {
      assert.strictEqual(Phase.IDLE, 'IDLE');
      assert.strictEqual(Phase.HOLDING, 'HOLDING');
      assert.strictEqual(Phase.CLOSING, 'CLOSING');
      assert.strictEqual(Phase.STUCK, 'STUCK');
      assert.strictEqual(Phase.SESSION_END, 'SESSION_END');
    });

    it('exports CONFIG_FIELDS', () => {
      assert.ok(Array.isArray(CONFIG_FIELDS));
      assert.ok(CONFIG_FIELDS.includes('seed'));
      assert.ok(CONFIG_FIELDS.includes('cycleNumber'));
      assert.ok(CONFIG_FIELDS.includes('cooldownMs'));
    });
  });

  describe('Purity Constraints', () => {
    it('evaluate is synchronous', () => {
      assert.notStrictEqual(evaluate.constructor.name, 'AsyncFunction');
    });

    it('no clock access in evaluate', () => {
      const source = evaluate.toString();
      const clockPatterns = ['Date.now', 'new Date', 'clock.now', 'performance.now', 'process.hrtime'];
      for (const pattern of clockPatterns) {
        assert.ok(!source.includes(pattern), `evaluate must not access ${pattern}`);
      }
    });
  });

  describe('Initial State', () => {
    it('creates initial state with defaults', () => {
      const state = createInitialState({ seed: 'test', timestamp: 1000 });

      assert.strictEqual(state.seed, 'test');
      assert.strictEqual(state.cycleNumber, 0);
      assert.strictEqual(state.phase, Phase.IDLE);
      assert.strictEqual(state.phaseEnteredAt, 1000);
      assert.strictEqual(state.cooldownMs, 15000);
      assert.strictEqual(state.flipEveryN, 5);
    });

    it('creates initial state with custom config', () => {
      const state = createInitialState({
        seed: 'custom',
        timestamp: 2000,
        cooldownMs: 5000,
        flipEveryN: 3,
        stateTimeoutMs: 60000
      });

      assert.strictEqual(state.cooldownMs, 5000);
      assert.strictEqual(state.flipEveryN, 3);
      assert.strictEqual(state.stateTimeoutMs, 60000);
    });
  });

  describe('IDLE → HOLDING Transition', () => {
    it('stays IDLE during cooldown', () => {
      const state = createInitialState({ seed: 'test', timestamp: 0 });
      state.lastCycleEndedAt = 0;

      const result = evaluate({
        state,
        timestamp: 5000, // Only 5s elapsed, cooldown is 15s
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.IDLE);
      assert.strictEqual(result.targetPosition, 0);
    });

    it('transitions to HOLDING after cooldown', () => {
      const state = createInitialState({ seed: 'test', timestamp: 0 });
      state.lastCycleEndedAt = 0;

      const result = evaluate({
        state,
        timestamp: 20000, // 20s elapsed, cooldown is 15s
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.HOLDING);
      assert.strictEqual(result.nextState.cycleNumber, 1);
      assert.strictEqual(result.nextState.phaseEnteredAt, 20000);
      assert.strictEqual(result.nextState.entryFilled, false);
    });

    it('direction alternates by cycle number', () => {
      // Cycle 0 → long (0 % 2 === 0)
      const state0 = createInitialState({ seed: 'test', timestamp: 0 });
      state0.cycleNumber = 0;

      const result0 = evaluate({
        state: state0,
        timestamp: 20000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result0.nextState.direction, 'long');
      assert.strictEqual(result0.targetPosition, 1.0);

      // Cycle 1 → short (1 % 2 === 1)
      const state1 = createInitialState({ seed: 'test', timestamp: 0 });
      state1.cycleNumber = 1;

      const result1 = evaluate({
        state: state1,
        timestamp: 20000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result1.nextState.direction, 'short');
      assert.strictEqual(result1.targetPosition, -1.0);
    });

    it('marks every Nth cycle as a flip', () => {
      const state = createInitialState({ seed: 'test', timestamp: 0 });
      state.flipEveryN = 5;
      state.cycleNumber = 5; // 5 % 5 === 0

      const result = evaluate({
        state,
        timestamp: 20000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.isFlip, true);
    });

    it('cycle 0 is never a flip', () => {
      const state = createInitialState({ seed: 'test', timestamp: 0 });
      state.flipEveryN = 5;
      state.cycleNumber = 0; // Would be 0 % 5 === 0, but cycleNumber must be > 0

      const result = evaluate({
        state,
        timestamp: 20000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.isFlip, false);
    });
  });

  describe('HOLDING State', () => {
    const makeHoldingState = (overrides = {}) => ({
      seed: 'test',
      cycleNumber: 1,
      cooldownMs: 15000,
      flipEveryN: 5,
      stateTimeoutMs: 300000,
      noNewCyclesBeforeCloseMin: 15,
      forceCloseBeforeCloseMin: 5,
      phase: Phase.HOLDING,
      phaseEnteredAt: 0,
      direction: 'long',
      isFlip: false,
      holdDurationMs: 30000,
      entryTimestamp: 0,
      entryFilled: false,
      targetPosition: 1.0,
      ...overrides
    });

    it('persists entryFilled when position fills', () => {
      const state = makeHoldingState({ entryFilled: false });

      const result = evaluate({
        state,
        timestamp: 10000,
        position: { quantity: 100 }, // Filled!
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.entryFilled, true);
    });

    it('keeps emitting target while entry pending (EDGE CASE)', () => {
      const state = makeHoldingState({ entryFilled: false });

      const result = evaluate({
        state,
        timestamp: 10000,
        position: { quantity: 0 }, // Not filled yet
        pendingQuantity: 100, // But order pending
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.HOLDING);
      assert.strictEqual(result.targetPosition, 1.0);
      assert.strictEqual(result.nextState.entryFilled, false);
    });

    it('records entry_failed when flat with no pending and never filled', () => {
      const state = makeHoldingState({ entryFilled: false });

      const result = evaluate({
        state,
        timestamp: 10000,
        position: { quantity: 0 },
        pendingQuantity: 0, // Nothing pending
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.IDLE);
      assert.strictEqual(result.nextState.lastOutcome, 'entry_failed');
    });

    it('records stopped_out when flat with no pending but was filled (EDGE CASE)', () => {
      const state = makeHoldingState({ entryFilled: true }); // Was filled at some point

      const result = evaluate({
        state,
        timestamp: 10000,
        position: { quantity: 0 }, // Now flat (stopped out)
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.IDLE);
      assert.strictEqual(result.nextState.lastOutcome, 'stopped_out');
    });

    it('transitions to CLOSING after hold duration (normal)', () => {
      const state = makeHoldingState({ entryFilled: true, holdDurationMs: 30000 });

      const result = evaluate({
        state,
        timestamp: 35000, // Past hold duration
        position: { quantity: 100 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.CLOSING);
      assert.strictEqual(result.nextState.exitType, 'normal');
      assert.strictEqual(result.targetPosition, 0);
    });

    it('transitions to CLOSING with flip target (flip cycle)', () => {
      const state = makeHoldingState({
        entryFilled: true,
        holdDurationMs: 30000,
        isFlip: true,
        direction: 'long'
      });

      const result = evaluate({
        state,
        timestamp: 35000,
        position: { quantity: 100 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.CLOSING);
      assert.strictEqual(result.nextState.exitType, 'flip');
      assert.strictEqual(result.nextState.flipDirection, 'short'); // Opposite of long
      assert.strictEqual(result.targetPosition, -1.0); // Short target
      assert.strictEqual(result.nextState.flipLeg, 1);
    });
  });

  describe('CLOSING State', () => {
    const makeClosingState = (overrides = {}) => ({
      seed: 'test',
      cycleNumber: 2,
      cooldownMs: 15000,
      flipEveryN: 5,
      stateTimeoutMs: 300000,
      noNewCyclesBeforeCloseMin: 15,
      forceCloseBeforeCloseMin: 5,
      phase: Phase.CLOSING,
      phaseEnteredAt: 0,
      direction: 'long',
      exitType: 'normal',
      entryFilled: true,
      ...overrides
    });

    it('keeps emitting target 0 until flat (normal close)', () => {
      const state = makeClosingState({ exitType: 'normal' });

      const result = evaluate({
        state,
        timestamp: 5000,
        position: { quantity: 50 }, // Still has position
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.CLOSING);
      assert.strictEqual(result.targetPosition, 0);
    });

    it('transitions to IDLE when flat (normal close)', () => {
      const state = makeClosingState({ exitType: 'normal' });

      const result = evaluate({
        state,
        timestamp: 5000,
        position: { quantity: 0 }, // Flat
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.IDLE);
      assert.strictEqual(result.nextState.lastOutcome, 'completed');
    });

    it('records session_end outcome when exitType is session_end', () => {
      const state = makeClosingState({ exitType: 'session_end' });

      const result = evaluate({
        state,
        timestamp: 5000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.lastOutcome, 'session_end');
    });

    it('keeps emitting flip target when position is zero (CRITICAL EDGE CASE)', () => {
      const state = makeClosingState({
        exitType: 'flip',
        flipDirection: 'short',
        direction: 'long'
      });

      // Position is zero - crossing through zero during flip
      const result = evaluate({
        state,
        timestamp: 5000,
        position: { quantity: 0 }, // Zero - still flipping!
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      // MUST keep emitting target, NOT treat as complete
      assert.strictEqual(result.nextState.phase, Phase.CLOSING);
      assert.strictEqual(result.targetPosition, -1.0); // Keep emitting short target
    });

    it('transitions to HOLDING when flip completes', () => {
      const state = makeClosingState({
        exitType: 'flip',
        flipDirection: 'short',
        direction: 'long',
        flipHoldDurationMs: 45000
      });

      // Position is now in the target direction
      const result = evaluate({
        state,
        timestamp: 5000,
        position: { quantity: -100 }, // Short position - flip complete!
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.HOLDING);
      assert.strictEqual(result.nextState.direction, 'short');
      assert.strictEqual(result.nextState.entryFilled, true);
      assert.strictEqual(result.nextState.flipLeg, 2);
      assert.strictEqual(result.nextState.holdDurationMs, 45000);
    });
  });

  describe('Timeout Handling', () => {
    it('transitions to STUCK on timeout in HOLDING', () => {
      const state = {
        seed: 'test',
        cycleNumber: 1,
        cooldownMs: 15000,
        flipEveryN: 5,
        stateTimeoutMs: 60000, // 60 second timeout
        noNewCyclesBeforeCloseMin: 15,
        forceCloseBeforeCloseMin: 5,
        phase: Phase.HOLDING,
        phaseEnteredAt: 10000, // Started at 10s
        direction: 'long',
        entryFilled: true
      };

      const result = evaluate({
        state,
        timestamp: 80000, // 70s elapsed (80000 - 10000) - past 60s timeout
        position: { quantity: 100 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.STUCK);
      assert.strictEqual(result.nextState.lastOutcome, 'timeout');
      assert.strictEqual(result.nextState.stuckInPhase, Phase.HOLDING);
    });

    it('IDLE never times out', () => {
      const state = createInitialState({ seed: 'test', timestamp: 0 });
      state.stateTimeoutMs = 1000;

      const result = evaluate({
        state,
        timestamp: 1000000, // Very long time
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.notStrictEqual(result.nextState.phase, Phase.STUCK);
    });
  });

  describe('Session End Handling', () => {
    it('transitions from IDLE to SESSION_END near close', () => {
      const state = createInitialState({ seed: 'test', timestamp: 0 });
      state.noNewCyclesBeforeCloseMin = 15;

      const result = evaluate({
        state,
        timestamp: 100000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 10 } // Less than 15
      });

      assert.strictEqual(result.nextState.phase, Phase.SESSION_END);
    });

    it('force closes HOLDING position near session end', () => {
      const state = {
        seed: 'test',
        cycleNumber: 1,
        cooldownMs: 15000,
        flipEveryN: 5,
        stateTimeoutMs: 300000,
        noNewCyclesBeforeCloseMin: 15,
        forceCloseBeforeCloseMin: 5,
        phase: Phase.HOLDING,
        phaseEnteredAt: 0,
        direction: 'long',
        entryFilled: true,
        targetPosition: 1.0
      };

      const result = evaluate({
        state,
        timestamp: 100000,
        position: { quantity: 100 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 3 } // Less than 5
      });

      assert.strictEqual(result.nextState.phase, Phase.CLOSING);
      assert.strictEqual(result.nextState.exitType, 'session_end');
      assert.strictEqual(result.targetPosition, 0);
    });

    it('SESSION_END returns to IDLE at next session open', () => {
      const state = {
        seed: 'test',
        cycleNumber: 5,
        cooldownMs: 15000,
        flipEveryN: 5,
        stateTimeoutMs: 300000,
        noNewCyclesBeforeCloseMin: 15,
        forceCloseBeforeCloseMin: 5,
        phase: Phase.SESSION_END,
        phaseEnteredAt: 0
      };

      const result = evaluate({
        state,
        timestamp: 100000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 390 } // New session, plenty of time
      });

      assert.strictEqual(result.nextState.phase, Phase.IDLE);
      assert.strictEqual(result.nextState.lastCycleEndedAt, 0); // No cooldown at session open
      assert.strictEqual(result.nextState.cycleNumber, 5); // Preserved
    });

    it('SESSION_END stays if outside regular hours', () => {
      const state = {
        seed: 'test',
        cycleNumber: 5,
        cooldownMs: 15000,
        flipEveryN: 5,
        stateTimeoutMs: 300000,
        noNewCyclesBeforeCloseMin: 15,
        forceCloseBeforeCloseMin: 5,
        phase: Phase.SESSION_END,
        phaseEnteredAt: 0
      };

      const result = evaluate({
        state,
        timestamp: 100000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'preMarket', minutesToClose: 0 }
      });

      assert.strictEqual(result.nextState.phase, Phase.SESSION_END);
    });
  });

  describe('STUCK State', () => {
    it('remains in STUCK until manual restart', () => {
      const state = {
        seed: 'test',
        cycleNumber: 5,
        cooldownMs: 15000,
        flipEveryN: 5,
        stateTimeoutMs: 300000,
        noNewCyclesBeforeCloseMin: 15,
        forceCloseBeforeCloseMin: 5,
        phase: Phase.STUCK,
        phaseEnteredAt: 0,
        stuckInPhase: Phase.HOLDING,
        lastOutcome: 'timeout'
      };

      const result = evaluate({
        state,
        timestamp: 100000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.STUCK);
      assert.strictEqual(result.targetPosition, 0);
    });
  });

  describe('State Cleanup on IDLE Transition', () => {
    it('clears cycle-scoped fields on transition to IDLE', () => {
      const state = {
        seed: 'test',
        cycleNumber: 3,
        cooldownMs: 15000,
        flipEveryN: 5,
        stateTimeoutMs: 300000,
        noNewCyclesBeforeCloseMin: 15,
        forceCloseBeforeCloseMin: 5,
        phase: Phase.CLOSING,
        phaseEnteredAt: 0,
        direction: 'long',
        exitType: 'normal',
        entryFilled: true,
        flipDirection: 'short', // Should be cleared
        flipHoldDurationMs: 45000, // Should be cleared
        flipLeg: 1, // Should be cleared
        stuckInPhase: null
      };

      const result = evaluate({
        state,
        timestamp: 5000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phase, Phase.IDLE);

      // Config should be preserved
      assert.strictEqual(result.nextState.seed, 'test');
      assert.strictEqual(result.nextState.cycleNumber, 3);
      assert.strictEqual(result.nextState.cooldownMs, 15000);

      // Cycle-scoped should be cleared
      assert.strictEqual(result.nextState.direction, undefined);
      assert.strictEqual(result.nextState.flipDirection, undefined);
      assert.strictEqual(result.nextState.flipHoldDurationMs, undefined);
      assert.strictEqual(result.nextState.flipLeg, undefined);
    });
  });

  describe('Hold Duration Determinism', () => {
    it('same seed produces same hold duration', () => {
      const state1 = createInitialState({ seed: 'deterministic', timestamp: 0 });
      const state2 = createInitialState({ seed: 'deterministic', timestamp: 0 });

      const result1 = evaluate({
        state: state1,
        timestamp: 20000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      const result2 = evaluate({
        state: state2,
        timestamp: 20000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result1.nextState.holdDurationMs, result2.nextState.holdDurationMs);
    });

    it('different seeds produce different hold durations (usually)', () => {
      const state1 = createInitialState({ seed: 'seed-a', timestamp: 0 });
      const state2 = createInitialState({ seed: 'seed-b', timestamp: 0 });

      const result1 = evaluate({
        state: state1,
        timestamp: 20000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      const result2 = evaluate({
        state: state2,
        timestamp: 20000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      // Very unlikely to be the same
      assert.notStrictEqual(result1.nextState.holdDurationMs, result2.nextState.holdDurationMs);
    });

    it('hold duration varies across cycles', () => {
      const durations = [];

      for (let cycle = 0; cycle < 10; cycle++) {
        const state = createInitialState({ seed: 'test-varying', timestamp: 0 });
        state.cycleNumber = cycle;

        const result = evaluate({
          state,
          timestamp: 20000,
          position: { quantity: 0 },
          pendingQuantity: 0,
          session: { phase: 'regularHours', minutesToClose: 60 }
        });

        durations.push(result.nextState.holdDurationMs);
      }

      // Not all identical
      const uniqueDurations = new Set(durations);
      assert.ok(uniqueDurations.size > 1, 'Hold durations should vary across cycles');
    });

    it('hold duration is in valid range (30-60s)', () => {
      for (let cycle = 0; cycle < 20; cycle++) {
        const state = createInitialState({ seed: `range-test-${cycle}`, timestamp: 0 });
        state.cycleNumber = cycle;

        const result = evaluate({
          state,
          timestamp: 20000,
          position: { quantity: 0 },
          pendingQuantity: 0,
          session: { phase: 'regularHours', minutesToClose: 60 }
        });

        const duration = result.nextState.holdDurationMs;
        assert.ok(duration >= 30000, `Duration ${duration} should be >= 30000`);
        assert.ok(duration < 60000, `Duration ${duration} should be < 60000`);
      }
    });
  });

  describe('phaseEnteredAt Tracking', () => {
    it('sets phaseEnteredAt on IDLE → HOLDING', () => {
      const state = createInitialState({ seed: 'test', timestamp: 0 });

      const result = evaluate({
        state,
        timestamp: 20000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phaseEnteredAt, 20000);
    });

    it('sets phaseEnteredAt on HOLDING → CLOSING', () => {
      const state = {
        seed: 'test',
        cycleNumber: 1,
        cooldownMs: 15000,
        flipEveryN: 5,
        stateTimeoutMs: 300000,
        noNewCyclesBeforeCloseMin: 15,
        forceCloseBeforeCloseMin: 5,
        phase: Phase.HOLDING,
        phaseEnteredAt: 0,
        direction: 'long',
        isFlip: false,
        holdDurationMs: 30000,
        entryTimestamp: 0,
        entryFilled: true,
        targetPosition: 1.0
      };

      const result = evaluate({
        state,
        timestamp: 35000,
        position: { quantity: 100 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.phaseEnteredAt, 35000);
    });
  });

  describe('Non-Flip Cycle flipLeg', () => {
    it('non-flip cycle has flipLeg null (not inherited)', () => {
      const state = createInitialState({ seed: 'test', timestamp: 0 });
      state.cycleNumber = 1; // Not a flip cycle

      const result = evaluate({
        state,
        timestamp: 20000,
        position: { quantity: 0 },
        pendingQuantity: 0,
        session: { phase: 'regularHours', minutesToClose: 60 }
      });

      assert.strictEqual(result.nextState.flipLeg, null);
    });
  });
});
