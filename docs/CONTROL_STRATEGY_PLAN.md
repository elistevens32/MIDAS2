# Control Strategy MVP Implementation Plan

**Purpose:** A **test harness** that exercises every path in the MIDAS→IBKR pipeline as many times per hour as possible and reports whether each cycle completed correctly. P&L is irrelevant and is not a success criterion.

**Date:** 2026-08-31
**Revised:** 2026-08-31 (test harness reframe, diagnostic page, bug fixes)

---

## Executive Summary

### What This Is

The Control Strategy is not a trading strategy. It is a **continuous test harness** that:

- Runs ~45 trades/hour per instance
- Alternates long/short deterministically
- Verifies every cycle completed correctly
- Records pass/fail with failing check named
- Does NOT stop on single failures — intermittent failures are what this finds
- **Stops on N consecutive failures** — something is genuinely broken
- **Stops on stuck-state timeout** — silent hangs are worse than crashes
- **Ends flat before the session close** — no overnight paper positions

### Cycle Structure

```
IDLE        → cooldown elapsed (15s)           → open a position
HOLDING     → hold duration elapsed (30-60s)   → close
CLOSING     → position flat                    → IDLE, restart cooldown
STUCK       → timeout exceeded                 → STOP harness, alert
SESSION_END → near market close                → do not open new cycles

~60-90 seconds per cycle, ~45 trades/hour per instance
```

### Current State

| Component | Status | Location |
|-----------|--------|----------|
| Control-Random Strategy | **Complete** | `src/control/control-random.js` |
| Seeded PRNG (Mulberry32) | **Complete** | Same file |
| Signal Pipeline | **Complete** | `src/pipeline/signal-pipeline.js` |
| Order Manager | **Complete** | `src/orders/order-manager.js` |
| Position Sizer | **Complete** | `src/risk/position-sizer.js` |
| Tripwires | **Complete** | `src/safety/tripwires.js` |
| Reconciler | **Complete** | `src/reconciliation/` |

### Level of Effort

**Estimated Total: 45-54 hours**

| Phase | Description | Hours |
|-------|-------------|-------|
| 0.5 | Market data prerequisite | 4 |
| 1 | Trading session wiring | 4-6 |
| 2 | Test harness implementation | 5-7 |
| 3 | Integration testing (Stage 1) | 5-7 |
| 4 | UI and monitoring | 3-4 |
| 5 | Control Strategy Diagnostic Page | 24 |

---

## Critical Constraints

### `MIDAS_NO_TRADE` Guard

`MIDAS_NO_TRADE` is the last line of defence. It is disabled only for an attended test session and re-enabled at the end of that session. It is not turned off and left off.

### Strategy Purity Contract

Strategies are **pure functions** of `context`:
- No clock access (`Date.now()`, `clock.now()`)
- No I/O, no external mutation
- Time comes from `context.timestamp` only
- State changes via `nextState` return value only

### Bar-Close Evaluation

This MVP evaluates strategies on **bar close** (5-second real-time bars). This matches V2Plan2.0 architecture.

---

## Test Harness Requirements

### 1. Hold Duration from Seeded PRNG

Hold duration (30-60 seconds) comes from the **seeded PRNG** in `control-random.js`, never `Math.random()`. Same seed = same sequence = reproducible failures.

**Critical: derive per-cycle to advance the PRNG:**

```javascript
// WRONG — every cycle gets the same duration
const prng = new SeededRandom(s.seed);

// CORRECT — each cycle derives deterministically
const prng = new SeededRandom(`${s.seed}:${s.cycleNumber}`);
const holdDuration = 30000 + Math.floor(prng.next() * 30000);
```

**Record the seed in every decision-log row.**

### 2. Deterministic Direction Alternation

Direction **alternates deterministically**: long, short, long, short.

Random direction risks eight longs before the first short, leaving the short path untested.

### 3. Position Flip Test

Every **Nth cycle** (configurable, default 5), do a **POSITION FLIP** instead of closing to flat — go long directly to short without flattening.

This tests the two-order close-then-reverse sequence, which nothing else exercises.

**Critical: a flip must never treat zero as complete.** Between the close and reverse orders, the position passes through zero. The strategy must:
- Keep emitting the target direction through the zero window
- Only transition to HOLDING when the new position is established
- Derive a fresh hold duration for the second leg

### 4. Minimum Viable Size

Size is **minimum viable** but computed by the real sizer, then capped. This tests the sizer while keeping size trivial.

```javascript
const computedSize = positionSizer.calculate(context, signal);
const cappedSize = Math.min(computedSize.targetShares, config.maxTestShares);
```

### 5. Wide Stops

Stops set **WIDE** (default 2%) so they rarely fire. Most cycles should close on time.

When a stop does fire, that is a **bonus test of the tripwire path**, not a failure — record it as a distinct outcome (`stopped_out`).

### 6. Outcome Handling

A flat position while HOLDING has **three** possible causes — they must be distinguished:

| Cause | Outcome |
|-------|---------|
| Stop tripwire fired | `stopped_out` |
| Entry order still working, not yet filled | **not a cycle end** |
| Entry order rejected | `entry_failed` |

**Use `context.pendingQuantity`** to distinguish entry-still-working from genuine flat.

### 7. Session-End Handling

The harness must not open cycles that cannot complete before the market close:

