# MODULE HOOKUP - Phased Development Plan

> **Status 2026-12-21 (overnight run, branch `overnight/2026-12-21-9q2lqs`).**
> The order path is now wired end to end: per-account order gateway behind
> `MIDAS_NO_TRADE` and a paper-only guard (`src/broker/order-gateway.js`,
> `src/broker/paper-guard.js`), order manager subscribed to IBKR events,
> brackets with correct transmit flags, kill switch and end-of-day flatten
> through the order path. Proven against a mock IB Gateway
> (`test/phase-overnight/`), not against IBKR. Everything that needs the real
> Gateway, including 5.7, is in `docs/GATEWAY_CHECKLIST.md`.


**Version:** 1.9
**Created:** 2026-09-01
**Updated:** 2026-09-02
**Status:** Phase 0.5 COMPLETE | Phase 1 pending

---

## GOVERNING PRINCIPLE

> **BUILD WHAT WILL BE USEFUL LONG-TERM. NOT JUST FOR THIS PLAN.**
>
> This plan creates NO temporary objects, NO scaffolding scripts, and NO plan-scoped checks. Every file it creates is permanent infrastructure that future strategies use. If something is needed only to make this plan testable, that is a signal the real path is missing a capability — build the capability, not the workaround.

---

## SAFETY POSTURE DURING HOOKUP

**Every module in this plan was written and never executed. Wiring them means their first run — with a broker attached.**

### Mandatory Safety Configuration

Throughout **ALL phases** of this plan:

| Setting | Value | Verification |
|---------|-------|--------------|
| `MIDAS_NO_TRADE` | `true` | Verified at ADAPTER BOUNDARY before EACH phase |
| `IBKR_LIVE_ENABLED` | `false` | Paper account only |
| All strategy instances | **DISABLED** | Including Control Strategy |

### Order Submission Gate

**No order may be submitted during any phase of this plan.**

If a phase appears to require order submission, **STOP and report** — that is a scope error in the plan, not a step to execute.

### Per-Phase Exit Criterion

**Every phase** in this plan includes this exit criterion:

- [ ] **No-trade guard test passes** — `test/constraints/no-trade-guard.test.js` does not exist in the repo. The same checks are in `test/phase-overnight/order-gateway.test.js` (MIDAS_NO_TRADE section).

This is a PERMANENT test in the suite, not a manual SQL query. It verifies the system invariant: "no order is submitted while MIDAS_NO_TRADE is true." See "Permanent Invariant Test" section below.

### Verification Protocol

Before starting each phase:
```bash
# 1. Verify environment
echo $MIDAS_NO_TRADE      # Must be "true"
echo $IBKR_LIVE_ENABLED   # Must be "false"

# 2. Verify no live account connected
sqlite3 data/midas.db "SELECT id, type FROM accounts WHERE enabled = 1;"
# Must show only paper accounts

# 3. Run the no-trade guard test
npm test test/constraints/no-trade-guard.test.js
```

### Permanent Invariant Test

**File:** `test/constraints/no-trade-guard.test.js`

The invariant "no order is submitted while MIDAS_NO_TRADE is true" is a **SYSTEM INVARIANT** that holds forever — not a plan-scoped ritual that disappears when the plan ends.

This test verifies:

```javascript
// test/constraints/no-trade-guard.test.js
describe('MIDAS_NO_TRADE invariant', () => {
  beforeEach(() => {
    process.env.MIDAS_NO_TRADE = 'true';
  });

  it('throws at the adapter boundary on submit attempt', async () => {
    // Attempt to submit through the full path
    // Must throw NoTradeError before reaching IBKR
  });

  it('does not create an order row with broker_order_id', async () => {
    // After rejection, no order row should have a broker ID
  });

  it('marks journal entry as rejected, not in_flight', async () => {
    // Journal must not remain in_flight after rejection
  });

  it('releases exposure reservation on rejection', async () => {
    // No orphaned reservations after rejection
  });

  it('continues evaluation loop normally after rejection', async () => {
    // 12 consecutive bars, all rejected, no exceptions
  });
});
```

**Exit Criteria:**
- [ ] The invariant is a test in the permanent suite
- [ ] Per-phase criteria reference the test, not a manual query
- [ ] The test is verified able to FAIL by temporarily removing the guard

---

## Multi-Event Readiness — A Recurring Bug Class

IBKR delivers readiness as **SEVERAL independent events with NO GUARANTEED ORDER**. Confirmed on this Gateway: `managedAccounts` arrives BEFORE `nextValidId`, contrary to most documentation examples.

Two production bugs were found from this single pattern:
- `connection-manager.js` transitioned to READY on `nextValidId` alone
- `connection-supervisor.js` emitted 'ready' on `nextValidId` alone

### THE RULE

Anywhere readiness depends on more than one event, track a flag per event and signal ready **ONLY when all are set** — in any order. Never resolve on whichever arrives first.

### THE SECOND RULE

Never remove listeners until all expected events have arrived or the timeout expires. `verify-gateway.js` called `cleanup()` after the first event, dropping the second.

### Standing Constraint

> Readiness that depends on multiple events is signalled only when ALL have been received, in any order. Resolving on the first is a defect. IBKR provides no ordering guarantee, and observed behaviour contradicts the documented examples.

### Multi-Event Readiness Points (Audit Checklist)

| Location | Events Required | Status |
|----------|-----------------|--------|
| Connection handshake | `nextValidId` + `managedAccounts` | ✓ Fixed (v1.6) |
| Subscription confirmation | `historicalDataEnd` + first real-time bar | **BUG** — transitions to STREAMING on `historicalDataEnd` alone |
| Contract details | N × `contractDetails` + `contractDetailsEnd` | Not yet implemented (infrastructure only) |
| Multi-symbol subscription | All symbols confirmed | **BUG** — session starts after requesting, not confirming |
| Session runner start | All declared symbols confirmed | **BUG** — transitions to RUNNING without any bar confirmation |
| Multi-account startup | All accounts ready OR timeout + mode cause | **ISSUE** — first account starts session, others silently absent |
| Account summary | N × `accountSummary` + `accountSummaryEnd` | Not yet implemented (infrastructure only) |

#### Audit Details (v1.7)

**subscription-manager.js (Phase 3):**
- `handleHistoricalDataEnd()` line 387: Transitions to `STREAMING` on `historicalDataEnd` alone
- A subscription that completes backfill but never receives a real-time bar is considered "ready" but produces no live data — a silent failure
- **Fix required:** Track two conditions: (1) `historicalDataEnd` received, (2) at least one real-time bar received after historical data ends

**session-runner.js (Phase 4):**
- `start()` lines 203-235: Iterates through symbols, requests bars for each, then immediately sets `state = SessionState.RUNNING`
- No bar confirmation is awaited — session reports "started" without confirming ANY bar arrived
- With 4 symbols, completion is "all 4 requested" not "all 4 confirmed"
- **Fix required:** Wait for first bar from each declared symbol before considering session running, OR timeout with per-symbol mode cause

**orchestrator (Phase 5):**
- Lines 1911-1996: `Promise.race()` waits for first ready OR timeout
- After first account ready, startup continues — no timeout is set for remaining accounts
- Accounts that never reach ready are silently absent
- **Fix required:** After first-ready success, set a secondary timeout (e.g., 60s) for remaining accounts. If an account doesn't reach ready, raise an account-scoped mode cause. Continue operating with partial accounts, but failure is visible.

### Per-Phase Exit Criteria (Added to ALL Phases)

- [ ] Every multi-event readiness point in this phase requires ALL events, verified in BOTH arrival orders
- [ ] No teardown path removes listeners before all expected events have arrived or the timeout has expired
- [ ] Every failure mode this phase can produce has a runbook entry

### Permanent Test

**File:** `test/constraints/multi-event-readiness.test.js`

For every multi-event readiness point:
- Event A alone does NOT signal ready
- Event B alone does NOT signal ready
- A then B signals ready
- B then A signals ready
- Listeners are not removed before all events arrive or timeout

The third and fourth cases are critical — the connection bug would have passed a test that only fired events in the documented order.

---

## Gateway Lifecycle — What MIDAS Must Expect

IB Gateway restarts on a schedule. These are NOT failures, and MIDAS must not treat them as such.

### IBC Configuration (Development Machine)

IBC (IbcAlpha) drives IB Gateway's UI to handle login automatically. MIDAS never sees credentials — it connects to an already-authenticated socket.

**Confirmed configuration:**
```
~/ibc/config-paper.ini      # credentials, chmod 600, OUTSIDE the repo
~/Documents/ibc-install/    # IBC installation
TWS_MAJOR_VRSN=10.45        # macOS format, keeps the period
TradingMode=paper
```

**Key IBC settings:**
| Setting | Value | Effect |
|---------|-------|--------|
| `AutoRestartTime` | `11:45 PM` | Daily restart, no re-authentication needed |
| `ColdRestartTime` | `07:05` | SUNDAY only, full re-login with 2FA |
| `ClosedownAt` | (empty) | Gateway stays up over the weekend |
| `AcceptNonBrokerageAccountWarning` | `yes` | **CRITICAL** — see prerequisites |
| `ExistingSessionDetectedAction` | `primary` | Takes over existing sessions |
| `AcceptIncomingConnectionAction` | `accept` | Auto-accepts API connections |

### Gateway Restart Events

| Event | When | Re-auth? | MIDAS sees |
|-------|------|----------|------------|
| Daily auto-restart | 11:45 PM local, every day | No — IBC handles it | ~1-2 min disconnect |
| Sunday cold restart | 07:05 local, Sundays | YES — 2FA on phone | Disconnect until 2FA is approved |
| Gateway crash | Unpredictable | Yes | Disconnect, NOT auto-recovered |

**CRITICAL:** Auto-restart does NOT recover a crash. Per IBC's guide, the mechanism "does not operate if TWS is shut down other than at the auto-restart time." A crash at 02:00 leaves Gateway down until someone notices.

### MIDAS Configuration

```yaml
gateway:
  daily_restart_time: "23:45"       # matches AutoRestartTime
  daily_restart_window_minutes: 5   # expected recovery window
  cold_restart_day: "sunday"
  cold_restart_time: "07:05"        # matches ColdRestartTime
  cold_restart_window_minutes: 30   # allows time for 2FA
```

**No hardcoded times.** These must match `config-paper.ini`, and a mismatch is worth flagging at startup if detectable.

### Why This Belongs in MODULE_HOOKUP

Without lifecycle awareness:
- Every night at 11:45 PM produces an unexplained disconnect alert
- Every Sunday produces a multi-hour outage that looks like a failure
- Both are expected — MIDAS must not alert for them

---

## Prerequisites — IBC and Gateway Setup

Before any phase of this plan can execute, the development machine must have IBC and Gateway correctly configured.

### IBC Installation Checklist

- [ ] **OFFLINE IB Gateway installed** — version number in the folder name. IBC DOES NOT WORK with the self-updating version.
- [ ] **IBC installed** — `~/Documents/ibc-install/` with `gatewaystartmacos.sh`
- [ ] **TWS_MAJOR_VRSN=10.45** set in `gatewaystartmacos.sh` — macOS format keeps the period
- [ ] **`~/ibc/config-paper.ini` exists** — chmod 600, OUTSIDE the repo
- [ ] **AcceptNonBrokerageAccountWarning=yes** in config — **CRITICAL** (see below)
- [ ] **Gateway set to Auto RESTART** (not Auto logoff) in Lock and Exit menu
- [ ] **Gateway launched via `gatewaystartmacos.sh`** — never directly

### CRITICAL: AcceptNonBrokerageAccountWarning

Without `AcceptNonBrokerageAccountWarning=yes`:
- IBC logs in successfully
- Gateway appears healthy
- **The API NEVER accepts connections**

Paper account logins show a "not a brokerage account" dialog that blocks API access until dismissed manually. This presents as a connection failure with a healthy Gateway — extremely misleading.

### Overnight Verification

Configuration is not complete until verified overnight:

- [ ] **VERIFIED OVERNIGHT:** Gateway restarts at 11:45 PM and IBC logs back in unattended
- [ ] **Confirmed by:** Running `scripts/verify-gateway.js` the next morning and getting account ID (e.g., `DUR000001`)

This is the real verification. Everything before it is configuration.

### IBC Log File Location

When IBC fails to log in, check:
```
~/ibc/logs/ibc-<date>.log
```

Common issues:
- "Login failed" — credentials wrong in `config-paper.ini`
- "Session already exists" — another client connected, check `ExistingSessionDetectedAction`
- "Rate limit" — too many login attempts, wait 15 minutes

---

## CRITICAL CORRECTIONS (v1.1)

After validating against the actual codebase, the following corrections have been identified:

### Issue 1: TWO CONNECTION SYSTEMS — RESOLVED

**THE DECISION (final, not to be revisited):**

> **`ConnectionSupervisor` is the surviving connection implementation.**
> **`ibkr-connection.js` is deleted.**

**Reasoning:**

1. **Multi-account requirement:** `ConnectionSupervisor` is PER-ACCOUNT. The multi-account work requires two independent connections with separate supervision and separate backoff state. `ibkr-connection.js` is a singleton and structurally cannot do this.

2. **Existing integration:** The event dispatcher already uses `.on(accountId, ...)` and `SessionRunner` already registers against that model. `app.js` is the only outlier.

3. **Feature completeness:** `ConnectionSupervisor` already has backoff, a state machine, farm health tracking, and credential-window handling.

4. **Architectural alignment:** It is V2Plan2.0's specified architecture. `ibkr-connection.js` was Phase 0 scaffolding never removed when Phase 4 built the real thing.

| Module | Status |
|--------|--------|
| `src/broker/ibkr-connection.js` | **DELETE** after feature parity audit |
| `src/broker/connection-supervisor.js` | **KEEP** — the production implementation |

**The Fix:** Migrate `app.js` to use `ConnectionSupervisor`, audit for feature parity, then delete `ibkr-connection.js`.

### Issue 2: SESSION PROVIDER ALREADY EXISTS

The plan proposed creating `src/scheduler/session-provider.js`, but it already exists:

**File:** `src/broker/ibkr-session-provider.js`

```javascript
const { createIBKRProvider } = require('./broker/ibkr-session-provider');
const sessionProvider = createIBKRProvider();

// Has the exact interface Bell needs:
// - getSession(symbol, timestamp) -> { open, close, isHoliday, isHalfDay }
// - getHolidays(symbol, year) -> Array
```

**The Fix:** Use existing `ibkr-session-provider.js`, don't create a new one.

### Issue 3: SUBSCRIPTION MANAGER HANDLERS ALREADY EXIST

