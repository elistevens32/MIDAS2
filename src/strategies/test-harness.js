'use strict';

/**
 * Test Harness Strategy - Phase 2.1
 *
 * CONTROL STRATEGY: Deterministic, mechanical trading for self-verification.
 *
 * CRITICAL CONSTRAINTS (from CONTROL_STRATEGY_PLAN.md):
 * - evaluate() is SYNCHRONOUS (no async/await)
 * - NO clock access — time comes from context.timestamp
 * - Pure function: same inputs always produce same outputs
 * - entryFilled must persist in EVERY return path
 * - Flip must never treat quantity 0 as complete
 * - HOLDING with qty=0 and pendingQuantity non-zero = entry still working
 * - SESSION_END must exit at next session open
 * - Every transition sets phaseEnteredAt
 * - Clear cycle-scoped state on IDLE (only carry config + counters)
 *
 * States: IDLE, HOLDING, CLOSING, STUCK, SESSION_END
 */

const { SeededRandom } = require('../control/control-random');

// State phases
const Phase = {
  IDLE: 'IDLE',
  HOLDING: 'HOLDING',
  CLOSING: 'CLOSING',
  STUCK: 'STUCK',
  SESSION_END: 'SESSION_END'
};

// Config field names (persist always)
const CONFIG_FIELDS = [
  'seed',
  'cycleNumber',
  'cooldownMs',
  'flipEveryN',
  'stateTimeoutMs',
  'noNewCyclesBeforeCloseMin',
  'forceCloseBeforeCloseMin'
];

/**
 * Create a clean IDLE state with only config fields.
 * This is the ONLY way to reset to IDLE — ensures cycle-scoped fields are cleared.
 *
 * @param {Object} s - Current state (to copy config from)
 * @param {number} timestamp - Current timestamp for phaseEnteredAt
 * @param {string} lastOutcome - Outcome to record
 * @param {number} lastCycleEndedAt - When the cycle ended (for cooldown)
 * @returns {Object} Clean IDLE state
 */
function makeIdleState(s, timestamp, lastOutcome, lastCycleEndedAt) {
  return {
    seed: s.seed,
    cycleNumber: s.cycleNumber,
    cooldownMs: s.cooldownMs,
    flipEveryN: s.flipEveryN,
    stateTimeoutMs: s.stateTimeoutMs,
    noNewCyclesBeforeCloseMin: s.noNewCyclesBeforeCloseMin,
    forceCloseBeforeCloseMin: s.forceCloseBeforeCloseMin,
    phase: Phase.IDLE,
    phaseEnteredAt: timestamp,
    lastCycleEndedAt: lastCycleEndedAt,
    lastOutcome: lastOutcome
    // EXPLICIT: no direction, isFlip, holdDurationMs, entryTimestamp, entryFilled,
    // targetPosition, exitType, flipDirection, flipHoldDurationMs, flipLeg, stuckInPhase
  };
}

/**
 * Evaluate the harness state machine.
 *
 * CRITICAL: This function is SYNCHRONOUS. No async operations allowed.
 * Time must come from context.timestamp, never from Date.now() or clock.
 *
 * @param {Object} context - Evaluation context
 * @param {Object} context.state - Current harness state
 * @param {number} context.timestamp - Current time in milliseconds
 * @param {Object} context.position - Current position { quantity: number }
 * @param {number} context.pendingQuantity - Quantity in pending orders
 * @param {Object} context.session - Session info { phase: string, minutesToClose: number }
 * @returns {Object} { targetPosition: number, nextState: Object }
 */
