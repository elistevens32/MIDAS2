# IBKR Connection Market Hours Plan (Revised v2)

## Problem Statement

MIDAS attempts to reconnect to IBKR Gateway during market closed hours. Reconnection attempts accumulate, cross thresholds, and eventually stop or cause persistent amber status.

**Root Cause (THE BUG)**:
```javascript
// src/broker/ibkr-connection.js:37-38
MAX_RECONNECT_ATTEMPTS = 10
RECONNECT_DELAY_MS = 5000
```
Ten attempts at 5 seconds = 50 seconds, then **permanent surrender**. This is wrong *during* market hours. Gateway down for two minutes at 10:15 and MIDAS stays disconnected all session.

**Secondary Issue**: No distinction between overnight (acceptable) and market hours (critical) disconnection.

---

## Corrected Model

### Two Different Things, Previously Conflated

| | Maintained Connection | Probe |
|---|---|---|
| What it is | Live session, subscriptions active, event stream flowing | Connect, verify readiness, disconnect |
| Duration | Continuous | ~2 seconds |
| State held | Listeners, request tracker, subscriptions | None |
| Answers | "What is happening right now?" | "Is Gateway healthy and authenticated?" |
| Overnight value | **Almost none — nothing is happening** | **High — catches failed restart and credential window** |

### The Overnight Probe Catches What Matters

| Event | Maintained Connection Needed? |
|---|---|
| Gateway daily restart fails | **No — a probe detects it** |
| Weekly credential window needs 2FA | **No — a probe detects it** |
| Corporate action processes overnight | No — surfaces at morning reconciliation |
| Position or stop changes | **Nothing changes. The market is closed.** |

**Holding a session for seventeen hours to confirm nothing happened is not worth doing.** A probe every fifteen minutes achieves the detection that matters.

---

## Existing Infrastructure

### Already Built (Can Leverage)

| Component | Location | What It Does |
|-----------|----------|--------------|
| `verify-gateway.js` | `scripts/` | **90% of probe logic** - connects, verifies, disconnects on client ID 200 |
| `client-id-bands.js` | `config/` | Probe band (200-209) already defined |
| `reconciler.js` | `src/safety/` | Position/order/cash reconciliation |
| `bell.js` | `src/scheduler/` | Market phases, `getNextOpen()`, `isOpen()` |
| `connection-supervisor.js` | `src/broker/` | Exponential backoff, credential window pattern |

### The Bug Location

```javascript
// src/broker/ibkr-connection.js:37-38 - CURRENTLY ACTIVE
const MAX_RECONNECT_ATTEMPTS = 10;  // ← DELETE THIS
const RECONNECT_DELAY_MS = 5000;    // ← Change to base for exponential
```

---

## Connection Schedule (Bell-Driven, Session-Relative)

**All boundaries are session-relative, resolved through The Bell. No absolute clock times.**

| Phase | Window | Connection | Probe | Backoff | Alert |
|---|---|---|---|---|---|
| **Pre-open ramp** | `open-60m` → `open-30m` | **Connect and verify** | — | 5s → 30s | After 5 min |
| **Pre-market** | `open-30m` → `open` | **Maintained** | — | 5s → 30s | **Immediately** |
| **Regular hours** | `open` → `close` | **Maintained** | — | 5s → 60s | **Immediately** |
| **After-hours** | `close` → `close+60m` | Maintained | — | 60s | After 30 min |
| **Settlement** | `close+60m` → `close+120m` | Final reconciliation | — | 60s | After 30 min |
| **Overnight** | `close+120m` → `open-60m` | **Disconnected** | **15 min** | — | 3 consecutive failures |
| **Weekend** | Fri `close+120m` → Mon `open-60m` | **Disconnected** | **30 min** | — | Only if unresolved by Sun 18:00 |
| **Holiday** | Non-trading day | **Disconnected** | **30 min** (weekend cadence) | — | Same as weekend |
| **Gateway restart** | Configured window | Disconnected | **Suppressed** | — | Alert on overrun |
| **Credential window** | Sun ~01:00 | Disconnected | **Detects 2FA** | — | **Alert Sun evening if unresolved** |

**Half-day example**: 13:00 close → settlement ends at 15:00, not 18:00.