The plan proposed creating handlers, but `subscription-manager.js` already has:

- `handleBar(reqId, bar)` - for incoming bars
- `handleHistoricalDataEnd(reqId)` - for backfill completion
- `handleError(reqId, code, message)` - for error handling
- `reestablishAll()` - for reconnection

**The Fix:** Wire existing handlers to event dispatcher, don't recreate them.

### Issue 4: IBKR API METHODS NOT EXPOSED

`ibkr-connection.js` does NOT expose IBKR API methods like `reqHistoricalData`, `reqRealTimeBars`, etc.

`connection-supervisor.js` provides access via:
```javascript
const api = supervisor.getApi();  // Returns raw IBApi instance
api.reqHistoricalData(...);
```

**The Fix:** Use `supervisor.getApi()` to access IBKR methods.

### Issue 5: EVENT DISPATCHER PATTERN IS PER-ACCOUNT

The plan used `.onGlobal()` but the actual pattern is per-account:

```javascript
// WRONG (as in v1.0):
dispatcher.onGlobal(EventType.HISTORICAL_DATA, handler);

// CORRECT (actual codebase):
dispatcher.on(accountId, EventType.HISTORICAL_DATA, handler);
```

Session Runner already uses this pattern correctly at line 113:
```javascript
dispatcher.on(this.accountId, EventType.REALTIME_BAR, this._handleRealtimeBar);
```

**The Fix:** Use `dispatcher.on(accountId, ...)` not `dispatcher.onGlobal()`.

### Issue 6: APP.JS IS AN EXPRESS APPLICATION

The plan proposed replacing `app.js`, but it's a full Express web application with:
- Authentication (Passport)
- Routes (health, charts, controls, strategies, alerts)
- Session management
- Static file serving

**The Fix:** Add orchestrator call WITHIN `app.js`, don't replace it:

```javascript
// In app.js after Express setup:
app.listen(PORT, async () => {
  // ... existing health collector start ...

  // NEW: Start trading infrastructure
  const orchestrator = require('./src/startup/orchestrator');
  await orchestrator.startup();
});
```

### Issue 7: WATCHLIST TABLE DOES NOT EXIST

No watchlist table exists. Need to add migration.

**The Fix:** Create `migrations/330_add_watchlist.sql`

---

## UPDATED FILES TO CREATE

| File | Purpose | Notes |
|------|---------|-------|
| ~~`src/scheduler/session-provider.js`~~ | ~~Session times for Bell~~ | **SKIP - use existing `ibkr-session-provider.js`** |
| `src/scheduler/task-handlers.js` | All 30 task implementations | Still needed |
| ~~`src/handlers/connection-handler.js`~~ | ~~Connection events~~ | **Already in `connection-supervisor.js`** |
| `src/handlers/market-data-handler.js` | Route bars to bar-store | Still needed (wrapper for subscription-manager) |
| ~~`src/handlers/order-handler.js`~~ | ~~Order events~~ | **Already in `session-runner.js`** |
| `src/startup/start-scheduler.js` | Scheduler initialization | Still needed |
| `src/startup/wire-event-handlers.js` | Event handler wiring | Still needed (but simpler) |
| `src/startup/orchestrator.js` | Main startup sequence | Still needed (but different) |
| `migrations/330_add_watchlist.sql` | Watchlist table | Still needed |

---

## UPDATED FILES TO MODIFY

| File | Changes |
|------|---------|
| `app.js` | Add orchestrator call (NOT replace) |
| ~~`src/data/subscription-manager.js`~~ | **NO CHANGES - already has `init()`** |
| ~~`src/scheduler/bell.js`~~ | **NO CHANGES - works as-is** |

## FILES TO DELETE

| File | Reason |
|------|--------|
| `src/broker/ibkr-connection.js` | Phase 0 scaffolding; replaced by `connection-supervisor.js` (see Issue 1 decision) |

---

## Executive Summary

MIDAS V2 has well-built components that are **not wired together**:
- IBKR connection works but does nothing with incoming messages
- Scheduler exists but is never started
- Event Dispatcher exists but is never initialized
- Bar subscriptions exist but are never triggered
- 30 scheduled tasks are defined but no handlers are registered

This plan systematically wires these components together in phases, starting with the Scheduler which is the heartbeat of the system.

---

## Current State Analysis

### What EXISTS and WORKS (in isolation):

| Component | Location | Status |
|-----------|----------|--------|
| Scheduler tick loop | `src/scheduler/index.js` | ✓ 1-second tick, drift correction |
| Bell (market phases) | `src/scheduler/bell.js` | ✓ Phase detection, session-relative |
| Recurring tasks | `src/scheduler/recurring-tasks.js` | ✓ Task evaluation, catch-up policies |
| Event Dispatcher | `src/broker/event-dispatcher.js` | ✓ 30+ IBKR event types defined |
| IBKR Connection | `src/broker/ibkr-connection.js` | ✓ Connects, handles basic events |
| Subscription Manager | `src/data/subscription-manager.js` | ✓ Has subscribe() method |
| Session Runner | `src/trading/session-runner.js` | ✓ 5-second bar handling |
| Scheduled Tasks Config | `config/scheduled-tasks.yaml` | ✓ 30 MVP tasks defined |
| Bar Store | `src/data/bar-store.js` | ✓ 125 tests pass |

### What is MISSING:

| Gap | Impact |
|-----|--------|
| Scheduler never started | No timed tasks execute |
| No task handlers registered | Tasks have no code to run |
| Bell has no session provider | Cannot determine market phase |
| Event Dispatcher not initialized | IBKR events not routed |
| No response to IBKR messages | Data arrives but nothing happens |
| No market-open trigger | Bar subscriptions never start |
| No startup orchestration | Components not wired together |

---

## Phase 0.5: Multi-Event Readiness Remediation (5h)

**Inherits:** `docs/ASYNC_READINESS_REFERENCE.md` — BINDING

**Context:** CONTROL_PLAN_V2 Phases 0 and 1 are marked complete with ticked criteria — but those criteria never tested multi-event readiness. Three readiness points are unverified and likely defective.

This is remediation of shipped code, not new development. It belongs here because these modules are part of the connection layer being wired in this plan. Everything downstream depends on these modules being correct.

---

### 0.5.1 — Audit First, Fix Second (1h)

Report on all three modules before changing anything. Some may already be correct.

For each module, answer:
1. Does it resolve on the FIRST event or require ALL of them?
2. Is there a flag per event, or a single boolean or counter?
3. Does any teardown path remove listeners before all events arrive?
4. Does the timeout name which event was missing?
5. Do existing tests fire events in REVERSE order?

**Modules to audit:**
- `src/trading/snapshot-quote.js`
- `src/trading/market-data-gate.js`
- `src/trading/session-runner.js` (bar subscription confirmation)

**STOP AND REPORT.** Do not fix until the audit is reviewed.

---

### 0.5.2 — Snapshot Quote (2h) — HIGHEST RISK

**File:** `src/trading/snapshot-quote.js`

`reqMktData` delivers bid, ask, and last as THREE SEPARATE `tickPrice` events in no guaranteed order. The plan describes it as "returns bid, ask, last" as though it were one response.

**WHY THIS IS THE HIGHEST RISK ITEM:** `bracket-pricer.js` computes stop and target from this snapshot. A snapshot treated as complete on the first tick produces bracket levels from a partial quote — REAL ORDERS AT WRONG PRICES, with no error raised.

**Required:**
- A flag per tick type: `bidReceived`, `askReceived`, `lastReceived`
- Complete ONLY when all three are set, in ANY order
- Listeners survive until all three arrive or timeout
- Timeout names which tick is missing
- An incomplete snapshot MUST NOT be used for pricing
- `bracket-pricer.js` REFUSES to compute from an incomplete snapshot and raises a mode cause. This is a second layer — do not rely on the caller checking.

**Exit Criteria:**
- [x] Snapshot complete only when bid AND ask have arrived (LAST is optional per thin-market decision)
- [x] Verified in at least three different arrival orders
- [x] Incomplete snapshot after timeout names the missing tick(s) and blocks
- [x] `bracket-pricer.js` refuses an incomplete snapshot independently (throws invariant violation)
- [x] A thin-market case with no LAST tick is handled — DECISION: bid+ask mandatory, last optional

**Thin-Market Decision (2026-08-29):**
- BID and ASK are MANDATORY for order pricing
- LAST is OPTIONAL — thin markets may have no recent trades
- `hasPricingData` renamed from `hasAllPrices`, checks bid && ask only
- `bracket-pricer.js` throws if called with incomplete snapshot (invariant violation, not fallback)
- Last remains tracked for display but not required for order entry

---

### 0.5.3 — Market Data Type (1h) — COMPLETE

**File:** `src/trading/market-data-gate.js`

`reqMarketDataType` is a request-response pair, not a setting. It triggers a `marketDataType` event.

**Two questions:**
1. Is the event AWAITED, or is the request assumed to have succeeded?
2. Is the check performed once at startup, or CONTINUOUSLY?

IBKR degrades to delayed data SILENTLY. A startup-only check would not detect a mid-session degradation, and every stop and target computed after that point would come from a 15-minute-old price.

**Exit Criteria:**
- [x] The `marketDataType` event is awaited, never assumed — `check()` creates promise resolved by event handler
- [x] Type other than 1 (LIVE) blocks and raises a mode cause — `hasFailed()` returns true, `failureReason` populated
- [x] The check is CONTINUOUS, not startup-only — `startContinuousMonitoring()` added
- [x] A mid-session degradation is detected before the next evaluation — `_onDegradation` callback when LIVE→non-LIVE

**Tests:** `test/phase-ctrl-00/market-data-gate.test.js` (19 pass)

---

### 0.5.4 — Bar Subscription Confirmation (1h) — COMPLETE

**File:** `src/trading/session-runner.js`

Subscription REQUESTED is not subscription STREAMING. A subscription whose request succeeds and never streams is a silent failure: no error, no data, no evaluations.

**Exit Criteria:**
- [x] Subscription confirmed only when the FIRST BAR ARRIVES, not on request — `_pendingBarConfirmations` Set, cleared on first bar
- [x] With multiple symbols, confirmation requires ALL, and outstanding symbols are NAMED — state is AWAITING_BARS until all confirmed, timeout names outstanding
- [x] No first bar within one bar period plus margin raises a mode cause — `_handleBarConfirmationTimeout()` sets ERROR state, calls `_onBarConfirmationTimeout` callback
- [x] `session_open` does not report success until streaming is confirmed — `isRunning` false while AWAITING_BARS
- [x] Verified by subscribing to a symbol that will not stream and confirming the failure is detected — tested in `test/constraints/multi-event-readiness.test.js`

**Tests:** `test/phase-ctrl-00/session-runner.test.js` (13 pass), `test/constraints/multi-event-readiness.test.js` (7 SessionRunner tests pass)

---

### 0.5.5 — Permanent Tests (30m) — COMPLETE

All tests go in `test/constraints/multi-event-readiness.test.js`, with the connection readiness tests already there. NOT beside the modules.

**Per readiness point:**
- Each event ALONE does not signal ready
- All events in documented order → ready
- All events in REVERSE order → ready ← **the case that matters**
- Duplicate events signal ready exactly once
- Listeners survive until all arrive
- Timeout names the missing event

**VERIFY EACH TEST CAN FAIL.** Remove one required flag from the readiness check and confirm the test catches it. Report the falsification for each. A readiness test never observed failing is not evidence.

**Implemented Tests:**
- ConnectionManager: nextValidId + managedAccounts (7 tests) — already present
- SnapshotQuote: hasPricingData requires bid AND ask (6 tests) — IMPLEMENTED (Phase 0.5.2)
  - bid alone does NOT satisfy hasPricingData
  - ask alone does NOT satisfy hasPricingData
  - bid then ask satisfies hasPricingData
  - ask then bid satisfies hasPricingData (REVERSE ORDER)
  - bid + ask with NO last satisfies hasPricingData
  - isValidForOrders names the missing field
- BracketPricer: independent validation (7 tests) — IMPLEMENTED (Phase 0.5.2)
  - REFUSES bid-only snapshot independently of caller
  - REFUSES ask-only snapshot independently of caller
  - ACCEPTS bid+ask snapshot without last
  - THROWS when called with incomplete snapshot
  - uses ask for long direction
  - uses bid for short direction
  - bracket-pricer check is independent (falsification documented)
- SessionRunner: First bar per symbol (6 tests) — IMPLEMENTED (Phase 0.5.4)
  - subscription requests alone do NOT signal session running
  - first bar alone does NOT signal session running (3 symbols declared)
  - bars from all declared symbols signals session running
  - bars in REVERSE ORDER still signals session running
  - timeout with partial confirmations NAMES outstanding symbols
  - can stop from AWAITING_BARS state
- MarketDataGate: Continuous monitoring + degradation detection (6 tests) — IMPLEMENTED (Phase 0.5.3)
  - starts/stops continuous monitoring
  - detects degradation from LIVE to DELAYED
  - does NOT trigger degradation if never was LIVE
  - does NOT trigger degradation if state was already failed

**Test Count:** `node --test test/constraints/multi-event-readiness.test.js` → 30 pass

**Falsification Results (2026-08-29):**
- SessionRunner AWAITING_BARS→RUNNING break: 5 of 6 tests caught it
- BracketPricer guard removal: test documented as catching it

---

### 0.5.6 — Update the Catalogue (30m) — COMPLETE

Created `docs/ASYNC_READINESS_REFERENCE.md` with entries for:

1. **ConnectionManager: nextValidId + managedAccounts** — IMPLEMENTED
2. **MarketDataGate: marketDataType + continuous monitoring** — IMPLEMENTED (Phase 0.5.3)
3. **SessionRunner: First bar per symbol** — IMPLEMENTED (Phase 0.5.4)
4. **SubscriptionManager: historicalDataEnd + first real-time bar** — PENDING FIX
5. **Orchestrator: Multi-account startup** — PENDING FIX
6. **ContractDetails: N x contractDetails + contractDetailsEnd** — NOT YET IMPLEMENTED
7. **AccountSummary: N x accountSummary + accountSummaryEnd** — NOT YET IMPLEMENTED

Each entry documents:
- Events required
- Correct pattern with code example
- Implementation status
- Test coverage

---

## Phase 1: Scheduler Hookup

**Goal:** Get the scheduler tick loop running with phase detection and task execution.

### 1.1 Current Scheduler Architecture

The scheduler has three key modules:

```
src/scheduler/
├── index.js              # Tick loop (1-second resolution)
├── bell.js               # Market phase detection
├── recurring-tasks.js    # Task registry and execution
├── expression-resolver.js # Cron and session-relative parsing
├── deferred-tasks.js     # One-time deferred tasks
└── calendar-fetcher.js   # Exchange calendar data
```

