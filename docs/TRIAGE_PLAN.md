# TRIAGE PLAN - Failure Mode Catalog and Response System

**Version:** 2.1
**Created:** 2026-09-03
**Updated:** 2026-09-03
**Status:** PLANNING

---

## GOVERNING PRINCIPLE

> **THIS IS NOT A BUG TRACKER.**
>
> A bug tracker manages one-off defects until they're fixed and closed. This system manages **failure modes** — categories of things that can go wrong at runtime — and the **standing response** MIDAS should take each time that category occurs.
>
> A bug gets fixed once. A failure mode gets a permanent, tested, automated response that fires every time it happens again.

---

## Motivating Finding

**`config/mode-causes.yaml` existed with 37 entries and was NEVER ENFORCED at runtime.**

The mode cause scope registry specified in LIVE_PAPER_PRE_DEV_REVIEW item 6 was implemented as `config/mode-causes.yaml` with 37 entries defining scope and default_mode for each cause type. However:

1. **The registry was never consulted.** The `raiseCause()` function in `src/safety/trading-modes.js` accepts caller-supplied `scope` and `mode` parameters. No code reads the registry.

2. **Every scope assignment was decoration.** The YAML file described what scopes SHOULD be, but callers passed whatever scope they wanted (usually `global` by default).

3. **Three scope bugs existed undetected:**
   - `stale_account_data` — code passed `global`, should be `account`
   - `circuit_breaker_trip` — code passed `global`, should be `instance`
   - `genuine_reconciliation_break` — code passed `global`, should be `account`

   Each would cause a paper-account problem to stop live trading under multi-account operation.

4. **False confidence.** A registry nobody reads is worse than no registry — it creates the illusion that scopes are governed when they are not.

**This plan replaces that pattern** with runtime enforcement: `raiseModeCause()` throws on uncatalogued causes, and tier/scope come from the registry, never from the caller.

---

## Purpose

Build a catalog of every known way MIDAS can fail, assign each one a tier that dictates how MIDAS reacts, write and test the response, and track what fraction of the catalog is actually verified — so you always know how close the system is to being trustworthy unattended.

---

## Two-Axis Categorization

Every failure mode gets tagged on two independent axes. Neither one replaces the other.

### Axis 1 — Module (where it lives)

Based on MIDAS V2 architecture:

| Module | Scope |
|--------|-------|
| `connectivity` | IBKR Gateway socket, auth/session, connection lifecycle |
| `execution` | Order submission, fills, cancels, order ID management |
| `reconciliation` | MIDAS's internal view of positions/orders vs. broker's actual view |
| `risk` | Trading mode enforcement, position sizing guards, circuit breakers |
| `market-data` | Quote/price feed staleness, gaps, bad ticks |
| `strategy` | Signal generation, pipeline evaluation, forward-test parity |
| `persistence` | SQLite state: write failures, migration failures, restart recovery |
| `scheduler` | Bar timing, session boundaries, market calendar |
| `tripwire` | Standing Constraint violations, invariant breaches |

**Add modules as the architecture grows.** Don't force a failure into a module it doesn't belong to — a new module is cheap; a mis-filed failure is a future debugging trap.

### Axis 2 — Severity Tier (how MIDAS responds)

Tiers map directly to MIDAS V2 trading modes (`src/safety/trading-modes.js`):

| Tier | Name | Trading Mode | Response | Example |
|------|------|--------------|----------|---------|
| **0** | Alert Only | `normal` continues | Observation event, no mode change. Log and alert, trading continues. | Market data delayed but within tolerance |
| **1** | Auto-recoverable | Returns to `normal` | Transient failure with known fix. Auto-recovery returns to normal mode. | Heartbeat timeout → reconnect → reconcile → resume |
| **2** | Reduce Only | Escalate to `reduce_only` | Recognized symptom requiring mode escalation. No new positions until human clears the cause. | Reconciliation mismatch, position sizing failure |
| **3** | Operator Required | Escalate to `wind_down` | Serious failure requiring immediate operator attention. Wind down exposure. | Uncaught exception in order path, constraint violation |

**Tier 3 catches always get converted** into a Tier 0-2 record once understood — the goal is to shrink the unrecognized category over time. When converted, set `superseded_by` on the original Tier 3 entry pointing to the new entry. The original is retained for history, not deleted.

**Mode clearing:** Tiers 2 and 3 set mode causes that persist until explicitly cleared by the operator. The cause is stored in SQLite (`mode_causes` table) and survives restarts.

---

## Inventory Record Schema

Each catalogued failure mode is one record with these fields:

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Short stable identifier, e.g. `CONN-003` |
| `module` | enum | One of the Axis 1 categories |
| `tier` | 0, 1, 2, 3 | Severity tier (maps to trading mode response) |
| `scope` | enum | `global` \| `account` \| `symbol` \| `instance` — what the failure affects |
| `symptom` | string | What's observed (log line, status code, mismatch pattern) |
| `detection` | string | How MIDAS notices this — which check, probe, or monitor catches it |
| `response` | string | The exact automated or manual procedure taken |
| `cause_key` | string | For Tier 2/3: the key used in `raiseModeCause(key, detail)` |
| `ib_event` | string | The @stoqey/ib event or IBKR error code this failure mode originates from, where applicable. Examples: `EventName.error:1100`, `EventName.disconnected`, `error:10197`. Null for failures not originating from the broker interface — scheduler drift, disk pressure, strategy circuit trips. |
| `status` | enum | `planned` → `cataloged` → `response_drafted` → `tested` → `verified` |
| `last_tested` | date | Date of last successful test of the response |
| `blocked_by` | string | What must land before this entry can progress. Null if actionable. |
| `superseded_by` | string | ID of the entry that replaced this one. Set when a Tier 3 unknown is understood and recatalogued. Original is RETAINED, not deleted. |
| `notes` | string | Edge cases, false-positive history, related failure modes |

