# Control Strategy Plan v2

**Supersedes:** CONTROL_STRATEGY_PLAN.md (archived)
**Created:** 2026-09-01
**Total Effort:** 23-28 hours

---

## START HERE

This plan defines the Control Strategy: a temporary paper trading test that proves MIDAS can place, manage, and close trades through IBKR. It runs for 1-3 sessions and then has no further purpose.

**Current Phase:** Phases 0-2 require exit criteria verification. Phase 2.5 removes the parallel path. Phase 3 (UI) not started.

**Next Action:** Verify Phase 0-2 exit criteria, then execute Phase 2.5 to remove the parallel path.

---

## GOVERNING PRINCIPLE

> The Control Strategy proves that MIDAS can place, manage, and close paper trades through IBKR. It is a temporary test, not infrastructure. It uses existing tables, existing UI, and existing modules. Anything it needs that does not exist is built for ALL strategies, not for this one.

The previous plan grew to 48-57 hours for something that runs for three days and then has no further purpose. It specified a dedicated diagnostic page, two new tables, export tooling, and run comparison — infrastructure built for a single throwaway test.

Most of that value was never Control-Strategy-specific. It was pipeline instrumentation that every strategy needs, and it belongs in the Health Dashboard and Strategy Dashboard where it is permanent.

The Control Strategy itself should be small.

---

## CRITICAL ISSUE: PARALLEL PATH

**Status:** Fixed in Phase 2.5

`src/control/harness-runner.js` is a **parallel execution path** that defeats the entire purpose of the Control Strategy.

**What it does wrong:**
- Line 291: Calls `evaluate(context)` directly on the state machine
- Lines 430-434: `_submitOrder()` bypasses the pipeline
- Lines 512-566: `runOneCycle()` has its own evaluation loop with `_sleep()`
- Does NOT use `session-runner.js`
- Does NOT use `signal-pipeline.js`

**What it should do:**
The Control Strategy exists to test the pipeline real strategies will use. A bespoke runner tests a path nothing else will ever take.

**Fix required:**
- The Control Strategy must be a normal instance evaluated by `session-runner.js`
- `harness-runner.js` should either be deleted or reduced to a thin CLI wrapper that enables the instance and reports — not an execution path
- The state machine (`src/strategies/test-harness.js`) is correct; the runner around it is wrong

**What "11 cycles in simulation mode" proved:**
- The state machine logic works
- State transitions are correct
- entryFilled persistence works

**What it did NOT prove:**
- IBKR connection
- The order path
- Fills through the pipeline
- Order manager integration
- Any real trading capability

This must be stated explicitly so it is not mistaken for validation.

---

## OPERATOR DECISIONS

These are baked in. Do not revisit.

| Decision | Value | Rationale |
|----------|-------|-----------|
| Run target | 1-3 sessions | Not 14-21 days. This is a validation test, not a campaign. |
| "Clean enough" | Every failure diagnosed, understood, and FIXED | Not zero failures. Failures are expected; mysteries are not. |
| Size | 10 SHARES of SPY | Hard cap applied AFTER the real sizer computes, so the sizer is exercised and logged but its output is not traded. IBKR fixed pricing is $0.005/share with $1.00 minimum, so 1 share and 10 shares cost the same. 10 shares (~$6,100 notional) is large enough that slippage measurements mean something. |
| Extended hours | INCLUDED | Tests the full trading day. |
| Account | Paper ONLY, permanently | NEVER runs on live. |
| Alerts | Individual failure alerts | With diagnostic detail in each. |
| UI | Existing Paper Dashboard and Health Dashboard | NO new pages. |

---

## INHERITS

- `docs/ASYNC_READINESS_REFERENCE.md` — BINDING

---

## STANDING CONSTRAINTS

> Readiness that depends on multiple events is signalled only when ALL have been received, in any order. Resolving on the first is a defect. IBKR provides no ordering guarantee, and observed behaviour contradicts the documented examples.

This constraint is enforced by `test/constraints/multi-event-readiness.test.js`.

---

## CURRENT STATUS