**The tick loop exists but needs an `onTick` callback:**

```javascript
// src/scheduler/index.js
scheduler.start({
  onTick: async ({ timestamp, tickNumber }) => {
    // This callback is REQUIRED but never provided
  }
});
```

### 1.2 What Needs to Be Built

#### A. Session Provider for Bell

**Problem:** Bell requires a session provider to be injected, but none is provided.

**CORRECTION (v1.1):** Session provider ALREADY EXISTS at `src/broker/ibkr-session-provider.js`.

**File:** `src/broker/ibkr-session-provider.js` (EXISTING - no changes needed)

**What it provides:**
- `getSession(symbol, timestamp)` → `{ open, close, isHoliday, isHalfDay, source }`
- `getHolidays(symbol, year)` → Array of holidays
- Uses IBKR `reqContractDetails` trading hours data
- Falls back to standard US equity hours (9:30 AM - 4:00 PM ET)
- Handles DST correctly

**Integration (just wire it):**
```javascript
const bell = require('./scheduler/bell');
const { createIBKRProvider } = require('./broker/ibkr-session-provider');

const sessionProvider = createIBKRProvider();
bell.injectProvider(sessionProvider);
```

#### B. Task Handler Registry

**Problem:** Tasks are defined in YAML but no handlers are registered.

**IMPLEMENTATION STRATEGY: Tiered Rollout**

Thirty untested handlers landing simultaneously is undiagnosable. Handlers are implemented in two tiers.

##### TIER 1 — Six Handlers (Prove the Wiring)

| Handler | Category | What It Proves |
|---------|----------|----------------|
| `heartbeat` | Recurring | Basic scheduler firing |
| `connection_health` | Health | Reading broker state |
| `session_open` | Session-relative | Starting a subsystem |
| `session_close` | Session-relative | Stopping a subsystem |
| `reconcile_positions` | Reconciliation | Reading from broker |
| `preopen_check` | Pre-market | Reporting/confirmation |

**TEST TIER 1 END TO END BEFORE WRITING TIER 2.**

##### TIER 2 — Remaining 24 Handlers

Implemented only after Tier 1 is verified working.

##### Directory Structure

One 30-handler file is unmaintainable. Split into:

```
src/scheduler/handlers/
├── index.js           # Registry - exports all handlers
├── connection.js      # heartbeat, connection_health, clock_drift, gateway_restart_*
├── reconciliation.js  # position, order, cash, P&L
├── session.js         # open, close, phase transitions, preopen_check
├── data.js            # backfill, staleness, calendar
├── maintenance.js     # vacuum, rotation, retention, backup
└── reporting.js       # EOD summary, pre-open confirmation
```

**Constraint:** No handler file exceeds ~200 lines.

##### Gateway Restart Tasks (v1.6)

Three new tasks in `connection.js` for Gateway lifecycle awareness:

| Task | When | Purpose |
|------|------|---------|
| `gateway_restart_pending` | 5 min before daily restart (23:40) | Log upcoming window; later: reduce_only + order draining |
| `gateway_restart_verify` | 10 min after daily restart (23:55) | Confirm Gateway returned, alert if not |
| `cold_restart_pending` | 30 min before Sunday cold restart (06:35) | **TELEGRAM ALERT** — 2FA will be required |

**Why these times:**
- `gateway_restart_pending` at T-5 minutes gives time to drain orders before Gateway goes down
- `gateway_restart_verify` at T+10 minutes gives Gateway time to restart (~2 min) plus margin
- `cold_restart_pending` at T-30 minutes gives operator time to wake up and find their phone

**Task definitions (add to scheduled-tasks.yaml):**

```yaml
- name: gateway_restart_pending
  schedule: "23:40"                    # 5 min before AutoRestartTime
  handler: connection.gatewayRestartPending
  catch_up: skip

- name: gateway_restart_verify
  schedule: "23:55"                    # 10 min after AutoRestartTime
  handler: connection.gatewayRestartVerify
  catch_up: run_once

- name: cold_restart_pending
  schedule: "06:35 on sunday"          # 30 min before ColdRestartTime
  handler: connection.coldRestartPending
  catch_up: skip
```

**Handler implementations:**

```javascript
// In src/scheduler/handlers/connection.js

async function gatewayRestartPending(context) {
  log.info('Gateway daily restart in 5 minutes', {
    restartTime: config.gateway.daily_restart_time,
    expectedReturn: 'T+2 minutes'
  });

  // For now: log only
  // Future: raise reduce_only cause, drain working orders
}

async function gatewayRestartVerify(context) {
  const connected = connectionSupervisor.isAnyConnected();

  if (!connected) {
    log.error('Gateway did not return from daily restart');

    // Alert via all configured channels
    alertManager.send({
      severity: 'critical',
      title: 'Gateway Restart Failed',
      message: 'Gateway did not return within 10 minutes of scheduled restart',
      channel: ['telegram', 'health_dashboard']
    });

    tradingModes.raiseCause({
      causeKey: 'gateway:missed_restart',
      mode: 'halt',
      sourceModule: 'scheduler',
      detail: 'Gateway did not return from daily restart'
    });
  } else {
    log.info('Gateway returned from daily restart successfully');
  }
}

async function coldRestartPending(context) {
  log.warn('Sunday cold restart in 30 minutes — 2FA will be required');

  // SEND TELEGRAM ALERT — this is the one unavoidable manual step
  telegram.send({
    message: '⚠️ MIDAS: Gateway cold restart in 30 minutes. 2FA will be required on your phone.',
    priority: 'high'
  });

  // Also surface on Health Dashboard
  stateStore.update(NAMESPACES.GATEWAY, {
    pendingColdRestart: true,
    restartAt: config.gateway.cold_restart_time
  });
}
```

##### Registry Pattern

**File:** `src/scheduler/handlers/index.js`

```javascript
const connection = require('./connection');
const reconciliation = require('./reconciliation');
const session = require('./session');
const data = require('./data');
const maintenance = require('./maintenance');
const reporting = require('./reporting');

// Tier 1 handlers - implement first
const tier1 = {
  'heartbeat': connection.heartbeat,
  'connection_health': connection.connectionHealth,
  'session_open': session.sessionOpen,
  'session_close': session.sessionClose,
  'reconcile_positions': reconciliation.positions,
  'preopen_check': session.preopenCheck,
  // Gateway lifecycle (v1.6)
  'gateway_restart_pending': connection.gatewayRestartPending,
  'gateway_restart_verify': connection.gatewayRestartVerify,
  'cold_restart_pending': connection.coldRestartPending,
};

// Tier 2 handlers - implement after Tier 1 verified
const tier2 = {
  // ... remaining 24 handlers
};

const handlers = { ...tier1, ...tier2 };

module.exports = { handlers, tier1, tier2 };
```

**Exit Criteria for Task Handlers:**
- [ ] Tier 1 handlers fire on schedule and complete without error
- [ ] Each Tier 1 handler verified individually before Tier 2 begins
- [ ] No handler file exceeds ~200 lines
- [ ] Zero orders submitted during handler testing

**Exit Criteria for Gateway Tasks (v1.6):**
- [ ] All three tasks fire at the correct times, resolved from The Bell
- [ ] `gateway_restart_verify` alerts when Gateway has not returned
- [ ] `cold_restart_pending` sends a Telegram alert 30 min ahead
- [ ] Verified with the clock in test mode, not by waiting for 11:45 PM

#### C. Scheduler Startup Function

**File:** `src/startup/start-scheduler.js` (NEW)

**Purpose:** Wire scheduler components and start the tick loop.

**Implementation:**
```javascript
async function startScheduler() {
  // 1. Inject session provider into Bell
  bell.injectProvider(sessionProvider);

  // 2. Register all task handlers
  const taskHandlers = require('./scheduler/task-handlers');
  for (const [name, handler] of Object.entries(taskHandlers.handlers)) {
    recurringTasks.registerHandler(name, handler);
  }

  // 3. Set mode escalation callback
  recurringTasks.setModeEscalationCallback(async (cause) => {
    tradingModes.raiseCause({
      causeKey: `missed_task:${cause.taskId}`,
      mode: 'reduce_only',
      sourceModule: 'scheduler',
      detail: cause.reason
    });
  });

  // 4. Initialize next_run_at for all tasks
  recurringTasks.initializeNextRuns();

  // 5. Start the tick loop
  scheduler.start({
    onTick: async ({ timestamp }) => {
      // Evaluate phase transitions
      const phase = bell.getPhase('SPY', timestamp);
      emitPhaseIfChanged(phase);

      // Evaluate and execute due tasks
      await recurringTasks.evaluateTick(timestamp);
    },
    onOverrun: (info) => {
      console.warn('[SCHEDULER] Tick overrun:', info);
    }
  });

  console.log('[STARTUP] Scheduler started');
}
```

### 1.3 Phase Events (Bell → System)

The Bell can detect market phases but doesn't emit events. We need to add an event emission layer.

**CRITICAL (v1.4):** Startup must NOT emit a transition that never happened.

If MIDAS restarts at 11:00 (midday), the previous implementation would emit `phase:midday` as a transition from `null`. Per the action table, `phase:openingDrive` would "start bar subscriptions" — a duplicate start that never actually occurred.

**Solution:** Distinguish between:
1. `phase:initial` — emitted ONCE on startup, with the current phase
2. `phase:<name>` — emitted on TRANSITIONS only

Listeners that need to act on startup listen to `phase:initial` and decide for themselves whether action is needed — which is different from reacting to a transition.

#### Ownership and Invocation

| Question | Answer |
|----------|--------|
| Where does this code live? | `src/startup/start-scheduler.js` |
| What calls it? | The scheduler tick loop, on EVERY tick, after task evaluation |
| Where does it get the phase? | `bell.getPhase('SPY', timestamp)` using injected `ibkr-session-provider` |

#### Phase Events

| Event | Trigger | Action (for this plan) |
|-------|---------|------------------------|
| `phase:initial` | Startup | Decide whether to start subscriptions based on current phase |
| `phase:preOpen` | Transition to pre-market | Run preopen_check task |
| `phase:openingDrive` | Transition to market open | Start bar subscriptions per account |
| `phase:midday` | Transition to midday | No action (placeholder) |
| `phase:powerHour` | Transition to power hour | No action (placeholder) |
| `phase:close` | Transition to close | No action (placeholder) |
| `phase:afterHours` | Transition to after-hours | Run reconciliation, stop bar subscriptions |
| `phase:closed` | Transition to closed | Stop session runners, final reconciliation |

**NOTE (v1.4):** "Enable trading" is NOT an action in this plan. Trading stays blocked throughout (MIDAS_NO_TRADE=true). See Safety Posture.

#### Missed Transitions

If MIDAS is down across a phase boundary (boot at 09:35 after being down since 09:00), the `preOpen → openingDrive` transition never fired. Bar subscriptions never started.

**Solution:** On startup, compare the current phase against the last recorded phase (persisted). If they differ:
1. Log the missed transition
2. Run the catch-up action for the CURRENT phase (not a replay of every intermediate one)

```javascript
// In src/startup/start-scheduler.js

const db = require('../core/db');
const clock = require('../core/clock');

// Phase state - persisted across restarts
let lastPhase = null;
let lastPhaseTimestamp = null;

/**
 * Initialize phase tracking on startup.
 * Does NOT emit a transition — emits phase:initial instead.
 */
function initPhaseTracking(currentPhase) {
  const now = clock.now();

  // Load last persisted phase (stored as JSON in value column)
  const persisted = db.queryOne(
    'SELECT value, updated_at FROM system_state WHERE key = ?',
    ['last_phase']
  );

  let persistedData = null;
  if (persisted) {
    try {
      persistedData = JSON.parse(persisted.value);
    } catch (e) {
      console.warn('[BELL] Could not parse persisted phase, starting fresh');
    }
  }

  if (persistedData && persistedData.phase !== currentPhase.phase) {
    // Missed transition detected
    console.warn(`[BELL] Missed transition: ${persistedData.phase} → ${currentPhase.phase}`);
    console.warn(`[BELL] Last phase was ${persistedData.phase} at ${new Date(persisted.updated_at).toISOString()}`);

    // Log the missed transition
    db.run(`
      INSERT INTO events (type, source, detail, created_at)
      VALUES (?, ?, ?, ?)
    `, [
      'missed_phase_transition',
      'bell',
      JSON.stringify({
        from: persistedData.phase,
        to: currentPhase.phase,
        lastSeen: persisted.updated_at,
        detectedAt: now
      }),
      now
    ]);
  }

  // Seed lastPhase — do NOT emit transition
  lastPhase = currentPhase.phase;
  lastPhaseTimestamp = now;

  // Persist current phase
  persistPhase(currentPhase.phase, now);

  // Emit initial event — listeners decide what to do
  eventBus.emit('phase:initial', {
    phase: currentPhase.phase,
    timestamp: now,
    session: currentPhase.session,
    missedTransition: persistedData ? persistedData.phase !== currentPhase.phase : false,
    previousPhase: persistedData?.phase || null
  });

  console.log(`[BELL] Phase initialized: ${currentPhase.phase}`);
}

/**
 * Check for phase change on every tick.
 * Emits transition events only when phase actually changes.
 */
function emitPhaseIfChanged(currentPhase) {
  if (currentPhase.phase !== lastPhase) {
    const oldPhase = lastPhase;
    const now = clock.now();

    lastPhase = currentPhase.phase;
    lastPhaseTimestamp = now;

    // Persist for restart detection
    persistPhase(currentPhase.phase, now);

    // Emit transition event
    eventBus.emit(`phase:${currentPhase.phase}`, {
      previousPhase: oldPhase,
      timestamp: now,
      session: currentPhase.session,
      isTransition: true  // Distinguishes from initial
    });

    console.log(`[BELL] Phase transition: ${oldPhase} → ${currentPhase.phase}`);
  }
}

function persistPhase(phase, timestamp) {
  // system_state schema: key TEXT, value TEXT, updated_at INTEGER
  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, ['last_phase', JSON.stringify({ phase }), timestamp]);
}
```

#### Handler for phase:initial

```javascript
eventBus.on('phase:initial', async (event) => {
  const { phase, missedTransition, previousPhase } = event;

  // If we're in a trading phase, start subscriptions
  if (phase === 'openingDrive' || phase === 'midday' || phase === 'powerHour') {
    console.log(`[STARTUP] Starting mid-session (${phase}), starting bar subscriptions`);
    await handleSessionOpen(supervisors);
  }

  // If we missed the openingDrive transition, log it prominently
  if (missedTransition && previousPhase === 'preOpen' && phase !== 'preOpen') {
    console.warn(`[STARTUP] Missed market open while down — catching up`);
  }
});
```

