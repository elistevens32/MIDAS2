# MIDAS — Async Readiness Reference

**Status:** Binding. Any module that waits on asynchronous events must conform.
**Scope:** All phases, all plans, all future development.
**How to use:** Cited in the `Inherits` block of any phase that touches subscriptions, broker events, contract details, account state, or startup sequencing.

---

## The principle

> **When readiness depends on several events, signal ready only when ALL of them have arrived — in any order. Resolving on the first is a defect.**

This is not a style preference. It has already produced three bugs in this codebase, and it will produce more, because the failure is invisible in testing that fires events in the documented order.

---

## Why this keeps happening

IBKR delivers readiness as **several independent events with no ordering guarantee.** Most documentation and example code shows one particular order, so implementations naturally assume it.

**Observed on this Gateway, contradicting the documented examples:**

```
managedAccounts: DUT059793     ← arrived FIRST
nextValidId: 1                 ← arrived SECOND
```

Almost every IBKR example shows `nextValidId` first.

An implementation that resolves on whichever arrives first will work perfectly in testing, work perfectly most of the time in production, and fail intermittently when the order changes — under load, after a reconnect, on a different Gateway version.

**Intermittent, order-dependent, and invisible in tests written against the documented sequence.** That is the worst combination of properties a bug can have.

---

## Bugs this pattern has already caused

| Module | Defect |
|---|---|
| `verify-gateway.js` | Resolved on `managedAccounts` alone; `cleanup()` removed listeners before `nextValidId` arrived. Reported `API ready: NO` and `VERIFICATION PASSED` simultaneously. |
| `connection-manager.js` | Transitioned to `READY` on `nextValidId` alone. Requests could be issued before the account was known. |
| `connection-supervisor.js` | Emitted `ready` on `nextValidId` alone. Downstream consumers proceeded on a half-ready connection. |

All three from one pattern. All three found only because a symptom happened to surface in a diagnostic script.

---

## The required implementation

### The shape

```javascript
class SomethingReady {
  constructor() {
    this._received = {
      eventA: false,
      eventB: false,
      eventC: false
    };
    this._ready = false;
  }

  _mark(name) {
    this._received[name] = true;
    this._checkReadiness();      // ONE place decides
  }

  _checkReadiness() {
    if (this._ready) return;                              // idempotent
    if (!Object.values(this._received).every(Boolean)) return;
    this._ready = true;
    this.emit('ready');
  }

  handleEventA(...) { /* store data */ this._mark('eventA'); }
  handleEventB(...) { /* store data */ this._mark('eventB'); }
  handleEventC(...) { /* store data */ this._mark('eventC'); }
}
```

### Five rules

**1. One flag per required event.** Not a counter — a named boolean. A counter cannot tell you *which* event is missing when a timeout fires, and that is the only thing you want to know at 3am.

**2. One readiness check, called from every handler.** Never decide readiness inside an individual event handler. That is how `connection-supervisor.js` came to emit `ready` from `_handleNextValidId()`.

**3. Idempotent.** Ready fires once. A duplicate event must not re-emit.

**4. Listeners survive until all events arrive or the timeout expires.** Never tear down after the first. This was the second half of the `verify-gateway.js` bug and it is easy to miss, because the resolve condition looks correct while cleanup silently drops the rest.

**5. Timeouts name the missing event.**

```javascript
// WRONG — tells you nothing
throw new Error('Readiness timeout');

// RIGHT — tells you where to look
const missing = Object.entries(this._received)
  .filter(([, got]) => !got)
  .map(([name]) => name);
throw new Error(`Readiness timeout after ${ms}ms. Never received: ${missing.join(', ')}`);
```

---

## The catalogue

Every multi-event readiness point known in MIDAS. **Add to this table whenever a new one is built.**

### Connection readiness

| Events required | Notes |
|---|---|
| `nextValidId` | Order ID sequence assigned |
| `managedAccounts` | Account list known |

**Never signal ready on one.** Without `nextValidId` there is no order ID; without `managedAccounts` the account is unknown. Both are prerequisites for any request.

**Status:** Fixed in `connection-manager.js` and `connection-supervisor.js`.

### Contract details

| Events required | Notes |
|---|---|
| `contractDetails` × N | Fires **once per matching contract** |
| `contractDetailsEnd` | Delivery complete |

**The trap:** resolving on the first `contractDetails` takes one contract and discards the rest. An ambiguous symbol returns several, and you would silently use whichever arrived first.

**Correct:** accumulate every `contractDetails`, resolve on `contractDetailsEnd`, then validate the count.

### Account summary

| Events required | Notes |
|---|---|
| `accountSummary` × N | One per requested tag |
| `accountSummaryEnd` | Delivery complete |

**The trap:** resolving before `accountSummaryEnd` yields partial data. **Account equity feeds the position sizer** — a partial summary means sizing against an incomplete picture.

**Correct:** accumulate, resolve on End, then assert every requested tag is present.

### Historical data / backfill