### Phase Status
| Phase | Status | Notes |
|-------|--------|-------|
| Phase 0 | BLOCKED | Script exists; requires IBKR Gateway to verify. Steps in `docs/GATEWAY_CHECKLIST.md`. |
| Phase 1 | **WIRED, needs Gateway** | Overnight 2026-12-21: order manager wired per account, adapter places/cancels orders, session runner gets its account's pipeline. Proven against a mock gateway (`test/phase-overnight/`); real check in `docs/GATEWAY_CHECKLIST.md`. |
| Phase 2 | **PARTIAL** | State machine passes (38/38). Overnight: `control_cycle_events` FK fixed (migration 333; every control_cycles insert used to fail), cycle tracking, circuit breaker and restart handling added. |
| Phase 2.5 | **COMPLETE** | Parallel path removed; all exit criteria verified |
| Phase 3 | IN PROGRESS | UI integration (Agent B, ctrl-03-ui branch) |
| Phase 4 | UNBLOCKED | Ready for integration testing |

### What Exists (confirmed working)
- `src/strategies/test-harness.js` — Pure state machine, all invariants preserved
- `src/trading/session-runner.js` — Bar-close evaluation through pipeline
- `src/pipeline/signal-pipeline.js` — Seven-stage pipeline orchestrator
- `src/order-manager/order-manager.js` — Order lifecycle management
- `src/trading/snapshot-quote.js` — Quote snapshots for bracket pricing
- `src/trading/market-data-gate.js` — Live vs delayed market data check
- `src/trading/bracket-pricer.js` — Stop/target price computation
- `src/control/cycle-verifier.js` — Verification checks (needs check 7 fix)
- `migrations/302_control_cycles.sql` — Table with integer cents (needs run_id)

### What Exists (requires rework)
- `src/control/harness-runner.js` — PARALLEL PATH, must be fixed or deleted
- `scripts/run-harness-integration.js` — Uses harness-runner.js, same issue

### Branches
- `ctrl-00-foundation` — Initial setup
- `ctrl-02-harness` — State machine and verification
- `ctrl-03-integration` — Pre-Phase 4 tooling (parallel path issue)

---

## PHASE 0 — Market Data Prerequisite (4h)

**Status:** IN PROGRESS (exit criteria unverified)

No bracket can be built without a price reference.

### 0.1 Snapshot Quote
**Already exists:** `src/trading/snapshot-quote.js`
- [ ] `reqMktData` for SPY returns bid, ask, last — **REMEDIATED:** Multi-event readiness not verified; see MODULE_HOOKUP Phase 0.5.2
- [x] Quote data flows through event dispatcher

### 0.2 Market Data Type Verification
**Already exists:** `src/trading/market-data-gate.js`
- [x] `reqMarketDataType` confirms type 1 (LIVE) — **FIXED (Phase 0.5.3):** Event is AWAITED (not assumed), check is CONTINUOUS (not startup-only), mid-session degradation raises mode cause. See `docs/ASYNC_READINESS_REFERENCE.md` entry #2.
- [x] If delayed, STOP — stops computed from 15-minute-old prices are meaningless

### 0.3 Stop/Target Computation
**Already exists:** `src/trading/bracket-pricer.js`
- [x] Stop/target computed from snapshot as configured percentage offset
- [x] SNAPSHOT AGE recorded at computation time

**Exit Criteria:**
- [ ] `node scripts/test-market-data.js SPY` returns live bid/ask/last within 1 second — **BLOCKED: requires Gateway**
- [ ] Market data type logged as LIVE (1), not DELAYED (3) — **BLOCKED: requires Gateway**

---

## PHASE 1 — Trading Session Wiring (4-6h)

**Status:** IN PROGRESS (exit criteria unverified)

The pipeline exists. Nothing runs it.

### 1.1 Session Runner
**Already exists:** `src/trading/session-runner.js`
- [x] Initializes assay engine, pipeline, and order manager
- [x] Subscribes to 5-second real-time bars — **FIXED (Phase 0.5.4):** State is now AWAITING_BARS until first bar per symbol confirms streaming. Timeout NAMES outstanding symbols. See `docs/ASYNC_READINESS_REFERENCE.md` entry #3.
- [x] Evaluates on BAR CLOSE, not scheduler ticks

### 1.2 Pipeline Stages
**Already exists:** `src/pipeline/signal-pipeline.js`
- [x] All seven pipeline stages wired with real implementations
- [x] Signal generation → Risk check → Position sizing → Order building → Submission

### 1.3 Order Event Wiring
**Already exists:** `session-runner.js` lines 366-424
- [x] `orderStatus` connected from event dispatcher to order manager
- [x] `execDetails` connected from event dispatcher to order manager
- [x] `openOrder` connected from event dispatcher to order manager