**Exit Criteria for 1.3:**
- [ ] Startup mid-session emits `phase:initial`, NOT a phase transition
- [ ] `phase:initial` includes `missedTransition` flag
- [ ] Missed transitions are logged to events table
- [ ] Verified by starting during regular hours and confirming no transition event fires
- [ ] A restart at 09:35 detects that openingDrive was entered while down and starts bar subscriptions

### 1.4 Testing Checklist for Phase 1

**Before starting:**
- [ ] `MIDAS_NO_TRADE=true` verified at adapter boundary
- [ ] `IBKR_LIVE_ENABLED=false` verified
- [ ] All strategy instances disabled
- [ ] Record current `SELECT COUNT(*) FROM orders`

**Tier 1 verification (GATE for Tier 2):**
- [ ] Scheduler starts without error
- [ ] Tick loop fires every 1 second
- [ ] Bell correctly identifies current market phase
- [ ] **Startup emits `phase:initial`, NOT a transition** (Item 3 fix)
- [ ] Phase transitions emit `phase:<name>` events (not on startup)
- [ ] Missed transitions logged to events table with `missedTransition` flag
- [ ] Phase emission driven by scheduler tick in start-scheduler.js (Item 4 fix)
- [ ] Tier 1 handlers (6) fire on schedule and complete without error
- [ ] Each Tier 1 handler verified individually
- [ ] A restart at 09:35 catches up by starting bar subscriptions

**After Tier 1:**
- [ ] Due tasks execute at scheduled times
- [ ] Missed tasks follow catch-up policy
- [ ] `reduce_only` policy escalates trading mode

**Safety (MANDATORY):**
- [ ] **Zero orders submitted** — `SELECT COUNT(*) FROM orders` unchanged

---

## Phase 2: IBKR Event Response System

**Goal:** Make MIDAS respond to IBKR messages by wiring the Event Dispatcher.

### 2.1 Current Event Dispatcher Architecture

**CORRECTION (v1.1):** The Event Dispatcher IS properly used by `ConnectionSupervisor`:

```javascript
// In connection-supervisor.js line 282:
dispatcher.registerIBKRListeners(this.accountId, this.ib);

// In connection-supervisor.js line 315:
dispatcher.on(this.accountId, EventType.CONNECTED, handleConnected);
```

The Event Dispatcher (`src/broker/event-dispatcher.js`) defines 30+ event types:
- **IS initialized** by ConnectionSupervisor (not ibkr-connection.js)
- **HAS handlers** for connection events in ConnectionSupervisor
- **MISSING handlers** for market data routing to bar-store

**Defined Event Types:**
```javascript
const EventType = {
  // Connection
  CONNECTED, DISCONNECTED, RECONNECTING, RECONNECT_FAILED,

  // API Readiness
  READY, SERVER, MANAGED_ACCOUNTS, NEXT_VALID_ID,

  // Account Data
  ACCOUNT_SUMMARY, ACCOUNT_UPDATE, POSITION, POSITION_END,

  // Orders
  ORDER_STATUS, OPEN_ORDER, EXEC_DETAILS, COMMISSION_REPORT,

  // Market Data
  TICK_PRICE, TICK_SIZE, REALTIME_BAR, HISTORICAL_DATA,
  HISTORICAL_DATA_UPDATE, MARKET_DATA_TYPE,

  // Health
  HEARTBEAT, FARM_STATUS, ERROR, CURRENT_TIME
};
```

### 2.2 Critical IBKR Message Codes

**These codes require IMMEDIATE response:**

| Code | Meaning | MIDAS Response |
|------|---------|----------------|
| **1100** | Connection LOST | HALT trading immediately |
| **1101** | Connection restored, DATA LOST | Resubscribe ALL, reconcile, STAY HALTED |
| **1102** | Connection restored, data OK | Verify subscriptions, may resume |
| **2103** | Market data farm broken | HALT trading |
| **2104** | Market data farm OK | Log only, can trade |
| **2105** | Historical data farm broken | Block backfills |
| **2106** | Historical data farm OK | Resume backfills |
| **2107** | HMDS data farm broken | Block historical data |
| **2108** | HMDS data farm OK | Resume historical |
| **103** | Duplicate order ID | HALT, investigate |
| **201** | Order rejected (margin) | Block instance, notify |
| **203** | No trading permission | HALT trading |

### 2.3 Event Response Matrix

**What MIDAS should DO when each event arrives:**

#### Connection Events

| Event | Response |
|-------|----------|
| `connected` | Log, update state store, request positions/orders |
| `disconnected` | HALT trading, update state, start reconnect |
| `nextValidId` | Store order ID, mark connection READY if managedAccounts also received |
| `managedAccounts` | Store account ID, verify paper account, mark READY |
| `error(1100)` | HALT trading, clear subscriptions, await 1101/1102 |
| `error(1101)` | Resubscribe ALL bars, reconcile positions, STAY HALTED |
| `error(1102)` | Verify subscriptions, run quick reconcile, may resume |

#### Market Data Events

| Event | Response |
|-------|----------|
| `historicalData` | Route to bar-store, track backfill progress |
| `historicalDataEnd` | Mark backfill complete, can start live updates |
| `historicalDataUpdate` | Route to bar-store (live bar update) |
| `realtimeBar` | Route to bar-store (5-second bars) |
| `tickPrice` | Update last price, detect staleness |
| `marketDataType` | Record data type (live/delayed/frozen) |

#### Order Events

| Event | Response |
|-------|----------|
| `orderStatus` | Update local order state, detect fills |
| `openOrder` | Verify matches local state |
| `execDetails` | Record fill, register position expectation |
| `commissionReport` | Record commission for P&L |

#### Position Events

| Event | Response |
|-------|----------|
| `position` | Store in account state, compare to local |
| `positionEnd` | Run position reconciliation |

### 2.4 Implementation: Event Handler Modules

Each response area gets its own handler module:

**File:** `src/handlers/connection-handler.js`
```javascript
function handleConnected(event) {
  stateStore.update(NAMESPACES.IBKR, { connected: true });
  // Request startup data
}

function handleError(event) {
  const { code } = event;
  if (code === 1100) {
    tradingModes.raiseCause({ causeKey: 'connection:lost', mode: 'halt' });
    subscriptionManager.markAllLost();
  } else if (code === 1101) {
    // Data lost - must resubscribe
    subscriptionManager.resubscribeAll();
    reconciler.runQuickCheck();
  } else if (code === 1102) {
    // Data maintained - verify
    subscriptionManager.verifyAll();
    tradingModes.clearCause({ causeKey: 'connection:lost' });
  }
}
```

**File:** `src/handlers/market-data-handler.js`
```javascript
function handleHistoricalData(event) {
  const { reqId, bar } = event;
  const subscription = subscriptionManager.getByReqId(reqId);
  if (subscription) {
    barStore.ingestBar({
      symbol: subscription.symbol,
      timeframe: subscription.timeframe,
      ...bar
    });
  }
}

function handleHistoricalDataUpdate(event) {
  // Live bar update - same as historicalData
  handleHistoricalData(event);
}
```

**File:** `src/handlers/order-handler.js`
```javascript
function handleExecDetails(event) {
  const { execution, contract } = event;

  // Record fill
  fills.record({
    orderId: execution.orderId,
    symbol: contract.symbol,
    quantity: execution.shares,
    price: execution.price,
    time: execution.time
  });

  // Register expectation for reconciler
  expectations.registerFillExpectation({
    accountId: event.accountId,
    symbol: contract.symbol,
    conId: contract.conId,
    action: execution.side,
    quantity: execution.shares
  });
}
```

### 2.5 Wiring Event Dispatcher to Handlers

**CORRECTION (v1.1):** Event handlers are PER-ACCOUNT using `dispatcher.on(accountId, ...)`.

**File:** `src/startup/wire-event-handlers.js` (NEW - but simpler than originally planned)

```javascript
const { dispatcher, EventType } = require('../broker/event-dispatcher');
const subscriptionManager = require('../data/subscription-manager');

/**
 * Wire market data event handlers for an account.
 *
 * NOTE: Connection events are ALREADY handled by ConnectionSupervisor.
 * NOTE: Order events are ALREADY handled by SessionRunner.
 * We only need to add market data routing here.
 */
function wireMarketDataHandlers(accountId) {
  // Historical data → subscription-manager (which routes to bar-store)
  dispatcher.on(accountId, EventType.HISTORICAL_DATA, (event) => {
    subscriptionManager.handleBar(event.reqId, event.bar);
  });

  dispatcher.on(accountId, EventType.HISTORICAL_DATA_UPDATE, (event) => {
    subscriptionManager.handleBar(event.reqId, event.bar);
  });

  dispatcher.on(accountId, EventType.HISTORICAL_DATA_END, (event) => {
    subscriptionManager.handleHistoricalDataEnd(event.reqId);
  });

  dispatcher.on(accountId, EventType.ERROR, (event) => {
    // Only handle data-related errors, connection errors handled by supervisor
    if (event.reqId > 0) {
      subscriptionManager.handleError(event.reqId, event.code, event.error);
    }
  });

  console.log(`[STARTUP] Market data handlers wired for ${accountId}`);
}

module.exports = { wireMarketDataHandlers };
```

**What's ALREADY handled elsewhere:**

| Event Category | Handler Location |
|----------------|------------------|
| Connection (connected, disconnected, error 1100/1101/1102) | `connection-supervisor.js` |
| Order (orderStatus, execDetails, openOrder) | `session-runner.js` |
| Market Data Type | `session-runner.js` |
| Real-time Bars | `session-runner.js` |
| Farm Health | `farm-health.js` via `connection-supervisor.js` |

### 2.6 Gateway Restart Window Handling

**Estimated time:** 2h

A disconnect DURING a configured restart window is expected maintenance — not a failure.

**Behavior during restart windows:**

| Condition | Response |
|-----------|----------|
| Disconnect INSIDE daily window | Log as expected, NO alert, reconnect counter NOT incremented |
| Disconnect INSIDE cold restart window | Log as expected, alert "awaiting 2FA", reconnect counter NOT incremented |
| Disconnect OUTSIDE any window | Alert normally, reconnect counter increments |
| Gateway not returned by end of window | ALERT — missed recovery is a genuine problem |

**Implementation:**

```javascript
// In connection-supervisor.js or a new restart-window-handler.js

const gatewayConfig = require('../core/config').gateway;

function isInRestartWindow() {
  const now = clock.now();
  const localTime = new Date(now);

  // Check daily restart window
  const dailyStart = parseTime(gatewayConfig.daily_restart_time);
  const dailyEnd = dailyStart + (gatewayConfig.daily_restart_window_minutes * 60 * 1000);

  if (isTimeInWindow(localTime, dailyStart, dailyEnd)) {
    return { inWindow: true, type: 'daily', endsAt: dailyEnd };
  }

  // Check Sunday cold restart window
  if (localTime.getDay() === 0) {  // Sunday
    const coldStart = parseTime(gatewayConfig.cold_restart_time);
    const coldEnd = coldStart + (gatewayConfig.cold_restart_window_minutes * 60 * 1000);

    if (isTimeInWindow(localTime, coldStart, coldEnd)) {
      return { inWindow: true, type: 'cold', endsAt: coldEnd };
    }
  }

  return { inWindow: false };
}

function handleDisconnect(event) {
  const window = isInRestartWindow();

  if (window.inWindow) {
    log.info('Gateway disconnected during scheduled restart window', {
      windowType: window.type,
      endsAt: new Date(window.endsAt).toISOString()
    });

    // DO NOT increment reconnect counter
    // DO NOT alert
    // Health Dashboard shows "Scheduled restart" not "Disconnected"
    stateStore.update(NAMESPACES.IBKR, {
      status: 'scheduled_restart',
      restartType: window.type,
      expectedReturn: window.endsAt
    });

    // Schedule check for missed recovery
    scheduleWindowEndCheck(window.endsAt);
  } else {
    // Normal disconnect handling - alert and increment counter
    handleUnexpectedDisconnect(event);
  }
}
```

**Health Dashboard display:**

| State | Dashboard Shows |
|-------|-----------------|
| Normal disconnect | "Disconnected — reconnecting (attempt N)" |
| Daily restart window | "Scheduled restart — returning in ~2 min" |
| Cold restart window | "Awaiting 2FA — check phone" |
| Missed recovery | "ALERT: Gateway did not return from restart" |

**Exit Criteria for 2.6:**
- [ ] A disconnect inside the daily window logs as expected and does not alert
- [ ] A disconnect outside any window alerts normally
- [ ] Gateway not returning within the window DOES alert
- [ ] The reconnect counter is NOT incremented during expected windows
- [ ] Health Dashboard shows "Scheduled restart" during daily window
- [ ] Health Dashboard shows "Awaiting 2FA" during Sunday cold restart
- [ ] Verified by simulating a disconnect inside and outside a window

### 2.7 Testing Checklist for Phase 2

**Before starting:**
- [ ] `MIDAS_NO_TRADE=true` verified at adapter boundary
- [ ] Record current `SELECT COUNT(*) FROM orders`

**Functional:**
- [ ] Event dispatcher initialized with IBKR client
- [ ] All event handlers registered
- [ ] Code 1100 triggers HALT
- [ ] Code 1101 triggers resubscribe
- [ ] Code 1102 allows resume
- [ ] Farm status messages logged correctly
- [ ] Historical data routes to bar store
- [ ] Executions register expectations
- [ ] Position updates trigger reconciliation

**Safety (MANDATORY):**
- [ ] **Zero orders submitted** — `SELECT COUNT(*) FROM orders` unchanged

---

## Phase 3: Subscription Manager Hookup

**Goal:** Wire bar subscriptions to start on market open.

### 3.1 Current State

**CORRECTION (v1.1):** `subscription-manager.js` ALREADY has `init()` and handlers:

```javascript
// Already exists in subscription-manager.js:
function init({ requestHistoricalData, cancelHistoricalData })
function subscribe({ symbol, conId, instanceId, lookbackDays })
function handleBar(reqId, bar)
function handleHistoricalDataEnd(reqId)
function handleError(reqId, code, message)
function reestablishAll()
```

The subscription manager is never CALLED, but it doesn't need modification.

### 3.2 Required Wiring

#### A. Initialize with IBKR Callbacks via ConnectionSupervisor

**CORRECTION (v1.1):** Must use `ConnectionSupervisor.getApi()`, not `ibkr-connection`:

