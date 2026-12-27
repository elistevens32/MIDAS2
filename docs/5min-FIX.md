# 5min-FIX: Timeframe Integrity and Real Data Pipeline

**Created:** 2026-09-03
**Status:** Planning
**Priority:** CRITICAL - Blocks all strategy verification

---

## Problem Statement

Two critical defects were discovered that invalidate all prior pipeline verification:

1. **Declared timeframes are silently ignored.** A strategy can declare ANY timeframe and receive 1m bars instead. Every decision is based on data the strategy never asked for, with no indication of substitution. This is a correctness failure — a strategy could evaluate on the wrong timeframe indefinitely and no test, log, or dashboard would reveal it.

2. **Unknown process wrote fabricated data.** 150 bars with synthetic values exist in the store:
   - 100 × 1m bars — written by `test/phase-045/pipeline-verification.test.js` against the PRODUCTION database
   - 50 × 5m bars — written by an UNIDENTIFIED process between 16:00-22:14 UTC on 2026-09-03

   All have identical values: open 450.00, high 450.50, low 449.50, close 450.25, volume 100,000 constant, source 'backfill'. Zero genuine IBKR bar data exists. An unidentified writer to the bars table cannot be left open.

Until these are fixed, no verification result can be trusted.

---

## SETTLED FACTS: IBKR Streaming APIs

**DEFINITIVE: IBKR SERVES 5-MINUTE BARS DIRECTLY.**

IBKR has TWO streaming APIs:

| API | Timeframes | Use Case |
|-----|------------|----------|
| `reqRealTimeBars` | **5 SECONDS ONLY** | Ultra-low-latency scalping |
| `reqHistoricalData` + `keepUpToDate=true` | 5 secs AND ABOVE (incl. 5 mins) | All other use cases |

Per IBKR docs: "The keepUpToDate functionality can only be used with bar sizes 5 seconds or greater."

**Therefore:**
- **NO 5-second bars are needed.** Not stored, not aggregated from.
- **NO local aggregation.** IBKR produces every timeframe directly.
- **Each timeframe is its OWN subscription** at that bar size.
- **Two timeframes cannot disagree** because both come from IBKR.

---

## Current Code Report

**Question:** Does the current subscription code use reqRealTimeBars or reqHistoricalData?

**Answer:** BOTH exist in separate code paths:

| File | API Used | Purpose |
|------|----------|---------|
| `src/data/subscription-manager.js` | `reqHistoricalData` + keepUpToDate | Backfill + streaming (CORRECT approach) |
| `src/trading/session-runner.js` | `reqRealTimeBars` | 5-second real-time bars (5s ONLY) |

**Conclusion:** subscription-manager.js is the correct path. It needs parameter updates, not a rewrite. session-runner.js's reqRealTimeBars path is not needed for 5m bars.

---

## The Correct Subscription Pattern

```javascript
reqHistoricalData({
  tickerId,
  contract,
  endDateTime: '',          // MUST be empty when keepUpToDate is true
  durationStr: '1 D',
  barSizeSetting: '5 mins',
  whatToShow: 'TRADES',     // Required for volume/VWAP/count
  useRTH: 1,
  formatDate: 1,
  keepUpToDate: true
});
```

**Critical constraints:**
- `endDateTime` MUST be empty string with `keepUpToDate=true` — IBKR rejects otherwise
- `whatToShow` must be `'TRADES'` to receive volume
- `historicalData` delivers backfill, then `historicalDataEnd`, then live updates continue through the same callback

**THE FORMING BAR:** With `keepUpToDate=true` you receive UPDATES to the in-progress bar, not only completed ones. `getClosedBarsAsOf` must return ONLY closed bars. The forming bar must be structurally unreachable.

---

## Timeframe Schema

Each timeframe is a separate subscription. No aggregation.

| Timeframe | barSizeSetting | Status |
|-----------|----------------|--------|
| 1m | `'1 min'` | stub |
| 5m | `'5 mins'` | **BUILD** |
| 15m | `'15 mins'` | stub |
| 30m | `'30 mins'` | stub |
| 1h | `'1 hour'` | stub |
| 1D | `'1 day'` | stub |