**Holiday handling**: Any non-trading day (per The Bell) uses weekend probe cadence (30 min). The day before a holiday is a normal session. The day after resumes normally.

**Probes during connected phases**: Deliberately skipped. The maintained connection *is* the health signal; a probe would be redundant.

---

## Phase −1: Resolve Two Implementations

**Before any other work, determine which connection implementation is live.**

| File | Status | Architecture |
|------|--------|--------------|
| `ibkr-connection.js` | Phase 0, currently active | Single global connection |
| `connection-supervisor.js` | Phase 4, per-account | Multi-account capable |

**Decision required:**
- If `connection-supervisor.js` is dead code → **delete it**
- If it's the intended architecture → **fix it and delete `ibkr-connection.js`**

**Patching one and ignoring the other guarantees divergence.** Multi-account requires per-account supervision, which `ibkr-connection.js` cannot provide.

**Deliverable**: Report which implementation is reachable at runtime. Recommend which survives.

**Effort**: 1 hour

---

## Phase 0: Fix The Bug

**File**: Whichever implementation survives Phase −1

**Changes:**

1. **Remove `MAX_RECONNECT_ATTEMPTS`** — within a connected phase, retry indefinitely
2. **Per-instance backoff** (not module-level) with reset on success
3. **Exponential backoff** with cap at 60 seconds and jitter

```javascript
// WRONG: Module-level shared state
let currentBackoff = BACKOFF_BASE_MS;   // Shared by all accounts!

// CORRECT: Per-connection instance state
class Connection {
  constructor(accountId) {
    this.accountId = accountId;
    this.currentBackoff = BACKOFF_BASE_MS;
  }

  onConnected() {
    this.currentBackoff = BACKOFF_BASE_MS;   // Reset on EVERY success
  }

  nextDelay() {
    const jitter = this.currentBackoff * BACKOFF_JITTER * (Math.random() - 0.5) * 2;
    const delay = Math.round(this.currentBackoff + jitter);
    this.currentBackoff = Math.min(this.currentBackoff * 1.5, BACKOFF_CAP_MS);
    return delay;
  }
}
```

**Exit criteria:**
- [ ] `MAX_RECONNECT_ATTEMPTS` removed — supervisor retries indefinitely within connected phase
- [ ] Backoff is per-connection, not module-level
- [ ] **`resetBackoff()` called on every successful connection** — verified by forcing long outage, reconnecting, then forcing brief one and asserting it starts at 5s
- [ ] Two accounts failing simultaneously do not affect each other's backoff

**Effort**: 2.5 hours

---

## Phase 1: Gateway Probe Service

**New File**: `src/broker/gateway-probe.js`

Adapts `scripts/verify-gateway.js` into a periodic service:

```
For each configured account, every N minutes:
  1. Connect on DEDICATED probe client ID (band 200-209)
  2. Wait for nextValidId AND managedAccounts (10s timeout)
  3. Record: reachable, authenticated, account ID, server version, latency
  4. Disconnect cleanly
  5. Write result to gateway_probes table
```

**Three outcomes:**
- `healthy` — Gateway up and authenticated
- `unreachable` — Gateway down or restarting
- `unauthenticated` — **2FA needed** (credential window signal)

**The `unauthenticated` outcome is highest-value.** It distinguishes "Gateway is down" from "Gateway needs your phone" — completely different responses.

**New Migration**: `migrations/320_gateway_probes.sql`

```sql
CREATE TABLE gateway_probes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  probed_at INTEGER NOT NULL,
  outcome TEXT NOT NULL,           -- healthy | unreachable | unauthenticated | timeout
  latency_ms INTEGER,
  account_id_returned TEXT,
  server_version TEXT,
  detail TEXT,
  CHECK (outcome IN ('healthy','unreachable','unauthenticated','timeout'))
);
CREATE INDEX idx_probes_recent ON gateway_probes(account_id, probed_at DESC);
```

**Exit criteria:**
- [ ] Probes run at configured intervals during overnight/weekend
- [ ] All three outcomes are correctly detected
- [ ] Probe results are persisted to `gateway_probes`

**Effort**: 3 hours

---

## Phase 2: Connection Schedule + Startup Decision

**New File**: `src/broker/connection-schedule.js`

The Bell drives phase, connection mode, backoff, and alert policy.

### Startup Consults the Schedule