**`status` is the field that drives the dashboard.** A failure mode isn't "done" until it's `verified` — drafted-but-untested doesn't count.

**`blocked_by`** explicitly marks entries that cannot progress. The dashboard computes actionable = total - blocked - superseded.

**`superseded_by`** preserves history when Tier 3 unknowns become understood. The original record shows what MIDAS did not recognize — useful for reviewing blind spots. Superseded entries are excluded from completion metrics but remain queryable.

### Scope Values

| Scope | Meaning | Example |
|-------|---------|---------|
| `global` | Affects entire MIDAS instance | Gateway disconnect, database corruption |
| `account` | Affects one trading account | Buying power exhausted, account-level restriction |
| `symbol` | Affects one symbol only | Halted security, symbol-specific data issue |
| `instance` | Affects one strategy instance | Strategy-specific timeout, pipeline evaluation failure |

### Status Progression

```
planned ──→ cataloged ──→ response_drafted ──→ tested ──→ verified
    │           │                │                │            │
    │           │                │                │            └── Response held up across
    │           │                │                │                repeated tests / real exposure
    │           │                │                │
    │           │                │                └── Deliberately triggered failure,
    │           │                │                    response fired and resolved correctly
    │           │                │
    │           │                └── Exact procedure written (code, not prose)
    │           │
    │           └── Failure observed, id assigned, tier set,
    │               DETECTION EXISTS in code
    │
    └── Condition anticipated, tier/scope assigned,
        NO DETECTION EXISTS YET
```

**`planned` entries are EXCLUDED from coverage metrics.** They represent anticipated failure modes where no detection code has been built. They appear in the orphan report as "registry entry with no detection point."

Moving `planned` → `cataloged` requires a detection point to exist in code. The dashboard shows the planned count separately: "N entries with no detection" represents the gap between what has been thought about and what has been built.

---

## Directory Structure

```
triage/
├── connectivity/
│   └── registry.yaml
├── execution/
│   └── registry.yaml
├── reconciliation/
│   └── registry.yaml
├── risk/
│   └── registry.yaml
├── market-data/
│   └── registry.yaml
├── strategy/
│   └── registry.yaml
├── persistence/
│   └── registry.yaml
├── scheduler/
│   └── registry.yaml
├── tripwire/
│   └── registry.yaml
├── dashboard-data.json      # Generated, never hand-edited
└── scripts/
    └── generate-dashboard.js
```

**One `registry.yaml` per module**, holding all its failure-mode records as a list. Not one file per failure — at current scale that would sprawl fast and make it harder to scan a whole module at once.

**Revisit** if any single module's registry grows unwieldy (50+ entries); split further then, not preemptively.

**`dashboard-data.json`** is generated by a script that reads all registries and computes rollup numbers — never edited by hand.

---

## Registry File Format

```yaml
# triage/connectivity/registry.yaml
module: connectivity
failure_modes:

  - id: CONN-001
    tier: 1
    scope: global
    symptom: "IBKR Gateway heartbeat timeout (no response within 30s)"
    detection: "ConnectionSupervisor.heartbeatCheck() returns false"
    response: |
      1. Log heartbeat failure with timestamp
      2. Initiate reconnection via ConnectionSupervisor.reconnect()
      3. On reconnect success: reconcile open orders and positions
      4. Resume normal operation
      5. If 3 consecutive reconnects fail: escalate to Tier 2
    cause_key: null  # Tier 1 auto-recovers, no cause set
    status: verified
    last_tested: 2026-08-15
    blocked_by: null
    superseded_by: null
    notes: "False positive if Gateway is in daily restart window (23:45-23:50)"

  - id: CONN-002
    tier: 2
    scope: global
    symptom: "Gateway TCP connect succeeds but readiness gate times out"
    detection: "ConnectionManager.isReady() false after 30s with socket open"
    response: |
      1. Log specific diagnostic: "Gateway dialog may be blocking API access"
      2. raiseModeCause('gateway_readiness_timeout', reason)
      3. Alert via Telegram with AcceptNonBrokerageAccountWarning check reminder
      4. Existing positions left alone, new entries blocked
    cause_key: gateway_readiness_timeout
    status: tested
    last_tested: 2026-09-01
    blocked_by: null
    superseded_by: null
    notes: "See RUNBOOK entry: API connections refused while Gateway appears healthy"

  - id: CONN-003
    tier: 1
    scope: global
    symptom: "Disconnect during daily restart window (23:45-23:50)"
    detection: "clock.isInRestartWindow() && disconnected"
    response: |
      1. Log as expected maintenance, not failure
      2. Suppress disconnect alert
      3. Set reconnection timer for window end + 2 minutes
      4. Resume normal operation on reconnect
    cause_key: null  # Tier 1 auto-recovers
    status: response_drafted
    last_tested: null
    blocked_by: null
    superseded_by: null
    notes: "Requires clock integration with restart window config"

  # Example: Blocked entry
  - id: EXEC-015
    tier: 2
    scope: symbol
    symptom: "Price does not conform to tick size (code 110)"
    detection: "message-classifier.js: MessageClass.ORDER_REJECTED"
    response: ""
    cause_key: order_tick_size_violation
    status: cataloged
    last_tested: null
    blocked_by: "v2 execution path rebuild"
    superseded_by: null
    notes: ""

  # Example: Superseded entry (Tier 3 converted to Tier 2)
  - id: CONN-099
    tier: 3
    scope: global
    symptom: "Unknown connection error during order submission"
    detection: "Uncaught exception in order path"
    response: "Wind down, alert, investigate"
    cause_key: unknown_connection_error
    status: cataloged
    last_tested: null
    blocked_by: null
    superseded_by: CONN-002  # Now understood as readiness gate timeout
    notes: "Originally Tier 3, identified as CONN-002 after investigation"
```