**No 5s entry.** Each stub is a separate subscription when enabled, never an aggregation.

---

## Pacing Limits

Real-time bar subscriptions "combine the limitations of both top and historical market data."

- No more than **60 NEW requests** in 10 minutes
- Total active subscriptions cannot exceed account's market data lines
- 1 symbol × 1 timeframe = 1 line (fine now)
- Check the limit before enabling multiple timeframes across multiple symbols

---

# PHASE X: Timeframe Contract Integrity (4h)

**THE BUG:** context-builder hardcodes 1m (subscription-manager.js:288). A strategy declaring 5s silently receives 1m bars. Every decision it makes rests on data it never requested, and nothing indicates the substitution.

This outranks the chart work and the fabricated data. It is a correctness failure.

---

## X.1 — Audit (1h)

**Report before changing anything:**

1. **Grep for EVERY hardcoded timeframe string across src/**
   ```bash
   grep -rn "'1m'\|\"1m\"\|'5m'\|\"5m\"\|'5s'\|\"5s\"\|'15m'\|'30m'\|'1h'" src/
   ```
   List each location and what it affects.

2. **Which component decides which timeframe a strategy receives?**
   Trace from strategy_instances.timeframes to the actual bar query.

3. **Does getClosedBarsAsOf substitute a different timeframe when the requested one is absent?**
   Previous report said it does not — confirm with a test rather than by reading.

4. **Are there other hardcoded values in the same shape?**
   Check for hardcoded symbols, accounts, bar counts in the evaluation path.

**Exit Criteria:**
- [ ] Grep output pasted showing all hardcoded timeframes
- [ ] Each location classified as legitimate default vs. silent substitution
- [ ] Substitution behavior confirmed by test, not code reading

---

## X.2 — Honour the Declared Timeframe (2h)

**Requirements:**

1. The context builder reads timeframes from `strategy_instances.timeframes`, PER INSTANCE
2. No hardcoded timeframe value anywhere in the pipeline
3. An instance declaring multiple timeframes receives all of them
4. The subscription manager subscribes to what instances actually declare, not to a fixed set

**Current (BROKEN):**
```javascript
// subscription-manager.js:288
timeframe: '1m',  // HARDCODED - ignores instance declaration
```

**Required:**
```javascript
// Read from instance configuration
const instanceConfig = getInstanceConfig(instanceId);
const declaredTimeframes = instanceConfig.timeframes;  // e.g., ['5m']
// Query bars for each declared timeframe
```

**Exit Criteria:**
- [ ] context-builder reads timeframe from strategy_instances.timeframes
- [ ] A strategy declaring 5m receives 5m bars, verified end to end
- [ ] No hardcoded timeframe in the evaluation path

---

## X.3 — Fail Loudly on Absence (1h)

**Requirements:**

1. A declared timeframe with no bars means the strategy DOES NOT EVALUATE
2. The skip is logged with: instance, symbol, timeframe, evaluation timestamp
3. N consecutive skips raises a mode cause
   - `consecutive_evaluation_skips` exists as `planned` in triage registry — this is its detection point
4. NEVER substitute. Empty is correct. Wrong data is not.

**Implementation:**
```javascript
// In context-builder or pipeline evaluation
const bars = barStore.getClosedBarsAsOf({ symbol, timeframe: declaredTimeframe, ... });
if (bars.length === 0) {
  console.log(`[SKIP] Instance ${instanceId} symbol ${symbol} timeframe ${declaredTimeframe}: no bars available`);
  return { outcome: 'skipped', reason: 'no_bars_for_timeframe' };
}
```

**Exit Criteria:**
- [ ] A strategy declaring an unavailable timeframe does NOT evaluate
- [ ] The skip is logged with instance, symbol, timeframe, timestamp
- [ ] Skip events appear in decision_log with reason='no_bars_for_timeframe'
- [ ] A test asserts no substitution occurs
- [ ] The test is verified able to FAIL by reintroducing a fallback

---

## X.4 — Update harness-SPY Timeframe

**Action:**
```sql
UPDATE strategy_instances
SET timeframes = '["5m"]'
WHERE id = 'harness-SPY';
```

**Rationale:**
- 5s bars will not exist under the reqHistoricalData approach
- 5m matches the chart timeframe shown to operators
- 5m matches control-random's behavior

**Exit Criteria:**
- [ ] harness-SPY's declared timeframe changed from 5s to 5m
- [ ] Verified in database

---

## Phase X Exit Criteria (Complete)

- [ ] Zero hardcoded timeframes in src/ — grep output pasted
- [ ] A strategy declaring 5m receives 5m bars, verified end to end
- [ ] A strategy declaring an unavailable timeframe does NOT evaluate, and the skip is logged
- [ ] A test asserts no substitution occurs, and the test is verified able to FAIL by reintroducing a fallback
- [ ] harness-SPY's declared timeframe changed from 5s to 5m

---

# PHASE Y: Bar Data Provenance (4h)

**THE PROBLEM:** 150 fabricated bars are in the store. Zero genuine IBKR bar data exists. Phase 4.5's pipeline verification ran against synthetic data — which verifies the pipeline processes fabricated bars, a different and much weaker claim than processing IBKR bars.

An unidentified writer to the bars table cannot be left open. If it runs again alongside real data, fabricated and genuine bars will be interleaved with no way to separate them afterward.

---

## Y.1 — Identify the Unknown Writer (1h)

**The 50 5m bars were written between 16:00-22:14 UTC on 2026-09-03.**

**Investigation steps:**
```bash
# Check git activity in that window
git log --since="2026-09-03 16:00" --until="2026-09-03 22:15" --all

# Search for any seeder, fixture, simulation mode writing to bars
grep -rn "45000\|45050\|44950\|45025" src/ scripts/ test/

# Check specifically for simulation mode that was meant to be deleted
grep -rn "simulation\|demo\|mock.*bar\|fake.*bar" src/ scripts/

# Check if any migration or seeder writes bars
grep -rn "INSERT.*bars" migrations/ scripts/seed*.js
```

**Required output:**
- Identify the exact code path that wrote the bars
- If a test fixture: explain how it accessed the production database
- If a seeder script: confirm it is disabled/deleted
- If simulation mode: confirm it is removed
- **If UNKNOWN: say so explicitly.** Do not leave it implicit.

**Exit Criteria:**
- [ ] The unknown writer is identified, OR its non-identification is explicitly reported
- [ ] Code path disabled/removed if found

---

## Y.2 — Prevent Tests Writing to Production (1h)

**THIS IS THE ACTUAL DEFECT** behind the 100 fabricated 1m bars, and it will recur otherwise.

**How pipeline-verification.test.js wrote to production:**
```javascript
// Current (BROKEN):
const dbPath = path.join(process.cwd(), 'data', 'midas.db');  // PRODUCTION PATH
db.initDb({ path: dbPath });
```

**Requirements:**

1. Tests use a SEPARATE database. Always.
2. The test harness REFUSES to run against the production database path — make it structural, not conventional.

**Implementation:**
```javascript
// In test setup:
const TEST_DB_PATH = process.env.MIDAS_TEST_DB || path.join(process.cwd(), 'data', 'test-midas.db');

// Guard against production path
if (TEST_DB_PATH.includes('midas.db') && !TEST_DB_PATH.includes('test')) {
  throw new Error('REFUSING to run tests against production database');
}

db.initDb({ path: TEST_DB_PATH });
```

**Exit Criteria:**
- [ ] Report HOW pipeline-verification.test.js was able to write to production
- [ ] Tests cannot write to the production database — verified by attempting it and confirming the refusal
- [ ] Document the test database convention

---

## Y.3 — Enforce Provenance in the Schema (1h)

**Requirements:**

1. `source` NOT NULL with CHECK constraint
2. Add `ingested_at` timestamp so a bar can be traced to when it arrived
3. Consider `request_id` linking a bar to the subscription that produced it

**Schema changes:**
```sql
-- Verify/add CHECK constraint
-- Note: SQLite doesn't support ALTER TABLE ADD CONSTRAINT
-- May need application-level enforcement

-- Add ingested_at if not present
ALTER TABLE bars ADD COLUMN ingested_at INTEGER;
```

**Application-level guard in bar-store.js:**
```javascript
const VALID_SOURCES = Object.freeze(['live', 'backfill', 'aggregated']);

function validateBar(bar) {
  if (!bar.source || !VALID_SOURCES.includes(bar.source)) {
    throw new Error(`Invalid bar source: ${bar.source}`);
  }
}
```

**Exit Criteria:**
- [ ] source is NOT NULL with a CHECK constraint (or application-level equivalent)
- [ ] Invalid source throws at insert time

---

## Y.4 — Clear and Verify with Real Data (1h)

### Y.4.1 Clear Fabricated Data

```sql
DELETE FROM bars;
SELECT COUNT(*) FROM bars;  -- MUST be 0
```

### Y.4.2 Subscribe via reqHistoricalData

```javascript
reqHistoricalData({
  tickerId,
  contract,
  endDateTime: '',          // MUST be empty with keepUpToDate
  durationStr: '1 D',
  barSizeSetting: '5 mins',
  whatToShow: 'TRADES',
  useRTH: 1,
  formatDate: 1,
  keepUpToDate: true
});
```

### Y.4.3 Verify the Data is Genuinely Real

| Check | Criterion | Why It Matters |
|-------|-----------|----------------|
| OHLC values | NOT round numbers | Real SPY has cents (e.g., 450.23, 450.17) |
| Volume | VARIES between bars | Constant volume = synthetic |
| Spot-check | Compare 3 bars against TWS chart | Independent verification |

**THE ROUND-NUMBER AND VARYING-VOLUME CHECKS ARE THE POINT.** They are how you distinguish real data from synthetic at a glance, and they are what nobody checked before.

### Y.4.4 Add Synthetic Data Warning

Add a startup sanity check: if the most recent N bars share identical volume, or all OHLC values are round numbers, log a WARNING.

```javascript
function checkForSyntheticData(bars) {
  if (bars.length < 5) return;

  // Check for constant volume
  const volumes = bars.map(b => b.volume);
  const allSameVolume = volumes.every(v => v === volumes[0]);

  // Check for round OHLC (all divisible by 100 cents = $1)
  const allRoundPrices = bars.every(b =>
    b.open % 100 === 0 && b.high % 100 === 0 &&
    b.low % 100 === 0 && b.close % 100 === 0
  );

  if (allSameVolume || allRoundPrices) {
    console.warn('[BAR-STORE] WARNING: Data appears synthetic (constant volume or round prices)');
  }
}
```

### Y.4.5 Re-Run Phase 4.5 Verification

**The previous pass does not carry over.** It verified the pipeline processes synthetic data — a different claim.

All nine Phase 4.5 criteria, now against real data:

1. [ ] decision_log shows complete chain through order construction
2. [ ] Real order manager journals and generates client order ID
3. [ ] Bracket constructed with stop/target from snapshot
4. [ ] Adapter REJECTS submission with MIDAS_NO_TRADE reason
5. [ ] ZERO rows in orders with broker order ID
6. [ ] Journal rows NOT left in_flight after rejection
7. [ ] Zero orphaned exposure reservations after 10 rejected signals
8. [ ] control_cycles is populated
9. [ ] Evaluation loop continues after rejection — 12 consecutive bars

---

## Phase Y Exit Criteria (Complete)

- [ ] The unknown writer is identified, or its non-identification is explicitly reported
- [ ] Tests cannot write to the production database — verified by attempting it and confirming the refusal
- [ ] source is NOT NULL with a CHECK constraint
- [ ] Zero fabricated bars remain
- [ ] Real bars verified: non-round OHLC, varying volume, spot-checked against TWS
- [ ] The synthetic-data warning fires when given obviously fake data
- [ ] Phase 4.5's verification is re-run against real bars and its result recorded

---

# PHASE Z: IBKR Connection and Subscription (2h)

**Prerequisites:** Phase X and Phase Y complete.

---

## Z.1 — Confirm IBKR Connection

```bash
node scripts/verify-gateway.js
```

**Expected output:**
```
Account: DUR000001
API ready: YES
Market data type: DELAYED (or REALTIME if subscribed)
```

If Gateway is not running:
```bash
~/Documents/ibc-install/resources/gatewaystartmacos.sh -inline
```

**Exit Criteria:**
- [ ] verify-gateway.js returns DUR000001 with API ready: YES
- [ ] Connection stable for 60+ seconds

---

## Z.2 — Confirm Forming Bar Exclusion

With `keepUpToDate=true`, forming bars arrive as updates.

**Investigate:**
- How does subscription-manager distinguish forming from closed?
- Does bar-store's ring buffer exclude the forming bar?
- Does getClosedBarsAsOf correctly filter by timestamp?

**Test:**
```javascript
// During live session, immediately after a bar update:
const now = clock.now();
const bars = barStore.getClosedBarsAsOf({ symbol: 'SPY', timeframe: '5m', asOf: now, count: 5 });

// The most recent bar's close_time should be <= now
const latestBar = bars[0];
const barCloseTime = latestBar.openTime + (5 * 60 * 1000);
assert(barCloseTime <= now, 'Forming bar should not be returned');
```

**Exit Criteria:**
- [ ] Forming bar is structurally unreachable from strategy evaluation
- [ ] Document the mechanism that ensures this

---

# Execution Order

```
PHASE X: Timeframe Contract Integrity    ← FIRST
    │
    ├─ X.1: Audit (REPORT BEFORE CHANGES)
    ├─ X.2: Honour declared timeframe
    ├─ X.3: Fail loudly on absence
    └─ X.4: Update harness-SPY to 5m
    ↓
PHASE Y: Bar Data Provenance
    │
    ├─ Y.1: Identify unknown writer (REPORT BEFORE CHANGES)
    ├─ Y.2: Prevent tests writing to production
    ├─ Y.3: Enforce provenance in schema
    └─ Y.4: Clear and verify with real data
    ↓
PHASE Z: IBKR Connection and Subscription
    │
    ├─ Z.1: Confirm IBKR connection
    └─ Z.2: Confirm forming bar exclusion
```

**Phase X is first because until the declared timeframe is honored, you cannot tell which bars a strategy actually evaluated — which makes every subsequent verification ambiguous, including Phase Y's.**

**Report X.1 and Y.1 before making changes.**

---

# Files to Modify

| File | Change |
|------|--------|
| `src/pipeline/context-builder.js` | Read timeframe from instance config |
| `src/data/subscription-manager.js` | Update barSizeSetting to '5 mins', remove hardcoded '1m' |
| `src/data/bar-store.js` | Add source validation, synthetic data warning |
| `test/phase-045/pipeline-verification.test.js` | Use test database, add production guard |
| `strategy_instances` table | harness-SPY timeframes = '["5m"]' |
| `triage/` registry | Wire consecutive_evaluation_skips detection |

---

# What We Are NOT Doing

- **NOT storing 5-second bars** — IBKR provides 5m directly
- **NOT building a 5s → 1m → 5m cascade** — no aggregation needed
- **NOT using reqRealTimeBars** — reqHistoricalData with keepUpToDate serves all timeframes >= 5s
- **NOT substituting timeframes** — empty is correct, wrong data is not

---

# Success Criteria

- [ ] Zero hardcoded timeframes in evaluation path — grep output shows none
- [ ] Strategy declaring 5m receives 5m or skips — never substituted
- [ ] Unknown bar writer identified or explicitly documented as unidentified
- [ ] Tests structurally prevented from writing to production database
- [ ] bars table contains only real IBKR data (verified: non-round OHLC, varying volume)
- [ ] Synthetic data warning fires on obviously fake data
- [ ] Forming bar structurally unreachable
- [ ] Phase 4.5 passes with real data — previous pass does not carry over