**Critical**: A restart at 03:00 must NOT connect — it should enter probe mode.

```
On startup:
  1. Load the connection schedule
  2. Determine the current phase from The Bell
  3. If mode is 'connected' → connect normally
  4. If mode is 'probe' → enter probe mode, do NOT connect
  5. If mode is 'probe' AND an open position exists → connect once,
     reconcile, verify protective orders, then disconnect to probe mode
  6. Log the startup decision and its reason
```

**Step 5 is the exception worth building.** A restart that discovers an open position should verify against the broker before going into standby.

```javascript
const bell = require('../scheduler/bell');

function getConnectionPolicy(symbol, timestamp) {
  const phase = bell.getPhase(symbol, timestamp);
  const nextOpen = bell.getNextOpen(symbol, timestamp);

  // All boundaries are session-relative
  // Returns: { mode, probeInterval, backoff, alertDelay }
  // mode: 'connected' | 'probe' | 'disconnected'
}

function onStartup(hasOpenPosition) {
  const policy = getConnectionPolicy('SPY', clock.now());

  if (policy.mode === 'connected') {
    return { action: 'connect', reason: 'market hours' };
  }

  if (policy.mode === 'probe' && hasOpenPosition) {
    return { action: 'connect_verify_disconnect', reason: 'overnight with open position' };
  }

  return { action: 'probe_mode', reason: 'outside market hours' };
}
```

**Exit criteria:**
- [ ] Every boundary is session-relative, resolved through The Bell
- [ ] **A half day (13:00 close) produces handoff at 15:00, not 18:00** — verify against half-day fixture
- [ ] No absolute clock time appears in the schedule module
- [ ] MIDAS started at 03:00 enters probe mode without connecting
- [ ] MIDAS started at 03:00 **with an open position** connects, reconciles, verifies stops, then returns to probe mode
- [ ] The startup decision and its reason are logged

**Effort**: 4 hours

---

## Phase 3a: Overnight Handoff + Session Snapshot

### Going Into Overnight (`close+60m` → `close+120m`)

Not simply dropping the socket. A sequence:

1. **Confirm Control Strategy harness is stopped** (if running) — no cycle mid-flight when socket drops
2. **Final reconciliation** — positions, orders, cash, P&L must agree
3. **Verify protective orders** via `reqAllOpenOrders` — every open position has its stop live
4. **Record end-of-session snapshot** — what MIDAS believes it holds
5. **Cancel market data subscriptions** cleanly
6. **Disconnect deliberately** — logged as expected, not failure
7. **Enter overnight probe mode**

**CRITICAL**: If step 2 or 3 fails, **do not disconnect**. Stay connected, alert, and hold until resolved.

**New Migration**: `migrations/321_session_snapshots.sql`

```sql
CREATE TABLE session_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  session_date TEXT NOT NULL,           -- YYYY-MM-DD
  taken_at INTEGER NOT NULL,
  positions TEXT NOT NULL,              -- JSON: symbol, signed qty, avg entry
  open_orders TEXT NOT NULL,            -- JSON: order id, symbol, type, qty, status
  protective_orders TEXT NOT NULL,      -- JSON: which positions had which stops, GTC confirmed
  cash_cents INTEGER NOT NULL,
  net_liquidation_cents INTEGER NOT NULL,
  reconciliation_clean INTEGER NOT NULL,
  compared_at INTEGER,                  -- when the morning resume checked it
  comparison_result TEXT,               -- clean | discrepancy
  discrepancy_detail TEXT,
  UNIQUE(account_id, session_date)
);
```

**`protective_orders` is the field that matters.** The morning comparison must confirm that every stop recorded at close is still live at the broker.

**Exit criteria:**
- [ ] A snapshot is written before every deliberate disconnect
- [ ] If final reconciliation fails, MIDAS does not disconnect — stays connected and alerts
- [ ] Control Strategy harness is confirmed stopped before disconnect

**Effort**: 3 hours

---

## Phase 3b: Morning Resume

### Coming Out of Overnight (`open-60m`)

1. **Connect and reach ready**
2. **Reconcile against overnight snapshot** — anything changed is surfaced here
3. **Refresh account state and contract details**
4. **Re-subscribe to market data**, verify type is live
5. **Backfill any bar gap** from previous close
6. **Confirm protective orders** still live at broker
7. **Pre-open readiness report** to Telegram at `open-30m`