---

## Phase 0: Foundation (2h)

**Goal:** Create the directory structure and registry schema.

### 0.1 Create Directory Structure

```bash
mkdir -p triage/{connectivity,execution,reconciliation,risk,market-data,strategy,persistence,scheduler,tripwire,scripts}
```

### 0.2 Create Empty Registries

Create `registry.yaml` in each module directory with:

```yaml
module: <module-name>
failure_modes: []
```

### 0.3 Create Schema Validation

**File:** `triage/scripts/validate-registries.js`

Validates:
- All required fields present
- `tier` is 0, 1, 2, or 3
- `scope` is one of: `global`, `account`, `symbol`, `instance`
- `status` is one of: `planned`, `cataloged`, `response_drafted`, `tested`, `verified`
- `id` follows pattern: `MODULE-NNN`
- `id` is unique across all registries
- `last_tested` is null or valid ISO date
- `cause_key` is present for Tier 2 and Tier 3 entries (or explicitly null if auto-recovery handles it)
- `blocked_by` is null or non-empty string
- `superseded_by` is null or valid entry ID (and that ID exists)
- Superseded entries have `superseded_by` pointing to a different entry

### 0.4 Create Test for Schema Validation

**File:** `test/triage/registry-validation.test.js`

- Validates all registries pass schema
- Catches duplicate IDs across modules
- Verifies `verified` entries have `last_tested` date

**Exit Criteria:**
- [ ] All 9 module directories created
- [ ] Empty `registry.yaml` in each
- [ ] Schema validation script passes on empty registries
- [ ] Validation test in permanent test suite

---

## Phase 0.5: Registry Enforcement (3h)

**Goal:** Make the triage registry authoritative and enforced at runtime — not documentation that code can drift from.

This phase SUPERSEDES the mode cause scope registry from LIVE_PAPER_PRE_DEV_REVIEW item 6 (implemented as `config/mode-causes.yaml`). Two registries for one concept will diverge, and the divergence surfaces as a cause firing with the wrong scope. The triage registry is the single source of truth.

### Standing Rule: Static cause_keys

> **cause_key is ALWAYS static and always resolves to a registry entry.** The specific instance, account, symbol, or order id goes in `resource`, never in the key. A parameterized cause_key is a defect.

**Why this matters:** The existing code uses parameterized keys like `circuit_breaker:${instanceId}`. A lookup on `'circuit_breaker:inst-042'` will NEVER match the registry entry `'circuit_breaker_trip'`. Under enforcement, every call would throw.

**The fix:** Separate the stable key from the specific resource, following the Alerta convention:

```javascript
// WRONG - parameterized key
raiseCause({ causeKey: `circuit_breaker:${instanceId}`, ... })

// CORRECT - static key + resource
raiseModeCause('circuit_breaker_trip', {
  resource: instanceId,
  detail: 'N consecutive failures'
})
```

**Preserving cardinality:** Two instances circuit-breaking simultaneously need TWO separate cause rows, and clearing one must not clear the other. The `mode_causes` table uses `UNIQUE(cause_key, resource) WHERE cleared_at IS NULL`.

### 0.5.0 Schema Change (30m)

**Migration:** `migrations/NNN_add_resource_to_mode_causes.sql`

```sql
ALTER TABLE mode_causes ADD COLUMN resource TEXT;

-- Drop the old unique index on cause_key alone
DROP INDEX IF EXISTS idx_mode_causes_cause_key;

-- Create new partial unique index
CREATE UNIQUE INDEX idx_mode_causes_active
  ON mode_causes(cause_key, resource)
  WHERE cleared_at IS NULL;
```

### 0.5.1 Registry Loader (1h)

**File:** `src/triage/registry.js`

- Loads all `triage/*/registry.yaml` files at startup
- Validates schema: every entry has `id`, `module`, `tier`, `scope`, `status`
- Duplicate `id` or duplicate `cause_key` across modules **REFUSES STARTUP**
- Exposes `lookup(cause_key)` → entry or null

```javascript
const triageRegistry = require('./triage/registry');

// At startup
triageRegistry.loadAll();  // Throws on duplicate id or cause_key

// At runtime
const entry = triageRegistry.lookup('circuit_breaker_trip');
// Returns { id: 'RISK-010', tier: 2, scope: 'instance', ... } or null
```

### 0.5.2 raiseModeCause Enforcement (1h)

**File:** `src/safety/triage-enforcer.js`

```javascript
function raiseModeCause(causeKey, { resource = null, detail = null } = {}) {
  const entry = triageRegistry.lookup(causeKey);
  if (!entry) {
    throw new Error(
      `Uncatalogued mode cause: '${causeKey}'. Every cause must have a ` +
      `triage registry entry defining its tier and scope. Add it to ` +
      `triage/<module>/registry.yaml before raising.`
    );
  }
  // Tier and scope come FROM THE REGISTRY, never from the caller
  // resource identifies the specific instance/account/symbol/order
  applyMode(entry.tier, entry.scope, causeKey, resource, detail);
}
```

**THE CALLER CANNOT SPECIFY TIER OR SCOPE.** Both come from the registry. A caller passing its own scope is a defect invisible until a paper break stops live trading.

**THE CALLER CANNOT PARAMETERIZE THE KEY.** The key is always static. The specific resource (instance ID, account ID, order ID) goes in the `resource` parameter.

### 0.5.3 Orphan Detection (30m)

- At startup, verify every registry `cause_key` resolves to a detection point in code
- Report mismatches — a cataloged cause with no detection means either the detection was never built or the cause was renamed
- Surface orphan count in the dashboard (Phase 5)

### 0.5.4 Tests (30m)