**Exit Criteria:**
- [ ] Session runner starts without error with IBKR Gateway — **needs Gateway** (mock passes)
- [ ] Bar subscription active, evaluations logged to decision_log — **needs Gateway** (mock passes: all seven stages logged)
- [ ] Order status updates flow to order manager (verified with test order) — **needs Gateway** (mock passes; order manager now subscribes to the dispatcher itself)

---

## PHASE 2 — Control Strategy (4-5h)

**Status:** IN PROGRESS (exit criteria unverified)

### 2.1 State Machine
**Already exists:** `src/strategies/test-harness.js`

CARRIED OVER VERBATIM from CONTROL_STRATEGY_PLAN.md. It has been through four review passes and every branch exists for a reason.

Preserved invariants:
- [x] PRNG derived per-cycle: `new SeededRandom(\`${seed}:${cycleNumber}\`)`
- [x] `entryFilled` persisted in EVERY return path
- [x] Flip never treats quantity 0 as complete
- [x] HOLDING with `pendingQuantity` non-zero means entry is still working
- [x] SESSION_END exits at next session open
- [x] Cycle-scoped state cleared on IDLE
- [x] `let s`, not `const s`

### 2.2 Database Schema
**Already exists:** `migrations/302_control_cycles.sql`

The existing migration uses integer cents (correct). All money fields are already integer cents:
- `entry_decision_price_cents INTEGER`
- `entry_fill_price_cents INTEGER`
- `exit_decision_price_cents INTEGER`
- `exit_fill_price_cents INTEGER`
- `expected_pnl_cents INTEGER`
- `recorded_pnl_cents INTEGER`
- `commission_cents INTEGER`
- `snapshot_age_ms INTEGER` — already present

NO `control_cycle_events` table — `decision_log` already holds the chain.

### 2.3 Eleven Verification Checks
**Already exists:** `src/control/cycle-verifier.js` (needs check 7 fix)

Implemented as QUERIES against existing tables. No parallel schema.

| # | Check | Table(s) | Notes |
|---|-------|----------|-------|
| 1 | entry_filled | orders, fills | |
| 2 | position_correct | positions | |
| 3 | tripwires_armed | tripwires | |
| 4 | exit_filled | orders, fills | |
| 5 | position_flat | positions | |
| 6 | tripwires_disarmed | tripwires | |
| 7 | reconciliation_clean_open | reconciliations | Per-cycle, not just session-end |
| 8 | reconciliation_clean_flat | reconciliations | Per-cycle, not just session-end |
| 9 | pnl_recorded | fills, positions | Moved from reconciliations |
| 10 | no_orphan_orders | orders | |
| 11 | decision_chain_complete | decision_log | |
| 12 | exactly_one_entry | orders | Most likely first-run failure |

Reconciliation is the safety property. It must be a per-cycle check, not only a session-end checklist item.

### 2.4 Trigger Endpoint
**Verify exists in:** `routes/controls.js`
- [ ] Writes to `strategy_state` only
- [ ] Never invokes the strategy — the strategy is a pure function
- [ ] Returns current state for UI consumption

**Exit Criteria:**
- [ ] State machine passes unit tests for all transition paths
- [ ] All twelve checks query existing tables, not control-specific ones
- [ ] Trigger endpoint updates state without side effects

---

## PHASE 2.5 — Route the Control Strategy Through the Real Pipeline (3h)

**Status:** COMPLETE

**Goal:** The Control Strategy is evaluated by `session-runner.js` through `signal-pipeline.js`, exactly as any strategy will be. No bespoke execution path exists.

### 2.5.1 Register the Control Strategy as a Normal Instance (1h)
- [x] It appears in `strategy_instances`, enabled/disabled through existing instance controls — migration 304
- [x] `session-runner.js` picks it up and evaluates it on bar close with every other instance
- [x] No special-casing anywhere in the pipeline

### 2.5.2 Reduce or Delete harness-runner.js (1h)
- [x] Delete line 291 (direct `evaluate()` call) — FILE DELETED
- [x] Delete lines 430-434 (`_submitOrder` bypass) — FILE DELETED
- [x] Delete lines 512-566 (own evaluation loop with `_sleep`) — FILE DELETED
- [x] Delete `_simulateFill()` (lines 407-424) — FILE DELETED
- [x] What may remain: a thin CLI that enables the instance, waits, and reports cycle results by querying `control_cycles` — `src/control/harness-cli.js` created
- [x] It must not evaluate, submit, or sleep — verified via test

**SIMULATION MODE DECISION: DELETE IT**

The plan states simulation mode proved the state machine and nothing about IBKR. It does not drive the real pipeline with a mock broker adapter — it bypasses the pipeline entirely via `_simulateFill()`. This is the same defect as the parallel runner, one layer down.