| Rule | Timing |
|------|--------|
| No new cycles | 10 minutes before close (configurable) |
| Force-close open positions | 5 minutes before close (configurable) |
| Do not open outside regular hours | Never |

**`session_end` is a distinct outcome** — the cycle closed early because of the clock, not failure.

### 8. Stuck-State Timeouts

Three states can hang indefinitely — each has a timeout:

| State | Hangs when | Timeout |
|-------|------------|---------|
| CLOSING | Close order never fills | 120s |
| HOLDING | Position never updates | 120s |
| Flip CLOSING | Reverse leg never fills | 120s |

A timeout records `outcome: 'timeout'`, sends a **Telegram alert**, and **stops the harness**. A silent hang is worse than a crash.

### 9. Circuit Breaker

**N consecutive failed cycles** (default 3) stops the harness, alerts, and preserves state for diagnosis.

This is distinct from a timeout stop — this is "the pipeline is broken," that is "one cycle hung."

### 10. Restart Handling

If MIDAS restarts while a cycle is HOLDING:
- Any cycle not in IDLE is closed out as `outcome: 'interrupted'`
- The harness starts fresh from IDLE
- No new cycle opens until reconciliation confirms the position state

---

## Self-Verification

**This is the most important addition.**

Each cycle asserts its own correctness and records pass/fail with the failing check named.

### `control_cycles` Table

```sql
CREATE TABLE control_cycles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cycle_number INTEGER NOT NULL,
  instance_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  direction TEXT NOT NULL,              -- long | short | flip
  seed TEXT NOT NULL,
  intended_hold_ms INTEGER NOT NULL,
  actual_hold_ms INTEGER,
  opened_at INTEGER,
  closed_at INTEGER,
  intended_qty INTEGER,
  filled_qty INTEGER,
  entry_order_id TEXT,
  exit_order_id TEXT,
  entry_decision_price_cents INTEGER,
  entry_fill_price_cents INTEGER,
  exit_decision_price_cents INTEGER,
  exit_fill_price_cents INTEGER,
  snapshot_age_ms INTEGER,              -- staleness of the quote used for stop/target
  tripwires_armed INTEGER,
  tripwires_disarmed INTEGER,
  recon_open_result TEXT,
  recon_flat_result TEXT,
  expected_pnl_cents INTEGER,
  recorded_pnl_cents INTEGER,
  commission_cents INTEGER,
  evaluations_count INTEGER,            -- should be ~9; more signals than 1 is a bug
  signals_count INTEGER,
  orders_count INTEGER,                 -- MUST be 1 for entry
  checks_passed TEXT,                   -- JSON array
  checks_failed TEXT,                   -- JSON array with actual vs expected
  outcome TEXT NOT NULL,                -- completed | stopped_out | entry_failed | timeout
                                        -- | session_end | interrupted | failed | in_progress
  failure_stage TEXT,                   -- which pipeline stage, if failed
  entry_filled INTEGER DEFAULT 0,       -- 1 once position first becomes non-zero
  stuck_in_phase TEXT,                  -- which phase hung, if timeout
  flip_leg INTEGER,                     -- 1 or 2, null if not a flip
  pending_qty_at_check INTEGER,         -- pendingQuantity when checked
  created_at INTEGER NOT NULL,

  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id)
);

CREATE INDEX idx_cycles_number ON control_cycles(cycle_number DESC);
CREATE INDEX idx_cycles_failed ON control_cycles(cycle_number DESC)
  WHERE outcome = 'failed';
CREATE INDEX idx_cycles_timeout ON control_cycles(cycle_number DESC)
  WHERE outcome = 'timeout';
```

### `control_cycle_events` Table

```sql
CREATE TABLE control_cycle_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cycle_number INTEGER NOT NULL,
  stage TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  duration_us INTEGER,
  detail TEXT,
  FOREIGN KEY (cycle_number) REFERENCES control_cycles(cycle_number)
);

CREATE INDEX idx_cycle_events ON control_cycle_events(cycle_number, timestamp);
```

**`failure_stage` is what makes the funnel work.** Every failure records which of the twenty pipeline stages it died at.

### Per-Cycle Checks

Each cycle verifies:

| Check | Description |
|-------|-------------|
| `entry_filled` | Entry order filled within N seconds |
| `position_correct` | Position quantity matches intended size |
| `tripwires_armed` | Both tripwires armed and live at IBKR (verified via `reqAllOpenOrders`) |
| `slippage_captured` | All 6 slippage fields captured on entry fill |
| `recon_open_clean` | Reconciliation clean while position open |
| `one_entry_only` | EXACTLY ONE entry order per cycle (catches no-op delta bug) |
| `exit_filled` | Exit order filled, position exactly zero |
| `tripwires_disarmed` | All tripwires disarmed |
| `recon_flat_clean` | Reconciliation clean when flat |
| `decision_log_complete` | Decision log contains the complete chain |

### Failure Handling

**A failed check does NOT stop the harness.**

Record it, alert, continue. Intermittent failures are what this is designed to find, and stopping on the first one hides the rest.

---

## State Machine

### States

```
IDLE        → Cooldown period (15 seconds)
HOLDING     → Position open, waiting for hold duration
CLOSING     → Exit order submitted, waiting for flat
STUCK       → Timeout exceeded, harness stopped
SESSION_END → Near market close, no new cycles
```