**File:** `test/constraints/triage-enforcement.test.js`

- [ ] An uncatalogued `cause_key` THROWS
- [ ] Tier and scope come from the registry, not from caller arguments
- [ ] A duplicate `cause_key` across modules refuses startup
- [ ] An orphaned registry entry is reported, not silently ignored
- [ ] **VERIFY EACH CAN FAIL** — remove the lookup check and confirm the uncatalogued test catches it

### 0.5.5 Scope Bug Regression Tests (30m)

**File:** `test/constraints/scope-isolation.test.js`

These tests verify the three scope bugs that were found and fixed:

- [ ] A circuit breaker trip on one instance does NOT stop other instances
- [ ] Stale account data on paper does NOT stop live trading
- [ ] A paper reconciliation break does NOT stop live trading

**VERIFY EACH CAN FAIL** by temporarily setting the registry scope to `global`.

**Exit Criteria:**
- [ ] `raiseModeCause` throws on uncatalogued cause_key
- [ ] Tier and scope read FROM registry, never accepted as parameters
- [ ] `resource` parameter carries the specific instance/account/symbol/order id
- [ ] Parameterized cause_keys converted to static keys with resource
- [ ] Startup validates the whole registry and refuses to start on duplicate id or cause_key
- [ ] Orphan count appears in dashboard
- [ ] `config/mode-causes.yaml` DELETED — not deprecated
- [ ] `raiseCause()` DELETED — not deprecated
- [ ] `grep -rn "raiseCause\|mode-causes.yaml" src/ config/` returns nothing
- [ ] A repo-wide search finds NO path to setting a trading mode other than `raiseModeCause`. Report the grep.
- [ ] Scope isolation tests pass
- [ ] LIVE_PAPER_PRE_DEV_REVIEW item 6 marked as SUPERSEDED

---

## Phase 1: Initial Catalog (4h)

**Goal:** Populate registries with known failure modes from existing code and documentation.

### 1.1 Audit Existing Error Handling

Scan these sources for failure modes to catalog:

| Source | What to extract |
|--------|-----------------|
| `src/broker/connection-supervisor.js` | Connection failures, reconnect triggers |
| `src/broker/connection-manager.js` | Handshake failures, readiness timeouts |
| `src/trading/session-runner.js` | Session start/stop failures |
| `src/trading/market-data-gate.js` | Delayed data detection |
| `src/trading/snapshot-quote.js` | Stale/incomplete quote detection |
| `docs/MODULE_HOOKUP.md` | Runbook entries (already cataloged failure modes) |
| `docs/RUNBOOK.md` | Operational failure modes (once created) |

### 1.2 Assign IDs and Tiers

For each discovered failure mode:

1. Assign module based on where detection occurs
2. Assign tier based on whether safe auto-recovery exists
3. Create `id` in format `MODULE-NNN`:
   - `CONN-001`, `CONN-002`, ... for connectivity
   - `EXEC-001`, `EXEC-002`, ... for execution
   - `RECON-001`, `RECON-002`, ... for reconciliation
   - `RISK-001`, `RISK-002`, ... for risk
   - `MKTD-001`, `MKTD-002`, ... for market-data
   - `STRAT-001`, `STRAT-002`, ... for strategy
   - `PERS-001`, `PERS-002`, ... for persistence
   - `SCHED-001`, `SCHED-002`, ... for scheduler
   - `TRIP-001`, `TRIP-002`, ... for tripwire

### 1.3 Initial Population Targets

**Connectivity (from MODULE_HOOKUP and existing code):**
- [ ] CONN-001: Heartbeat timeout
- [ ] CONN-002: Gateway dialog blocking API
- [ ] CONN-003: Disconnect during restart window
- [ ] CONN-004: Gateway did not return after daily restart
- [ ] CONN-005: Sunday 2FA not completed
- [ ] CONN-006: Gateway crashed outside restart window
- [ ] CONN-007: IBC failed to log in
- [ ] CONN-008: Readiness gate timeout (nextValidId/managedAccounts)

**Market Data:**
- [ ] MKTD-001: Market data type is DELAYED, not LIVE
- [ ] MKTD-002: Incomplete snapshot quote (missing bid/ask/last)
- [ ] MKTD-003: Bar subscription requested but never streaming
- [ ] MKTD-004: Stale quote beyond threshold

**Execution:**
- [ ] EXEC-001: Order rejected by broker
- [ ] EXEC-002: Order timeout (no fill or reject within window)
- [ ] EXEC-003: Partial fill on bracket order

**Reconciliation:**
- [ ] RECON-001: Position mismatch between MIDAS and broker
- [ ] RECON-002: Order exists in broker but not in MIDAS
- [ ] RECON-003: Order exists in MIDAS but not in broker

### 1.4 Status Assignment

All entries from Phase 1 start as `cataloged` unless:
- Response code already exists and is tested → `tested` or `verified`
- Response is documented but not coded → `response_drafted`
- Detection code does not exist yet → `planned`

### 1.5 Catalogue Known-but-Unintegrated Conditions as `planned`

These conditions exist in the design and will fire once their modules integrate. Catalogue them NOW with tier and scope decided, so that integration is wiring rather than design under time pressure.

| cause_key | module | tier | scope | symptom |
|-----------|--------|------|-------|---------|
| `restart_loop` | market-data | 2 | symbol | N backfill restarts within M minutes for one symbol |
| `consecutive_evaluation_skips` | market-data | 2 | symbol | N consecutive evaluations skipped for a symbol set |
| `feed_death` | market-data | 2 | **global** | No bars received across ALL symbols beyond threshold |
| `missed_critical_task` | scheduler | 2 | global | Critical scheduled task missed by more than tolerance window |

**Note the scope assignments:**

