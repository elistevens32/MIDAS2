# Bar Capture Wiring Specification

**Status:** NOT IMPLEMENTED
**Priority:** Critical - Required for any live trading
**Created:** 2026-09-01

## Problem Statement

MIDAS connects successfully to IBKR Gateway, but no bar data is captured or stored. The components for bar storage exist and pass all tests, but they are **not wired to production startup**. There is no trigger that initiates bar subscriptions when the market opens.

## Current State Analysis

### What EXISTS (and works in tests):

| Component | Location | Status |
|-----------|----------|--------|
| Bar Store | `src/data/bar-store.js` | ✓ 125 tests pass |
| Aggregator | `src/data/aggregator.js` | ✓ Tested |
| Subscription Manager | `src/data/subscription-manager.js` | ✓ Has subscribe() |
| Session Runner | `src/trading/session-runner.js` | ✓ 5-second bars |
| Scheduler (The Bell) | `src/scheduler/bell.js` | ✓ Market phase detection |
| Scheduled Tasks Config | `config/scheduled-tasks.yaml` | ✓ 30 tasks defined |
| IBKR Connection | `src/ibkr/connection.js` | ✓ Connects successfully |

### What is MISSING:

1. **No scheduler startup** - `app.js` never calls `scheduler.start()`
2. **No bar subscription trigger** - Nothing calls `subscriptionManager.subscribe()`
3. **No SessionRunner instantiation** - Never created or started
4. **No task handler registration** - Tasks defined in YAML but no handlers wired
5. **No market-open event handler** - Bell detects phases but nothing subscribes to events

### app.js Current Behavior (lines ~233-236):

```javascript
ibkrConnection.init();
ibkrConnection.connect();
console.log('IBKR connection service started');
// END - Nothing else happens after connection
```

### What SHOULD Happen (per MIDAS_V2_REFERENCE.md):

```
1. IBKR connection established
2. Wait for connection confirmation
3. For each symbol in watchlist:
   - Call reqHistoricalData(keepUpToDate=true)
   - Register subscription in tracker
4. Begin scheduler loop
5. On market open event:
   - Activate trading-enabled gate
   - Begin real-time bar processing
```

## Specification: What Needs to Be Built

### Phase A: Startup Orchestration

**File:** `src/startup/orchestrator.js` (new)

**Purpose:** Single entry point that wires all components together at startup.

**Responsibilities:**
1. Initialize database connection (already done in app.js)
2. Initialize IBKR connection
3. Wait for successful connection (`connectionEstablished` event)
4. Load account configurations
5. Load symbol watchlist from database
6. Initialize SubscriptionManager with IBKR callbacks
7. Start Scheduler
8. Register market-phase event handlers

**Pseudo-structure:**
```javascript
async function startup() {
  // 1. Database already initialized by app.js

  // 2. Connect to IBKR
  await ibkrConnection.connect();

  // 3. Wait for connection confirmation
  await waitForConnectionReady();

  // 4. Get active accounts
  const accounts = accountRegistry.getAll().filter(a => a.enabled);

  // 5. For each account, get watchlist
  for (const account of accounts) {
    const symbols = getWatchlist(account.id);

    // 6. Subscribe to bars for each symbol
    for (const symbol of symbols) {
      subscriptionManager.subscribe({
        accountId: account.id,
        symbol: symbol.symbol,
        conId: symbol.con_id,
        lookbackDays: 5
      });
    }
  }

  // 7. Start scheduler
  scheduler.start();

  // 8. Register market-open handler
  bell.on('phase:regular', handleMarketOpen);
  bell.on('phase:closed', handleMarketClose);
}
```

### Phase B: Subscription Manager Initialization

**File:** `src/data/subscription-manager.js` (modify)

**Current Problem:** `subscribe()` exists but requires IBKR callbacks that are never passed.

**Required Changes:**
1. Add `init(ibkrConnection)` function to wire callbacks
2. The `reqHistoricalData` callback must be passed from IBKR connection
3. Bar update callbacks must route to bar-store

**Integration Pattern:**
```javascript
// In orchestrator.js
const subscriptionManager = require('./data/subscription-manager');

// After IBKR connects
subscriptionManager.init({
  reqHistoricalData: ibkrConnection.reqHistoricalData.bind(ibkrConnection),
  onBarUpdate: (bar) => barStore.ingestBar(bar),
  onHistoricalDataEnd: (reqId) => subscriptionManager.markReady(reqId)
});
```

### Phase C: Market-Open Trigger

**File:** `src/scheduler/bell.js` (modify or extend)

**Current State:** Bell can determine market phase but doesn't emit events.

**Required Changes:**
1. Add EventEmitter pattern to Bell
2. On phase transitions, emit events:
   - `phase:pre` - Pre-market starts
   - `phase:regular` - Market opens (THE PRIMARY TRIGGER)
   - `phase:post` - After-hours starts
   - `phase:closed` - Market closes

**Handler for `phase:regular`:**
```javascript
function handleMarketOpen() {
  // 1. Enable trading gate
  tradingModes.raiseCause({
    causeKey: 'market:open',
    mode: 'normal',
    sourceModule: 'bell',
    detail: 'Market is open for trading'
  });

  // 2. Ensure all subscriptions are active
  subscriptionManager.ensureAllActive();

  // 3. Log event
  events.record({
    type: 'market_open',
    source: 'bell',
    detail: { timestamp: clock.now() }
  });
}
```

### Phase D: Task Handler Registration

**File:** `src/scheduler/task-handlers.js` (new)

**Purpose:** Map scheduled task names from YAML to actual handler functions.