The state machine has unit tests. Simulation mode is a second way to run the strategy that will drift from the real path. Two ways to run the same strategy is how the parallel path happened in the first place.

Delete simulation mode. Do not preserve it.

### 2.5.3 Rework scripts/run-harness-integration.js (0.5h)
- [x] `smoke`, `tight-stop`, and `stage1` become configuration applied to the instance, then enable and observe
- [x] The script never drives execution — observation mode only

### 2.5.4 Add run_id and snapshot_age_ms to Migration 302 (0.5h)
```sql
run_id TEXT NOT NULL,        -- groups cycles by session
snapshot_age_ms INTEGER,     -- Phase 0.3 records it; nothing stores it
```
Note: Verify `snapshot_age_ms` is already present; if so, only add `run_id`.

**Exit Criteria:**
- [x] A test asserts a Control Strategy signal passes through ALL SEVEN pipeline stages in order, by checking that `decision_log` contains a row for each stage with the Control Strategy's `instance_id`, for a single evaluation — `test/phase-ctrl-025/pipeline-stages.test.js` (9/9 pass)
- [x] No code path submits an order outside `order-manager.js` — verified via grep
- [x] A repo-wide search finds no direct `evaluate()` call on the state machine outside `session-runner.js` — verified, no results
- [x] `harness-runner.js` either does not exist, or contains no evaluation, submission, or sleep logic — DELETED
- [x] No `_simulateFill()` or equivalent bypass exists — only in test-adapter.js (test infrastructure)
- [ ] Disabling the instance through the existing UI stops it — requires UI (Phase 3)
- [x] Migration 302 includes `run_id` and `snapshot_age_ms` — `snapshot_age_ms` in 302, `run_id` in 305

---

## PHASE 3 — Surface Results in EXISTING UI (3h)

**Status:** NOT STARTED

NO NEW PAGES.

### 3.1 Paper Dashboard
- [ ] Control Strategy appears in strategy sidebar as normal instance
- [ ] Position, P&L, and state render through existing components
- [ ] Looks like any other strategy, because it is one

### 3.2 Health Dashboard
- [ ] Add compact Control Strategy row to Pipeline panel
- [ ] Shows: cycles completed / passed / failed, last outcome, current phase
- [ ] A few lines, not a new panel

### 3.3 Instance Controls
- [ ] Existing instance enable/disable controls start and stop it
- [ ] Do NOT build separate harness controls

**Exit Criteria:**
- [ ] Control Strategy visible in Paper Dashboard strategy list
- [ ] Position updates in real-time during cycles
- [ ] Health Dashboard shows cycle counts and current phase
- [ ] Enable/disable toggles work through existing UI

---

## PHASE 4 — Integration Testing (5-7h)

**Status:** BLOCKED (requires Phase 2.5 completion)

### 4.1 MIDAS_NO_TRADE Management
- [ ] Disable MIDAS_NO_TRADE deliberately
- [ ] Record in `control_actions` with reason
- [ ] Re-enabled at 4.5, same session

### 4.2 SMOKE TEST
- [ ] Exactly ONE cycle
- [ ] No exception thrown
- [ ] All twelve checks pass
- [ ] DO NOT start continuous running until this passes

### 4.3 TIGHT-STOP SCENARIO
- [ ] Set stop offset to 0.05%
- [ ] Run ~10 cycles
- [ ] Stops fire on nearly every one
- [ ] Assert every outcome is `stopped_out`, never `entry_failed`
- [ ] Exercises tripwire path and entryFilled persistence fix
- [ ] Restore offset after

### 4.4 EXTENDED HOURS TEST

Two technical requirements that will otherwise fail silently:

**outsideRth Flag:**
- [ ] Orders MUST set `outsideRth: true`, or they sit unfilled until 09:30
- [ ] Verify explicitly with pre-market order

**Stop Order Limitation:**
- [ ] STOP ORDERS GENERALLY DO NOT TRIGGER OUTSIDE RTH
- [ ] Position held into extended hours has NO effective protection until open
- [ ] Document as system-wide finding
- [ ] Ensure UI does not display such position as protected when it is not

### 4.5 Session Runs
- [ ] Run 1-3 sessions
- [ ] Re-enable MIDAS_NO_TRADE at end of each

### 4.6 Verification Checklist