### Transitions

```javascript
evaluate(context) {
  const s = context.state;

  // STATE FIELD CATEGORIES:
  // Config (persist always): seed, cycleNumber, cooldownMs, flipEveryN,
  //   stateTimeoutMs, noNewCyclesBeforeCloseMin, forceCloseBeforeCloseMin
  // Cycle-scoped (reset on IDLE): direction, isFlip, holdDurationMs, entryTimestamp,
  //   entryFilled, targetPosition, exitType, flipDirection, flipHoldDurationMs,
  //   flipLeg, stuckInPhase
  // Transition to IDLE must NOT spread ...s — explicitly copy only config fields

  // === TIMEOUT CHECK (every state) ===
  // Note: phaseEnteredAt must be initialized in seed migration
  const stateAge = context.timestamp - (s.phaseEnteredAt || context.timestamp);
  if (stateAge > s.stateTimeoutMs && s.phase !== 'IDLE' && s.phase !== 'SESSION_END') {
    return {
      targetPosition: 0,
      nextState: {
        ...s,
        phase: 'STUCK',
        lastOutcome: 'timeout',
        stuckInPhase: s.phase
      }
    };
  }

  // === SESSION-END HANDLING ===
  if (s.phase === 'IDLE' && context.session.minutesToClose < s.noNewCyclesBeforeCloseMin) {
    return { targetPosition: 0, nextState: { ...s, phase: 'SESSION_END' } };
  }

  if (s.phase === 'IDLE' && context.session.phase !== 'regularHours') {
    return { targetPosition: 0, nextState: s };
  }

  if (s.phase === 'HOLDING' && context.session.minutesToClose < s.forceCloseBeforeCloseMin) {
    return {
      targetPosition: 0,
      nextState: { ...s, phase: 'CLOSING', exitType: 'session_end', phaseEnteredAt: context.timestamp }
    };
  }

  // === IDLE → HOLDING (open position) ===
  if (s.phase === 'IDLE') {
    const elapsed = context.timestamp - (s.lastCycleEndedAt || 0);
    if (elapsed >= s.cooldownMs) {
      // BUG FIX: derive per-cycle to advance PRNG
      const prng = new SeededRandom(`${s.seed}:${s.cycleNumber}`);
      const holdDuration = 30000 + Math.floor(prng.next() * 30000); // 30-60s
      const isFlip = (s.cycleNumber % s.flipEveryN) === 0 && s.cycleNumber > 0;
      const direction = s.cycleNumber % 2 === 0 ? 'long' : 'short';

      return {
        targetPosition: direction === 'long' ? 1.0 : -1.0,
        nextState: {
          ...s,
          phase: 'HOLDING',
          phaseEnteredAt: context.timestamp,
          cycleNumber: s.cycleNumber + 1,
          direction,
          isFlip,
          holdDurationMs: holdDuration,
          entryTimestamp: context.timestamp,
          entryFilled: false,
          targetPosition: direction === 'long' ? 1.0 : -1.0
        }
      };
    }
    return { targetPosition: 0, nextState: s };
  }

  // === HOLDING → CLOSING (or FLIP) ===
  if (s.phase === 'HOLDING') {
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
        nextState: {
          seed: s.seed,
          cycleNumber: s.cycleNumber,
          cooldownMs: s.cooldownMs,
          flipEveryN: s.flipEveryN,
          stateTimeoutMs: s.stateTimeoutMs,
          noNewCyclesBeforeCloseMin: s.noNewCyclesBeforeCloseMin,
          forceCloseBeforeCloseMin: s.forceCloseBeforeCloseMin,
          phase: 'IDLE',
          phaseEnteredAt: context.timestamp,
          lastCycleEndedAt: context.timestamp,
          lastOutcome: outcome
        }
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
            phase: 'CLOSING',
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
          nextState: { ...s, entryFilled, phase: 'CLOSING', phaseEnteredAt: context.timestamp, exitType: 'normal' }
        };
      }
    }

    // Hold position — persist entryFilled
    return { targetPosition: s.targetPosition, nextState: { ...s, entryFilled } };
  }

  // === CLOSING → IDLE (or new HOLDING for flip) ===
  if (s.phase === 'CLOSING') {
    if (s.exitType === 'flip') {
      const expectedSign = s.flipDirection === 'long' ? 1 : -1;

      // BUG FIX: flip must never treat zero as complete
      if (Math.sign(context.position.quantity) === expectedSign) {
        // Reverse leg filled — now holding the new direction
        return {
          targetPosition: expectedSign,
          nextState: {
            ...s,
            phase: 'HOLDING',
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
        nextState: {
          seed: s.seed,
          cycleNumber: s.cycleNumber,
          cooldownMs: s.cooldownMs,
          flipEveryN: s.flipEveryN,
          stateTimeoutMs: s.stateTimeoutMs,
          noNewCyclesBeforeCloseMin: s.noNewCyclesBeforeCloseMin,
          forceCloseBeforeCloseMin: s.forceCloseBeforeCloseMin,
          phase: 'IDLE',
          phaseEnteredAt: context.timestamp,
          lastCycleEndedAt: context.timestamp,
          lastOutcome: outcome
        }
      };
    }

    // Still closing — keep emitting targetPosition 0
    return { targetPosition: 0, nextState: s };
  }

  // === STUCK — harness must be manually restarted ===
  if (s.phase === 'STUCK') {
    return { targetPosition: 0, nextState: s };
  }

  // === SESSION_END — wait for next session ===
  if (s.phase === 'SESSION_END') {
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
          phase: 'IDLE',
          phaseEnteredAt: context.timestamp,
          lastCycleEndedAt: 0  // explicit: no cooldown at session open
        }
      };
    }
    return { targetPosition: 0, nextState: s };
  }

  return { targetPosition: 0, nextState: s };
}
```

