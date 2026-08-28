# Client Lifecycle Probe Result

## Phase 4.1 - IBKR Client Lifecycle Investigation

**Date:** 2026-08-28
**Branch:** phase-04-connectivity
**Probe Script:** scripts/probe-client-lifecycle.js

---

## Executive Summary

**Outcome: C (Register Per Client with Teardown)**

The probe could not complete because no IB Gateway or TWS instance was available in the development environment. Per the Phase 4 specification, when the probe result is ambiguous or inconclusive, Outcome C must be implemented as it is correct under all outcomes.

---

## Probe Execution Details

### Environment
- Host: 127.0.0.1
- Attempted Ports: 4002 (Gateway Paper), 7497 (TWS Paper)
- Package: @stoqey/ib (installed successfully)

### Execution Result
```
[2026-08-28T17:42:10.255Z] EVENT: error - code=502, reqId=-1, message=connect ECONNREFUSED 127.0.0.1:4002
[2026-08-28T17:42:10.256Z] EVENT: error - code=502, reqId=-1, message=connect ECONNREFUSED 127.0.0.1:7497
```

The probe failed to establish any connection to IBKR services. This is expected in a development environment without IB Gateway or TWS running.

### Classification
- **Graceful Disconnect Test:** Not executed (no connection)
- **Abrupt Disconnect Test:** Not executed (no connection)
- **Reconnect Listener Fire Test:** Not executed (no connection)

---

## Decision Tree Analysis

Per V2PLAN2.0.md Phase 4.1:

```
If probe result is ambiguous or inconclusive → Outcome C
If probe result differs between graceful and abrupt disconnects → Outcome C
```

Since no data was collected, the result is definitionally **inconclusive**.

---

## Outcome C Specification

The event dispatcher will implement the following pattern:

### 1. Register Per Client Instance
Event listeners are registered each time a new IBApi client is created, not once at module initialization.

### 2. Pass Client as Parameter
Handler functions receive the client instance as a parameter, enabling proper isolation between clients.

```javascript
function handleConnected(client) {
  // Handler receives client context
}

function handleError(client, err, code, reqId) {
  // Handler receives client context plus event data
}
```

### 3. Teardown Before Registering
Before registering new listeners, any existing listeners from a previous client instance are explicitly removed:

```javascript
function registerListeners(client) {
  // Remove any existing listeners first
  client.removeListener('connected', handleConnected);
  client.removeListener('error', handleError);
  // ... etc

  // Then register fresh
  client.on('connected', handleConnected);
  client.on('error', handleError);
  // ... etc
}
```

### 4. Named Handler Functions Only
Per standing constraint, all handlers are named functions (never inline arrows):

```javascript
// CORRECT
function handleConnected(client) { /* ... */ }
client.on('connected', handleConnected);

// FORBIDDEN
client.on('connected', () => { /* ... */ });
```

### 5. Never removeAllListeners()
Per standing constraint, removeAllListeners() is never called. Each listener is explicitly removed by name.

---

## Implementation Implications

### Event Dispatcher (4.3)
- Will export a `registerListeners(client)` function
- Will export a `unregisterListeners(client)` function
- All handlers are top-level named functions
- Handlers receive client as first parameter

### Connection Supervisor (4.6)
- Calls `unregisterListeners(oldClient)` before destroying old client
- Calls `registerListeners(newClient)` after creating new client
- Ensures no listener leaks across reconnection cycles

### Reconnect Resource Test (4.7)
- Verifies exact listener counts across 10 reconnect cycles
- Asserts no listener accumulation
- Validates proper teardown/setup sequence

---

## Rationale for Defaulting to Outcome C

1. **Safety:** Outcome C is correct regardless of actual IBApi behavior
2. **Predictability:** Explicit teardown/setup eliminates ambiguity
3. **Testability:** Clear lifecycle makes testing easier
4. **Future-Proof:** Works even if IBApi behavior changes between versions

---

## Files Created for Phase 4.1

| File | Purpose |
|------|---------|
| `src/broker/constants.js` | Port constants (single source of truth) |
| `scripts/probe-client-lifecycle.js` | Lifecycle probe script |
| `docs/CLIENT_LIFECYCLE_PROBE_RESULT.md` | This document |

---

## Next Steps

Proceed with Phase 4.2 through 4.7 using Outcome C pattern:

1. **4.2** - Connection state machine with readiness gate
2. **4.3** - Event dispatcher (per Outcome C)
3. **4.4** - Request tracker
4. **4.5** - Message classifier and per-farm health
5. **4.6** - Connection supervisor
6. **4.7** - Reconnect resource test (10 cycles, exact counts)