**Example from scheduled-tasks.yaml:**
```yaml
- name: bar_check
  schedule: "every 5s during regular"
  handler: reconciler.checkBars
  catch_up: skip
```

**Handler Registration:**
```javascript
const taskHandlers = {
  'bar_check': () => reconciler.checkBars(),
  'position_reconcile': () => reconciler.runPositionCheck(),
  'order_reconcile': () => reconciler.runOrderCheck(),
  'heartbeat': () => ibkrConnection.ping(),
  // ... etc
};

scheduler.registerHandlers(taskHandlers);
```

### Phase E: Session Runner Integration

**File:** `src/trading/session-runner.js` (modify)

**Current State:** Exists, has start() method, but is never instantiated.

**Required Changes:**
1. Create SessionRunner instance in orchestrator
2. Pass IBKR callbacks for 5-second real-time bars
3. Start session runner when market opens

**Integration:**
```javascript
// In orchestrator.js
const sessionRunner = new SessionRunner({
  requestRealTimeBars: ibkrConnection.reqRealTimeBars.bind(ibkrConnection),
  requestMktData: ibkrConnection.reqMktData.bind(ibkrConnection)
});

bell.on('phase:regular', () => {
  sessionRunner.start();
});

bell.on('phase:closed', () => {
  sessionRunner.stop();
});
```

## Implementation Order

```
┌─────────────────────────────────────────────────────────────────┐
│ Phase A: Startup Orchestrator                                    │
│ - Create src/startup/orchestrator.js                            │
│ - Wire into app.js                                              │
│ - Add waitForConnectionReady() logic                            │
└───────────────────────────┬─────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────┐
│ Phase B: Subscription Manager Init                               │
│ - Add init() to subscription-manager.js                         │
│ - Wire IBKR callbacks                                           │
│ - Test with single symbol subscription                          │
└───────────────────────────┬─────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────┐
│ Phase C: Bell Events                                             │
│ - Add EventEmitter to bell.js                                   │
│ - Emit phase transition events                                  │
│ - Create market-open handler                                    │
└───────────────────────────┬─────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────┐
│ Phase D: Task Handler Registration                               │
│ - Create task-handlers.js                                       │
│ - Register handlers with scheduler                              │
│ - Start scheduler in orchestrator                               │
└───────────────────────────┬─────────────────────────────────────┘
                            │
                            ▼
┌─────────────────────────────────────────────────────────────────┐
│ Phase E: Session Runner                                          │
│ - Instantiate in orchestrator                                   │
│ - Wire to Bell events                                           │
│ - Enable real-time 5-second bars                                │
└─────────────────────────────────────────────────────────────────┘
```

## Testing Strategy

### Unit Tests (per phase):
- Phase A: Mock IBKR, verify startup sequence
- Phase B: Verify subscriptions are created and tracked
- Phase C: Verify phase events are emitted correctly
- Phase D: Verify task handlers are called on schedule
- Phase E: Verify session runner starts/stops with market

### Integration Test:
1. Start MIDAS with paper account
2. Wait for IBKR connection
3. Verify bar subscriptions created for watchlist
4. Wait for market open (or use clock simulation)
5. Verify bars are being stored in database
6. Query `bars` table - should have data

### Manual Verification:
```sql
-- After running during market hours:
SELECT COUNT(*) FROM bars;  -- Should be > 0
SELECT symbol, COUNT(*) as bar_count
FROM bars
GROUP BY symbol;
```

## Database Requirements

### Watchlist Table
Currently NO watchlist table exists. Need to add:

```sql
CREATE TABLE watchlist (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL REFERENCES accounts(id),
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE(account_id, con_id)
);
```

Alternatively, derive watchlist from existing positions + configured symbols.

## Configuration Requirements

### Environment or Config File
Need to specify which symbols to subscribe to. Options:
1. Derive from `positions` table (subscribe to what we hold)
2. Add `watchlist` table (subscribe to configured list)
3. Config file: `config/watchlist.yaml`

Recommended: Option 2 (watchlist table) for flexibility.

## Risk Considerations

1. **Rate Limits:** IBKR limits historical data requests. Need pacing.
2. **Connection Loss:** Must resubscribe on reconnection.
3. **Market Holidays:** Bell must know about holidays.
4. **Partial Fills:** Ensure bar ingest is idempotent.

## Success Criteria

After implementation, the following must be true:

1. `node app.js` starts and connects to IBKR
2. Bar subscriptions are automatically created for watchlist symbols
3. On market open, bars begin flowing into `bars` table
4. Scheduler runs periodic tasks (bar checks, reconciliation)
5. On market close, trading gate is lowered
6. `SELECT COUNT(*) FROM bars` returns > 0 after a trading session

## Estimated Scope

| Phase | Files Modified | Files Created | Complexity |
|-------|----------------|---------------|------------|
| A | 1 (app.js) | 1 (orchestrator.js) | Medium |
| B | 1 (subscription-manager.js) | 0 | Low |
| C | 1 (bell.js) | 0 | Low |
| D | 1 (scheduler/index.js) | 1 (task-handlers.js) | Medium |
| E | 1 (session-runner.js) | 0 | Low |

**Migration:** 1 new migration for `watchlist` table (if option 2 chosen)

## References

- `ref/MIDAS_V2_REFERENCE.md` lines 4546-4580: Startup sequence specification
- `docs/V2PLAN2.0.md` Phase 9 (Walking Skeleton): Integration requirements
- `config/scheduled-tasks.yaml`: Task definitions
- `test/phase-07/run-all.js`: Bar store tests (all pass)