| cause_key | scope | Why |
|-----------|-------|-----|
| `restart_loop` | symbol | One symbol's backfill misbehaving must not stop the others |
| `consecutive_evaluation_skips` | symbol | Same — a degraded feed on one symbol is not a system failure |
| `feed_death` | **global** | No bars across ALL symbols. The data layer is down. |
| `missed_critical_task` | **global** | The scheduler is the heartbeat. A missed critical task means timing is unreliable everywhere. |

Different blast radii. A single bad symbol must not stop everything, and a system-wide failure must not be scoped narrowly.

**Detection points:**
- `restart_loop` — restart-loop guard in `src/data/backfill.js`. Guard prevents hammering IBKR pacing limits on repeated restart.
- `consecutive_evaluation_skips` — staleness monitor in `src/data/staleness.js`. A silently degraded feed looks identical to a quiet market.
- `feed_death` — staleness monitor in `src/data/staleness.js`. Distinct from `stale_quote` (per-symbol) and `market_data_delayed` (type degradation). Feed death is total.
- `missed_critical_task` — `REDUCE_ONLY` catch-up policy in `src/scheduler/recurring-tasks.js`. Tasks with this policy are critical timing checks (e.g., `credentialWindowEnd`). If the scheduler misses one, timing is unreliable everywhere.

**Sweep for others:** Any condition that exists in code with a callback pattern (`config.raiseCause`, `modeEscalationCallback`, etc.) but is not yet wired to `raiseModeCause` gets catalogued as `planned`.

**Exit Criteria:**
- [ ] Minimum 15 failure modes cataloged across at least 3 modules
- [ ] All entries have valid `symptom` and `detection` fields
- [ ] Tier assignments reviewed for consistency
- [ ] Schema validation passes
- [ ] Every known-but-unintegrated condition is catalogued as `planned` with tier and scope assigned
- [ ] The planned count appears in the dashboard as the gap between what has been designed and what has been detected

---

## Phase 2: Response Drafting (6h)

**Goal:** Write response procedures for all cataloged Tier 1 and Tier 2 failure modes.

### 2.1 Response Requirements by Tier

**Tier 0 responses MUST:**
- Log the observation
- Alert if configured (optional)
- NOT change trading mode
- Continue normal operation

**Tier 1 responses MUST:**
- Be fully automated (no human in the loop)
- Include recovery verification (confirm the fix worked)
- Include escalation path if auto-recovery fails N times
- Return to `normal` mode on success
- Log sufficient detail for post-incident review

**Tier 2 responses MUST:**
- Call `setModeCause(scope, cause_key, reason)` to escalate mode
- Preserve existing positions (reduce-only mode, no new entries)
- Alert via configured channel (Telegram, etc.)
- Include clear human instructions in alert message
- Log sufficient detail for diagnosis
- Require explicit `clearModeCause(scope, cause_key)` to return to normal

**Tier 3 responses MUST:**
- Call `setModeCause(scope, cause_key, reason)` with wind_down mode
- Alert immediately with full context dump
- Wind down exposure (exit positions according to wind-down rules)
- Require operator intervention to clear
- This response is written ONCE and tested in Phase 3

**Standing Constraint 18:** "No condition ever blocks an exit." All tiers must allow position exits.

### 2.2 Response Code Location

Responses live in the modules that detect them, not in a separate "triage" runtime:

```
src/broker/connection-supervisor.js    → CONN-* responses
src/trading/session-runner.js          → Session-related responses
src/trading/market-data-gate.js        → MKTD-* responses
src/safety/reconciler.js               → RECON-* responses
src/safety/trading-modes.js            → Mode cause management (all Tier 2/3 responses)
src/risk/position-sizer.js             → RISK-* position sizing responses
src/scheduler/                         → SCHED-* responses
src/safety/tripwire.js                 → TRIP-* constraint violation responses
```

The registry documents the response; the code implements it.

### 2.3 Mode Cause Integration

For Tier 2 and Tier 3 entries, the `cause_key` field links the registry entry to the mode cause system.

**THE TRIAGE REGISTRY IS AUTHORITATIVE AND ENFORCED AT RUNTIME.**

Raising an uncatalogued cause is an error at raise time:

```javascript
// src/safety/triage-enforcer.js
import { loadAllRegistries } from './registry-loader.js';

const registry = loadAllRegistries();  // Loaded once at startup

export function raiseModeCause(causeKey, detail) {
  const entry = registry.lookup(causeKey);
  if (!entry) {
    throw new Error(
      `Uncatalogued mode cause: '${causeKey}'. ` +
      `Every cause must have a triage registry entry defining its tier ` +
      `and scope. Add it to triage/<module>/registry.yaml before raising.`
    );
  }
  // Tier and scope come FROM THE REGISTRY, never from the caller
  applyMode(entry.tier, entry.scope, causeKey, detail);
}

// When issue resolved by operator
export function clearModeCause(causeKey) {
  const entry = registry.lookup(causeKey);
  if (!entry) {
    throw new Error(`Cannot clear unknown cause: '${causeKey}'`);
  }
  removeMode(entry.scope, causeKey);
}
```

**Enforcement rules:**

1. **Caller cannot specify tier or scope.** Both come from the registry. A caller passing its own scope is a defect invisible until a paper break stops live trading.

2. **Uncatalogued cause_key throws immediately.** No silent fallback. The system refuses to operate with unregistered failure modes.

3. **Orphaned registry entries are flagged.** A registry entry with a cause_key that appears nowhere in code is dead — either the detection was never built or the cause was renamed. The dashboard reports these as orphans.

4. **Startup validates all cause_keys.** Before MIDAS accepts connections, it verifies that every registry cause_key resolves to a detection point in code, and reports mismatches. This turns the registry into a startup check, not just documentation.

### 2.4 Drafting Workflow