| Item | Verified |
|------|----------|
| Orders visible in Gateway | [ ] |
| Tripwires armed and live at IBKR via `reqAllOpenOrders` | [ ] |
| Fills recorded | [ ] |
| All six slippage fields populated | [ ] |
| Reconciliation clean while open | [ ] |
| Reconciliation clean when flat | [ ] |
| Decision log complete chain | [ ] |
| Exactly ONE entry order per cycle | [ ] |

That last one is the most likely first-run failure. With 5-second bars and a 45-second hold, the strategy evaluates ~9 times and must produce exactly one order.

**Exit Criteria:**
- [ ] Smoke test passes
- [ ] Tight-stop scenario: all `stopped_out`, zero `entry_failed`
- [ ] Extended hours orders fill; stop limitation documented
- [ ] 1-3 sessions complete with all failures diagnosed and fixed
- [ ] Exactly one entry order per cycle
- [ ] Local state matches IBKR at each session close
- [ ] MIDAS_NO_TRADE re-enabled after each session

---

## HARDENING

After Phase 4 integration testing reveals issues:

### Expected Failure Modes
1. **Multiple entry orders** — state not persisting between evaluations
2. **Order timeout** — IBKR not acknowledging, network issue
3. **Position mismatch** — fill not recorded, reconciliation drift
4. **Tripwire not armed** — bracket order rejected or partial
5. **Stop not triggering** — outside RTH, price gap

### Resolution Pattern
1. Capture the failure in `control_cycles.failure_stage`
2. Query `decision_log` for the evaluation chain
3. Query `orders` for submission/ack/fill timestamps
4. Identify root cause
5. Fix and re-run smoke test
6. Document in phase log

---

## MOVED OUT

The following items were cut from the Control Strategy because they are general infrastructure, not control-specific. They belong in other plans:

### To V2Plan2.0 Phase 15 / LIVE_PAPER Phase 10 (Health Dashboard)

**PIPELINE FUNNEL:**
- evaluations → signals → passed rules → passed risk → sized → reserved → translated → built → journalled → submitted → acked → filled
- Each drop-out clickable to its reason
- For ALL strategies

**LEAK COUNTERS:**
- Reservations created vs released
- Tripwires armed vs disarmed
- Resources panel, beside listener and timer counts

**MARKET DATA:**
- Snapshot age at decision time
- Bar arrival interval
- Gap detection

### To V2Plan2.0 Phase 14 (Decision Log and Attribution)

**P&L DELTA:**
- Expected P&L from fills vs recorded P&L
- Non-zero is a calculation bug
- Every strategy

### To LIVE_PAPER Phase 11 (Strategy Dashboard)

**ORDER LIFECYCLE TIMELINE:**
- Six slippage fields as three intervals:
  - decision → submit (MIDAS latency)
  - submit → ack (network latency)
  - ack → fill (market latency)
- Keyed by order ID
- Any strategy

---

## SUCCESS CRITERIA

> **Overnight 2026-12-21 (branch `overnight/2026-12-21-9q2lqs`).** Nothing
> below is ticked, because each item is defined against IBKR. Against a mock
> IB Gateway (`test/phase-overnight/control-e2e.test.js`, `control-gaps.test.js`)
> these now pass: cycles complete with every check green (1), a 0.05% stop
> records `stopped_out` and a rejected entry records `entry_failed` (2), one
> entry order per cycle and no second order while one is working (5), and the
> account ends flat with nothing working at the close (6, local side only).
> That proves the wiring, not IBKR. Items 1, 2, 5 and 6 need one run against
> IB Gateway paper: `docs/GATEWAY_CHECKLIST.md`. 3, 4, 7 and 8 were not worked on.

1. [ ] The smoke test passes — one cycle, no exception, twelve checks green
2. [ ] The tight-stop scenario records `stopped_out` on every cycle, never `entry_failed`
3. [ ] Extended hours orders fill; the stop limitation is documented and correctly reflected in the UI
4. [ ] 1-3 sessions run with every failure diagnosed, understood, and fixed
5. [ ] Exactly one entry order per cycle
6. [ ] Local state matches IBKR exactly at each session close
7. [ ] Results visible in the existing Paper Dashboard and Health Dashboard
8. [ ] MIDAS_NO_TRADE re-enabled after each session
9. [ ] NO new UI pages were built
10. [x] Control Strategy runs through session-runner.js and signal-pipeline.js (not a parallel path) — **PHASE 2.5 COMPLETE**

---

## EFFORT