function evaluate(context) {
  const s = context.state;

  // === TIMEOUT CHECK (every state) ===
  // Note: phaseEnteredAt must be initialized in seed migration
  const stateAge = context.timestamp - (s.phaseEnteredAt || context.timestamp);
  // STUCK is excluded: re-timing-out a STUCK state overwrote stuckInPhase
  // with 'STUCK' and lost the phase that actually hung.
  if (stateAge > s.stateTimeoutMs && s.phase !== Phase.IDLE && s.phase !== Phase.SESSION_END &&
      s.phase !== Phase.STUCK) {
    return {
      targetPosition: 0,
      nextState: {
        ...s,
        phase: Phase.STUCK,
        phaseEnteredAt: context.timestamp,
        lastOutcome: 'timeout',
        stuckInPhase: s.phase
      }
    };
  }

  // === SESSION-END HANDLING ===
  if (s.phase === Phase.IDLE && context.session.minutesToClose < s.noNewCyclesBeforeCloseMin) {
    return {
      targetPosition: 0,
      nextState: {
        ...s,
        phase: Phase.SESSION_END,
        phaseEnteredAt: context.timestamp
      }
    };
  }

  if (s.phase === Phase.IDLE && context.session.phase !== 'regularHours') {
    return { targetPosition: 0, nextState: s };
  }

  if (s.phase === Phase.HOLDING && context.session.minutesToClose < s.forceCloseBeforeCloseMin) {
    return {
      targetPosition: 0,
      nextState: {
        ...s,
        phase: Phase.CLOSING,
        phaseEnteredAt: context.timestamp,
        exitType: 'session_end'
      }
    };
  }

  // === IDLE → HOLDING (open position) ===
  if (s.phase === Phase.IDLE) {
    const elapsed = context.timestamp - (s.lastCycleEndedAt || 0);
    if (elapsed >= s.cooldownMs) {
      // BUG FIX: derive per-cycle to advance PRNG
      const prng = new SeededRandom(`${s.seed}:${s.cycleNumber}`);
      const holdDuration = 30000 + Math.floor(prng.next() * 30000); // 30-60s
      const isFlip = (s.cycleNumber % s.flipEveryN) === 0 && s.cycleNumber > 0;
      const direction = s.cycleNumber % 2 === 0 ? 'long' : 'short';
      const target = direction === 'long' ? 1.0 : -1.0;

      return {
        targetPosition: target,
        nextState: {
          ...s,
          phase: Phase.HOLDING,
          phaseEnteredAt: context.timestamp,
          cycleNumber: s.cycleNumber + 1,
          direction,
          isFlip,
          holdDurationMs: holdDuration,
          entryTimestamp: context.timestamp,
          entryFilled: false,
          targetPosition: target,
          // EXPLICIT: clear any leftover cycle-scoped fields
          exitType: null,
          flipDirection: null,
          flipHoldDurationMs: null,
          flipLeg: null,
          stuckInPhase: null
        }
      };
    }
    return { targetPosition: 0, nextState: s };
  }

  // === HOLDING → CLOSING (or FLIP) ===
  if (s.phase === Phase.HOLDING) {
    // Track when entry fills (avoid const reassignment — compute inline)
    // BUG FIX: must persist entryFilled in ALL return paths
    const entryFilled = s.entryFilled || context.position.quantity !== 0;

    // BUG FIX: distinguish flat causes
    if (context.position.quantity === 0) {
      // Entry still working — not flat, just not filled yet
      if (context.pendingQuantity !== 0) {
        return { targetPosition: s.targetPosition, nextState: { ...s, entryFilled } };
      }
      // No position and nothing pending. Was there ever a fill?
      const outcome = entryFilled ? 'stopped_out' : 'entry_failed';
      return {
        targetPosition: 0,
        // CLEANUP: reset to IDLE with only config + counters, no cycle-scoped fields
        nextState: makeIdleState(s, context.timestamp, outcome, context.timestamp)
      };
    }

    const elapsed = context.timestamp - s.entryTimestamp;
    if (elapsed >= s.holdDurationMs) {
      if (s.isFlip) {
        // FLIP: go directly to opposite direction
        const newDirection = s.direction === 'long' ? 'short' : 'long';
        // BUG FIX: derive fresh hold duration for flip leg
        const prng = new SeededRandom(`${s.seed}:${s.cycleNumber}:flip`);
        const flipHoldDuration = 30000 + Math.floor(prng.next() * 30000);
        return {
          targetPosition: newDirection === 'long' ? 1.0 : -1.0,
          nextState: {
            ...s,
            entryFilled,
            phase: Phase.CLOSING,
            phaseEnteredAt: context.timestamp,
            exitType: 'flip',
            flipDirection: newDirection,
            flipHoldDurationMs: flipHoldDuration,
            flipLeg: 1
          }
        };
      } else {
        // Normal close
        return {
          targetPosition: 0,
          nextState: {
            ...s,
            entryFilled,
            phase: Phase.CLOSING,
            phaseEnteredAt: context.timestamp,
            exitType: 'normal'
          }
        };
      }
    }

    // Hold position — persist entryFilled
    return { targetPosition: s.targetPosition, nextState: { ...s, entryFilled } };
  }

  // === CLOSING → IDLE (or new HOLDING for flip) ===
  if (s.phase === Phase.CLOSING) {
    if (s.exitType === 'flip') {
      const expectedSign = s.flipDirection === 'long' ? 1 : -1;

      // BUG FIX: flip must never treat zero as complete
      if (Math.sign(context.position.quantity) === expectedSign) {
        // Reverse leg filled — now holding the new direction
        return {
          targetPosition: expectedSign,
          nextState: {
            ...s,
            phase: Phase.HOLDING,
            phaseEnteredAt: context.timestamp,
            direction: s.flipDirection,
            isFlip: false,
            exitType: null,
            entryTimestamp: context.timestamp,
            holdDurationMs: s.flipHoldDurationMs,
            entryFilled: true,
            flipLeg: 2,
            targetPosition: expectedSign
          }
        };
      }
      // Still flipping — including passing through zero. Keep emitting the target.
      return { targetPosition: expectedSign, nextState: s };
    }

    // Normal close or session_end
    if (context.position.quantity === 0) {
      const outcome = s.exitType === 'session_end' ? 'session_end' : 'completed';
      return {
        targetPosition: 0,
        // CLEANUP: reset to IDLE with only config + counters, no cycle-scoped fields
        nextState: makeIdleState(s, context.timestamp, outcome, context.timestamp)
      };
    }

    // Still closing — keep emitting targetPosition 0
    return { targetPosition: 0, nextState: s };
  }

  // === STUCK — harness must be manually restarted ===
  if (s.phase === Phase.STUCK) {
    return { targetPosition: 0, nextState: s };
  }

  // === SESSION_END — wait for next session ===
  if (s.phase === Phase.SESSION_END) {
    // BUG FIX: exit SESSION_END when new session opens
    if (context.session.phase === 'regularHours' &&
        context.session.minutesToClose > s.noNewCyclesBeforeCloseMin) {
      return {
        targetPosition: 0,
        // CLEANUP: reset to IDLE with only config + counters, no cycle-scoped fields
        nextState: {
          seed: s.seed,
          cycleNumber: s.cycleNumber,
          cooldownMs: s.cooldownMs,
          flipEveryN: s.flipEveryN,
          stateTimeoutMs: s.stateTimeoutMs,
          noNewCyclesBeforeCloseMin: s.noNewCyclesBeforeCloseMin,
          forceCloseBeforeCloseMin: s.forceCloseBeforeCloseMin,
          phase: Phase.IDLE,
          phaseEnteredAt: context.timestamp,
          lastCycleEndedAt: 0  // explicit: no cooldown at session open
        }
      };
    }
    return { targetPosition: 0, nextState: s };
  }

  // Unknown state — should never happen
  return { targetPosition: 0, nextState: s };
}