```javascript
const subscriptionManager = require('./data/subscription-manager');
const { ConnectionSupervisor } = require('./broker/connection-supervisor');

// After supervisor connects and is ready:
supervisor.on('ready', () => {
  const api = supervisor.getApi();

  subscriptionManager.init({
    requestHistoricalData: api.reqHistoricalData.bind(api),
    cancelHistoricalData: api.cancelHistoricalData.bind(api)
  });
});
```

#### B. Subscribe on Market Open

**In session_open task handler:**
```javascript
handlers['session_open'] = async (ctx) => {
  // Get watchlist
  const symbols = await getWatchlist();

  // Subscribe to each symbol
  for (const symbol of symbols) {
    await subscriptionManager.subscribe({
      symbol: symbol.symbol,
      conId: symbol.con_id,
      timeframe: '1m',
      lookbackDays: 5
    });
  }

  // NOTE: Trading gate NOT cleared in this plan (MIDAS_NO_TRADE=true)
  // In production: tradingModes.clearCause({ causeKey: 'market:closed' });

  console.log(`[SESSION] Market open - subscribed to ${symbols.length} symbols`);
};
```

#### C. Unsubscribe on Market Close

**In session_close task handler:**
```javascript
handlers['session_close'] = async (ctx) => {
  // Disable new entries
  tradingModes.raiseCause({
    causeKey: 'market:closed',
    mode: 'reduce_only'
  });

  // Keep subscriptions for EOD analysis but stop trading
  console.log('[SESSION] Market closed - trading disabled');
};
```

### 3.3 Watchlist Requirement

#### Why Watchlist, Not Just Instruments?

| Table | Purpose |
|-------|---------|
| `instruments` | Contracts MIDAS can **TRADE** (tick size, multiplier, shortable, hours) |
| `watchlist` | Symbols MIDAS **SUBSCRIBES to** — a superset of instruments |

**The distinction matters:** A strategy watching DIA to trade SPY needs DIA subscribed but never traded. The `instruments` table cannot express that relationship.

#### Table Definition

**File:** `migrations/330_add_watchlist.sql`

```sql
CREATE TABLE watchlist (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('watch', 'trade')),
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE(account_id, con_id)
);

CREATE INDEX idx_watchlist_account ON watchlist(account_id);
CREATE INDEX idx_watchlist_mode ON watchlist(mode);
```

#### Mode Semantics and Enforcement

| Mode | Subscribe to Data | Can Receive Orders |
|------|-------------------|-------------------|
| `watch` | Yes | **NO — ENFORCED** |
| `trade` | Yes | Yes (requires matching `instruments` row) |

**Constraints (ENFORCED, not conventional):**

1. **Watch-only protection:** A watchlist entry with `mode = 'watch'` CANNOT be routed an order. This is enforced at the order submission gate, not by convention.

2. **Trade validation:** A watchlist entry with `mode = 'trade'` but no matching `instruments` row **FAILS VALIDATION AT STARTUP**. The system will not proceed with an inconsistent configuration.

```javascript
// In orchestrator startup validation
function validateWatchlist() {
  const tradeSymbols = db.query(`
    SELECT w.symbol, w.con_id
    FROM watchlist w
    WHERE w.mode = 'trade'
      AND w.enabled = 1
      AND NOT EXISTS (
        SELECT 1 FROM instruments i WHERE i.con_id = w.con_id
      )
  `);

  if (tradeSymbols.length > 0) {
    throw new Error(
      `Watchlist validation failed: ${tradeSymbols.length} symbols marked 'trade' ` +
      `have no matching instruments row: ${tradeSymbols.map(s => s.symbol).join(', ')}`
    );
  }
}
```

**Exit Criteria:**
- [ ] Watchlist table created with mode column
- [ ] Watch-only symbols cannot receive orders (enforced test)
- [ ] Trade symbols without instruments row fail startup validation

### 3.4 Testing Checklist for Phase 3

**Before starting:**
- [ ] `MIDAS_NO_TRADE=true` verified at adapter boundary
- [ ] Record current `SELECT COUNT(*) FROM orders`

**Functional:**
- [ ] Subscription manager initialized with callbacks
- [ ] `session_open` task subscribes to watchlist
- [ ] Bars begin flowing after subscription
- [ ] `session_close` disables new trading
- [ ] Resubscribe works after 1101 disconnect
- [ ] Watch-only symbols reject order submission (enforced test)
- [ ] Trade symbols without instruments row fail startup validation

**Safety (MANDATORY):**
- [ ] **Zero orders submitted** — `SELECT COUNT(*) FROM orders` unchanged

---

## Phase 4: Session Runner Hookup

**Goal:** Enable 5-second real-time bars during trading hours.

### 4.1 Current State

**CORRECTION (v1.1):** `session-runner.js` is WELL-DESIGNED and already:
- Registers with event dispatcher using per-account pattern (line 113)
- Handles REALTIME_BAR, ORDER_STATUS, EXEC_DETAILS, OPEN_ORDER
- Has init() for components (marketDataGate, snapshotManager, pipeline, orderManager)
- Has start() that takes IBKR callback functions
- Has stop() for cleanup

Just needs to be INSTANTIATED and STARTED.

### 4.2 Integration

**CORRECTION (v1.1):** Must use ConnectionSupervisor.getApi() for IBKR methods.

**CORRECTION (v1.4):** SessionRunner is PER-ACCOUNT, not a singleton. With paper and live accounts, there are two runners.

```javascript
const { SessionRunner } = require('./trading/session-runner');
const { MarketDataGate } = require('./trading/market-data-gate');
const { SnapshotQuoteManager } = require('./trading/snapshot-quote');

// ═══════════════════════════════════════════════════════════════════════════
// SESSION RUNNER REGISTRY — one runner per enabled account
// ═══════════════════════════════════════════════════════════════════════════

const sessionRunners = new Map();  // accountId -> SessionRunner

/**
 * Create session runners for all enabled accounts.
 * Called during orchestrator startup.
 */
function createSessionRunners(accounts, getWatchlist) {
  for (const account of accounts) {
    const watchlist = getWatchlist(account.id);

    const runner = new SessionRunner({
      accountId: account.id,
      symbols: watchlist,
      barSizeSeconds: 5
    });

    // Initialize with components — NO PIPELINE in Phase 4
    // Pipeline wiring is Phase 4.5 (dry-run) then Phase 2+ (live)
    runner.init({
      marketDataGate: new MarketDataGate({ accountId: account.id }),
      snapshotManager: new SnapshotQuoteManager({ accountId: account.id }),
      pipeline: null,      // Intentionally null — see Phase 4.5
      orderManager: null   // Intentionally null — see Phase 4.5
    });

    sessionRunners.set(account.id, runner);
  }
}

// Track deferred starts per account
const deferredStarts = new Map();  // accountId -> { timeout, registered }

/**
 * Start ALL session runners on market open.
 *
 * CORRECTION (v1.4 - Item 5): Connection-aware with deferred retry.
 *
 * If a Gateway isn't ready at 09:30 (restarting, reconnecting, 2FA pending),
 * we DEFER the start and retry when the connection reaches ready.
 * Without this, a transient connection issue loses the whole trading day.
 */
async function handleSessionOpen(supervisors) {
  for (const [accountId, runner] of sessionRunners) {
    await startRunnerFor(accountId, supervisors);
  }
}

async function startRunnerFor(accountId, supervisors) {
  const runner = sessionRunners.get(accountId);
  const supervisor = supervisors.get(accountId);

  if (!supervisor) {
    console.error(`[SESSION] No supervisor for ${accountId}`);
    return;
  }

  if (!supervisor.isReady()) {
    // ═══════════════════════════════════════════════════════════════════════
    // CONNECTION NOT READY — DEFER AND RETRY
    // ═══════════════════════════════════════════════════════════════════════

    console.warn(`[SESSION] session_open: ${accountId} not ready, deferring`, {
      state: supervisor.getState()
    });

    // Raise account-scoped mode cause (visible in UI)
    tradingModes.raiseCause({
      causeKey: `session_open_deferred:${accountId}`,
      mode: 'reduce_only',
      sourceModule: 'session-runner-registry',
      detail: `Connection not ready at market open for ${accountId}`,
      clearCondition: 'Connection reaches ready and session starts'
    });

    // Register one-time listener for when connection becomes ready
    if (!deferredStarts.has(accountId)) {
      supervisor.once('ready', async () => {
        console.log(`[SESSION] ${accountId} now ready, starting deferred session`);

        // Clear the mode cause
        tradingModes.clearCause({
          causeKey: `session_open_deferred:${accountId}`,
          clearedBy: 'session-runner-registry',
          reason: 'Connection reached ready'
        });

        // Start the runner
        await startRunnerFor(accountId, supervisors);

        // Clear deferred tracking
        deferredStarts.delete(accountId);
      });

      // Set a timeout — if deferred too long, alert before session ends
      const timeoutMs = 2 * 60 * 60 * 1000;  // 2 hours
      const timeout = setTimeout(() => {
        if (deferredStarts.has(accountId)) {
          console.error(`[SESSION] ALERT: ${accountId} still deferred after 2 hours`);

          // Escalate the cause
          tradingModes.raiseCause({
            causeKey: `session_open_deferred_alert:${accountId}`,
            mode: 'halt',
            sourceModule: 'session-runner-registry',
            detail: `Account ${accountId} never connected after market open`,
            clearCondition: 'Manual intervention'
          });
        }
      }, timeoutMs);

      deferredStarts.set(accountId, { timeout, registered: clock.now() });
    }

    return;  // Don't start now — will be started when ready
  }

  // ═══════════════════════════════════════════════════════════════════════
  // CONNECTION READY — START RUNNER
  // ═══════════════════════════════════════════════════════════════════════

  const api = supervisor.getApi();
  await runner.start({
    requestRealTimeBars: api.reqRealTimeBars.bind(api),
    requestMktData: api.reqMktData.bind(api),
    requestMarketDataType: api.reqMarketDataType.bind(api)
  });

  console.log(`[SESSION] Started runner for ${accountId}`);
}

/**
 * Stop ALL session runners on market close.
 */
function handleSessionClose(supervisors) {
  for (const [accountId, runner] of sessionRunners) {
    const supervisor = supervisors.get(accountId);

    if (!supervisor) continue;

    const api = supervisor.getApi();
    runner.stop({
      cancelRealTimeBars: api.cancelRealTimeBars.bind(api),
      cancelMktData: api.cancelMktData.bind(api)
    });
  }
}

/**
 * Get runner for an account.
 */
function getRunner(accountId) {
  return sessionRunners.get(accountId);
}

module.exports = {
  createSessionRunners,
  handleSessionOpen,
  handleSessionClose,
  getRunner
};
```

**Exit Criteria for 4.2:**
- [ ] One SessionRunner per enabled account
- [ ] `sessionRunners.size === accounts.length`
- [ ] `session_open` starts every enabled account's runner
- [ ] Verified with two accounts configured

**Exit Criteria for 4.2 — Deferred Start (Item 5):**
- [ ] `session_open` with disconnected Gateway DEFERS (does not fail)
- [ ] Deferral raises account-scoped `session_open_deferred:<accountId>` cause
- [ ] Cause is visible in Health Dashboard
- [ ] When Gateway reconnects, deferred session starts automatically
- [ ] Cause is cleared when session starts
- [ ] Verified by: stop Gateway, fire session_open, restart Gateway, confirm bars start
- [ ] A deferral not satisfied within 2 hours escalates to `halt` mode

### 4.3 Testing Checklist for Phase 4

**Before starting:**
- [ ] `MIDAS_NO_TRADE=true` verified at adapter boundary
- [ ] Record current `SELECT COUNT(*) FROM orders`

**Functional:**
- [ ] SessionRunner instantiated **per account** (not singleton)
- [ ] `sessionRunners.size === enabledAccounts.length`
- [ ] SessionRunner.init() called with components (pipeline: null, orderManager: null)
- [ ] `session_open` starts **every** enabled account's runner
- [ ] 5-second real-time bars flowing during session (both accounts)
- [ ] `session_close` stops **every** enabled account's runner
- [ ] Real-time bar subscriptions cleaned up on stop
- [ ] Verified with two accounts configured

**Deferred Start (Item 5):**
- [ ] `session_open` with disconnected Gateway DEFERS and retries on ready
- [ ] Deferral raises account-scoped mode cause, visible in UI
- [ ] Verified by stopping Gateway, firing session_open, restarting Gateway
- [ ] Bars start after Gateway reconnects
- [ ] A deferral that is never satisfied alerts before session ends

**Bar Reception Verification (1-minute test):**
- [ ] Bars arrive and are handled without exception
- [ ] Verified over a full minute — **12 bars minimum**
- [ ] `sessionRunner.metrics.barsReceived >= 12` after 1 minute
- [ ] `sessionRunner.metrics.evaluations === 0` (confirms pipeline correctly absent, not silently failing)

**Safety (MANDATORY):**
- [ ] **Zero orders submitted** — `SELECT COUNT(*) FROM orders` unchanged

---

## Phase 4.5: Full Pipeline with MIDAS_NO_TRADE Guard

**Goal:** Wire ALL seven pipeline stages with REAL implementations. Safety comes from MIDAS_NO_TRADE rejection at the adapter boundary — not from substitute components.

### 4.5.0 Rationale

The signal pipeline is the largest never-executed surface in the system. We exercise it with REAL implementations end-to-end. The no-trade guard at the adapter boundary prevents actual submission.

**Why not a dry-run adapter?**

A dry-run adapter violates the GOVERNING PRINCIPLE: "BUILD WHAT WILL BE USEFUL LONG-TERM." A substitute component:
- Creates a file that is deleted after this plan
- Tests a path that is NOT the production path
- Misses bugs in the real Stage 7 wiring

The MIDAS_NO_TRADE guard is permanent infrastructure. It is the PRODUCTION safety mechanism for "do not trade" scenarios. Using it here means we test the REAL path with the REAL safety mechanism.

### 4.5.1 Pipeline Architecture

The signal-pipeline.js has 7 stages:

| Stage | Module | What It Does | Touches Broker? |
|-------|--------|--------------|-----------------|
| 1 | contextBuilder | Assembles bars, position, account state | No |
| 2 | signalSource | Emits normalized target (-1.0 to +1.0) | No |
| 3 | riskGate | Checks trading mode, limits | No |
| 4 | positionSizer | Converts target to shares | No |
| 5 | intentTranslator | Handles flat→long transitions | No |
| 6 | orderBuilder | Constructs bracket order | No |
| 7 | orderManager | Journals, submits, tracks | **YES (blocked)** |