| Phase | Hours | Status |
|-------|-------|--------|
| Phase 0: Market Data Prerequisite | 4h | BLOCKED |
| Phase 1: Trading Session Wiring | 4-6h | BLOCKED |
| Phase 2: Control Strategy | 4-5h | PARTIAL |
| Phase 2.5: Remove Parallel Path | 3h | **COMPLETE** |
| Phase 3: Surface Results in UI | 3h | In Progress (Agent B) |
| Phase 4: Integration Testing | 5-7h | UNBLOCKED |
| **TOTAL** | **23-28h** | |

Down from 48-57 hours in the original plan.

---

## PHASE LOG

### Phase 0 — Market Data Prerequisite
**Status:** BLOCKED (requires Gateway)
**Notes:**
- `snapshot-quote.js`, `market-data-gate.js`, `bracket-pricer.js` exist
- `scripts/test-market-data.js` created — verifies Phase 0 exit criteria
- Exit criteria not yet verified with live IBKR connection
- **2026-08-29:** Multi-event readiness remediated in MODULE_HOOKUP Phase 0.5.2 (snapshot-quote) and 0.5.3 (market-data-gate)

### Phase 1 — Trading Session Wiring
**Status:** In Progress
**Notes:**
- `session-runner.js` exists and evaluates through pipeline
- Order event handlers wired in lines 366-424
- Exit criteria not yet verified with live IBKR connection
- **2026-08-29:** Bar confirmation readiness remediated in MODULE_HOOKUP Phase 0.5.4 (session-runner)

### Phase 2 — Control Strategy
**Status:** In Progress
**Notes:**
- State machine (`test-harness.js`) implemented with all invariants
- Migration 302 exists with integer cents
- Needs: check 7 split into reconciliation checks
- Exit criteria not yet verified

### Phase 2.5 — Remove Parallel Path
**Status:** COMPLETE
**Branch:** ctrl-025-pipeline-path
**Completed:** 2026-09-01
**Notes:**
- DELETED `harness-runner.js` — eliminated parallel execution path
- DELETED `run-harness-stage2.js` — eliminated second parallel path
- Created `harness-cli.js` — thin CLI for enable/disable/query only
- Reworked `run-harness-integration.js` — observation mode, no execution
- Created migration 304 — registers test-harness instance
- Created migration 305 — adds run_id to control_cycles
- All exit criteria verified via grep (see commit message)
- Parallel path is GONE — Control Strategy now flows through session-runner.js → signal-pipeline.js

### Pre-Phase 4 Tooling (historical)
**Completed:** 2026-09-01
**Branch:** ctrl-03-integration
**Commit:** 2760b5f
**Notes:**
- Created `src/control/harness-runner.js` — **FIXED IN PHASE 2.5: DELETED**
- Created `scripts/run-harness-integration.js` — **FIXED IN PHASE 2.5: REWORKED**
- "11 cycles in simulation mode" validated state machine logic ONLY
- Does NOT validate: IBKR, order path, fills, pipeline integration
- This work proves the state machine; it proves nothing about trading

### Phase 3 — Surface Results in UI
**Status:** Not Started

### Phase 4 — Integration Testing
**Status:** Blocked
**Notes:** Requires Phase 2.5 completion before meaningful testing can begin

---

## REFERENCE

### State Machine Phases
```
IDLE → HOLDING → CLOSING → IDLE
         ↓          ↓
       STUCK      STUCK
```

### Key Files
| File | Status | Purpose |
|------|--------|---------|
| `src/strategies/test-harness.js` | CORRECT | Pure state machine |
| `src/trading/session-runner.js` | CORRECT | Bar-close evaluation through pipeline |
| `src/pipeline/signal-pipeline.js` | CORRECT | Seven-stage pipeline |
| `src/control/cycle-verifier.js` | NEEDS FIX (Phase 2) | Check 7 → reconciliation checks |
| `src/control/harness-runner.js` | WRONG (Phase 2.5) | Parallel path, must fix or delete |
| `scripts/run-harness-integration.js` | WRONG (Phase 2.5) | Uses parallel path |
| `migrations/302_control_cycles.sql` | NEEDS FIX (Phase 2.5) | Add run_id column |

### Correct Integration Pattern
The Control Strategy must be evaluated like any other strategy:

```
session-runner.js (bar close)
    ↓
signal-pipeline.js (evaluate)
    ↓
test-harness.js (signal source)
    ↓
order-manager.js (submit)
```

NOT:
```
harness-runner.js (wrong)
    ↓
test-harness.js (direct call, bypasses pipeline)
    ↓
_submitOrder() (bypasses order manager)
```