### Edge Cases

| Situation | Handling |
|-----------|----------|
| HOLDING with flat position, pending > 0 | Entry still working — keep waiting |
| HOLDING with flat position, pending = 0, never filled | `entry_failed` — not `stopped_out` |
| HOLDING with flat position, pending = 0, was filled | `stopped_out` — tripwire fired |
| CLOSING (flip) with position at zero | **Keep emitting target** — do NOT treat as complete |
| CLOSING (flip) with position in target direction | Flip complete → transition to HOLDING |
| CLOSING with close order in flight | Emit `targetPosition: 0` until flat |
| Multiple evaluations during hold | Emit same target, produce EXACTLY ONE order (delta is 0) |
| Any state exceeds timeout | `STUCK` → stop harness, alert |
| Near session close while IDLE | `SESSION_END` → do not open |
| Near session close while HOLDING | Force close → `session_end` outcome |
| N consecutive failures | Stop harness, alert, preserve state |
| Restart mid-cycle | Record `interrupted`, start fresh from IDLE |

---

## Phase 0.5: Market Data Prerequisite

**Goal:** Obtain live price data for bracket order construction.

### 0.5.1 Snapshot Quote (2h)

- Subscribe to `reqMktData` for SPY
- Verify bid, ask, and last price return
- Store snapshot in state for order builder access

### 0.5.2 Verify Live Data (1h)

- Call `reqMarketDataType`
- Confirm type is **1 (live)**, not delayed
- **If delayed, STOP**

### 0.5.3 Stop/Target Computation (1h)

- Stop: **2% below entry** (wide, rarely fires)
- Target: **4% above entry** (unlikely to hit in 30-60s)
- Offset percentages configurable

**Exit Criteria:**
- [ ] Snapshot quote for SPY returns bid, ask, and last
- [ ] Market data type confirmed **live (type 1)**
- [ ] Stop at 2%, target at 4% (configurable)

---

## Phase 1: Trading Session Wiring

**Goal:** Wire up the trading loop for bar-close evaluation.

### 1.1 Create Trading Session Runner (2-3h)

Create `src/trading/session-runner.js`:
- Initialize assay engine with dependencies
- Initialize signal pipeline with all 7 stages
- Subscribe to real-time bars (5-second)
- Evaluate strategies on bar close

### 1.2 Wire Pipeline Stages (1-2h)

All 7 stages ready — connect them at runtime.

### 1.3 Connect IBKR Callbacks (1h)

- `orderStatus` → `orderManager.handleStatusUpdate()`
- `execDetails` → `orderManager.handleFill()`

**Exit Criteria:**
- [ ] Trading session starts with app.js
- [ ] All 7 pipeline stages wired
- [ ] Real-time bar subscription active
- [ ] Strategies evaluate on bar close

---

## Phase 2: Test Harness Implementation

**Goal:** Build the continuous test harness with self-verification.

### 2.1 Harness State Machine (2-3h)

Implement in `src/strategies/test-harness.js`:
- IDLE → HOLDING → CLOSING → IDLE cycle
- Seeded PRNG for hold duration
- Deterministic direction alternation
- Position flip every Nth cycle

### 2.2 Self-Verification (2-3h)

- Create `control_cycles` table (migration)
- Implement per-cycle checks
- Record pass/fail with check names
- Alert on failure, continue running

### 2.3 Trigger Endpoint (1h)

Add to `routes/controls.js`:
- `POST /controls/harness/start` - Start the harness
- `POST /controls/harness/stop` - Stop the harness
- `GET /controls/harness/status` - Current state and metrics

**Exit Criteria:**
- [ ] Harness runs continuous cycles
- [ ] Hold duration from seeded PRNG
- [ ] **Hold durations vary across cycles** — verified over 20 cycles, not all identical
- [ ] **The same seed reproduces the same sequence of durations**
- [ ] Direction alternates: long, short, long, short
- [ ] Every 5th cycle is a position flip
- [ ] **A flip completes both legs; the pass-through-zero window does not abandon it**
- [ ] **A flip records as a single cycle with two positions**
- [ ] **Both flip legs have independently derived hold durations**
- [ ] Size computed by real sizer, capped
- [ ] Stops at 2% (wide)
- [ ] All 10 checks implemented
- [ ] **`entry_failed` is a distinct outcome** — verified by delaying a fill
- [ ] **`pendingQuantity` is used** — entry still working does not end cycle
- [ ] Failures recorded, harness continues on single failure
- [ ] **N consecutive failures stops the harness with alert**
- [ ] **Each state has a timeout; exceeding it records `timeout` and halts**
- [ ] **`failure_stage` records which phase hung**
- [ ] **Telegram alert fires on timeout**
- [ ] **No cycle opens within N minutes of session close**
- [ ] **Open position force-closes before the bell**
- [ ] **`session_end` is a distinct outcome**
- [ ] **Harness ends session flat** — verified at close
- [ ] **A restart mid-cycle records `interrupted` and resumes from IDLE**
- [ ] Seed recorded in decision log
- [ ] **The strategy completes a full cycle without throwing** — verified by running one cycle end to end
- [ ] **SESSION_END returns to IDLE at the next session open** — verified across two sessions or by simulating
- [ ] **`phaseEnteredAt` is initialized in seed migration** — timeout applies from first evaluation
- [ ] **`entryFilled` persists across evaluations** — fill an entry, force a stop, assert outcome is `stopped_out` not `entry_failed`
- [ ] **Tight-stop scenario (0.05% offset) records `stopped_out` on every cycle, never `entry_failed`**
- [ ] **A non-flip cycle records `flipLeg` as null** — not a value inherited from a previous flip