**All seven stages use REAL implementations.** Stage 7 attempts to submit but is blocked by the no-trade guard at the adapter boundary.

### 4.5.2 The Rejection Path

When MIDAS_NO_TRADE=true, the order path proceeds as follows:

```
signalPipeline.evaluate()
  → contextBuilder.build()      // Real
  → signalSource.evaluate()     // Real
  → riskGate.check()            // Real
  → positionSizer.size()        // Real
  → intentTranslator.translate() // Real
  → orderBuilder.build()        // Real
  → orderManager.submit()       // Real — journals, reserves, enqueues
    → pacer.enqueue()           // Real — rate limiter
      → ibkrOrderAdapter.submit() // BLOCKED by no-trade guard
        → THROWS NoTradeError
    → pacer catches NoTradeError
    → pacer calls orderManager.handleRejection()
    → handleRejection() updates journal, releases reservation
  → Pipeline logs "blocked_no_trade" outcome
  → Evaluation continues to next bar
```

**Critical:** The rejection path MUST clean up properly:
- Journal entry marked rejected, NOT left in_flight
- Exposure reservation released, NOT orphaned
- Order row marked rejected, NOT left pending

### 4.5.3 Wiring

```javascript
const signalPipeline = require('../pipeline/signal-pipeline');
const contextBuilder = require('../pipeline/context-builder');
const signalSource = require('../strategies/control/assay');
const riskGate = require('../pipeline/risk-gate');
const positionSizer = require('../pipeline/position-sizer');
const intentTranslator = require('../pipeline/intent-translator');
const orderBuilder = require('../pipeline/order-builder');
const orderManager = require('../orders/order-manager');  // ← REAL

// ALL SEVEN stages with REAL implementations
signalPipeline.init({
  instanceId: 'control-main',
  contextBuilder,
  signalSource,
  riskGate,
  positionSizer,
  intentTranslator,
  orderBuilder,
  orderManager  // ← REAL, not a substitute
});
```

### 4.5.4 Exit Criteria

- [x] All seven stages wired with REAL implementations. No substitutes. (`test/phase-overnight/control-e2e.test.js`; overnight 2026-12-21)
- [x] `decision_log` shows a complete chain through order construction (`test/phase-overnight/control-e2e.test.js`)
- [x] The real order manager journals, generates a client order ID, and builds the bracket (`test/phase-overnight/order-gateway.test.js`, `test/phase-overnight/control-e2e.test.js`)
- [x] The adapter rejects submission, logged with `MIDAS_NO_TRADE` as reason (`test/phase-overnight/order-gateway.test.js`)
- [x] Zero rows in `orders` with a broker order ID (`test/phase-overnight/order-gateway.test.js`)
- [x] Journal rows do NOT remain `in_flight` after rejection (`test/phase-overnight/order-gateway.test.js`)
- [ ] Zero orphaned exposure reservations after 10 rejected signals — checked for one rejection only; the pipeline does not create reservations yet
- [ ] The evaluation loop continues normally after rejection — 12 consecutive bars
- [ ] **No-trade guard test passes** — `test/constraints/no-trade-guard.test.js` does not exist in the repo. The same checks are in `test/phase-overnight/order-gateway.test.js` (MIDAS_NO_TRADE section).

---

## Phase 5: Startup Orchestrator

**Goal:** Single entry point that wires everything together.

### 5.0 Startup Sequence (EXPLICIT ORDER)

**CORRECTION (v1.4 - Item 6):** Order matters. If the scheduler starts before the Bell has a session provider, phase detection fails. If tasks fire before connections are ready, they error.

**The sequence:**

| Step | Action | Failure Mode |
|------|--------|--------------|
| 1 | Load and validate config | **FAIL FAST** — refuse to start |
| 2 | Open database, run migrations | **FAIL FAST** — refuse to start |
| 3 | Initialize State Store | **FAIL FAST** — refuse to start |
| 4 | Start ConnectionSupervisor per account | Non-blocking; supervisor retries |
| 5 | Wait for ≥1 connection ready, OR timeout | Timeout → continue degraded |
| 6 | Fetch contract details, wire session-provider into Bell | Requires connection |
| 7 | Start scheduler (phase emission begins) | Bell needs provider FIRST |
| 8 | Emit `phase:initial` | Not a transition |
| 9 | Run initial reconciliation | Requires connection |
| 10 | Enable trading gate ONLY if reconciliation passes | Fail-closed |

**Critical constraints:**
- Steps 1-3 are **fail-fast**: any error aborts startup, Express continues serving Health Dashboard
- Step 4 does NOT block — supervisors handle reconnection internally
- Step 5 waits up to 30 seconds for at least one connection; if none, continue in degraded mode
- Step 6 REQUIRES a connection — if all failed in step 5, Bell uses fallback session times
- Step 7 MUST come AFTER step 6 — the scheduler tick calls `bell.getPhase()` which needs the provider
- Trading gate stays DOWN until step 10 completes successfully

### 5.1 Orchestrator Structure

**CORRECTION (v1.1):** Use ConnectionSupervisor (Phase 4), not ibkr-connection (Phase 0).

**File:** `src/startup/orchestrator.js`

```javascript
const { ConnectionSupervisor } = require('../broker/connection-supervisor');
const { createIBKRProvider } = require('../broker/ibkr-session-provider');
const subscriptionManager = require('../data/subscription-manager');
const { wireMarketDataHandlers } = require('./wire-event-handlers');
const bell = require('../scheduler/bell');
const clock = require('../core/clock');
const stateStore = require('../core/state-store');
const accountRegistry = require('../core/account-registry');
const tradingModes = require('../safety/trading-modes');
const reconciler = require('../safety/reconciler');
const config = require('../core/config');
const log = require('../core/logger');

// Per-account supervisors
const supervisors = new Map();

async function startup() {
  log.info('[STARTUP] MIDAS V2 starting...');

  // ═══════════════════════════════════════════════════════════
  // STEP 1: Load and Validate Config
  // ═══════════════════════════════════════════════════════════
  // FAIL FAST if config is invalid
  config.validate();  // throws on invalid config
  log.info('[STARTUP] Step 1: Config validated');

  // ═══════════════════════════════════════════════════════════
  // STEP 2-3: Database and State Store (already done by app.js)
  // ═══════════════════════════════════════════════════════════
  // Database is initialized by app.js before Express starts
  // State store initialized here
  stateStore.init();
  log.info('[STARTUP] Step 2-3: Database and state store ready');

  // ═══════════════════════════════════════════════════════════
  // STEP 4: Start ConnectionSupervisors (non-blocking)
  // ═══════════════════════════════════════════════════════════
  const accounts = accountRegistry.getEnabled();
  const connectionPromises = [];

  for (const account of accounts) {
    const supervisor = new ConnectionSupervisor(account);
    supervisors.set(account.id, supervisor);

    // Wire market data handlers for this account
    wireMarketDataHandlers(account.id);

    // Connect (non-blocking — supervisor handles reconnection)
    const connectPromise = supervisor.connect().catch(err => {
      log.warn(`[STARTUP] ${account.id} initial connect failed, will retry`, {
        error: err.message
      });
      return null;  // Don't reject the Promise.race
    });

    connectionPromises.push({ accountId: account.id, promise: connectPromise, supervisor });
  }

  log.info(`[STARTUP] Step 4: Started ${accounts.length} connection supervisor(s)`);

  // ═══════════════════════════════════════════════════════════
  // STEP 5: Wait for at least one connection ready (with timeout)
  // ═══════════════════════════════════════════════════════════
  const CONNECTION_TIMEOUT_MS = 30000;  // 30 seconds
  let atLeastOneReady = false;

  const readyPromises = connectionPromises.map(({ accountId, supervisor }) =>
    new Promise(resolve => {
      supervisor.once('ready', () => {
        log.info(`[STARTUP] ${accountId} connected and ready`);
        resolve(accountId);
      });
    })
  );

  const timeoutPromise = new Promise(resolve =>
    setTimeout(() => resolve('timeout'), CONNECTION_TIMEOUT_MS)
  );

  const firstReady = await Promise.race([...readyPromises, timeoutPromise]);

  if (firstReady === 'timeout') {
    // v1.6: Check if we're in a Gateway restart window
    const restartWindow = isInRestartWindow();

    if (restartWindow.inWindow) {
      // This is expected — Gateway is restarting on schedule
      log.info('[STARTUP] Step 5: No connections ready — Gateway restart window active', {
        windowType: restartWindow.type,
        expectedReturn: new Date(restartWindow.endsAt).toISOString()
      });

      stateStore.update(NAMESPACES.GATEWAY, {
        status: 'scheduled_restart',
        restartType: restartWindow.type,
        expectedReturn: restartWindow.endsAt
      });

      // Still raise a cause, but with different messaging
      tradingModes.raiseCause({
        causeKey: 'startup:gateway_restart',
        mode: 'reduce_only',
        sourceModule: 'orchestrator',
        detail: `Gateway restart in progress (${restartWindow.type})`,
        clearCondition: 'Gateway returns from restart'
      });
    } else {
      // v1.6: Check for dialog-blocked condition
      // TCP connected but nextValidId never received = likely blocking dialog
      const dialogBlocked = connectionPromises.some(({ supervisor }) =>
        supervisor.isTcpConnected() && !supervisor.isApiReady()
      );

      if (dialogBlocked) {
        // This is the exact signature of AcceptNonBrokerageAccountWarning not set
        log.error('[STARTUP] Step 5: Connected to Gateway but readiness gate timed out. ' +
          'A Gateway dialog may be blocking API access. Check AcceptNonBrokerageAccountWarning ' +
          'in the IBC config, and look at the Gateway window for a waiting dialog.');

        stateStore.update(NAMESPACES.GATEWAY, {
          status: 'dialog_blocked',
          diagnostic: 'TCP connected but API readiness never received'
        });

        tradingModes.raiseCause({
          causeKey: 'startup:dialog_blocked',
          mode: 'reduce_only',
          sourceModule: 'orchestrator',
          detail: 'Gateway connected at TCP level but API not ready. Check AcceptNonBrokerageAccountWarning.',
          clearCondition: 'Dismiss Gateway dialog and reconnect'
        });
      } else {
        // Genuine connection failure — not during a restart window
        log.warn('[STARTUP] Step 5: No connections ready within 30s, continuing degraded');
        tradingModes.raiseCause({
          causeKey: 'startup:no_connections',
          mode: 'reduce_only',
          sourceModule: 'orchestrator',
          detail: 'No IBKR connections ready at startup',
          clearCondition: 'At least one connection reaches ready'
        });
      }
    }
  } else {
    atLeastOneReady = true;
    log.info(`[STARTUP] Step 5: At least one connection ready (${firstReady})`);
  }

  // ═══════════════════════════════════════════════════════════
  // STEP 6: Wire session provider into Bell
  // ═══════════════════════════════════════════════════════════
  // Session provider uses IBKR contract details if available,
  // otherwise falls back to standard US equity hours
  const sessionProvider = createIBKRProvider();
  bell.injectProvider(sessionProvider);
  log.info('[STARTUP] Step 6: Session provider injected into Bell');

  // ═══════════════════════════════════════════════════════════
  // STEP 7: Start Scheduler (phase emission begins)
  // ═══════════════════════════════════════════════════════════
  // CRITICAL: Bell MUST have provider before scheduler starts
  await startScheduler();
  log.info('[STARTUP] Step 7: Scheduler started');

  // ═══════════════════════════════════════════════════════════
  // STEP 8: Emit phase:initial
  // ═══════════════════════════════════════════════════════════
  // Handled by startScheduler() calling initPhaseTracking()
  log.info('[STARTUP] Step 8: phase:initial emitted');

  // ═══════════════════════════════════════════════════════════
  // STEP 9: Initial Reconciliation
  // ═══════════════════════════════════════════════════════════
  if (atLeastOneReady) {
    const reconResult = await reconciler.runInitialCheck();
    if (!reconResult.passed) {
      log.error('[STARTUP] Step 9: Reconciliation FAILED', reconResult);
      tradingModes.raiseCause({
        causeKey: 'startup:reconciliation_failed',
        mode: 'reduce_only',
        sourceModule: 'orchestrator',
        detail: `Reconciliation failed: ${reconResult.reason}`,
        clearCondition: 'Reconciliation passes'
      });
    } else {
      log.info('[STARTUP] Step 9: Reconciliation passed');
    }
  } else {
    log.warn('[STARTUP] Step 9: Skipping reconciliation (no connections)');
  }

  // ═══════════════════════════════════════════════════════════
  // STEP 10: Trading Gate (NOT enabled in this plan)
  // ═══════════════════════════════════════════════════════════
  // Trading gate stays DOWN throughout MODULE_HOOKUP
  // This step is here to document the full production sequence
  log.info('[STARTUP] Step 10: Trading gate remains DOWN (MIDAS_NO_TRADE=true)');

  // ═══════════════════════════════════════════════════════════
  // STARTUP COMPLETE
  // ═══════════════════════════════════════════════════════════
  log.info('[STARTUP] MIDAS V2 operational');
  log.info(`[STARTUP] Managing ${accounts.length} account(s)`);
}

/**
 * Get supervisor for an account.
 */
function getSupervisor(accountId) {
  return supervisors.get(accountId);
}

module.exports = { startup, getSupervisor };
```

### 5.1.1 Subsystems Option

The orchestrator accepts an optional `subsystems` parameter for partial startup. This is permanent infrastructure for debugging and testing specific components.

```javascript
/**
 * Startup with specific subsystems only.
 *
 * @param {Object} options
 * @param {string[]} [options.subsystems] - Subsystems to start. All if omitted.
 *   Available: 'connections', 'scheduler', 'session-runner', 'reconciler'
 * @param {string[]} [options.accounts] - Specific account IDs. All enabled if omitted.
 */
async function startup(options = {}) {
  const subsystems = options.subsystems || ['connections', 'scheduler', 'session-runner', 'reconciler'];
  const accountFilter = options.accounts;

  log.info('[STARTUP] MIDAS V2 starting...', {
    subsystems,
    accountFilter: accountFilter || 'all'
  });

  // Steps 1-3 always run (config, database, state store)
  config.validate();
  stateStore.init();

  // Step 4-5: connections (conditional)
  if (subsystems.includes('connections')) {
    const accounts = accountFilter
      ? accountRegistry.getEnabled().filter(a => accountFilter.includes(a.id))
      : accountRegistry.getEnabled();

    for (const account of accounts) {
      const supervisor = new ConnectionSupervisor(account);
      supervisors.set(account.id, supervisor);
      wireMarketDataHandlers(account.id);
      supervisor.connect().catch(err => {
        log.warn(`${account.id} connect failed`, { error: err.message });
      });
    }

    // Wait for connection if needed by other subsystems
    if (subsystems.includes('scheduler') || subsystems.includes('reconciler')) {
      await waitForConnection(30000);
    }
  }

  // Step 6-7: scheduler (conditional)
  if (subsystems.includes('scheduler')) {
    const sessionProvider = createIBKRProvider();
    bell.injectProvider(sessionProvider);
    await startScheduler();
  }

  // Step 9: reconciler (conditional)
  if (subsystems.includes('reconciler')) {
    await reconciler.runInitialCheck();
  }

  log.info('[STARTUP] Partial startup complete', { subsystems });
}
```