| Events required | Notes |
|---|---|
| `historicalData` × N | One per bar |
| `historicalDataEnd` | Delivery complete |

**The trap:** the first bar does not mean the request succeeded.

### Real-time subscription

| Events required | Notes |
|---|---|
| `historicalDataEnd` | Backfill portion complete |
| First `realtimeBar` or updated bar | **Streaming actually started** |

**The trap and it is a serious one:** with `keepUpToDate=true`, historical delivery ending does **not** prove streaming began. A subscription that completes backfill and never streams is a **silent failure** — no error, no data.

**Correct:** require both. Alert if streaming has not begun within one bar period after `historicalDataEnd`.

### Multi-symbol subscription

| Events required | Notes |
|---|---|
| Per-symbol confirmation × N | Every declared symbol |

**The trap:** "subscriptions started" when the first symbol confirms. Three of four symbols streaming looks healthy and produces evaluations on partial data.

**Correct:** track per symbol. Report which are outstanding.

### Multi-account startup

| Events required | Notes |
|---|---|
| Per-account ready × N | Every enabled account |

**Nuance — the one place partial is acceptable.** One account ready is enough to **start**. But an account that never reaches ready must raise an **account-scoped mode cause**, not be silently absent.

The rule: **partial readiness may permit progress, but never silently.** Every unfulfilled dependency is visible.

### Market data type

| Events required | Notes |
|---|---|
| `marketDataType` | Response to `reqMarketDataType` |

**The trap:** assuming live data rather than awaiting the response. Silent degradation to delayed is the failure mode that corrupts every price-derived value downstream.

---

## Required tests

Every readiness point gets these. **Cases 3 and 4 are the point of the exercise** — the connection bug would have passed a test that only fired events in the documented order.

```javascript
describe('<component> readiness', () => {
  it('does NOT signal ready on eventA alone', ...);
  it('does NOT signal ready on eventB alone', ...);
  it('signals ready when A then B', ...);          // documented order
  it('signals ready when B then A', ...);          // REVERSED — the real test
  it('signals ready exactly once on duplicate events', ...);
  it('keeps listeners registered until all events arrive', ...);
  it('names the missing event on timeout', ...);
});
```

These live in `test/constraints/multi-event-readiness.test.js`, alongside the other standing constraint tests — **not** as one-off tests beside the module.

**Verify each is able to fail.** Remove one required flag from the readiness check and confirm the test catches it. A readiness test that has never been observed failing is not evidence.

---

## Review checklist

Apply to any module handling asynchronous events:

- [ ] Is readiness derived from more than one event? If so, is there a flag per event?
- [ ] Does any individual handler decide readiness, rather than a single check?
- [ ] Is the check idempotent?
- [ ] Can any teardown path remove listeners before all events arrive?
- [ ] Does the timeout name which event was missing?
- [ ] Do tests fire the events in **reverse** order?
- [ ] If partial readiness is permitted, is the unfulfilled part **visible** — a mode cause, an alert, a health indicator?

---

## Anti-patterns

**Resolving in a handler**
```javascript
// WRONG
handleNextValidId(id) {
  this.orderId = id;
  this.emit('ready');        // the other event may not have arrived
}
```

**Cleanup before completion**
```javascript
// WRONG
handleManagedAccounts(accounts) {
  this.accounts = accounts;
  this.cleanup();            // removes the listener for nextValidId
  resolve();
}
```

**Counting instead of naming**
```javascript
// WRONG — cannot say what is missing
this.eventsReceived++;
if (this.eventsReceived >= 2) this.emit('ready');
```

**Assuming documented order**
```javascript
// WRONG — assumes nextValidId precedes managedAccounts
ib.on('nextValidId', () => {
  ib.on('managedAccounts', () => this.emit('ready'));   // registered too late
});
```

**Silent partial readiness**
```javascript
// WRONG — the second account is simply absent, and nothing says so
if (readyAccounts.length > 0) this.start();
```

---

## For plan authors

Any phase touching subscriptions, broker events, contract details, account state, or startup sequencing must:

1. **Cite this document** in its `Inherits` block
2. **Add any new readiness point to the catalogue above**
3. **Include this exit criterion:**

```
- [ ] Every multi-event readiness point in this phase requires ALL events,
      verified in BOTH arrival orders, with listeners surviving until all
      arrive or timeout, and timeouts naming the missing event
```

---

## The standing constraint

Add to every plan's Standing Constraints:

> **Readiness that depends on multiple events is signalled only when ALL have been received, in any order.** Resolving on the first is a defect. IBKR provides no ordering guarantee, and observed behaviour contradicts the documented examples.

---

## Why this document exists

This pattern produced three bugs before anyone noticed, and it was found by accident — a diagnostic script printing `PASSED` and `API ready: NO` in the same output.

Fixing those three does not prevent the fourth. The next handler will be written by someone following an IBKR example that shows one particular event order, and it will work until it doesn't.

**A principle that lives only in a completed phase reverts. A principle in a referenced document, with a permanent test and an exit criterion, does not.**