---

## Phase 3: Integration Testing (Stage 1)

**Goal:** One instance on SPY, prove the cycle works.

### 3.1 Disable `MIDAS_NO_TRADE` (0.5h)

- Record in `control_actions` table
- **Re-enable at session end**

### 3.2 Smoke Test (0.5h)

**A harness that throws on cycle one wastes a session discovering it.**

**Part A — ONE CYCLE:**
1. Start harness via API
2. Let it run **exactly one cycle**
3. Assert it completes **without an exception**
4. Assert all ten checks pass

**Part B — TIGHT-STOP SCENARIO:**
1. Set stop offset to **0.05%** (instead of 2%)
2. Run 5 cycles — stops will fire on every one
3. Assert **every outcome is `stopped_out`**, never `entry_failed`
4. This verifies `entryFilled` persists correctly
5. Reset stop offset to 2%

**If either part fails, stop.** Debug before burning a session.

### 3.3 Run Stage 1 (3-4h)

**One instance, SPY only, ~45 trades/hour**

1. Start harness via API
2. Let it run for 1+ hour (45+ cycles)
3. Monitor for failures
4. Verify in `control_cycles` table

### 3.4 Verification (1h)

- [ ] 45+ cycles completed
- [ ] Both directions exercised (~22 long, ~22 short)
- [ ] At least 8 position flips completed (both legs)
- [ ] All checks passing (or failures diagnosed)
- [ ] `stopped_out` outcomes are bonus tripwire tests
- [ ] Hold duration histogram shows distribution, not a single bar
- [ ] Memory flat across the run
- [ ] Session ended flat

### 3.5 Re-enable `MIDAS_NO_TRADE` (0.25h)

**Exit Criteria:**
- [ ] Stage 1 runs clean for 1+ hour
- [ ] All verification items pass
- [ ] `MIDAS_NO_TRADE` re-enabled

---

## Phase 4: UI and Monitoring

**Goal:** Control Harness panel for monitoring.

### 4.1 Control Harness Panel (2h)

Replace "Test Trade" panel with:

**Controls:**
- Start / Stop buttons
- Seed input (for reproducible runs)

**Summary:**
- Cycles: completed / passed / failed
- Trades per hour
- Average fill latency
- Average slippage

**Current Cycle:**
- Cycle number
- Direction (LONG / SHORT)
- Phase (IDLE / HOLDING / CLOSING)
- Seconds remaining
- Is flip cycle?

**Recent Cycles (last 10):**
- Cycle #, direction, outcome
- Pass/fail indicator
- Failing check name (if any)
- Duration

**Seed Display:**
- Current seed in use
- Copy button for reproduction

### 4.2 Metrics Endpoint (1h)

- `GET /controls/harness/metrics` - Aggregated metrics

**Exit Criteria:**
- [ ] Harness controllable from UI
- [ ] Real-time cycle display
- [ ] Recent cycles with pass/fail
- [ ] Seed visible for reproduction

---

## Phase 5: Control Strategy Diagnostic Page

**Goal:** A diagnostic instrument that makes the entire pipeline visible, localizes failures to specific stages, and catches accumulation problems that no single cycle reveals.

> This page is a diagnostic instrument, not an operational dashboard. It may
> be removed once the pipeline is proven. Build it to be informative rather
> than beautiful, and do not let its requirements shape the architecture it
> observes.

**Route:** `/control-strategy` — standalone page, not in the sidebar, reached by URL. Behind auth.

**Every panel must answer: what failure does this reveal?** A panel that displays data without localizing a fault is decoration.

### 5.1 Page Shell and SSE (3h)

- Route at `/control-strategy` behind auth
- Schema (extended `control_cycles`, new `control_cycle_events`)
- SSE endpoint for live updates

### 5.2 Harness Control (2h)

| Element | Detail |
|---------|--------|
| Start / Stop | One click each |
| Instance selector | Which instances are running |
| Seed | Current seed, plus "restart with seed" field for replaying a failure |
| Cycle counter | Completed · passed · failed |
| Uptime | How long the harness has run this session |
| Trades per hour | Actual rate, against expected |

**The seed field matters.** A failure at cycle 47 with seed 12345 must be reproducible by restarting with that seed.

### 5.3 Cycle Table (4h)

**The core of the page.** One row per cycle, newest first, live-updating.