**Usage examples:**

```bash
# Test scheduler only (no connections, no trading)
MIDAS_SUBSYSTEMS=scheduler node app.js

# Test connections for a specific account
MIDAS_SUBSYSTEMS=connections MIDAS_ACCOUNTS=DU12345 node app.js

# Full startup (default)
node app.js
```

This replaces the need for a separate `scripts/start-subsystem.js` — the orchestrator itself handles partial startup.

### 5.2 Integration with app.js

**CORRECTION (v1.1):** app.js is a full Express application. Don't replace it - integrate.

**Current app.js (lines 223-237):**
```javascript
app.listen(PORT, () => {
  console.log(`MIDAS V2 (Phase 0) running on port ${PORT}`);

  // Start health data collection
  healthCollector.init();
  healthCollector.start(1000);

  // Connect to IBKR Gateway (WRONG MODULE)
  ibkrConnection.init();
  ibkrConnection.connect();
  console.log('IBKR connection service started');
});
```

**Updated app.js:**

**CRITICAL: Orchestrator failure MUST NOT kill Express.**

If a startup failure takes down Express, the Health Dashboard is unreachable at exactly the moment you need it to diagnose the failure.

```javascript
const orchestrator = require('./src/startup/orchestrator');
const tradingModes = require('./src/safety/trading-modes');
const log = require('./src/core/logger');

// Express starts FIRST and unconditionally
app.listen(PORT, () => {
  console.log(`MIDAS V2 running on port ${PORT}`);

  // Start health data collection
  healthCollector.init();
  healthCollector.start(1000);

  // Orchestrator runs AFTER Express is serving
  // Its failure is CONTAINED — Express KEEPS RUNNING
  orchestrator.startup()
    .then(() => {
      log.info('Trading system started');
    })
    .catch(err => {
      log.error('Orchestrator failed', { err: err.message, stack: err.stack });

      // Set system to reduce_only so Health Dashboard shows the failure
      tradingModes.raiseCause({
        causeKey: 'orchestrator_startup_failed',
        mode: 'reduce_only',
        sourceModule: 'app',
        detail: err.message,
        clearCondition: 'Manual intervention after fixing startup'
      });

      // Express KEEPS RUNNING — Health Dashboard remains reachable
    });
});
```

**Key Changes:**
1. Express starts FIRST (synchronous `app.listen`)
2. Orchestrator runs AFTER as a fire-and-forget promise
3. Orchestrator failure is CONTAINED — sets `reduce_only` mode, does NOT exit
4. Health Dashboard remains reachable to diagnose failures
5. Failure reason is visible in trading modes

**Exit Criteria for 5.2:**
- [ ] An orchestrator failure leaves Express serving
- [ ] The Health Dashboard is reachable after orchestrator failure
- [ ] Health Dashboard SHOWS the startup failure and its reason
- [ ] Verified by deliberately throwing inside the orchestrator

### 5.3 Feature Parity Audit (before deleting ibkr-connection.js)

**Estimated time:** 1 hour

Before deleting `ibkr-connection.js`, compare it against `connection-supervisor.js` and report **ANYTHING** the former does that the latter does not.

**Candidates to check:**

| Area | Check |
|------|-------|
| Reconnect behavior | Does supervisor retry indefinitely with capped backoff? (V2Plan2.0 specifies "never gives up") |
| Attempt ceiling | Does supervisor have an attempt ceiling? If so, that's a bug — remove it |
| IBKR events | Which events does ibkr-connection register for that supervisor might miss? |
| Startup readiness | How does each module gate requests before ready? |
| app.js API | What methods does app.js currently call on ibkr-connection? |

**IMPORTANT:** V2Plan2.0 specifies a supervisor that **never gives up**. If `connection-supervisor.js` has an attempt ceiling, that is a bug and must be fixed during this audit.

**Exit Criteria:**

- [ ] Feature parity audit completed and reported
- [ ] Every gap ported to `ConnectionSupervisor`
- [ ] Attempt ceiling removed from supervisor (if present)
- [ ] `ibkr-connection.js` deleted
- [ ] Repo-wide search finds no remaining import of `ibkr-connection`
- [ ] Both connections supervised independently — verified by killing one Gateway and confirming the other account stays ready

### 5.4 Delete ibkr-connection.js

After the audit is complete and all gaps are ported:

```bash
# Verify no remaining imports
grep -r "ibkr-connection" src/ app.js routes/

# Delete the file
rm src/broker/ibkr-connection.js

# Run tests to confirm nothing breaks
npm test
```

### 5.5 Testing Checklist for Phase 5

**Before starting:**
- [ ] `MIDAS_NO_TRADE=true` verified at adapter boundary
- [ ] Record current `SELECT COUNT(*) FROM orders`

**5.0 Startup Sequence (Item 6):**
- [ ] Startup sequence documented in order (steps 1-10)
- [ ] Invalid config causes FAIL FAST (step 1)
- [ ] Scheduler does NOT start before Bell has session provider (step 7 after step 6)
- [ ] Startup with Gateway DOWN completes to step 4 and waits, without crashing
- [ ] Express serves Health Dashboard during startup wait
- [ ] At least one connection ready within 30s continues normally
- [ ] No connections within 30s raises `startup:no_connections` cause
- [ ] Trading gate stays DOWN throughout (step 10)

**5.0 Gateway Restart Window Awareness (v1.6):**
- [ ] Startup during daily restart window logs "Gateway restart window active"
- [ ] Startup during Sunday cold restart logs "Awaiting 2FA"
- [ ] Health Dashboard shows "Scheduled restart" not "Disconnected" during windows
- [ ] Cause key is `startup:gateway_restart` (not `startup:no_connections`) during windows
- [ ] Verified by setting clock to 23:46 and starting MIDAS with Gateway down

**5.1 Dialog-Blocked Detection (v1.6):**
- [ ] TCP connect followed by readiness-gate timeout produces the specific diagnostic message
- [ ] The log message names `AcceptNonBrokerageAccountWarning` explicitly
- [ ] The Health Dashboard shows the diagnostic in the connection panel
- [ ] Cause key is `startup:dialog_blocked` (distinct from generic connection failure)
- [ ] Verified by connecting to Gateway with a pending "not a brokerage account" dialog

**5.2 Orchestrator Failure Containment:**
- [ ] Orchestrator failure leaves Express serving
- [ ] Health Dashboard reachable after orchestrator failure
- [ ] Health Dashboard SHOWS the startup failure and reason
- [ ] Verified by deliberately throwing inside orchestrator

**5.3 Feature Parity Audit:**
- [ ] Feature parity audit completed and documented
- [ ] Every gap ported to ConnectionSupervisor
- [ ] Attempt ceiling removed from supervisor (if present)

**5.4 Deletion:**
- [ ] `ibkr-connection.js` deleted
- [ ] Repo-wide search finds no remaining import of `ibkr-connection`

**End-to-End:**
- [ ] Both accounts connect independently
- [ ] Killing one Gateway leaves other account ready
- [ ] Full startup sequence completes without error
- [ ] All tests pass after deletion

**Safety (MANDATORY):**
- [ ] **Zero orders submitted** — `SELECT COUNT(*) FROM orders` unchanged

---

## Phase 5.5: No-Relics Audit

**Goal:** Verify the GOVERNING PRINCIPLE was followed — nothing temporary was created.

### 5.5.1 What This Phase Checks

This phase is an audit, not an implementation. It verifies that:

1. **No temporary files exist** — Every file created during this plan is permanent infrastructure
2. **No plan-scoped tests exist** — All tests created are permanent invariant tests
3. **No placeholder implementations exist** — Everything is production-ready
4. **No scaffolding scripts exist** — No "run once and delete" tooling

### 5.5.2 Audit Checklist

**Files Created:**
- [ ] `src/scheduler/handlers/*.js` — Permanent task handlers (Tier 1 & 2)
- [ ] `src/startup/orchestrator.js` — Permanent startup orchestration
- [ ] `src/startup/start-scheduler.js` — Permanent scheduler initialization
- [ ] `src/startup/wire-event-handlers.js` — Permanent event wiring
- [ ] `migrations/330_add_watchlist.sql` — Permanent migration
- [ ] `test/constraints/no-trade-guard.test.js` — Permanent invariant test

**Files NOT Created (by design):**
- [ ] NO `src/pipeline/dry-run-order-manager.js` — We use REAL implementations
- [ ] NO `scripts/start-subsystem.js` — Orchestrator has subsystems option
- [ ] NO `test/phase-*/hookup-*.test.js` — No plan-scoped tests

**Diagnostic Tools (permanent):**
- [ ] `scripts/test-market-data.js` — Existed before this plan, remains useful

### 5.5.3 Questions to Answer

For EACH file created during this plan, answer:

1. **Is this file useful after MODULE_HOOKUP completes?**
   - If YES → Keep it, document its permanent purpose
   - If NO → DELETE IT AND REPORT THE VIOLATION

2. **Could a future developer reasonably need this file?**
   - If YES → Keep it
   - If NO → DELETE IT AND REPORT THE VIOLATION

3. **Does this file serve only to make THIS PLAN testable?**
   - If YES → DELETE IT AND REPORT THE VIOLATION
   - If NO → Keep it

### 5.5.4 Exit Criteria

- [ ] All files created during this plan verified as permanent infrastructure
- [ ] No temporary artifacts remain in the repository
- [ ] No files marked for "future deletion" or "plan-only"
- [ ] Any exceptions documented with justification (there should be none)
- [ ] The GOVERNING PRINCIPLE was upheld: **BUILD WHAT WILL BE USEFUL LONG-TERM**

---

## Total Effort Estimate

| Phase | Description | Hours |
|-------|-------------|-------|
| 0.5 | Multi-Event Readiness Remediation | 5.5 |
| 1 | Scheduler Hookup (Tier 1 handlers) | 6 |
| 1b | Tier 2 handlers | 8 |
| 2 | IBKR Event Response System | 3 |
| 3 | Subscription Manager + watchlist | 3 |
| 4 | Session Runner Hookup | 2 |
| 4.5 | Full Pipeline with MIDAS_NO_TRADE | 4 |
| 5 | Startup Orchestrator + audit + deletion | 5 |
| 5.5 | No-Relics Audit | 0.5 |
| 5.6 | Runbook Entries | 2 |
| — | Testing (throughout) | 4 |
| **TOTAL** | | **~43** |

---

## Implementation Order (REVISED v1.8)

**REMINDER:** Every phase requires `MIDAS_NO_TRADE=true` verification and zero-orders check.