For each `cataloged` entry:

1. Identify where detection occurs in code
2. Write the response procedure in the registry (prose + pseudocode)
3. Identify which module/function will implement it
4. Update status to `response_drafted`
5. Create implementation task if code doesn't exist yet

**Exit Criteria:**
- [ ] All Tier 1 entries have response procedures drafted
- [ ] All Tier 2 entries have response procedures drafted
- [ ] Tier 3 universal fallback response documented
- [ ] Implementation locations identified for all responses
- [ ] No entry remains `cataloged` without a reason documented in `notes`

---

## Phase 3: Testing Framework (4h)

**Goal:** Build infrastructure to deliberately trigger failure modes and verify responses.

### 3.1 Test Harness Design

**File:** `test/triage/failure-injection.js`

Provides utilities to:
- Kill connections at specific points
- Inject stale/bad market data
- Simulate broker rejections
- Force reconciliation mismatches
- Trigger timeouts

### 3.2 Per-Failure Test Pattern

Each failure mode with `response_drafted` status gets a test:

```javascript
// test/triage/connectivity/CONN-001.test.js
describe('CONN-001: Heartbeat timeout', () => {
  it('detects heartbeat failure', async () => {
    // Setup: healthy connection
    // Action: stop responding to heartbeats
    // Assert: detection triggers within expected window
  });

  it('executes recovery response', async () => {
    // Setup: trigger detection
    // Assert: reconnection initiated
    // Assert: reconciliation runs after reconnect
    // Assert: normal operation resumes
  });

  it('escalates after N consecutive failures', async () => {
    // Setup: make reconnection fail repeatedly
    // Assert: escalation to Tier 2 occurs
  });
});
```

### 3.3 Tier 3 Fallback Test

**File:** `test/triage/tier3-fallback.test.js`

Tests the universal Tier 3 response:
- Unknown exception in order path → full stop
- Alert fires with context
- Positions preserved (or flattened, per config)
- No further automated actions taken

### 3.4 Test Execution Workflow

```bash
# Run all triage tests
npm test test/triage/

# Run tests for specific module
npm test test/triage/connectivity/

# Run test for specific failure mode
npm test test/triage/connectivity/CONN-001.test.js
```

**Exit Criteria:**
- [ ] Failure injection harness created
- [ ] At least 5 failure modes have tests written
- [ ] Tier 3 fallback test passes
- [ ] Test runner integrates with existing test suite

---

## Phase 4: Verification Campaign (Ongoing)

**Goal:** Move failure modes from `tested` to `verified` through repeated successful tests and real-world exposure.

### 4.1 Verification Criteria

A failure mode reaches `verified` when:

1. **Test passes 3+ times** on different days
2. **No false positives** in paper trading for 1 week
3. **Response confirmed effective** in at least one real occurrence (paper or live)
4. **No regressions** in related functionality

### 4.2 Verification Log

Each verified entry should have in `notes`:
- Date of first successful test
- Date of verification
- Any real occurrences and outcomes
- Known edge cases or limitations

### 4.3 Regression Testing

When code changes touch a module:
1. Re-run all `verified` tests for that module
2. If any fail, status reverts to `tested`
3. Investigate and re-verify

**Exit Criteria (per milestone, not "done"):**
- [ ] All Tier 1 failure modes in MVP scope are `verified`
- [ ] All Tier 2 failure modes in MVP scope are `tested` (minimum)
- [ ] Tier 3 fallback is `verified`
- [ ] No Tier 1 failure mode has been `cataloged` for more than 2 weeks

---

## Phase 5: Dashboard (3h)

**Goal:** Visual status of failure mode coverage.

**Build this only once you have ~15-20 cataloged entries across a couple of modules.** Before that, a spreadsheet view of the registries is more useful than a chart with three data points.

### 5.1 Dashboard Generator

**File:** `triage/scripts/generate-dashboard.js`

Reads all `registry.yaml` files and produces `dashboard-data.json`:

```json
{
  "generated_at": "2026-09-03T14:30:00Z",
  "total": 114,
  "actionable": 72,
  "blocked": 42,
  "superseded": 0,
  "by_status": {
    "cataloged": 65,
    "response_drafted": 12,
    "tested": 13,
    "verified": 14
  },
  "by_module": {
    "connectivity": { "total": 32, "actionable": 32, "verified": 4 },
    "execution": { "total": 34, "actionable": 7, "blocked": 27, "verified": 0 },
    "reconciliation": { "total": 7, "actionable": 7, "verified": 0 },
    "risk": { "total": 9, "actionable": 9, "verified": 1 },
    "market-data": { "total": 15, "actionable": 15, "verified": 0 },
    "strategy": { "total": 8, "actionable": 0, "blocked": 8, "verified": 0 },
    "persistence": { "total": 9, "actionable": 9, "verified": 0 },
    "scheduler": { "total": 0, "actionable": 0, "verified": 0 },
    "tripwire": { "total": 0, "actionable": 0, "verified": 0 }
  },
  "by_tier": {
    "0": { "total": 0, "actionable": 0, "verified": 0 },
    "1": { "total": 39, "actionable": 35, "verified": 4 },
    "2": { "total": 71, "actionable": 33, "verified": 1 },
    "3": { "total": 4, "actionable": 4, "verified": 0, "oldest_days": 0 }
  },
  "orphaned_cause_keys": [],
  "broker_interface": {
    "events_handled": 27,
    "events_with_triage_entry": 14,
    "coverage_pct": 51.9
  },
  "headlines": {
    "progress": "5 of 72 actionable failure modes verified (6.9%)",
    "coverage": "5 of 114 total failure modes verified (4.4%)",
    "blocked": "42 blocked (pending v2 execution rebuild)"
  }
}
```

**Metrics explained:**