| Column | Notes |
|--------|-------|
| # | Cycle number |
| Instance | Which instance |
| Dir | LONG / SHORT / FLIP |
| Phase | IDLE / OPENING / HOLDING / CLOSING |
| Opened | Timestamp |
| Held | Actual hold duration versus intended |
| Qty | Intended vs filled — **a mismatch is a sizer or fill-handling bug** |
| Entry | Decision price → fill price, with slippage in cents and bps |
| Exit | Same |
| Trips | Armed / disarmed count — **should always be 2 / 2** |
| Recon | Two indicators: while-open, when-flat |
| Checks | e.g. `10/10` — click to expand |
| P&L | Realised, net of commission |
| Outcome | `completed` · `stopped_out` · `entry_failed` · `timeout` · `session_end` · `interrupted` · `failed` · `in_progress` |

**Row colouring:** green = all checks passed · amber = stopped out or session_end · red = failed, entry_failed, timeout, or interrupted.

**A `STUCK` state is unmissable** — a banner across the top, not just a table row.

**Filters:** failed only · by instance · by direction · by outcome.

**Hold duration histogram** — shows distribution across cycles. If it is a single bar, the PRNG bug is present.

### 5.4 Pipeline Funnel (4h)

**The highest-value diagnostic on the page.** Shows where evaluations drop out.

```
Evaluations                    847  ████████████████████
  ├─ Context built             847  ████████████████████
  ├─ Strategy evaluated        847  ████████████████████
  ├─ Signal produced           94   ██                    (753 no-change)
  ├─ Passed rules              94   ██
  ├─ Passed risk gate          93   ██                    (1 rejected)
  ├─ Sized                     93   ██
  ├─ Reserved                  93   ██
  ├─ Intent translated         93   ██
  ├─ Order built               93   ██
  ├─ Bracket validated         93   ██
  ├─ Journalled                93   ██
  ├─ Submitted                 93   ██
  ├─ Acknowledged              93   ██
  └─ Filled                    92   ██                    (1 pending)
```

**Each drop-out is clickable** and lists the reason — which rule vetoed, which risk check rejected, which validation failed.

**The `no-change` figure is a real check.** With 5-second bars and a 45-second hold, ~9 evaluations per cycle should produce exactly one signal. A rising signal-per-cycle ratio means the no-op delta detection is broken.

### 5.5 Order Lifecycle Timeline (3h)

**Reveals:** where latency lives, and which component is slow.

```
decision ──── submit ──── ack ──── fill
    │  47ms     │  112ms   │  238ms  │
    │           │          │         │
  $612.34    $612.34   $612.35   $612.37

MIDAS overhead:  47ms   (decision → submit)
Network + IBKR: 112ms   (submit → ack)
Market:         238ms   (ack → fill)
Total slippage: 3¢ / 0.5 bps
```

| Interval | Slow means |
|----------|------------|
| decision → submit | MIDAS is slow — pacer queue, journal write, or order construction |
| submit → ack | Network or Gateway |
| ack → fill | Market conditions, or a limit price too far from the touch |

**Aggregate view:** p50 and p99 for each interval across all cycles.

### 5.6 Market Data Panel (2h)

**Reveals:** stale or gapped data, which corrupts everything downstream silently.

| Metric | Failure it reveals |
|--------|-------------------|
| Bar arrival interval | Actual vs expected 5s. Drift means subscription problems. |
| Bars received / expected this session | **Gaps mean missed evaluations** |
| Last bar age | Should never exceed one interval plus settle |
| Market data type per symbol | **Must be 1 (live). Silent degradation to delayed is the killer.** |
| Snapshot age at decision time | **How stale was the price used to compute stop and target?** |
| Bar-close → evaluation start latency | Settle delay working as configured |
| Data farm status | Per farm, with last change |

**Add a small bar-arrival sparkline** — 60 bars, showing interval consistency. Gaps and jitter are visible instantly.

### 5.7 Live Position and Tripwires (2h)

**Reveals:** state divergence between MIDAS and IBKR, in real time.

| | MIDAS | IBKR | Match |
|---|---|---|---|
| Quantity | +100 | +100 | ✓ |
| Avg entry | $612.34 | $612.34 | ✓ |
| Unrealised P&L | +$4.00 | +$4.00 | ✓ |

**Armed tripwires:**

| Type | Level | Enforced by | Broker order ID | Live at IBKR |
|------|-------|-------------|-----------------|--------------|
| stop | $600.09 | broker | 1847 | ✓ |
| target | $624.59 | broker | 1848 | ✓ |

**"Live at IBKR" is verified by `reqAllOpenOrders`**, not assumed from local state.

### 5.8 P&L Verification (1h)

**P&L is not measuring performance here. It is verifying arithmetic.**

| Metric | Purpose |
|--------|---------|
| Expected P&L | Computed independently from fills: `(exit − entry) × qty − commission` |
| Recorded P&L | What the system computed |
| **Delta** | **Must be zero. Non-zero is a calculation bug.** |
| Commission: expected vs actual | Verifies commission reconciliation |
| Provisional vs final count | Positions still awaiting `commissionReport` |

Label the panel plainly: **"P&L here verifies calculation correctness. Profit is not a success criterion."**

### 5.9 Cycle Drill-Down (3h)

Opens when a row is clicked. **Tabs:**

**Checks** — all ten, each pass/fail, with the actual and expected values on failures.