```
Phase 0.5: Multi-Event Readiness Remediation (5.5h)                  [COMPLETE 2026-08-29]
├── 0.5.1 Audit three modules before changing anything (1h)         [COMPLETE]
│   ├── src/trading/snapshot-quote.js — DEFECTIVE (bid+ask required, not just first)
│   ├── src/trading/market-data-gate.js — CORRECT (single-event pattern)
│   └── src/trading/session-runner.js — CORRECT (bar confirmation implemented)
├── 0.5.2 Fix snapshot-quote.js (2h)                                [COMPLETE]
│   └── bid+ask MANDATORY, last OPTIONAL (thin-market decision)
│   └── bracket-pricer.js independently validates (throws on invariant violation)
├── 0.5.3 Fix market-data-gate.js (1h)                              [COMPLETE - NO CHANGES NEEDED]
│   └── Event awaited, continuous check, mid-session detection
├── 0.5.4 Fix session-runner.js bar confirmation (1h)               [COMPLETE - ALREADY IMPLEMENTED]
│   └── Subscription confirmed on first bar, not request
├── 0.5.5 Add permanent tests (30m)                                 [COMPLETE]
│   └── 30 tests in test/constraints/multi-event-readiness.test.js
│   └── Falsified: 5 of 6 session-runner tests caught AWAITING_BARS break
├── 0.5.6 Update docs/ASYNC_READINESS_REFERENCE.md (30m)            [COMPLETE]
└── 0.5.7 Re-verify CONTROL_PLAN_V2 (30m)                           [COMPLETE]
    ├── Criteria annotated with REMEDIATED/FIXED notes (clearer than unticking)
    ├── Phase log updated with remediation dates and references
    ├── ASYNC_READINESS_REFERENCE.md already in CONTROL_PLAN_V2 Inherits (verified)
    └── Multi-event readiness now tested by 30 tests in multi-event-readiness.test.js

Phase 1: Scheduler Hookup
├── 1.0 Verify MIDAS_NO_TRADE=true at adapter boundary            [COMPLETE - pacer.js:309]
├── 1.1 Wire existing session-provider (ibkr-session-provider.js)  [COMPLETE]
├── 1.2 Create handlers/ directory with TIER 1 only               [COMPLETE]
│   ├── index.js, connection.js, session.js, reconciliation.js
│   └── (9 handlers: heartbeat, connection_health, session_open,
│        session_close, reconcile_positions, preopen_check,
│        gateway_restart_pending, gateway_restart_verify,
│        cold_restart_pending)
├── 1.3 Create start-scheduler.js                                  [COMPLETE]
├── 1.4 Test TIER 1 handlers end-to-end                           [COMPLETE - 25 tests pass]
├── 1.5 Verify gateway tasks fire at correct times (clock test)   [COMPLETE]
├── 1.6 Verify zero orders in orders table                        [COMPLETE - see below]
└── 1.7 TIER 2 handlers (22 remaining) after TIER 1 verified      [COMPLETE]

Phase 1 Verification - TIER 1 (2026-09-03):
├── Server startup shows: "Scheduler started with IBKR session provider"
├── 9 TIER 1 handlers registered
├── Phase detection working: "Phase initialized: closed"
├── IBKR connection established: DUR000001
├── test/phase-01/scheduler-hookup.test.js: 25/25 pass
└── Zero orders verified: database is empty (no trading has occurred)

Phase 1 Verification - TIER 2 (2026-09-03):
├── New handler files created:
│   ├── health.js: healthcheck_ping, system_metrics, account_snapshot, memory_check, stale_data_check
│   ├── data.js: calendar_fetch, contract_refresh, bar_retention_cleanup, journal_cleanup, notification_log_cleanup
│   ├── backup.js: database_backup, backup_verify
│   ├── reporting.js: daily_summary, weekly_report, autonomy_metrics
│   └── notifications.js: outbox_drain, escalation_check
├── Updated existing handlers:
│   ├── connection.js: +credential_window, +credential_window_end
│   ├── session.js: +session_close_warning
│   └── reconciliation.js: +post_session_reconcile, +reconcile_orders
├── Server shows: "Registered 9 TIER 1 handlers, 22 TIER 2 handlers"
├── test/phase-01/tier2-handlers.test.js: 29/29 pass
├── All 31 handlers execute without error
└── Zero orders in database (MIDAS_NO_TRADE active)

Phase 1: COMPLETE

Phase 2: IBKR Event Response
├── 2.0 Verify MIDAS_NO_TRADE=true at adapter boundary            [SAFETY]
├── 2.1 Connection handling already in connection-supervisor.js    [NO NEW FILE]
├── 2.2 Create wire-event-handlers.js (market data only)          [NEW FILE]
├── 2.3 Test event routing                                         [TEST]
├── 2.4 Implement restart-window awareness (2h)                    [v1.6]
│   └── Disconnect during window = expected, not alert
├── 2.5 Verify zero orders in orders table                        [SAFETY]

Phase 3: Subscription Manager
├── 3.0 Verify MIDAS_NO_TRADE=true at adapter boundary            [SAFETY]
├── 3.1 Already has init() - no changes needed                    [NO CHANGES]
├── 3.2 Wire to session_open task handler                         [IN handlers/session.js]
├── 3.3 Add watchlist migration (330_add_watchlist.sql)           [NEW MIGRATION]
├── 3.4 Test subscription flow                                     [TEST]
└── 3.5 Verify zero orders in orders table                        [SAFETY]

Phase 4: Session Runner (bars without pipeline)
├── 4.0 Verify MIDAS_NO_TRADE=true at adapter boundary            [SAFETY]
├── 4.1 Instantiate in task handlers                              [IN handlers/session.js]
├── 4.2 Wire start/stop to session_open/session_close             [IN handlers/session.js]
├── 4.3 Test real-time bars (pipeline: null)                      [TEST]
├── 4.4 1-minute bar reception test (12+ bars, 0 evaluations)     [GATE]
└── 4.5 Verify zero orders in orders table                        [SAFETY]

Phase 4.5: Full Pipeline with MIDAS_NO_TRADE Guard
├── 4.5.0 Verify MIDAS_NO_TRADE=true at adapter boundary          [SAFETY]
├── 4.5.1 Wire ALL SEVEN stages with REAL implementations         [WIRING]
├── 4.5.2 Test full evaluation path (12+ bars through pipeline)   [TEST]
├── 4.5.3 Verify decision_log shows complete chain                [VERIFICATION]
├── 4.5.4 Verify adapter rejects with MIDAS_NO_TRADE reason       [VERIFICATION]
├── 4.5.5 Verify journal NOT left in_flight after rejection       [VERIFICATION]
├── 4.5.6 Verify zero orphaned exposure reservations              [VERIFICATION]
└── 4.5.7 No-trade guard test passes                              [SAFETY]

Phase 5: Startup Orchestrator
├── 5.0 Verify MIDAS_NO_TRADE=true at adapter boundary            [SAFETY]
├── 5.1 Create orchestrator.js (uses ConnectionSupervisor)        [NEW FILE]
├── 5.2 Update app.js (ADD call, don't replace)                   [MODIFY]
├── 5.3 Add restart-window detection to startup (v1.6)            [v1.6]
│   └── Startup during window logs "Gateway restart window active"
├── 5.4 Add dialog-blocked detection to startup (v1.6)            [v1.6]
│   └── TCP connect + readiness timeout → specific diagnostic
├── 5.5 Feature parity audit (ibkr-connection vs supervisor)      [AUDIT]
├── 5.6 Delete ibkr-connection.js                                 [DELETE FILE]
├── 5.7 End-to-end test (both accounts independent)               [TEST]
│   └── Overnight 2026-12-21: live account disabled; run with the paper
│       account per docs/GATEWAY_CHECKLIST.md (needs Gateway)
└── 5.8 Verify zero orders in orders table                        [SAFETY]

Phase 5.6: Runbook Entries (2h)
├── 5.6.1 Create docs/RUNBOOK.md if not exists
└── 5.6.2 Write entries for:
    ├── 1. API connections refused while Gateway appears healthy    [FIRST]
    │      Check AcceptNonBrokerageAccountWarning BEFORE ports/firewall/IDs
    ├── 2. Gateway did not return after the daily restart (11:45 PM)
    ├── 3. Sunday 2FA not completed — recovering before Monday open
    ├── 4. Gateway crashed outside a restart window
    │      Note: auto-restart does NOT recover a crash
    ├── 5. IBC failed to log in — where the log is, what to look for
    │      ~/ibc/logs/, "ini file is <path>" proves which config was read
    ├── 6. Incomplete snapshot quote blocking bracket pricing
    │      Which tick was missing, thin market vs subscription problem
    ├── 7. Bar subscription requested but never streaming
    ├── 8. Readiness gate timeout — which event never arrived
    ├── 9. Orchestrator failed at startup, Express still serving
    └── 10. session_open deferred because connection was not ready

Phase 5.5: No-Relics Audit
├── 5.5.1 Verify no temporary files created                       [AUDIT]
├── 5.5.2 Verify no plan-scoped tests                             [AUDIT]
├── 5.5.3 Verify no placeholder implementations                   [AUDIT]
├── 5.5.4 Verify all new files are permanent infrastructure       [AUDIT]
└── 5.5.5 Document any exceptions (must have justification)       [DOCUMENTATION]
```

**Scope:**
- 5 new files + 1 new directory (handlers/)
- 1 file modified (app.js)
- 1 file deleted (ibkr-connection.js)
- 1 new migration (330_add_watchlist.sql)
- 1 permanent test (no-trade-guard.test.js)
- 1 runbook (docs/RUNBOOK.md) with 10 entries
- Gateway lifecycle awareness (v1.6): +5h
- Multi-event readiness remediation (v1.7): +5h
- Runbook + CONTROL_PLAN_V2 re-verify (v1.8): +2.5h

---

## Files to Create (REVISED v1.8)

### Handler Directory (Tier 1 first, Tier 2 after verification)

| File | Purpose | Tier | Max Lines |
|------|---------|------|-----------|
| `src/scheduler/handlers/index.js` | Registry - exports all handlers | 1 | ~50 |
| `src/scheduler/handlers/connection.js` | heartbeat, connection_health, clock_drift, gateway_restart_* | 1 | ~250 |
| `src/scheduler/handlers/session.js` | session_open, session_close, preopen_check, phase transitions | 1 | ~200 |
| `src/scheduler/handlers/reconciliation.js` | position, order, cash, P&L | 1 | ~200 |
| `src/scheduler/handlers/data.js` | backfill, staleness, calendar | 2 | ~200 |
| `src/scheduler/handlers/maintenance.js` | vacuum, rotation, retention, backup | 2 | ~200 |
| `src/scheduler/handlers/reporting.js` | EOD summary, pre-open confirmation | 2 | ~200 |

### Other Files

| File | Purpose | Notes |
|------|---------|-------|
| `src/startup/start-scheduler.js` | Scheduler initialization + phase emission | NEW |
| `src/startup/wire-event-handlers.js` | Market data routing only | NEW |
| `src/startup/orchestrator.js` | Main startup sequence | NEW |
| `migrations/330_add_watchlist.sql` | Watchlist table with mode column | NEW |
| `test/constraints/no-trade-guard.test.js` | Permanent invariant test | NEW |
| `docs/RUNBOOK.md` | Operational runbook with 10 failure mode entries | NEW (v1.8) |

**Total:** 1 new directory, 7 handler files, 3 startup files, 1 migration, 1 permanent test, 1 runbook

---

## Files to Modify (REVISED v1.1)

| File | Changes |
|------|---------|
| `app.js` | Add orchestrator call after Express starts (lines 223-237) |

**Total: 1 file modified** (down from 3 in v1.0)

---

## Files That Need NO Changes (Validation v1.1)

| File | Why No Changes Needed |
|------|----------------------|
| `src/data/subscription-manager.js` | Already has `init()`, `handleBar()`, etc. |
| `src/scheduler/bell.js` | Works as-is with injected provider |
| `src/broker/ibkr-session-provider.js` | Already implements session provider interface |
| `src/broker/connection-supervisor.js` | Already handles connection events |
| `src/broker/event-dispatcher.js` | Already dispatches events |
| `src/trading/session-runner.js` | Already registers with dispatcher, has start/stop |

---

## Permanent Diagnostic Tools

The following scripts are **permanent infrastructure** for diagnosing connectivity and data issues. They are NOT plan-scoped artifacts — they remain in the codebase after this plan completes.

### scripts/test-market-data.js

**Purpose:** Verify market data connectivity and live quote delivery.

**Usage:**
```bash
node scripts/test-market-data.js [SYMBOL]
node scripts/test-market-data.js SPY      # Default
node scripts/test-market-data.js AAPL
```

**What it verifies:**
1. Connection to IBKR Gateway succeeds
2. Market data type is LIVE (1), not DELAYED (3)
3. Bid/ask/last quotes arrive within 1 second

**Exit codes:**
- `0` - All tests passed
- `1` - Test failed (delayed data, no quotes, or error)
- `2` - Timeout

**When to use:**
- After Gateway restarts
- When diagnosing "no bars" issues
- When verifying paper vs live account market data permissions
- During Phase 1 wiring verification

**Output example:**
```
✓ Connected to Gateway
✓ API handshake complete (nextValidId: 1)
✓ Market data type: LIVE
✓ All quotes received in 127ms
  Bid:  589.45
  Ask:  589.47
  Last: 589.46

✓ ALL TESTS PASSED
```

---

## Success Criteria

After implementation:

1. `node app.js` starts MIDAS with full wiring
2. Scheduler tick loop runs at 1-second resolution
3. Phase transitions emit events
4. Scheduled tasks execute at correct times
5. IBKR events route to handlers
6. Code 1100/1101/1102 handled correctly
7. Bars subscribed on market open
8. Bars stored in database during trading
9. Trading disabled on market close
10. `SELECT COUNT(*) FROM bars` returns > 0 after session

---

## Runbook Entries (v1.6)

The following runbook entries must be added to `docs/RUNBOOK.md` (create if not exists):

### API Connections Refused While Gateway Appears Healthy

**THIS IS THE FIRST ENTRY FOR A REASON.** Every diagnostic you would normally reach for reports healthy. The failure is an invisible modal dialog, and nothing in the connection error indicates it.

**Symptom:** IBC log shows successful login. Gateway window is open and displays the account. Port 4002 is listening. Every API connection is refused or times out.

**Most Likely Cause:** `AcceptNonBrokerageAccountWarning` is not set to `yes` in `config-paper.ini`.

Paper logins display a "this is not a brokerage account" dialog. Per IBC's own documentation: "until this dialog has been accepted, TWS will not allow API connections to succeed." The dialog may be behind the Gateway window or on another desktop.

**CHECK FIRST** — before ports, firewall, client IDs, or library versions:

1. **Look at the Gateway window.** Is a dialog waiting?
2. Check the config:
   ```bash
   grep AcceptNonBrokerageAccountWarning ~/ibc/config-paper.ini
   ```
   It must read: `AcceptNonBrokerageAccountWarning=yes`

**Fix:** Set it to `yes`, restart Gateway via `gatewaystartmacos.sh`.

**MIDAS Detection (v1.6):** If TCP connects but the readiness gate times out waiting for `nextValidId`, MIDAS logs: "Connected to Gateway but readiness gate timed out. A Gateway dialog may be blocking API access." This turns an afternoon of debugging into a log line that names the cause.

---

### Gateway Did Not Return After Daily Restart

**Symptom:** Health Dashboard shows "ALERT: Gateway did not return from restart" after 23:55.

**Diagnosis:**
1. Check if Gateway process is running: `ps aux | grep IBGateway`
2. Check IBC log: `tail -100 ~/ibc/logs/ibc-$(date +%Y%m%d).log`
3. Check Gateway log: `tail -100 ~/Jts/gateway.<version>/logs/*`

**Resolution:**
1. If Gateway crashed: Restart via `~/Documents/ibc-install/gatewaystartmacos.sh`
2. If IBC failed to log in: Check credentials in `~/ibc/config-paper.ini`
3. Wait for reconnection; MIDAS will auto-recover when Gateway returns

### Sunday 2FA Not Completed

**Symptom:** Health Dashboard shows "Awaiting 2FA" for extended period on Sunday.

**Diagnosis:**
1. Check phone for IBKR 2FA notification
2. Check if Gateway is at the 2FA prompt

**Resolution:**
1. Complete 2FA on phone
2. Gateway will connect automatically
3. If 2FA notification expired: Restart Gateway via `gatewaystartmacos.sh`

**Prevention:** Set phone alarm for 07:00 on Sundays. `cold_restart_pending` task sends Telegram alert at 06:35.

### Gateway Crashed Outside Restart Window

**Symptom:** Unexpected disconnect alert, not during 23:40-23:50 or Sunday morning.

**Diagnosis:**
1. This is a genuine failure, not scheduled maintenance
2. Check Gateway logs for crash reason

**Resolution:**
1. Restart Gateway via `~/Documents/ibc-install/gatewaystartmacos.sh`
2. MIDAS will reconnect automatically
3. Check for recurring pattern if crash happens multiple times

### IBC Failed to Log In

**Symptom:** Gateway appears to start but no API connections accepted.

**Diagnosis:**
1. Check IBC log: `tail -100 ~/ibc/logs/ibc-$(date +%Y%m%d).log`
2. Look for "Login failed", "Session already exists", or "Rate limit"

**Resolution by error:**
- "Login failed": Check credentials in `~/ibc/config-paper.ini`
- "Session already exists": Set `ExistingSessionDetectedAction=primary`
- "Rate limit": Wait 15 minutes, then retry

---

## References

- [IBKR TWS API Error Codes](https://interactivebrokers.github.io/tws-api/message_codes.html)
- [IBKR System Message Codes](https://www.interactivebrokers.com/docs/tws-api/doc/error-handling/system-message-codes)
- `ref/MIDAS_V2_REFERENCE.md` - Full system specification
- `docs/V2PLAN2.0.md` - Phase development plan
- `config/scheduled-tasks.yaml` - Task definitions