**Step 2 matters most.** Any discrepancy escalates to `reduce_only` and alerts.

**Exit criteria:**
- [ ] Morning resume reads the snapshot and records `comparison_result`
- [ ] A protective order present at snapshot and absent in the morning **escalates to `reduce_only`**
- [ ] MIDAS is fully ready by `open-30m`
- [ ] Pre-open readiness report sent

**Effort**: 3 hours

---

## Phase 4: Alert Policy + Recovery Clearing

**Alerting is separate from connecting.** Put this in the notification router's severity rules, not in connection code.

| Phase | Alert on Disconnection |
|---|---|
| Regular hours | **Immediately** |
| Pre-market (`open-30m` → `open`) | **Immediately** |
| Pre-open ramp (`open-60m` → `open-30m`) | After 5 min |
| After-hours / settlement | After 30 min |
| **Overnight** | **3 consecutive probe failures** |
| **Weekend / Holiday** | Only if unresolved by Sunday 18:00 |
| Gateway restart window | **Never.** Alert only on overrun |
| **Credential window** | **Never during. Alert Sun evening if `unauthenticated` persists** |

### Alert Recovery Clearing

When probe outcome transitions to `healthy`:
- **Clear any pending alert** for that account
- **Send resolution notification** ("Gateway recovered")
- **Reset consecutive-failure counter**
- **Health display reflects latest probe**, not worst recent one

**Exit criteria:**
- [ ] Recovery clears the alert state and notifies
- [ ] The consecutive-failure counter resets on a healthy probe
- [ ] The display shows current state, not sticky worst state

**Effort**: 2.5 hours

---

## Phase 5: Health Display Enhancement

Show **market state + connection state + probe state** as three dimensions:

| Market | Connection | Last Probe | Display |
|---|---|---|---|
| Open | Connected | — | 🟢 Connected |
| Open | Disconnected | — | 🔴 Disconnected |
| Closed | Disconnected | healthy | ⚪ Standby — Gateway healthy |
| Closed | Disconnected | **unreachable** | 🟠 **Standby — Gateway unreachable** |
| Closed | Disconnected | **unauthenticated** | 🔴 **2FA required** |

**The last row must be red even at 03:00 Sunday.** It's the one thing that will stop Monday's session.

Show **last probe time and outcome** throughout overnight: "Standby, last probe 14 min ago, healthy"

**Exit criteria:**
- [ ] Health display distinguishes standby-healthy, standby-unreachable, and 2FA-required
- [ ] Last probe time and outcome shown during overnight

**Effort**: 2 hours

---

## Phase 6: Session-Start Counter Reset

Wire counter reset to session start (pre-open ramp at `open-60m`):

```javascript
// When pre-open ramp begins
connection.resetCounters();  // disconnectsToday = 0, reconnectAttempts = 0
```

**Exit criteria:**
- [ ] Counters reset at start of each session

**Effort**: 0.5 hours

---

## Configuration

```yaml
connection:
  phases:
    pre_open_ramp: "open-60m"        # connect and verify
    pre_open_ready: "open-30m"       # must be fully ready
    settlement_end: "close+120m"     # disconnect after this
  backoff:
    base_ms: 5000
    cap_ms: 60000
    jitter: 0.2
  probe:
    overnight_interval_minutes: 15
    weekend_interval_minutes: 30     # also used for holidays
    timeout_ms: 10000
    client_id_band: [200, 209]
    consecutive_failures_before_alert: 3
```

**No hardcoded times, no hardcoded reference symbol** — session hours come from the account's configured instrument set via The Bell.

---

## Migration Number Allocation

| Plan | Range |
|------|-------|
| Control Strategy | 300–309 |
| Multi-account Phase 5 | 310–319 |
| **IBKR Connect** | **320–329** |

Migrations for this plan:
- `320_gateway_probes.sql`
- `321_session_snapshots.sql`

---

## File Changes Summary