**Timeline** — every event with timestamp: bar close · evaluation start · signal · rules · risk gate · sizing · reservation · intent · order built · journalled · queued · submitted · acked · filled · position updated · tripwires armed · commission · exit sequence · disarmed · reconciled.

**Decision log** — the raw rows for this cycle, both evaluations that produced signals and those that did not.

**IBKR messages** — every message exchanged during this cycle, with codes and text.

**Orders** — every order, with full state transitions.

**Reconciliation** — both runs, with the envelope values used.

### Aggregate Health (folded into 5.3 and 5.9)

| Metric | Watch for |
|--------|-----------|
| Check pass rate over time | A declining rate means degradation |
| Failures by check type | Which check fails most — the weakest link |
| Fill latency p50/p99 trend | Rising means Gateway or network degradation |
| Slippage distribution | Histogram in bps |
| **Hold duration distribution** | Histogram over cycles. Single bar = PRNG bug. |
| **Cycles by outcome (all 8)** | completed / stopped_out / entry_failed / timeout / session_end / interrupted / failed / in_progress |
| **`entry_failed` and `timeout` counts** | These are the ones that matter |
| **Consecutive failure count** | Approaching N triggers circuit breaker |
| Reservations: created vs released | **A gap is a leak** |
| Tripwires: armed vs disarmed | **A gap is a leak** |
| Memory and listener counts | Flat over the session, or something accumulates |
| **`pendingQuantity` at each check** | Shows whether an order was working when checked |

### Raw Event Stream (folded into 5.9)

Live-tailing feed, filterable by: IBKR messages · pipeline stages · orders · errors only. Pausable, with search. Colour-coded by severity.

**Include IBKR error codes with their text.** An unrecognised code appearing repeatedly is a signal.

**Exit Criteria:**
- [ ] Reachable at `/control-strategy`, behind auth, not in the sidebar
- [ ] Harness starts and stops from the page
- [ ] **Restarting with a recorded seed reproduces the identical cycle sequence**
- [ ] Cycle table updates live via SSE; failed cycles are visually obvious
- [ ] **The funnel shows the drop-out at every stage, and each is clickable to its reason**
- [ ] **Evaluations-to-signals ratio is displayed — a rising ratio catches broken no-op detection**
- [ ] Order timeline shows all three intervals with p50/p99 aggregates
- [ ] **Snapshot age at decision time is recorded per cycle and shown in aggregate**
- [ ] Market data type is verified continuously, not once — silent degradation surfaces here
- [ ] **Live position shows MIDAS and IBKR side by side, with mismatches highlighted**
- [ ] **Tripwire "live at IBKR" is verified via `reqAllOpenOrders`, not assumed**
- [ ] **P&L delta is computed and displayed; non-zero is flagged as a bug**
- [ ] **Reservations created versus released, and tripwires armed versus disarmed — gaps flagged as leaks**
- [ ] Drill-down shows all six tabs including raw IBKR messages
- [ ] A deliberately induced failure — kill Gateway mid-cycle — appears correctly with `failure_stage` populated
- [ ] Bootstrap 4 / SB Admin 2

### The Three Panels That Earn the Page

If the build has to be trimmed, keep these:

**The pipeline funnel.** It converts "something failed" into "it failed at the risk gate" in one glance.

**The reservation and tripwire leak counters.** These catch the failure class that no single cycle reveals — slow accumulation that eventually blocks trading or leaves stale orders at the broker.

**The P&L delta.** A non-zero delta means fills and P&L calculation disagree, which would silently corrupt every attribution figure.

---

## Scaling: Stage 2

**Do not attempt Stage 2 until Stage 1 runs clean for a full session.**

### Stage 2: Four Instances

| Instance | Symbol | Purpose |
|----------|--------|---------|
| 1 | SPY | Primary test |
| 2 | QQQ | Concurrent positions |
| 3 | IWM | Per-instance attribution |
| 4 | TLT | Different asset class |

**~180 trades/hour**

### What Stage 2 Exercises

Stage 2 tests what one instance cannot:
- Concurrent positions across symbols
- Per-instance attribution under load
- Exposure ledger under real contention
- Fill barrier with fills arriving mid-evaluation

---

## Success Criteria

1. The harness runs unattended for a **full market session**
2. **200+ cycles** completed
3. **Zero failed checks**, OR every failure diagnosed and understood
4. Both directions exercised **roughly evenly** (~50% long, ~50% short)
5. At least **10 position flips** completed (both legs each)
6. Every cycle appears in `control_cycles` with its checks
7. Local state matches IBKR **exactly at session close**
8. **Memory flat** across the session
9. **`MIDAS_NO_TRADE` re-enabled** at the end
10. **Hold duration histogram shows distribution** — not a single bar
11. **Harness ends session flat** — no overnight positions
12. **Zero timeout outcomes** — no stuck states
13. **Zero entry_failed outcomes** — or each one diagnosed

---

## Explicitly Deferred

- **Stage 2 (4 instances)** — until Stage 1 runs clean
- **Full `kill -9` recovery testing** — Phase 9 tested 10 lifecycle points; this MVP tests restart mid-cycle only
- **Partial fill handling** — assumed full fills for SPY
- **Chase and timeout logic** — exists but not wired
- **Bar aggregation** — using real-time bars directly