| Metric | Formula | Purpose |
|--------|---------|---------|
| `actionable` | total - blocked - superseded | What can progress now |
| `blocked` | count where `blocked_by` is set | What's waiting on dependencies |
| `superseded` | count where `superseded_by` is set | Historical entries, excluded from metrics |

**Progress headline** (verified / actionable) tells you whether to keep working.
**Coverage headline** (verified / total) tells you how much of the system is understood.
Neither replaces the other.

**Tier 3 tracking:** The dashboard reports outstanding Tier 3 entries and the age of each. A rising count or age means the catalog is falling behind reality.

**Broker interface coverage:** This metric answers a question nothing else does — how much of the broker interface is UNDERSTOOD, as distinct from how many failures are cataloged. An event MIDAS handles but has not cataloged is an uncataloged failure mode by definition.

```
BROKER INTERFACE COVERAGE
  @stoqey/ib events MIDAS handles:        27
  Of those, with ib_event triage entry:   14
  Coverage:                               52%
```

### 5.2 Dashboard Display

**Three headline metrics:**

```
VERIFIED / ACTIONABLE    5 of 72   (6.9%)   ← progress
VERIFIED / TOTAL         5 of 114  (4.4%)   ← coverage
BLOCKED                  42        (pending v2 execution rebuild)
```

**Visualization:**
- Pie/donut chart: `planned` (muted/outlined) / `cataloged` / `response_drafted` / `tested` / `verified`
  - `planned` shown as a distinct segment, visually separated (muted or outlined) to signal it is not part of the coverage denominator
  - The planned count represents the gap between what has been thought about and what has been built
- Blocked entries shown separately with `blocked_by` reason
- Superseded entries queryable but excluded from charts
- Per-module breakdown: same chart, filterable
- Raw counts alongside percentages
- Outstanding Tier 3 entries with age (days since cataloged)
- Orphaned registry entries (cause_key with no detection code)

### 5.3 Integration with Health Dashboard

Add a "Triage Coverage" card to the existing Health Dashboard:
- Shows headline metric
- Links to full triage dashboard
- Alerts if verified percentage drops below threshold (e.g., < 50%)

### 5.4 Trend Tracking (Optional, Later)

Track `verified` count over time:
- Only moves in one direction (up)
- Not distorted by discovering new failure modes
- Shows progress toward "trustworthy unattended"

**Exit Criteria:**
- [ ] Generator script produces valid JSON
- [ ] Dashboard displays in Health Dashboard
- [ ] Per-module breakdown available
- [ ] Headline metric accurate

---

## What "Done" Looks Like

**Not zero failure modes** — there will always be a long tail of rare ones.

**"Done" for a given release milestone means:**

| Tier | Requirement |
|------|-------------|
| **Tier 0** | Every alert-only failure mode is `verified` (logging and alerting work correctly) |
| **Tier 1** | Every auto-recoverable failure mode relevant to current MVP scope is `verified` |
| **Tier 2** | Every mode-escalating failure mode has a `tested` response with correct cause_key |
| **Tier 3** | By definition never "done" — its job is to shrink, and the wind_down response must be solid on day one |

**Blocked entries don't count against "done"** — they're explicitly excluded until their blocker is resolved.

---

## Implementation Order

```
Phase 0: Foundation (2h)
├── 0.1 Create directory structure (9 modules)
├── 0.2 Create empty registries
├── 0.3 Create schema validation script (tiers 0-3, scope, cause_key)
└── 0.4 Create validation test

Phase 0.5: Registry Enforcement (4h)
├── 0.5.0 Schema change (30m) — add resource column, update unique constraint
├── 0.5.1 Registry loader (1h) — loadAll(), lookup(cause_key)
├── 0.5.2 raiseModeCause enforcement (1h) — tier/scope from registry, static keys only
├── 0.5.3 Orphan detection (30m) — cause_key with no detection code
├── 0.5.4 Tests (30m) — uncatalogued throws, caller cannot specify scope
└── 0.5.5 Scope isolation tests (30m) — verify scope bugs are fixed

Phase 1: Initial Catalog (4h)
├── 1.1 Audit existing error handling
├── 1.2 Assign IDs, tiers, and scopes
├── 1.3 Populate initial failure modes (target: 15+)
└── 1.4 Assign initial statuses (mark blocked entries)

Phase 2: Response Drafting (6h)
├── 2.1 Define response requirements by tier
├── 2.2 Identify response code locations
├── 2.3 Define cause_keys for Tier 2/3 entries
└── 2.4 Draft responses for all eligible Tier 0-2 entries

Phase 3: Testing Framework (4h)
├── 3.1 Create failure injection harness
├── 3.2 Write per-failure tests (5+ initial)
├── 3.3 Write Tier 3 wind_down test
└── 3.4 Integrate with test suite

Phase 4: Verification Campaign (Ongoing)
├── 4.1 Define verification criteria
├── 4.2 Maintain verification log
└── 4.3 Regression testing on code changes

Phase 5: Dashboard (3h)
├── 5.1 Create dashboard generator (with blocked + ib_event tracking)
├── 5.2 Create dashboard display
├── 5.3 Integrate with Health Dashboard
└── 5.4 (Optional) Add trend tracking
```

**Total estimated effort:** 23h for Phases 0-3, 5. Phase 4 is ongoing.

---

## Relationship to Other Plans

| Plan | Relationship |
|------|--------------|
| `MODULE_HOOKUP.md` | Provides failure modes for connectivity, market-data modules |
| `LIVE_PAPER_PRE_DEV_REVIEW.md` | Item 6 (mode cause scope registry) is **SUPERSEDED by TRIAGE_PLAN Phase 0.5**. The `config/mode-causes.yaml` file is deleted. |
| `CONTROL_PLAN_V2.md` | Provides failure modes for execution, strategy modules |
| `RUNBOOK.md` | Human-readable version of Tier 2 responses |
| `ASYNC_READINESS_REFERENCE.md` | Detection patterns for multi-event failures |