| File | Type | Description |
|------|------|-------------|
| `src/broker/ibkr-connection.js` | MODIFY or DELETE | Depends on Phase −1 decision |
| `src/broker/connection-supervisor.js` | MODIFY or DELETE | Depends on Phase −1 decision |
| `src/broker/gateway-probe.js` | **NEW** | Periodic probe service (adapt verify-gateway.js) |
| `src/broker/connection-schedule.js` | **NEW** | Bell-driven connection policy + startup decision |
| `src/broker/overnight-handoff.js` | **NEW** | Final reconciliation, snapshot, deliberate disconnect |
| `src/broker/morning-resume.js` | **NEW** | Reconcile vs snapshot, refresh, re-subscribe |
| `migrations/320_gateway_probes.sql` | **NEW** | Probe outcome table |
| `migrations/321_session_snapshots.sql` | **NEW** | End-of-session snapshot table |
| `src/notifications/alert-policy.js` | MODIFY | Phase-aware alert severity + recovery clearing |
| `src/ui/health-collector.js` | MODIFY | Three-dimension display |
| `src/ui/health-aggregator.js` | MODIFY | Probe status in IBKR health |

---

## Implementation Order

| Phase | What | Effort | Dependencies |
|---|---|---|---|
| **−1** | **Report which implementation is live** | 1h | None — **do this first** |
| **0** | Fix `MAX_RECONNECT_ATTEMPTS`; per-instance backoff with reset | 2.5h | Phase −1 |
| **1** | Gateway probe service + migration 320 | 3h | Phase 0 |
| **2** | Connection schedule (session-relative) + startup decision | 4h | Phase 1 |
| **3a** | Overnight handoff + `session_snapshots` migration 321 | 3h | Phase 2 |
| **3b** | Morning resume with snapshot comparison | 3h | Phase 2 |
| **4** | Alert policy + recovery clearing | 2.5h | Phase 2 |
| **5** | Health display enhancement | 2h | Phase 1 |
| **6** | Session-start counter reset | 0.5h | Phase 2 |
| **Test** | Clock test mode for phase boundaries, half day, failed restart | 3h | All |

**Total: 24.5 hours**

---

## Testing Strategy

**Use the clock's test mode to advance through phase boundaries.** Do not wait for an actual weekend.

Test scenarios:
1. **Half-day session**: Verify 13:00 close → handoff at 15:00
2. **Overnight startup**: Verify 03:00 boot enters probe mode
3. **Overnight startup with position**: Verify connect-reconcile-disconnect sequence
4. **Failed Gateway restart**: Verify probe detects within one interval
5. **Credential window (2FA)**: Verify `unauthenticated` outcome and Sunday evening alert
6. **Recovery after failure**: Verify alert clears and notification sent
7. **Weekend cadence**: Verify 30-minute probe interval
8. **Holiday**: Verify weekend cadence used for non-trading day

---

## Success Criteria

1. **`MAX_RECONNECT_ATTEMPTS` removed** — supervisor retries indefinitely within connected phase
2. **Backoff is per-instance with reset on success** — verified by test
3. MIDAS disconnects deliberately after settlement, only after clean final reconciliation
4. **If final reconciliation fails, MIDAS does not disconnect** — stays connected and alerts
5. **Startup consults the schedule** — 03:00 restart enters probe mode
6. **All boundaries are session-relative** — half day handled correctly
7. Overnight probes run every 15 minutes and record outcomes
8. **Failed Gateway restart detected within one probe interval**, not at pre-open
9. **Credential window produces `unauthenticated` probe result** and alert Sunday evening
10. MIDAS connects at `open-60m` and is fully ready by `open-30m`
11. **Morning reconciliation compares against end-of-session snapshot** — discrepancy → `reduce_only`
12. **A protective order missing in morning escalates to `reduce_only`**
13. No alert fires for expected overnight disconnection
14. **Recovery clears alert state and notifies**
15. Health display distinguishes standby-healthy, standby-unreachable, and 2FA-required
16. **Only one connection implementation exists after Phase −1**
17. All times and intervals configurable; no hardcoded reference symbol
18. **Holiday uses weekend probe cadence**

---

## The Corrected Principle

> **Overnight, MIDAS does not need a connection. It needs to know Gateway is healthy.**
>
> Those are different requirements with very different costs. A maintained session for seventeen hours confirms nothing changed in a market that was closed. A two-second probe every fifteen minutes catches the two things that actually go wrong overnight — a failed restart and an expired credential — and catches them in time to fix before the open.