/**
 * Verify that evaluate is synchronous and has no clock access.
 * Called at load time to enforce purity constraints.
 *
 * @throws {Error} If evaluate is async or uses clock
 */
function verifyPurity() {
  // Check that evaluate is not async
  const evalResult = evaluate.constructor.name;
  if (evalResult === 'AsyncFunction') {
    throw new Error('PURITY VIOLATION: evaluate must be synchronous, not async');
  }

  // Check for clock access in function source
  const source = evaluate.toString();
  const clockPatterns = [
    'Date.now',
    'new Date',
    'clock.now',
    'performance.now',
    'process.hrtime'
  ];

  for (const pattern of clockPatterns) {
    if (source.includes(pattern)) {
      throw new Error(`PURITY VIOLATION: evaluate must not access ${pattern}`);
    }
  }
}

/**
 * Create initial state for a new harness.
 *
 * @param {Object} config - Configuration
 * @param {string} config.seed - Random seed
 * @param {number} config.timestamp - Initial timestamp for phaseEnteredAt
 * @returns {Object} Initial state
 */
function createInitialState(config) {
  return {
    // Config fields (persist always)
    seed: config.seed,
    cycleNumber: 0,
    cooldownMs: config.cooldownMs || 15000,
    flipEveryN: config.flipEveryN || 5,
    stateTimeoutMs: config.stateTimeoutMs || 300000, // 5 minutes default
    noNewCyclesBeforeCloseMin: config.noNewCyclesBeforeCloseMin || 15,
    forceCloseBeforeCloseMin: config.forceCloseBeforeCloseMin || 5,

    // Initial state
    phase: Phase.IDLE,
    phaseEnteredAt: config.timestamp,
    lastCycleEndedAt: 0,
    lastOutcome: null
  };
}

/**
 * Get default configuration values.
 *
 * @returns {Object} Default config
 */
function getDefaultConfig() {
  return {
    cooldownMs: 15000,
    flipEveryN: 5,
    stateTimeoutMs: 300000,
    noNewCyclesBeforeCloseMin: 15,
    forceCloseBeforeCloseMin: 5
  };
}

// Run verification at load time
verifyPurity();

module.exports = {
  evaluate,
  createInitialState,
  getDefaultConfig,
  verifyPurity,
  Phase,
  CONFIG_FIELDS
};