---

## Standing Rules

1. **Every new failure discovered in testing or production gets cataloged within 24 hours.**
2. **No failure mode stays `cataloged` for more than 2 weeks** — either draft a response or document why it's blocked.
3. **Tier 3 catches get priority** — converting unknowns to knowns is always higher priority than polishing existing responses.
4. **Dashboard is regenerated on every registry change** — stale metrics are worse than no metrics.
5. **Tests run in CI** — a broken triage test blocks the build, same as any other test.
6. **cause_key is ALWAYS static.** The specific instance, account, symbol, or order id goes in `resource`, never in the key. A parameterized cause_key is a defect. This avoids unbounded cardinality in the registry.
7. **Every mode cause is raised through raiseModeCause.** No module raises a cause through a callback, a direct state write, or any other path. A second path is a bypass, and a registry the code can route around is documentation rather than infrastructure.
8. **New cause_keys follow established naming patterns.** Check existing registry entries before naming. If two patterns exist, pick one and normalize both. Current patterns:
   - `stale_*` for staleness conditions (stale_quote, stale_market_data, stale_account_data)
   - `*_mismatch` for discrepancies (fill_mismatch, position_mismatch_timing)
   - `*_failed` for failures (reconnect_failed, kill_switch_failed)

---

## Architecture Decisions

### IBKR Client Library: @stoqey/ib

**Decision:** `@stoqey/ib` is the client library. NOT `@stoqey/ibkr`.

**Decisive reason:** `@stoqey/ibkr` uses a SINGLETON event bus (`IBKREvents.Instance`), which is structurally incompatible with per-account event dispatchers. Two account contexts cannot share one global bus. That alone rules it out, regardless of its auto-reconnect convenience.

**Additional factors:** ConnectionSupervisor provides capabilities the generic wrapper does not:
- Per-account connection management
- Client ID band fallback for error 326
- Credential window awareness (Sunday 2FA, daily restart)
- Farm health integration
- Trading gate preconditions

**Package:** `@stoqey/ib` v1.6.7 (actively maintained, TypeScript)

---

## References

- `docs/MODULE_HOOKUP.md` — Source of many initial failure modes
- `docs/RUNBOOK.md` — Operational procedures for Tier 2 responses
- `docs/ASYNC_READINESS_REFERENCE.md` — Multi-event detection patterns

---

## Appendix A: Phase 0.5 Migration Artifacts

### A.1 Name Resolutions

The following cause_key names were resolved during the migration from `config/mode-causes.yaml`:

| Code (before) | Registry (after) | Reasoning |
|---------------|------------------|-----------|
| `genuine_break` | `genuine_reconciliation_break` | Names the module; "genuine_break" is ambiguous outside context |
| `circuit_breaker` | `circuit_breaker_trip` | The TRIP is the event; circuit_breaker is the component |
| `account_data_stale` | `stale_account_data` | Matches established pattern: `stale_quote`, `stale_market_data` |

**Standing rule:** New cause_keys must match existing naming patterns. Consistency enables queries and aggregation.

### A.2 Scope Bugs Fixed

Three scope bugs were found where global scope on account/instance conditions meant a paper problem would stop live trading:

| cause_key | Was | Should Be | Impact if unfixed |
|-----------|-----|-----------|-------------------|
| `stale_account_data` | `global` (default) | `account` | Paper staleness stops live |
| `circuit_breaker_trip` | `global` (default) | `instance` | One instance trip stops all |
| `genuine_reconciliation_break` | `global` (default) | `account` | Paper break stops live |

These are fixed by reading scope from the registry instead of accepting caller-supplied values.

### A.3 Call Site Migration

| File | Before | After |
|------|--------|-------|
| `src/broker/account-state.js` | `raiseCause({ causeKey: 'account_data_stale', scope: default })` | `raiseModeCause('stale_account_data', { resource: accountId })` |
| `src/assay/circuit-breaker.js` | `raiseCause({ causeKey: 'circuit_breaker:${id}' })` | `raiseModeCause('circuit_breaker_trip', { resource: instanceId })` |
| `src/safety/break-classifier.js` | `raiseCause({ causeKey: 'genuine_break:${id}' })` | `raiseModeCause('genuine_reconciliation_break', { resource: breakId })` |
| `src/orders/account-router.js` | `raiseCause({ causeKey: 'routing_mismatch:${id}', scope: 'global' })` | `raiseModeCause('routing_mismatch', { resource: instanceId })` |
| `src/orders/routing-assertion.js` | `raiseCause({ causeKey: 'routing_violation:${id}', scope: 'global' })` | `raiseModeCause('routing_violation', { resource: orderId })` |
| `src/broker/market-data-type.js` | `raiseCause({ causeKey: 'market_data_delayed' })` | `raiseModeCause('market_data_delayed')` |
| `src/safety/wind-down.js` | `raiseCause({ causeKey: 'wind_down:active' })` | `raiseModeCause('wind_down_active')` |
| `src/safety/trading-mode-policy.js` | `raiseCause({ causeKey: 'detector:${id}' })` | `raiseModeCause(detectorId)` — detector ID IS the cause_key |
| `src/trading/session-runner-registry.js` | `raiseCause({ causeKey: 'session_open_deferred:${id}' })` | `raiseModeCause('session_open_deferred', { resource: accountId })` |

### A.4 Deleted Artifacts

- `config/mode-causes.yaml` — DELETED, not deprecated
- `raiseCause()` in `src/safety/trading-modes.js` — DELETED, not deprecated

A deprecated function that still works will be called by the next handler someone writes. Deletion is the only safe option.
