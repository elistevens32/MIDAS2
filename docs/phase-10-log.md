# Phase 10: Assay - Strategy Evaluation Engine

## Overview

Phase 10 implements the strategy evaluation engine that replaces the hardcoded signal source from Phase 9. The core principle is that strategies are **pure functions** with no base class, no event bus, and ONE SYNCHRONOUS CALL STACK.

## Files Created

| File | Purpose |
|------|---------|
| `src/assay/strategy-context.js` | Builds frozen context with all required fields |
| `src/assay/strategy-loader.js` | Loads strategies, rejects async at load time |
| `src/assay/strategy-evaluator.js` | Core evaluation with instance isolation |
| `src/assay/circuit-breaker.js` | Failure handling with configurable threshold |
| `src/assay/state-manager.js` | State persistence with 64KB error cap |
| `src/assay/config-manager.js` | Config freeze/unfreeze for positions |
| `src/assay/engine.js` | Main entry point replacing hardcoded-signal.js |

## Files Removed

| File | Reason |
|------|--------|
| `src/assay/hardcoded-signal.js` | Replaced by engine.js |

## Key Design Decisions

### 1. Pure Function Strategies
- Signature: `evaluate(context) -> { targetPosition, nextState }`
- NO base class inheritance
- NO event emitters or callbacks
- ONE SYNCHRONOUS CALL STACK

### 2. Context Has NO CLOCK
- Time comes ONLY from `context.timestamp`
- Strategies cannot read wall clock time
- Ensures deterministic behavior for replay/testing

### 3. Async Strategies REJECTED
- Detection at load time, not runtime
- Clear error message explaining why
- Prevents non-deterministic behavior

### 4. Instance Isolation
- One instance throwing does NOT affect others
- Circuit breaker tracks failures per instance
- No shared mutable state between instances

### 5. 64KB State Cap is ERROR
- NOT silent truncation
- Clear error message with size details
- Strategy must manage its own state size

### 6. Config Freeze on Position
- When position opens: config frozen
- When position closes: config unfrozen
- Ensures consistent parameters during position lifecycle

## Context Fields

```javascript
{
  timestamp,          // Bar timestamp (ONLY time source)
  instanceId,         // Strategy instance identifier
  bars,               // Historical bar data by timeframe
  position,           // Current position state
  pendingQuantity,    // Quantity in pending orders
  state,              // Strategy's persisted state
  params,             // Strategy parameters (frozen)
  instruments,        // Instrument metadata
  session: {
    phase,            // 'opening_drive', 'regular', 'closing', etc.
    minutesFromOpen,
    minutesToClose,
    isHalfDay,
    barsRemainingInSession
  },
  today,              // Date info from timestamp
  events,             // Recent events
  lastEvaluationAt    // Previous evaluation timestamp
}
```

## Circuit Breaker States

1. **closed**: Normal operation
2. **open**: Instance disabled, position handled per policy
3. **half_open**: Testing if instance can recover

## Test Coverage

- 71 tests total
- Strategy loading and async rejection
- Context building and immutability
- Evaluation with instance isolation
- Circuit breaker state transitions
- State management with size limits
- Config freeze/unfreeze behavior
- Engine initialization and evaluation
- Determinism verification

## Exit Criteria Met

- [x] Pure function signature `evaluate(context) -> { targetPosition, nextState }`
- [x] Context contains NO CLOCK
- [x] Async strategies REJECTED AT LOAD
- [x] Instance isolation verified
- [x] Circuit breaker trips after N consecutive failures
- [x] 64KB state cap throws ERROR
- [x] Config reload applies to NEW ENTRIES ONLY
- [x] Hardcoded signal source removed

## Integration Notes

The `engine.js` provides the same interface as `hardcoded-signal.js` for pipeline compatibility:

```javascript
const result = engine.evaluate(context);
// Returns: { normalizedTarget, reason, source: 'assay-engine', ... }
```