**Note:** Phase 5 (Diagnostic Page) can be built in parallel with or after Phases 0.5-4. The harness must run before the diagnostic page has data to display, but the page infrastructure can be built concurrently.

---

## Key Files Reference

### Existing
| File | Purpose |
|------|---------|
| `src/control/control-random.js` | Seeded PRNG (Mulberry32) |
| `src/pipeline/signal-pipeline.js` | 7-stage pipeline |
| `src/risk/position-sizer.js` | Position sizing |
| `src/orders/order-manager.js` | Order lifecycle |
| `src/safety/tripwires.js` | Stop/target management |
| `src/reconciliation/` | Broker reconciliation |

### To Create
| File | Purpose |
|------|---------|
| `src/trading/session-runner.js` | Trading session orchestrator |
| `src/strategies/test-harness.js` | Continuous test harness |
| `migrations/XXX_control_cycles.sql` | Cycle tracking table |
| `migrations/XXX_control_cycle_events.sql` | Cycle events table |
| `routes/control-strategy.js` | Diagnostic page API routes |
| `views/pages/control-strategy.ejs` | Diagnostic page view |
| `public/js/control-strategy.js` | Diagnostic page JS logic |

### To Modify
| File | Changes |
|------|---------|
| `app.js` | Add session runner |
| `routes/controls.js` | Harness endpoints |
| `views/partials/control-center/` | Harness UI panel |
| `public/js/control-center.js` | Harness JS logic |

---

## Bug Fix Priority

These bugs were identified pre-development and must be addressed in the implementation:

| # | Item | Why |
|---|------|-----|
| 1 | **const reassignment fix** | **RUNTIME ERROR.** TypeError on every cycle; harness never completes one. |
| 2 | **entryFilled persistence** | Stop-outs recorded as `entry_failed`; outcome conflation in new shape. |
| 3 | **SESSION_END exit fix** | Harness stops permanently after day one; day two produces zero cycles. |
| 4 | **phaseEnteredAt initialization** | Without it, timeout check silently does not apply until first transition. |
| 5 | **PRNG per-cycle derivation** | Silent. Without it, randomisation never happens. |
| 6 | **Outcome conflation fix** | Failures recorded as valid outcomes; harness looks healthy while broken. |
| 7 | **Flip zero-crossing fix** | Produces an untracked position if flip abandons mid-sequence. |
| 8 | **Session-end handling** | Overnight paper position, unplanned reconciliation state. |
| 9 | **Stuck-state timeouts** | A silent hang is worse than a crash. |
| 10 | **Circuit breaker** | Hundreds of failed cycles obscure the first. |
| 11 | **Restart handling** | Miscalculated timeouts against a stale session. |

---

## Configuration

**State Initialization:** The seed migration must initialize `phaseEnteredAt` to the current timestamp. Without this, `timestamp - undefined` is NaN and the timeout check silently does not apply until after the first transition.

```yaml
# config/test-harness.yaml

harness:
  # Timing
  cooldownMs: 15000          # 15 seconds between cycles
  holdDurationMinMs: 30000   # Minimum hold (30s)
  holdDurationMaxMs: 60000   # Maximum hold (60s)

  # Position flip
  flipEveryN: 5              # Flip instead of close every Nth cycle

  # Sizing
  maxTestShares: 10          # Cap size for testing

  # Stops (wide)
  stopOffsetPercent: 0.02    # 2% stop
  targetOffsetPercent: 0.04  # 4% target (rarely hits)

  # Verification
  entryFillTimeoutMs: 5000   # Max time for entry fill
  exitFillTimeoutMs: 5000    # Max time for exit fill

  # Stuck-state timeout
  stateTimeoutMs: 120000     # 2 minutes — any state exceeding this is STUCK

  # Circuit breaker
  consecutiveFailuresMax: 3  # Stop harness after N consecutive failures

  # Session-end handling
  noNewCyclesBeforeCloseMin: 10   # Stop opening cycles 10 min before close
  forceCloseBeforeCloseMin: 5     # Force-close open positions 5 min before close

  # Seed (null = generate from timestamp)
  seed: null
```

---

## Testing Scenarios

### Tight Stop Test

Run the harness with the stop offset set deliberately tight — **0.05% instead of 2%**. Stops will fire constantly.

This exercises:
- The tripwire-fired path
- The `stopped_out` outcome
- Bug 3's fix (distinguishing stopped_out from entry_failed)
- Dozens of stop-fires in a session rather than waiting for a volatile day

**Run once as a scenario, then set the offset back.**

### Delayed Fill Test

Simulate a slow fill by injecting latency into the fill callback:
- Verify `pendingQuantity` keeps the cycle in HOLDING
- Verify the entry doesn't record as `entry_failed`
- Verify timeout fires if the fill never arrives

### Session-End Test

Run the harness with a shortened session window:
- Verify no new cycles open near the close
- Verify open positions force-close
- Verify `session_end` outcomes record correctly
- Verify the harness ends flat

### Restart Test

Kill MIDAS mid-cycle with `kill -9`:
- Verify the cycle records `interrupted`
- Verify the harness starts fresh from IDLE
- Verify reconciliation runs before new cycles open

---

*Document created: 2026-08-31*
*Revised: 2026-08-31 (test harness reframe, diagnostic page, bug fixes, state cleanup)*
*Status: Ready for Implementation*
