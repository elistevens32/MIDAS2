# Async Readiness Reference

## Standing Constraint

> **Readiness that depends on multiple events is signalled only when ALL have
> been received, in any order. Resolving on the first is a defect. IBKR
> provides no ordering guarantee, and observed behaviour contradicts the
> documented examples.**

This constraint applies to every point in the codebase where:
- A "ready" or "complete" state depends on receiving multiple events
- Events can arrive in any order
- Partial state is unsafe or meaningless

## Multi-Event Readiness Points Catalogue

### 1. ConnectionManager: nextValidId + managedAccounts

**File:** `src/broker/connection-manager.js`

**Events Required:**
- `nextValidId` - IBKR's next available order ID
- `managedAccounts` - List of accounts managed by this connection

**Correct Pattern:** Both must arrive before READY state
```javascript
// Tracks both events
this._hasNextValidId = false;
this._hasManagedAccounts = false;

// On either event, check if BOTH are ready
if (this._hasNextValidId && this._hasManagedAccounts) {
  this.transition(ConnectionState.READY);
}
```

**Status:** IMPLEMENTED and TESTED
- Tests: `test/constraints/multi-event-readiness.test.js`
- Covers: A-then-B, B-then-A, A-alone, B-alone

---

### 2. MarketDataGate: marketDataType + continuous monitoring

**File:** `src/trading/market-data-gate.js`

**Phase 0.5.3 Fix:**
- The `marketDataType` event is AWAITED, never assumed
- The check is CONTINUOUS, not startup-only
- Mid-session degradation is detected and raises a mode cause

**Events Required:**
- `marketDataType` callback from IBKR

**Correct Pattern:**
```javascript
// Initial check awaits the callback via promise
async check(requestFn) {
  // Creates promise, resolved when event fires
  // Times out if no event within checkTimeoutMs
}

// Continuous monitoring detects mid-session degradation
startContinuousMonitoring(requestFn) {
  // Periodically re-checks market data type
  // Calls onDegradation callback if LIVE -> non-LIVE
}
```

**Status:** IMPLEMENTED and TESTED
- Tests: `test/phase-ctrl-00/market-data-gate.test.js`
- Covers: initial check, continuous monitoring, mid-session degradation detection

---

### 3. SessionRunner: First bar per symbol

**File:** `src/trading/session-runner.js`

**Phase 0.5.4 Fix:**
- Subscription REQUESTED is not subscription STREAMING
- A subscription that never streams is a SILENT FAILURE
- Now tracks FIRST BAR per symbol as confirmation
- ALL symbols must confirm before state = RUNNING
- Timeout NAMES outstanding symbols

**Events Required:**
- First REALTIME_BAR for EACH subscribed symbol

**Correct Pattern:**
```javascript
// Track pending confirmations per symbol
this._pendingBarConfirmations = new Set(); // symbols awaiting first bar
this._confirmedSymbols = new Set(); // symbols that have received bars

// On first bar for a symbol
if (this._pendingBarConfirmations.has(symbol)) {
  this._pendingBarConfirmations.delete(symbol);
  this._confirmedSymbols.add(symbol);

  // Only RUNNING when ALL confirmed
  if (this._pendingBarConfirmations.size === 0) {
    this.state = SessionState.RUNNING;
  }
}

// Timeout names outstanding symbols
_handleBarConfirmationTimeout() {
  const outstanding = Array.from(this._pendingBarConfirmations);
  console.error(`Outstanding: [${outstanding.join(', ')}]`);
}
```

**Status:** IMPLEMENTED and TESTED
- Tests: `test/constraints/multi-event-readiness.test.js`
- Covers: 1 of 3 symbols, all 3 symbols, reverse order, timeout with names

---

### 4. SubscriptionManager: historicalDataEnd + first real-time bar

**File:** `src/broker/subscription-manager.js`

**Events Required:**
- `historicalDataEnd` - Backfill complete
- First `realtimeBar` with recent timestamp

**Correct Pattern (TODO):**
```javascript
// Track both conditions
this._backfillComplete = false;
this._firstRealtimeBarReceived = false;

// Only streaming ready when both conditions met
isStreamingReady() {
  return this._backfillComplete && this._firstRealtimeBarReceived;
}
```

**Status:** PENDING FIX
- The current implementation transitions on historicalDataEnd alone
- Tests document expected behavior: `test/constraints/multi-event-readiness.test.js`

---

### 5. Orchestrator: Multi-account startup

**File:** TBD (orchestrator not yet fully implemented)

**Events Required:**
- Connection READY for EACH configured account

**Correct Pattern (TODO):**
```javascript
// Track ready accounts
this._readyAccounts = new Set();
this._expectedAccounts = new Set([...configured accounts...]);

// First account ready starts a secondary timeout for others
// Timeout names which accounts failed to become ready
```

**Status:** PENDING FIX
- Tests document expected behavior: `test/constraints/multi-event-readiness.test.js`

---

### 6. ContractDetails: N x contractDetails + contractDetailsEnd

**File:** Not yet implemented

**Events Required:**
- 0 to N `contractDetails` events
- 1 `contractDetailsEnd` event

**Correct Pattern (TODO):**
```javascript
// Accumulate details
this._pendingDetails = [];

handleContractDetails(event) {
  this._pendingDetails.push(event);
  // Do NOT signal complete yet
}

handleContractDetailsEnd() {
  // NOW signal complete with all accumulated details
  this._resolvePromise(this._pendingDetails);
}
```

**Status:** NOT YET IMPLEMENTED
- Tests document expected behavior: `test/constraints/multi-event-readiness.test.js`

---

### 7. AccountSummary: N x accountSummary + accountSummaryEnd

**File:** Not yet implemented

**Events Required:**
- Multiple `accountSummary` events (NetLiquidation, BuyingPower, etc.)
- 1 `accountSummaryEnd` event

**Correct Pattern (TODO):**
```javascript
// CRITICAL: Equity used by position sizer must not be partial data
handleAccountSummary(tag, value) {
  this._pendingValues[tag] = value;
  // Do NOT expose values yet
}

handleAccountSummaryEnd() {
  // NOW expose values
  this._summaryComplete = true;
}

getEquity() {
  if (!this._summaryComplete) {
    throw new Error('Account summary not complete');
  }
  return this._pendingValues['NetLiquidation'];
}
```

**Status:** NOT YET IMPLEMENTED
- Tests document expected behavior: `test/constraints/multi-event-readiness.test.js`

---

## Test Coverage

All multi-event readiness points must be tested with:

1. **Event A alone does NOT signal ready**
2. **Event B alone does NOT signal ready**
3. **A then B signals ready**
4. **B then A signals ready** (CRITICAL - order cannot be assumed)
5. **Listeners are not removed before all events arrive or timeout**

Test file: `test/constraints/multi-event-readiness.test.js`

## Why This Matters

IBKR's event ordering is not guaranteed. The TWS API documentation shows
"typical" orderings that do not always match observed behavior. A system
that assumes ordering:

- May hang forever waiting for an event that already arrived
- May proceed with incomplete state
- May calculate stops/targets from stale or partial data
- May leave positions unprotected

Every multi-event readiness point is a potential source of silent failures
that only manifest under specific timing conditions.
