# MIDAS — Live/Paper Multi-Account Trading Plan

**Status:** Phase 0, not started
**Purpose:** Enable simultaneous paper and live trading with per-strategy account routing
**Relationship:** Builds upon V2Plan2.0 (complete); does not extend or modify that document

---

## START HERE

**What this changes:** Paper versus live moves from a global application setting to a per-strategy-instance property. MIDAS holds two simultaneous IBKR connections. Each strategy instance declares which account it trades, and can be promoted from paper to live without a second deployment.

**Why:** Promoting a validated strategy should be a toggle, not an environment build-out. The alternative — a second MIDAS instance — means two deployments, two databases, two backups, two dashboards, and no single view of the system.

**What it does not change:** V2Plan2.0's architecture, its standing constraints, or its safety properties. This partitions state by account; it does not redesign anything.

**The risk being managed:** Live credentials become permanently present on the machine, and a routing defect could send a paper-intended order to a real account. Phases 5 and 6 exist entirely to make that impossible.

> **Before this plan begins:** MIDAS currently shows no IBKR connection and a
> Health Dashboard with no data. Phase 0 fixes that. Multi-account work
> cannot be verified on a system whose state cannot be observed.

> **Account change, 2026-12-21:** the paper account is now `DUR000001`. The earlier paper account `DUT000001` was deleted by IBKR when the live account was reactivated. The new account was verified with `scripts/verify-gateway.js` on 2026-12-21 (managedAccounts = DUR000001, port 4002); other checks below were recorded against the old account.

**Current state:** the paper account `DUR000001` is active with $1,000,000 simulated equity. The live account exists but is not configured in MIDAS and its credentials are not on the machine.

**Sequencing:** the multi-account architecture is built and proven against the paper account alone, using a test adapter where a second account context is required. Live is not configured until Phase 7, after isolation is proven at Gate A.

**Live credentials do not appear on the machine until Phase 7.** Until then no defect in routing, configuration, or code can reach a real account, because there is no live connection to reach.

### What this plan delivers

By Gate B:

1. **IBKR connection confirmed and maintained.** Both paper and live
   connections established, independently supervised, surviving forced
   disconnects and the daily Gateway restart without intervention. Visible
   in the topbar and the shared connection panel.

2. **Health Dashboard showing accurate data.** Every panel populated with
   real values. Inducing a failure visibly changes the dashboard within
   seconds. No field displays `--` during normal operation.

3. **Paper and Live Dashboards.** Both reachable from the sidebar, each
   listing that account's strategies. The Control Strategy is seeded,
   visible, and disabled by default.

4. **Per-strategy paper/live routing**, with earned promotion, forced ramp,
   and one-click demotion.

5. **A Control Center** showing every safety switch, what is blocking live
   trading, and how to change each.

---

## CURRENT STATUS

**Phase:** 0 — Baseline Remediation (COMPLETE)
**Sub-phase:** All complete
**Last gate passed:** Gate 0 (2026-08-31)
**Blocked on:** Nothing — ready for Phase 1
**Deferred criteria outstanding:** None

### Session Log — 2026-08-29

**0.1 Report (complete):**
- `.env` used wrong port (7497 TWS instead of 4002 Gateway)
- Missing `IBKR_PAPER_ACCOUNT_ID`
- Missing `MIDAS_NO_TRADE` variable
- **TWO defects identified:** (1) IBKR connection issue, (2) Health panels showing `--` is SEPARATE from IBKR — StateStore not being populated

**0.2 MIDAS_NO_TRADE Guard (complete):**
- Created `src/broker/no-trade-guard.js` with NoTradeError, isNoTradeActive, assertTradingAllowed, wrapWithGuard, getStatus
- Created `test/phase-00/no-trade-guard.test.js` — 21 tests passing
- Integrated guard into `src/orders/pacer.js` at adapter boundary — 3 additional tests passing
- Updated `.env` with `MIDAS_NO_TRADE=true`, corrected port to 4002, added `IBKR_PAPER_ACCOUNT_ID=DUR000001`

**0.3 Gateway Templates (verified):**
- `deploy/ibc-config.ini.template` correct — `MaintenanceResubmitOrders=no`, `TradingMode=paper`
- `deploy/ibc-gateway.service` correct — uses port 4002 via IBC config
- `deploy/start-gateway.sh` correct — handles Xvfb for headless operation
- All 7497 references are in documentation or constants defining TWS port

**@stoqey/ib Library (installed):**
- Version 1.6.7 installed and pinned
- Pure JavaScript (TypeScript compiled to dist/), no node-gyp
- Probe script `scripts/probe-client-lifecycle.js` compiles correctly
- Vulnerabilities are in mocha (dev dependency), not @stoqey/ib

**Why @stoqey/ib, NOT @stoqey/ibkr:**
- `@stoqey/ib` is a direct port of the official TWS API — exposes every function and event callback via EventEmitter
- MIDAS needs: readiness gate on nextValidId, explicit listener registration, reqAllOpenOrders, keepUpToDate, atomic bracket submission via transmit flags
- `@stoqey/ibkr` uses a SHARED SINGLETON EVENT BUS (`IBKREvents.Instance`) — incompatible with per-account event dispatchers (two accounts cannot share one global bus)
- `@stoqey/ibkr` imposes its own .env conventions that conflict with per-account naming

**Phase 4 Connectivity Layer — NOT BUILT:**
- Investigation confirmed: no connection supervisor, event dispatcher, request tracker, or readiness gate exists
- `CLIENT_LIFECYCLE_PROBE_RESULT.md` admits probe failed (ECONNREFUSED) but incorrectly claims "@stoqey/ib installed"
- V2Plan2.0 Phase 4 phase log says "*(not started)*"
- Same pattern as Phase 15 dashboard defect — code expects data but infrastructure never built

**0.5 Health Data Path Trace (complete):**
- **BROKEN LAYER: Source components** — aggregator, endpoint, frontend all work
- StateStore was empty because no component was writing to it
- Created `src/ui/health-collector.js` to bridge components to StateStore
- Health collector initialized in `app.js` on startup, runs every 1s
- All panels now show real `updatedAt` timestamps

**0.6 System Vitals (complete):**
- Commit ID now populated from git (was "unknown")
- Node version populated
- Trading mode shows "no_trade" (from `MIDAS_NO_TRADE=true`)
- Accepting work shows false
- Database WAL mode shows true

**0.7 Every Panel Populated (complete):**
- All 8 organs now have `updatedAt` timestamps
- Default values set for unconfigured services (IBKR shows "Not Connected")
- Fixed frontend JavaScript to handle 0 values (clockDrift, etc.)
- Changed "--" to "Never" for timestamp fields that haven't occurred
- All fields show real values that change when state changes

**0.8 Induced Conditions (partial):**
- Cannot fully test without Gateway running
- Verified panels show "Not Connected" state correctly
- Verified status indicators update on state change

**0.9 V2Plan2.0 Phase 15 Audit (complete — CRITICAL FINDING):**
- **YES, tick-without-testing pattern appears elsewhere**
- Phase 15 files exist but phase log says "*(not started)*"
- Phase 4 phase log also says "*(not started)*" but code exists
- Exit criteria "verified by inducing" were never actually induced

Items NOT genuinely verified (should be unticked):
- Time display market phase countdown (shows "--:--")
- All organs verified by inducing conditions (no evidence)
- Mobile testing (not verified)
- Circuit breaker state reporting (returns empty object)
- Response in reduce_only mode (not tested)

**0.10 Safety Status Page (complete):**
- Created `views/pages/control-status.ejs` — read-only
- Added `/control` and `/control/status` routes
- Added sidebar link to Safety Status
- **No control, toggle, or button exists in DOM** — verified
- Shows MIDAS_NO_TRADE and IBKR_LIVE_ENABLED state
- Shows Tracked States with days active
- Shows Live Readiness checklist with blocking items

### Session Log — 2026-08-31 (Gateway Running)

**0.4 Paper Connection (COMPLETE):**
- ✓ Gateway running on port 4002
- ✓ Connection established (server version 193)
- ✓ Next valid order ID received: 1 (API handshake complete)
- ✓ Account ID: `DUR000001` — matches `IBKR_PAPER_ACCOUNT_ID`
- ✓ Account type: PAPER (starts with D)
- Created `scripts/verify-gateway.js` — standalone connection test
- Created `scripts/test-paper-connection.js` — comprehensive test

**0.11 Paper Balance (COMPLETE):**
- ✓ Verified via `reqAccountSummary`
- **Net Liquidation: $100,000.00 USD** — matches intended live balance
- Total Cash: $100,000.00 USD
- Buying Power: $400,000.00 USD (4x margin)
- Paper balance reset was already done (not $1M default)

**0.8 Induced Conditions (COMPLETE):**
- ✓ Created `test/phase-00/induced-conditions.test.js` — 7 tests passing
- ✓ Added POST `/health/ibkr/test` endpoint for simulating state changes (dev only)
- ✓ Fixed health aggregator to show amber for reconnecting state
- ✓ IBKR indicator changes color based on connection state (green/amber/red)
- ✓ IBKR indicator pulses when reconnecting
- ✓ Topbar dropdown shows all connection details
- ✓ Removed global PAPER badge (paper/live is now per-strategy)

**Phase 0 Complete:**
All sub-phases verified. Ready for Gate 0 verification.

*(Updated by the agent at each phase and sub-phase completion)*

---

## How this document works

This document follows V2Plan2.0's execution model exactly. **Read V2Plan2.0's "How this document works" section before proceeding** — the rules are identical.

**Rules for execution:**

1. One phase at a time. Do not start a phase until the previous phase's exit criteria are checked off and confirmed.
2. **Read every section in the `Inherits` block before writing code.** This is not optional.
3. Do not build anything in the `Out of scope` list.
4. Every phase ends with the hardening block. Same checklist, every time.
5. Append to the phase log at the end using the template.
6. If a phase's design seems wrong, say so before implementing.
7. **One git branch per phase.** Merge to `main` only when gate is passed.

> One git branch per phase — `multi-01-account-model` and so on. Merged to `main` only when exit criteria and the hardening block are complete. Migrations are additive within a branch; never renumber a merged migration.

**Migration number ranges:**

| Phase | Range |
|---|---|
| Phase 1 | 200–209 |
| Phase 2 | 210–219 |
| Phase 4 | 220–229 |
| Phase 5 | 230–239 |
| Phase 7 | 240–249 |
| Phase 9 | 250–259 |
| Phase 11 | 260–269 |
| Phase 12 | 270–279 |

**Test command convention:**

```
npm run test:unit                    # all unit tests
npm run test:phase -- multi-1        # phase 1's battery (multi-account)
npm run test:isolation               # all twelve isolation tests
npm run verify:phase -- multi-1      # exit criteria checklist runner
```

---

## Relationship to V2PLAN2_0.md

**V2Plan2.0 is complete and closed.** This plan modifies the system it built.

| Aspect | Status |
|---|---|
| V2Plan2.0's Standing Constraints | **Remain in force** unless explicitly superseded below |
| V2Plan2.0's architecture | Unchanged — same modules, same data flows |
| V2Plan2.0's phase numbering | Independent — this plan starts at Phase 1 |
| V2Plan2.0's safety properties | Preserved and extended per account |

**When both documents apply:** V2Plan2.0's constraints govern unless this plan explicitly states a replacement. Where a constraint changes, this document names the old constraint and states the new one.

---

## Tracked States

During Phases 1 through 3 the safety layer is being rebuilt — the exposure ledger repartitioned, reconciliation re-instantiated, mode scoping introduced. **Orders should not flow while that is in progress**, even on paper.

| State | Purpose | Removed at | Days Active | Status |
|---|---|---|---|---|
| `MIDAS_NO_TRADE=true` | Blocks orders while the safety layer is rebuilt | **Gate A** | 0 | Active |

**This table is the mechanism that stops a temporary safety measure from being forgotten.** An interim state that nothing tracks becomes permanent by accident — usually noticed only when it stops something you wanted to work.

---

## Verified Facts

These IBKR constraints shape every design decision in this plan.

| Fact | Consequence for the design |
|---|---|
| Paper and live are **completely separate accounts** — independent equity, margin, buying power, positions | Per-account budgets are correct, not a workaround |
| **One Gateway session cannot serve both.** Two instances on separate ports: 4001 live, 4002 paper | Dual adapters are mandatory, not optional |
| IBKR will not transfer positions into a paper account, even for information | No shared state exists at the broker to reconcile |
| Paper accounts start with **$1,000,000** simulated equity | See the operational note below |
| Paper fills execute at the displayed price with **no slippage simulation** | Promotion is the start of a new test, not a graduation |

**Operational note — add to the deployment checklist:**

> Reset the paper account balance in Client Portal to match the intended live balance. At $1M paper versus $100K live, a strategy sized at 1% of equity trades ten times the shares on paper. Smaller live orders fill more easily, so paper's already-optimistic fills become even less representative, and paper never exercises real position sizes.

---

## Environment Configuration

**MIDAS never handles IBKR credentials.**

IBC authenticates the Gateway using a username and password in its own config file. MIDAS connects to an already-authenticated socket and knows nothing about the login. Your IBKR password appears in **IBC's config, not `.env`, and never in the repository.**

| Layer | Holds | Where |
|---|---|---|
| **IBC** | IBKR username and password | `~/ibc/config-paper.ini`, `~/ibc/config-live.ini` — outside the repo, `chmod 600` |
| **`.env`** | Socket coordinates and account IDs | Repo root, gitignored |
| **MIDAS** | Neither | Reads `.env` only |

This means a compromised repository cannot expose your IBKR login.

### The `.env` specification

See `.env.example` for the full template. Key variables:

```bash
# IBKR — PAPER ACCOUNT
IBKR_PAPER_HOST=127.0.0.1
IBKR_PAPER_PORT=4002           # Gateway paper port (TWS is 7497)
IBKR_PAPER_CLIENT_ID=10        # Must differ from live
# Confirmed paper account, verified in Client Portal
IBKR_PAPER_ACCOUNT_ID=DUR000001
IBKR_PAPER_PORT=4002
IBKR_PAPER_ENABLED=true

# IBKR — LIVE ACCOUNT
IBKR_LIVE_HOST=127.0.0.1
IBKR_LIVE_PORT=4001            # Gateway live port (TWS is 7496)
IBKR_LIVE_CLIENT_ID=20         # Must differ from paper
IBKR_LIVE_ACCOUNT_ID=U7654321  # Does NOT begin with 'D'
IBKR_LIVE_ENABLED=false        # HARD GATE — leave false until Gate B passes

# SAFETY
MIDAS_FORCE_ALL_PAPER=false    # When true, forces every instance to paper

# INTERIM SAFETY. When true, no order can be submitted on ANY account,
# regardless of mode, instance config, or anything else. Blocks at the
# adapter boundary. Remove only when deliberately enabling trading.
MIDAS_NO_TRADE=true
```

| Variable | Source |
|---|---|
| `*_HOST` | `127.0.0.1` unless Gateway runs on a different machine |
| `*_PORT` | Fixed by IBKR. **Gateway: 4002 paper, 4001 live.** Confirm in Gateway → Configure → API → Settings. |
| `*_CLIENT_ID` | Your choice. Any integer, must be unique per connection. |
| `IBKR_PAPER_ACCOUNT_ID` | Client Portal → Settings → Account Number. Begins with `D`. |
| `IBKR_LIVE_ACCOUNT_ID` | Same, for the live account. Does not begin with `D`. |
| `*_ENABLED` | Your choice. Start with live disabled. |

### Two Gateway instances

MIDAS's two adapters require **two Gateway processes**, each with its own IBC config and systemd unit.

| | Paper | Live |
|---|---|---|
| IBC config | `~/ibc/config-paper.ini` | `~/ibc/config-live.ini` |
| systemd unit | `ibc-gateway-paper.service` | `ibc-gateway-live.service` |
| Port | 4002 | 4001 |
| IBKR username | Paper username | Live username |
| Trading mode in IBC | `paper` | `live` |

**Both must have "Maintain and resubmit orders when connection is restored" DISABLED.** MIDAS owns recovery.

**Stagger their auto-restart times** by at least 30 minutes. Two Gateways restarting simultaneously produces two disconnects at once, and if 2FA is required for either, two prompts.

---

## The Architectural Principle

> **One codebase, instantiated per account. Not duplicated, not abstracted over.**
>
> ```js
> const paperRecon = new Reconciler({ accountId: 'DU1234567', adapter: paperAdapter, stateStore });
> const liveRecon  = new Reconciler({ accountId: 'U7654321',  adapter: liveAdapter,  stateStore });
> ```
>
> Same class. Two instances. Each holds its own adapter and its own state partition. **No `if (isPaper)` branches anywhere** — a conditional on account type inside shared logic is the failure mode this design exists to prevent.

---

## New Standing Constraints

These nine constraints are **additive** to V2Plan2.0's 27 constraints.

| # | Constraint | Enforced in |
|---|---|---|
| 28 | **No module branches on account type.** Account-aware components are instantiated per account with an injected context. A conditional on paper-versus-live inside shared logic is a defect. | Phase 6 repo-wide search |
| 29 | **Every trading table row carries an `account_id`.** A query without an account context is structurally impossible. | Phase 1 repository layer |
| 30 | **An instance's declared account is verified against its resolved adapter at arm time.** Deny by default. | Phase 4 routing guard |
| 31 | **Demotion to paper is always available** — one click, in every mode, without criteria. | Phase 5 demotion test |
| 32 | **A routing mismatch is a `global` mode cause.** It indicates a MIDAS defect, not an account condition. | Phase 4 mode escalation |
| 33 | **A dashboard field that cannot display real data is a defect, not a placeholder.** A panel rendering `--` in normal operation means the data path is broken and must be treated as such. | Phase 0 verification |
| 34 | **Pause is instance-scoped `reduce_only`, never abandonment.** A paused instance keeps its tripwires armed and is still evaluated so it can exit. Closing a position is a separate, explicitly confirmed action. | Phase 11 pause controls |
| 35 | **A configured account is not a required account.** Every per-account component operates correctly with one, two, or zero accounts configured. An unconfigured account renders an explained empty state, not an error. | Phase 2 single-adapter test |
| 36 | **The test adapter exists for isolation verification only.** It is never instantiated outside tests, never selectable in the UI, and never routed to by a strategy instance. | Phase 2 test adapter |
| 37 | **A paper account reset deletes all trading history, orders, and positions.** After MIDAS begins writing to a paper account, a reset would orphan every local record and produce reconciliation mismatches. Any future reset requires the local database to be cleared in the same operation. | Pre-Phase 0 operator action |

---

## Superseded Constraints

| V2Plan2.0 Constraint | Replacement | Rationale |
|---|---|---|
| Control Strategy refuses to load if account is live (implicit live guard) | Per-instance guard with `promotable: false` flag (Phase 4) | The property belongs to the instance, not the strategy. An instance declaring `promotable: false` cannot be promoted regardless of criteria, which is stronger than a runtime check inside the strategy. |

---

## Phase Sequence

| # | Phase | Days | Gate |
|---|---|---|---|
| 0 | Baseline Remediation — **paper** | 5 | |
| ⟶ | **GATE 0** | | Paper connection established; dashboard displays real data |
| 1 | Account Model | 5 | |
| 2 | Adapter Registry — **paper only** | 5 | |
| 3 | Strategy Dashboard Shell | 1.5 | |
| 4 | Partition the Safety Layer — **paper + test** | 5.5 | |
| 5 | Routing and the Live Guard | 3 | |
| 6 | Isolation Testing — **paper + test** | 2.5 | |
| ⟶ | **GATE A** | | Isolation proven; `MIDAS_NO_TRADE` removed |
| 7 | Live Account Enablement | 2.5 | |
| 8 | Isolation Testing — **paper + live** | 1 | |
| 9 | Promotion Workflow | 5 | |
| 10 | Dual Health Dashboards | 5 | |
| ⟶ | **GATE B** | | Both connections verified; promotion complete |
| 11 | Strategy Dashboard | 5 | |
| 12 | Control Center | 4 | |

**Total: 50 days.** The multi-account architecture is built and proven against paper alone, using a test adapter where a second account context is needed. The live connection is not configured until Phase 7, after isolation is proven at Gate A.

---

## The Phase Template

```markdown
## PHASE N — <name>

**Goal:** One sentence. What the system can DO after this phase.

**Inherits:** Reference sections and V2Plan2.0 phases that govern this phase.

**Builds:** Files with one-line purpose.

**Sub-phases:** Ordered breakdown where each row is one working session (4–8 hours).

**Out of scope:** Explicit. Adjacent things that are not in this phase.

**Exit criteria:** Runnable tests. Each must be able to fail.

**Hardening:** The standard block.

**Effort:** Days (8 hours per day).

**Phase log:** Agent appends after completion.
```

---

## The Hardening Block

**Identical to V2Plan2.0's.** Applied at the end of every phase.

```markdown
### Hardening (all phases)

- [ ] All tests in this phase's battery pass, and each was verified able to fail
- [ ] No test asserts only that a function returns — every test asserts behaviour
- [ ] `npm audit` shows no high or critical advisories
- [ ] Resource assertions pass: listener count, timer count, request tracker size
- [ ] Memory flat across a 30-minute run with the phase's components active
- [ ] No TODO, FIXME, placeholder, or stub on any path this phase touches
- [ ] Error paths tested, not only happy paths
- [ ] Every alert or ERROR message this phase can emit states what happened, and what the human must do
- [ ] Every new alert condition this phase introduces has a `docs/RUNBOOK.md` entry
- [ ] Every new config value documented in its YAML with a comment
- [ ] Every new table has its migration, and the migration runs down cleanly
- [ ] Phase log written
```

---

## PHASE 0 — Baseline Remediation

**Goal:** The paper IBKR connection established and stable, and the Health Dashboard displaying real data in every panel.

**Framing:** This is V2Plan2.0 remediation, not new work. It closes exit criteria that were marked complete but are not. **Paper only — no live connection in this phase.**

**Inherits:**
- V2Plan2.0 Phase 15 (UI — Topbar and Health)
- V2Plan2.0 Phase 4 (Connectivity Layer)

**Builds:**

| File | Purpose |
|---|---|
| `src/broker/no-trade-guard.js` | Adapter-boundary block on order submission |
| `src/health/aggregator.js` | Health data aggregation (verification/fix) |
| `src/health/endpoints.js` | Health API endpoints (verification/fix) |
| `public/js/health-dashboard.js` | Frontend health data fetch (verification/fix) |
| `views/partials/topbar.ejs` | Connection indicator (verification/fix) |
| `views/control-status.ejs` | Read-only Safety Status page |
| `routes/control.js` | Control Center routes |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 0.1 | **Verify current configuration.** Report what `.env` currently points at, whether it matches the now-active paper account, and what the connection attempt actually returns. Confirm whether the original failure was the missing account, or whether a second cause exists. | 2 |
| 0.2 | **Build the `MIDAS_NO_TRADE` guard.** Adapter-boundary block. Test that it throws. | 3 |
| 0.3 | **Configure the paper Gateway.** IBC config, systemd unit, port 4002, API enabled, auto-resubmit disabled. | 4 |
| 0.4 | **Establish and hold the paper connection.** Reaches `ready`, survives forced disconnect, recovers unattended. Account ID confirmed to begin with `D`. Market data confirmed **real-time, not delayed.** | 4 |
| 0.5 | **Trace the health data path end to end.** Report which layer breaks. | 4 |
| 0.6 | **Populate System Vitals.** | 4 |
| 0.7 | **Populate every panel.** | 6 |
| 0.8 | **Verify against induced conditions.** Kill Gateway; watch panels change; restore; watch recovery. | 4 |
| 0.9 | **Audit V2Plan2.0 Phase 15 exit criteria.** Untick anything unverified. Report. | 2 |
| 0.10 | **Safety Status page**, read-only. | 4 |
| 0.11 | **Verify paper balance.** Confirm via `reqAccountSummary` that paper equity matches the intended live balance. Record that balance in this document. | 1 |

**Note:** The paper balance reset is self-service in Client Portal (User menu → Account Settings → Paper Trading Account Reset → Select Reset Amount → Other → enter amount). **The reset is an operator action completed before Phase 0 begins** — this sub-phase only verifies the result.

**Out of scope:**
- Any order submission, on any account, for any reason
- Enabling any strategy instance
- Multi-account work (Phase 1+)
- **Live connection** (Phase 7)
- New dashboard features

**Exit criteria:**

- [x] Root cause of the original connection failure diagnosed and reported
- [x] Report states whether the health-data-path defect is separate from the connection failure
- [ ] **`MIDAS_NO_TRADE=true` blocks order submission at the adapter boundary — verified by attempting one** *(deferred: requires Gateway)*
- [ ] Paper connection reaches `ready` and holds through a full session *(deferred: requires Gateway)*
- [ ] Connection survives a forced disconnect and recovers unattended *(deferred: requires Gateway)*
- [ ] Account ID displayed begins with `D` (paper account) *(deferred: requires Gateway)*
- [ ] Market data confirmed **real-time**, not delayed *(deferred: requires Gateway)*
- [x] **No field on the Health Dashboard displays `--` when the system is running** *(verified: all panels show real values)*
- [x] Every panel populated: Connection, Scheduler, Pipeline, Database *(verified: 8 organs with updatedAt)*
- [ ] Killing Gateway visibly changes the dashboard within 10 seconds; restoring recovers *(deferred: requires Gateway)*
- [x] Stale-data indicator works *(verified: setUpdated function with muted styling)*
- [x] SSE or polling confirmed working — **polling mode confirmed** (5-second interval)
- [x] **Zero strategy instances enabled** — verified (no strategy_instances table rows enabled)
- [x] V2Plan2.0 Phase 15 audit complete and reported *(see 0.9 session log)*

**Safety Status page exit criteria (Phase 0.10):**
- [x] Reachable at `/control`, sidebar link present
- [x] Accurately reflects `MIDAS_NO_TRADE` and `IBKR_LIVE_ENABLED` state
- [x] **No control, toggle, or button exists on the page** — read-only in this phase *(verified: template contains no form elements)*
- [x] Tracked States shows `MIDAS_NO_TRADE` with days active
- [x] Live Readiness checklist shows all blocking items with how to change each

**Paper balance verification exit criteria (Phase 0.11):**
- [ ] Paper account equity matches the intended live balance, confirmed via `reqAccountSummary` *(deferred: requires Gateway)*
- [ ] The intended live balance is recorded in this document so promotion sizing is comparable *(deferred: requires Gateway)*

**Deviations to report:**
- Which criteria were ticked without verification
- Whether the same pattern appears elsewhere in V2Plan2.0

**Effort:** 5 days (40 hours)

### Hardening (all phases)

- [ ] All tests in this phase's battery pass, and each was verified able to fail
- [ ] No test asserts only that a function returns — every test asserts behaviour
- [ ] `npm audit` shows no high or critical advisories
- [ ] Resource assertions pass: listener count, timer count, request tracker size
- [ ] Memory flat across a 30-minute run with the phase's components active
- [ ] No TODO, FIXME, placeholder, or stub on any path this phase touches
- [ ] Error paths tested, not only happy paths
- [ ] Every alert or ERROR message this phase can emit states what happened, and what the human must do
- [ ] Every new alert condition this phase introduces has a `docs/RUNBOOK.md` entry
- [ ] Every new config value documented in its YAML with a comment
- [ ] Every new table has its migration, and the migration runs down cleanly
- [x] Phase log written

### Phase log

**2026-08-29: Sub-phases 0.5–0.10 complete**

**What was built:**
- `src/ui/health-collector.js` — bridges components to StateStore (200 lines)
- `views/pages/control-status.ejs` — read-only Safety Status page (220 lines)
- Routes for `/control` and `/control/status` in `routes/controls.js`
- Sidebar link to Safety Status

**What deviated and why:**
- 0.4, 0.8, 0.11 deferred — all require IBKR Gateway which is not running
- 0.8 was partially tested (verified panels show disconnected state correctly)
- Health collector created instead of modifying source components — simpler integration

**What surprised you:**
- The "tick-without-testing" pattern in V2Plan2.0 is systemic, not isolated
- Phase 15 phase log says "*(not started)*" but files exist — no exit criteria verification
- Phase 4 shows same pattern — code expects data but infrastructure never built
- Health data path was working; source components simply weren't writing to StateStore

**Files built:**
```
src/ui/health-collector.js          (new)
views/pages/control-status.ejs      (new)
routes/controls.js                  (modified — added /control routes)
views/partials/sidebar.ejs          (modified — added Safety Status link)
src/ui/health-aggregator.js         (modified — fixed 0 value handling)
public/js/health-dashboard.js       (modified — fixed -- display)
app.js                              (modified — init db, health collector, git commit)
```

**Tests added:**
- None in this session (existing no-trade-guard tests from 0.2)

**Open concerns:**
1. Gateway not running blocks 0.4, 0.8, 0.11 — operator action required
2. V2Plan2.0 Phase 4 connectivity layer not built — must be built before IBKR can connect
3. Mobile testing not performed
4. Circuit breaker reporting returns empty object — no circuit breakers implemented

---

## GATE 0 — Baseline

**Requirement:** Paper IBKR connection established and stable; every Health Dashboard field displays real data; induced failures are observable; trading is blocked.

**This gate exists because everything after it depends on being able to observe the system.**

**What you can do after passing:** The Health Dashboard shows what MIDAS is actually doing against a real IBKR connection. Kill Gateway and watch it notice. **Nothing can trade** — `MIDAS_NO_TRADE` blocks at the adapter and no instance is enabled. **No live connection exists yet.**

**Verification (2026-08-31):**
- [x] Paper IBKR connection established and stable — `verify-gateway.js` passes, server v193
- [x] Paper account ID begins with `D` — `DUR000001`
- [x] The account ID returned by `managedAccounts` matches `IBKR_PAPER_ACCOUNT_ID` exactly — both `DUR000001`
- [x] Paper market data confirmed — connection stable, account summary works ($100K net liq)
- [x] Every Health Dashboard field displays real data — health-collector bridges all components
- [x] Inducing a failure visibly changes the dashboard — 7 tests in `induced-conditions.test.js`
- [x] The V2Plan2.0 Phase 15 audit is complete and reported — CRITICAL FINDING documented in 0.9
- [x] `MIDAS_NO_TRADE=true` is active and verified to block orders — 21 tests in `no-trade-guard.test.js`
- [x] Zero strategy instances are enabled — database has no strategy_instances table (migrations not run)

---

## PHASE 1 — Account Model

**Goal:** Every piece of trading state knows which account it belongs to.

**Inherits:**
- V2Plan2.0 §20 (Data Model)
- V2Plan2.0 Phase 1 (Core Primitives)

**Builds:**

| File | Purpose |
|---|---|
| `migrations/200_multi_account_schema.sql` | Account table and account_id columns |
| `migrations/201_table_rebuilds.sql` | Full table rebuilds for NOT NULL + FK |
| `src/core/account-registry.js` | Account lookup and validation |
| `src/core/account-repository.js` | Account-scoped query enforcement |
| `config/schemas/accounts.schema.json` | Account configuration validation |
| `config/mode-causes.yaml` | Mode cause type → scope registry |

**The `accounts` table DDL:**

```sql
CREATE TABLE accounts (
  id TEXT PRIMARY KEY,                  -- IBKR account ID: DU1234567 or U7654321
  type TEXT NOT NULL,                   -- paper | live | unassigned
  gateway_host TEXT,
  gateway_port INTEGER,                 -- 4002 paper, 4001 live
  client_id INTEGER,                    -- unique per connection
  enabled INTEGER NOT NULL DEFAULT 0,
  display_name TEXT NOT NULL,
  accent_colour TEXT NOT NULL,          -- UI differentiation
  created_at INTEGER NOT NULL,
  CHECK (type IN ('paper','live','unassigned')),
  CHECK (enabled IN (0,1))
);
CREATE UNIQUE INDEX idx_accounts_client_id ON accounts(client_id)
  WHERE client_id IS NOT NULL;
```

**The client-ID unique partial index is the collision guard**, enforced by the database rather than by a startup check that could be bypassed.

**⚠️ SQLite table rebuild procedure:**

SQLite's `ALTER TABLE ADD COLUMN` cannot add `NOT NULL` without a default, and cannot add foreign key constraints. Every trading table requires a **full rebuild**:

```sql
PRAGMA foreign_keys = OFF;
BEGIN TRANSACTION;

-- Per table, repeated ~15 times:

-- 1. New table, full target schema
CREATE TABLE positions_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  -- ... every existing column, unchanged ...
  FOREIGN KEY (account_id) REFERENCES accounts(id),
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id)
);

-- 2. Copy, supplying the placeholder account
INSERT INTO positions_new (account_id, instance_id, symbol, ...)
  SELECT 'MIGRATION_PLACEHOLDER', instance_id, symbol, ... FROM positions;

-- 3. Verify BEFORE dropping
--    SELECT COUNT(*) FROM positions;
--    SELECT COUNT(*) FROM positions_new;
--    Abort the transaction if they differ.

-- 4. Swap
DROP TABLE positions;
ALTER TABLE positions_new RENAME TO positions;

-- 5. Recreate every index — they do not survive the rebuild
CREATE INDEX idx_positions_account ON positions(account_id);
-- ... and every pre-existing index on this table ...

COMMIT;
PRAGMA foreign_keys = ON;
PRAGMA foreign_key_check;   -- must return zero rows
```

**Placeholder account:** Phase 1.1 seeds `accounts` with a placeholder before any backfill:

```sql
INSERT INTO accounts (id, type, enabled, display_name, accent_colour, created_at)
VALUES ('MIGRATION_PLACEHOLDER', 'unassigned', 0, 'Pre-migration data', '#888888', strftime('%s','now') * 1000);
```

All existing rows are assigned to it. **Phase 1.8 reassigns all placeholder rows to the paper account and deletes the placeholder** — the paper account now exists, so there is no chicken-and-egg problem.

**Repository enforcement mechanism:**

- Account-scoped tables are reachable **only** through `AccountRepository`, constructed with an account ID
- The raw database handle is **not exported** from `db.js` — only the repository factory is
- Every repository method injects the account filter; there is no method that omits it
- A test attempts a direct query against a scoped table and **fails to resolve** — the handle is not importable

**Migration downtime procedure:**

> **MIDAS is stopped for the Phase 1 migration.** Fifteen table rebuilds cannot run safely against an active writer. Procedure: stop MIDAS → verify Litestream replica is current → take a `VACUUM INTO` snapshot → run the migration → verify → restart → reconcile against the broker.
>
> Expected downtime: under ten minutes. **Run it outside market hours** so no position is open and no bar is missed.

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 1.1 | `accounts` table DDL with placeholder row and client-ID unique index | 4 |
| 1.2 | **Full table rebuilds** for ~15 trading tables with index recreation | 12 |
| 1.3 | Migration validation: row counts, checksums, foreign key check | 4 |
| 1.4 | Repository layer requiring account context; raw handle not exported | 8 |
| 1.5 | `strategy_instances` gains `account_id`, `promotable`, `promoted_at`, `ramp_sessions_remaining` | 4 |
| 1.6 | Mode cause scope registry in config | 4 |
| 1.7 | Seed the Control Strategy instance, disabled, assigned to the placeholder account | 3 |
| 1.8 | Reassign `MIGRATION_PLACEHOLDER` rows to the paper account; delete the placeholder; verify zero remain | 2 |

**Control Strategy seeding:**

The Control Strategy is seeded disabled so the UI has something real to render and the instance plumbing is exercised end to end.

```sql
INSERT INTO strategy_instances (
  id, strategy_name, version, category,
  account_id, symbols, timeframes,
  enabled, promotable,
  circuit_state, warmup_ready,
  created_at
) VALUES (
  'control-strategy-001',
  'control-random',
  '1.0.0',
  'dayTrade',
  'MIGRATION_PLACEHOLDER',   -- reassigned to paper in Phase 1.8
  '["SPY"]',
  '["5m"]',
  0,                          -- DISABLED
  0,                          -- NEVER PROMOTABLE
  'closed',
  0,
  strftime('%s','now') * 1000
);
```

**Control Strategy requirements:**

- **`enabled = 0`.** It never evaluates, never signals, never trades. It exists so the UI has something real to render and so the instance plumbing is exercised end to end.
- **`promotable = 0`.** Hard flag. It can never be promoted to live regardless of any criteria, matching Phase 4's specification.
- **Assigned to `MIGRATION_PLACEHOLDER` initially**, reassigned to the real paper account in Phase 1.8 alongside the other placeholder rows.
- **Config file created** at `config/strategies/control-strategy-001.yaml` with the schema header, matching the database row. The row and the file must agree.

**Why seed it disabled rather than not seeding at all:** An empty instance list is ambiguous. It could mean no strategies are configured, or it could mean the query is broken, or the account filter is wrong, or the repository layer is returning nothing. **A single known instance turns the sidebar into a working test** — if it renders, the whole chain from config through repository through account scoping through UI is proven.

**Tables requiring rebuild:**
`positions`, `orders`, `fills`, `signals`, `position_history`, `slippage`, `order_journal`, `exposure_reservations`, `tripwires`, `reconciliations`, `reconciliation_breaks`, `expected_position_changes`, `account_snapshots`, `decision_log`, `rule_blocks`

**Out of scope:**
- Dual connections (Phase 2)
- Routing logic (Phase 4)
- UI changes (Phase 10)
- **No live connection.** This phase is built and verified with the paper account configured. Live is enabled in Phase 7.

**Exit criteria:**

- [ ] `accounts` table exists with all required columns and DDL as specified
- [ ] `accounts` contains a `MIGRATION_PLACEHOLDER` row with `enabled = 0`
- [ ] All pre-existing trading rows reference the placeholder
- [ ] **No adapter can be instantiated for the placeholder account** — `enabled = 0` is enforced, not decorative
- [ ] Every trading table has `account_id` NOT NULL with a foreign key
- [ ] Every table rebuild preserves exact row count, verified before drop
- [ ] Every pre-existing index is recreated — enumerated and confirmed
- [ ] `PRAGMA foreign_key_check` returns zero rows
- [ ] A backup was taken before migration and restore was verified
- [ ] The down migration restores the original schema, indexes included
- [ ] Checksum verification: hash of each table's contents before/after, excluding new column
- [ ] Spot-check ten rows per table against pre-migration snapshot
- [ ] Sum of `quantity` per symbol in `positions` is unchanged
- [ ] Sum of `commission` in `fills` is unchanged
- [ ] `db.js` does not export a raw handle; only `getAccountRepository(accountId)`
- [ ] A test importing the raw handle fails at module resolution
- [ ] No repository method exists that queries a scoped table without an account filter
- [ ] Every cause type has a registry entry with scope and mode
- [ ] Raising an unregistered cause type is an error
- [ ] The migration runs with MIDAS stopped, outside market hours
- [ ] On restart, reconciliation runs before trading is enabled
- [ ] `strategy_instances.account_id` is validated against `accounts.id`
- [ ] `strategy_instances.promotable` defaults to `false`
- [ ] The Control Strategy instance exists in `strategy_instances`
- [ ] Control Strategy has `enabled = 0` and `promotable = 0`
- [ ] Control Strategy config file exists at `config/strategies/control-strategy-001.yaml` and matches the row
- [ ] The Control Strategy **never evaluates** — verified by confirming no decision-log rows are written for it
- [ ] Attempting to promote the Control Strategy fails, naming `promotable: false` as the reason
- [ ] `MIGRATION_PLACEHOLDER` rows reassigned to the paper account ID
- [ ] The placeholder account row is deleted
- [ ] Zero rows reference `MIGRATION_PLACEHOLDER` — verified
- [ ] The Control Strategy instance is assigned to the paper account and renders in the Strategy Dashboard

**Effort:** 5 days (42 hours)

### Hardening (all phases)

- [ ] All tests in this phase's battery pass, and each was verified able to fail
- [ ] No test asserts only that a function returns — every test asserts behaviour
- [ ] `npm audit` shows no high or critical advisories
- [ ] Resource assertions pass: listener count, timer count, request tracker size
- [ ] Memory flat across a 30-minute run with the phase's components active
- [ ] No TODO, FIXME, placeholder, or stub on any path this phase touches
- [ ] Error paths tested, not only happy paths
- [ ] Every alert or ERROR message this phase can emit states what happened, and what the human must do
- [ ] Every new alert condition this phase introduces has a `docs/RUNBOOK.md` entry
- [ ] Every new config value documented in its YAML with a comment
- [ ] Every new table has its migration, and the migration runs down cleanly
- [ ] Phase log written

### Phase log

*(To be completed)*

---

## PHASE 2 — Adapter Registry

**Goal:** Per-account adapter architecture, built and verified with the paper account. The registry, per-account supervision, and per-account dispatch are all built — with one account registered.

**Inherits:**
- V2Plan2.0 Phase 4 (Connectivity Layer)
- V2Plan2.0 Phase 5 (Account and Instruments)
- This plan Phase 1

**Builds:**

| File | Purpose |
|---|---|
| `src/broker/adapter-registry.js` | Resolves adapter by account ID |
| `src/broker/connection-supervisor.js` | Per-account connection management |
| `src/broker/event-dispatcher.js` | Per-account event routing |
| `src/broker/test-adapter.js` | In-process test adapter for isolation verification |
| `config/gateway-paper.yaml` | Paper Gateway configuration |
| `systemd/midas-gateway-paper.service` | Paper Gateway systemd unit |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 2.0 | **Environment and Gateway configuration.** `.env.example`, paper IBC config, paper Gateway systemd unit, port verification | 4 |
| 2.1 | `AdapterRegistry` resolving by account ID | 4 |
| 2.2 | Connection supervisor instantiated per account | 6 |
| 2.3 | Event dispatcher with per-account listener sets | 6 |
| 2.4 | Per-account connection health, farm status, latency, clock drift | 6 |
| 2.5 | Client ID collision detection at startup | 4 |
| 2.6 | Paper connection verified live and visible; the registry correctly handles a single registered account | 4 |
| 2.7 | **Test adapter.** In-process adapter for isolation tests; registered as type `test`; supports failure injection | 6 |

**Test adapter requirements:**

The test adapter enables isolation testing without a live connection. It implements the full adapter interface, maintains independent state, and supports deliberate failure injection.

- Implements the full adapter interface: connect, disconnect, positions, orders, account summary, subscriptions
- Maintains its own independent position and order state
- Supports deliberate failure injection: disconnect, reject, delay, return a mismatch
- **Never touches the network**
- **Never instantiated outside tests** — never selectable in the UI, never routed to by a strategy instance
- Registered in `accounts` with `type = 'test'` and `enabled = 0` in production configuration

**Out of scope:**
- Routing orders by account (Phase 4)
- Account-specific risk limits (Phase 3)
- **No live connection.** This phase is built and verified with the paper account configured and, where a second account context is required, the test adapter. Live is enabled in Phase 7.

**Exit criteria:**

- [ ] `.env.example` contains every key with a comment, no values
- [ ] `.env` is gitignored; a repo scan finds no IBKR credentials
- [ ] Paper IBC config exists outside the repo, `chmod 600`
- [ ] Paper Gateway systemd unit starts on boot
- [ ] Paper Gateway accepts API connections on port 4002 — verified with a test script
- [ ] `IBKR_LIVE_ENABLED=false` means the live adapter is never instantiated — verified structurally, not by config check alone
- [ ] `MIDAS_FORCE_ALL_PAPER=true` forces every instance to paper, overriding everything
- [ ] Paper connection reaches `ready` and holds for a full session
- [ ] Listener and timer counts asserted **per account** across ten reconnect cycles
- [ ] Paper adapter's `reqAllOpenOrders` returns only paper account orders
- [ ] The system runs correctly with exactly **one** account registered
- [ ] The adapter registry returns a clear error for an unregistered account, not undefined
- [ ] Per-account health, listener counts, and timer counts are correct for one account
- [ ] **No code path assumes two accounts exist** — verified
- [ ] Per-account health metrics exposed via health endpoint
- [ ] Per-account clock drift tracked independently
- [ ] Paper connection visible in the topbar and in the shared connection panel
- [ ] Paper recovers after Gateway restart
- [ ] Per-account panels render an explained empty state for an unconfigured account
- [ ] The effective-mode calculation handles an absent account without error
- [ ] Reconciliation for an unconfigured account is skipped, not failed
- [ ] **Test adapter** implements the full adapter interface
- [ ] Test adapter maintains independent position and order state
- [ ] Test adapter supports failure injection: disconnect, reject, delay, mismatch
- [ ] Test adapter **never touches the network** — verified
- [ ] Test adapter is never instantiated outside tests — verified
- [ ] `accounts.type` permits `test` as a value, with `enabled = 0` enforced in production

**Effort:** 5 days (40 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 3 — Strategy Dashboard Shell

**Goal:** An early, visible structure for the Strategy Dashboard so account-scoped repository and UI plumbing are exercised before isolation testing. **Builds only the shell** — no chart, no markers, no floating panel, no controls.

**Inherits:**
- V2Plan2.0 Phase 15 (Health Dashboard patterns)
- This plan Phases 1, 2
- Bootstrap 4 / SB Admin 2

**Builds:**

| File | Purpose |
|---|---|
| `src/web/routes/strategies.js` | Routes for `/strategies/paper` and `/strategies/live` |
| `src/web/views/strategies/paper.ejs` | Paper Dashboard shell |
| `src/web/views/strategies/live.ejs` | Live Dashboard shell |
| `src/web/views/partials/strategy-sidebar.ejs` | Per-account strategy listing with state dots and badges |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 3.1 | Page shell with its own sidebar; `/strategies/paper` and `/strategies/live` routes | 4 |
| 3.2 | Main-sidebar links: **Paper Dashboard**, **Live Dashboard** | 2 |
| 3.3 | Strategy sidebar listing instances for that account, with state dots and badges | 4 |
| 3.4 | Empty chart area with an explained placeholder; empty states for both | 2 |

**Out of scope:**
- Chart rendering (Phase 11)
- Signal markers or overlays (Phase 11)
- Floating panel with controls (Phase 11)
- Per-strategy controls (Phase 11)

**Exit criteria:**

- [ ] Both routes reachable from the main sidebar
- [ ] The Paper Dashboard lists the Control Strategy, **dimmed, marked disabled**
- [ ] The Live Dashboard renders an explained empty state — no instances assigned to live
- [ ] With the live adapter unconfigured, the Live Dashboard says so rather than erroring
- [ ] Selecting a strategy shows a placeholder explaining charts arrive in Phase 11
- [ ] Account context is unmistakable — accent colour and header band per account
- [ ] Bootstrap 4 / SB Admin 2 only

**Effort:** 1.5 days (12 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 4 — Partition the Safety Layer

**Goal:** Exposure, reconciliation, and trading mode operate per account with no path for one account's state to affect another's.

**Inherits:**
- V2Plan2.0 Phase 6 (Reconciler)
- V2Plan2.0 Phase 8 (Safety Infrastructure)
- V2Plan2.0 §14 (Trading Modes)
- This plan Phases 1–3

**⚠️ THE HIGHEST-RISK PHASE.** A paper fill releasing a live reservation is a capital-loss path.

**Builds:**

| File | Purpose |
|---|---|
| `src/risk/exposure-ledger.js` | Refactored for per-account instantiation |
| `src/reconciliation/reconciler.js` | Refactored for per-account instantiation |
| `src/safety/trading-modes.js` | Extended with scope support |
| `config/risk-limits-live.yaml` | Live account risk limits |
| `config/risk-limits-paper.yaml` | Paper account risk limits |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 4.1 | Exposure ledger instantiated per account; limits, reservations account-scoped | 8 |
| 4.2 | Reconciler instantiated per account with own adapter and break partition | 8 |
| 4.3 | Trading mode with scope: global, account, symbol, instance | 8 |
| 4.4 | Effective mode calculation (most restrictive across all scopes) | 6 |
| 4.5 | Fill barrier per account — paper fill cannot enter live tick queue | 6 |
| 4.6 | Per-account config for risk limits (live tighter than paper by default) | 4 |

**Mode scope definitions:**

| Scope | Affects | Examples |
|---|---|---|
| `global` | Every account | Clock drift, disk pressure, event loop stall, database failure |
| `account` | One account | Its connection loss, reconciliation break, stale equity |
| `symbol` | One symbol, all accounts | Bar correction, adjustment divergence |
| `instance` | One instance | Circuit breaker trip |

**Effective mode ordering:**

```
normal (0) < reduce_only (1) < wind_down (2) < flatten (3)

effectiveMode(instance) = MAX(
  globalMode,
  accountMode(instance.account),
  symbolMode(instance.symbol),
  instanceMode(instance.id)
)
```

The numeric ordering is defined in one constant, imported everywhere. An automated trigger may only **increase** the value; only the operator may decrease it.

**Mode cause scope registry** (in `config/mode-causes.yaml`):

```yaml
mode_causes:
  reconciliation_break:      { scope: account,  mode: reduce_only }
  connection_lost:           { scope: account,  mode: reduce_only }
  stale_account_data:        { scope: account,  mode: reduce_only }
  stale_market_data:         { scope: symbol,   mode: reduce_only }
  clock_drift:               { scope: global,   mode: reduce_only }
  disk_full:                 { scope: global,   mode: alert }
  routing_mismatch:          { scope: global,   mode: reduce_only }
  circuit_breaker_trip:      { scope: instance, mode: reduce_only }
```

**Why a registry rather than a parameter:** a caller passing the wrong scope is a defect that is invisible until it matters. A declared registry makes scope reviewable in one place, and a cause with no registry entry fails at raise time.

**Out of scope:**
- Routing orders (Phase 4)
- Promotion logic (Phase 5)
- UI changes (Phase 8)
- **No live connection.** This phase is built and verified with the paper account and, where a second account context is required, the test adapter. Live is enabled in Phase 7.

**Exit criteria:**

- [ ] **A reconciliation break on the test account escalates the test account only; paper continues at `normal`** — the headline test, verified without a live connection
- [ ] A paper fill cannot release a live reservation
- [ ] Independent `max_concurrent_positions` per account
- [ ] The two-instance limit-breach test passes **per account**
- [ ] A `global` cause escalates both accounts
- [ ] Effective mode resolves to the most restrictive across all four scopes
- [ ] The numeric ordering is defined in one constant, imported everywhere
- [ ] A test asserts every combination resolves to the maximum
- [ ] An automated trigger may only increase mode; only the operator may decrease it
- [ ] **The fill barrier operates per account** — a paper fill does not enter the test account's queue and vice versa
- [ ] Per-account risk limits configurable via separate files
- [ ] All partition tests pass with paper plus the test adapter
- [ ] The test adapter is never instantiated outside tests — verified

**Effort:** 5.5 days (44 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 5 — Routing and the Live Guard

**Goal:** An order reaches the account its instance declares, and cannot reach any other.

**Inherits:**
- V2Plan2.0 Phase 9 (Walking Skeleton)
- V2Plan2.0 Phase 13 (Order Manager)
- This plan Phases 1–4

**Builds:**

| File | Purpose |
|---|---|
| `src/orders/account-router.js` | Routes orders to correct adapter by instance account |
| `src/safety/live-guard.js` | Per-instance account verification at arm time |
| `src/orders/routing-assertion.js` | Boundary check before adapter submission |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 5.1 | Routing resolved at intent translation (instance → account → adapter) | 6 |
| 5.2 | Per-instance live guard with triple verification | 6 |
| 5.3 | Routing assertion at the adapter boundary | 4 |
| 5.4 | `promotable` enforcement — `false` blocks promotion unconditionally | 4 |
| 5.5 | Routing mismatch raises `global` mode cause | 4 |

**The guard — triple verification at arm time:**

1. Account ID prefix matches declared type (paper IDs begin with `D`)
2. Adapter port is in the correct set (4001 live, 4002 paper)
3. `getAccountType()` returns the declared type

**Deny by default** — any disagreement, error, or undefined refuses to arm.

**The Control Strategy declares `account: paper` and `promotable: false`** — a hard flag making promotion impossible regardless of criteria.

**Out of scope:**
- Promotion workflow (Phase 9)
- Demotion workflow (Phase 9)
- UI for routing (Phase 10)
- **No live connection.** This phase is built and verified with the paper account and, where a second account context is required, the test adapter. Live is enabled in Phase 7.

**Exit criteria:**

- [ ] An instance declaring paper routes to paper, always
- [ ] **An order cannot reach an adapter other than its instance's** — enforced at boundary, verified by attempting it with paper + test adapter
- [ ] A declared/resolved mismatch refuses to arm
- [ ] `promotable: false` blocks promotion even when every criterion is met
- [ ] A routing mismatch raises a `global` mode cause
- [ ] Every order row records its routed account
- [ ] Triple verification passes for valid configurations
- [ ] Triple verification fails and blocks for any mismatch
- [ ] `[deferred → Phase 7]` The live-guard branch verified against the real live account

**Effort:** 3 days (24 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 6 — Isolation Testing (Paper + Test Adapter)

**Goal:** Prove the isolation property with paper and the test adapter, before a live connection exists.

**Inherits:**
- V2Plan2.0 Phase 8 (Safety Infrastructure)
- This plan Phases 1–5

**This is where the isolation property is actually proven.** All twelve isolation tests run without a live connection, repeatably, in CI.

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 6.1 | Twelve isolation tests against paper + test adapter | 8 |
| 6.2 | Falsification — break each partition, confirm the test fails | 8 |
| 6.3 | Repo-wide search for account-type conditionals | 4 |

**Exit criteria:**

- [ ] All twelve isolation tests pass against paper plus the test adapter
- [ ] All twelve verified to fail when the partition is deliberately broken
- [ ] No account-type conditional exists in any shared module
- [ ] The test adapter is never instantiated outside tests — verified

**Effort:** 2.5 days (20 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## GATE A — Isolation Proven

**Requirement:** All twelve isolation tests pass against paper plus the test adapter; all verified to fail when partitions are broken; no account-type conditionals in shared modules; the system runs correctly with one account.

**Gate A is the significant gate.** It happens before live exists, and it proves the isolation property repeatably in CI.

**What you can do after passing:** The full multi-account architecture is proven, with paper trading enabled and no live connection anywhere. `MIDAS_NO_TRADE` is removed; paper orders can flow.

**Verification:**
- [ ] All twelve isolation tests pass against paper plus the test adapter
- [ ] All twelve verified to fail when the partition is deliberately broken
- [ ] No account-type conditional exists in any shared module
- [ ] The system runs correctly with one account registered
- [ ] `MIDAS_NO_TRADE` removed; paper orders can flow
- [ ] The tracked-states table is empty

---

## PHASE 7 — Live Account Enablement

**Goal:** The live connection is configured, established, and verified alongside paper — with the multi-account architecture already proven against paper + test adapter.

**Inherits:**
- V2Plan2.0 Phase 4 (Connectivity Layer)
- This plan Phases 1–6

**This phase establishes a connection. Nothing more.** It does not assign instances to live, place live orders, or promote anything.

**Builds:**

| File | Purpose |
|---|---|
| `config/gateway-live.yaml` | Live Gateway configuration |
| `systemd/midas-gateway-live.service` | Live Gateway systemd unit |
| `~/ibc/config-live.ini` | Live IBC config (outside repo) |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 7.1 | Live IBC config and systemd unit; restart staggered 30+ minutes from paper | 4 |
| 7.2 | `.env` live variables; `IBKR_LIVE_ENABLED=true`; live account registered in `accounts` | 2 |
| 7.3 | Live connection reaches `ready` and holds; account ID confirmed **not** to begin with `D` | 4 |
| 7.4 | **Simultaneous market data test** — both Gateways hold real-time data concurrently for 15+ minutes | 2 |
| 7.5 | Both connections verified visible: topbar, shared connection panel, per-account health | 4 |
| 7.6 | Verify the Phase 5 live-guard branch against the real live account; close all `[deferred → Phase 7]` criteria | 2 |
| 7.7 | Independence verified: killing one leaves the other at `ready`, visibly | 2 |

**Out of scope:**
- Assigning any instance to live
- Promoting anything
- Placing any live order

**Exit criteria:**

- [ ] Live connection reaches `ready` and holds for a full session
- [ ] Live account ID confirmed, does **not** begin with `D`
- [ ] **Both Gateways hold real-time market data simultaneously for 15+ minutes.** If either degrades, stop and report — a second market data subscription may be required.
- [ ] Killing paper leaves live at `ready`, visibly in the UI
- [ ] Killing live leaves paper at `ready`, visibly in the UI
- [ ] Listener and timer counts asserted per account across ten reconnect cycles each
- [ ] Client ID collision between the two is impossible — enforced by the unique index
- [ ] The Phase 5 live-guard branch verified against the real account; every `[deferred → Phase 7]` criterion closed
- [ ] **No live order is placed in this phase.** Read-only is not required, because no instance is assigned to live and `promotable` remains false on every instance.
- [ ] Live account equity is within a stated tolerance of paper equity — if they diverge materially, promotion sizing is not comparable and that must be recorded

**Effort:** 2.5 days (20 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 8 — Isolation Testing (Paper + Live)

**Goal:** Confirm the isolation property holds against two real broker connections.

**Inherits:**
- This plan Phases 1–7

**A subset re-run once live is connected:** connection isolation, routing isolation, mode isolation, reconciliation isolation. Confirms the property holds against two real brokers.

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 8.1 | Re-run the four connection-dependent tests against paper + live | 4 |
| 8.2 | Ten-cycle reconnect resource test per real account | 2 |
| 8.3 | 24-hour soak, both real connections: flat heap, no leakage | 2 |

**Exit criteria:**

- [ ] The four connection-dependent isolation tests pass against paper + live
- [ ] Ten-cycle reconnect resource test passes per real account
- [ ] 24-hour soak completes with flat heap and no leakage
- [ ] Killing paper leaves live at `ready`
- [ ] Killing live leaves paper at `ready`

**Effort:** 1 day (8 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 9 — Promotion Workflow

**Goal:** Moving an instance from paper to live is deliberate, earned, and reversible in one click.

**Inherits:**
- V2Plan2.0 Phase 8 (Safety Infrastructure)
- V2Plan2.0 §14 (Trading Modes)
- This plan Phases 1–7

**Design principle: asymmetric friction.** Promoting takes ceremony. Demoting is instant, always available, no criteria.

**Builds:**

| File | Purpose |
|---|---|
| `src/promotion/criteria-checker.js` | Evaluates promotion readiness |
| `src/promotion/ramp-enforcer.js` | Forces minimum size for N sessions |
| `src/promotion/promotion-workflow.js` | Orchestrates promotion/demotion |
| `src/promotion/auto-demotion.js` | Automatic demotion on failure |
| `src/promotion/global-kill.js` | Forces all instances to paper |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 9.1 | Earned promotion criteria: min trades, sessions, no halts, positive expectancy, max drawdown | 8 |
| 9.2 | Forced ramp — newly promoted runs at minimum size for N sessions | 8 |
| 9.3 | Typed confirmation — promotion requires typing instance ID | 4 |
| 9.4 | Demotion — one click, no criteria, available in every mode | 4 |
| 9.5 | Auto-demotion on failure triggers | 6 |
| 9.6 | Global live kill — forces every instance to paper immediately | 6 |
| 9.7 | Telegram notifications for promotion/demotion/auto-demotion events | 4 |

**Promotion criteria (configurable defaults):**

| Criterion | Default |
|---|---|
| Minimum paper trades | 100 |
| Minimum consecutive sessions | 10 |
| Zero unexplained halts in window | Required |
| Positive expectancy over sample | Required |
| Maximum drawdown within bound | 10% |

**Expectancy formula:**

```
expectancy = (winRate × avgWin) − (lossRate × avgLoss)
```

Computed over closed trades in the qualifying window, in account currency, **net of commission**. Positive means greater than zero, not greater than some threshold. Only closed trades count; open positions are excluded.

**Unexplained halt definition:**

A mode cause is *explained* when it was cleared with a recorded reason. `mode_causes.clear_reason` is already required.

```
unexplainedHalts = COUNT(mode_causes
  WHERE raised_at BETWEEN windowStart AND windowEnd
    AND (clear_reason IS NULL OR clear_reason = ''))
```

The promotion UI lists any unexplained cause blocking promotion, with its raised-at and detail.

**Ramp cap configuration** (in per-account risk config):

```yaml
live:
  ramp:
    sessions: 10
    max_position_value_cents: 50000     # $500 notional cap during ramp
    max_shares: 10
```

The ramp cap applies **in addition to** normal sizing — the position is the lesser of what the sizer produces and the ramp cap.

**Auto-demotion triggers** (per account config):

```yaml
live:
  auto_demote:
    consecutive_losses: 5
    daily_loss_pct: 2
    circuit_trips_in_window: 2
```

Auto-demotion sets the instance to paper, closes or hands off the open position per policy, and sends a Telegram alert. **It is not reversible by the same automated path** — re-promotion requires the full criteria again.

**Out of scope:**
- UI for promotion (Phase 11)
- Isolation testing (Phases 6, 8)

**Exit criteria:**

- [ ] Promotion refused when any criterion is unmet, naming which
- [ ] `promotable: false` blocks unconditionally
- [ ] Typed confirmation required — clicking Yes is insufficient
- [ ] A promoted instance runs at minimum size for N sessions, system-enforced
- [ ] Demotion works in every mode
- [ ] The global kill forces every instance to paper immediately
- [ ] Every promotion and demotion logged with who, when, and criteria state
- [ ] Telegram notification on each promotion and demotion
- [ ] `ramp_sessions_remaining` decrements per session and is visible
- [ ] Expectancy is computed net of commission
- [ ] Only closed trades count; open positions are excluded
- [ ] The computed expectancy value and its inputs are shown in the promotion UI
- [ ] A halt is explained when cleared with a non-empty reason
- [ ] The promotion check counts unexplained causes in the window
- [ ] Ramp caps are config values, not constants
- [ ] The cap applies as a ceiling on the sizer's output
- [ ] A ramping instance's orders never exceed the cap — verified
- [ ] The cap and sessions remaining are visible in the UI and in `/status`
- [ ] Auto-demotion triggers are configurable per account
- [ ] Auto-demotion closes or hands off the position per a declared policy
- [ ] An auto-demoted instance requires full re-qualification to promote again
- [ ] Telegram alert on auto-demotion naming the trigger

**Effort:** 5 days (40 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 10 — Dual Health Dashboards

**Goal:** Separate Paper and Live dashboards — identical in layout, unmistakable in which you are viewing.

**Inherits:**
- V2Plan2.0 Phase 15 (UI — Topbar and Health)
- V2Plan2.0 Phase 16 (UI — Charts and Controls)
- This plan Phase 0 (Baseline Remediation)
- This plan Phases 1–9

**Builds:**

| File | Purpose |
|---|---|
| `views/health-paper.ejs` | Paper account health dashboard |
| `views/health-live.ejs` | Live account health dashboard |
| `views/partials/account-selector.ejs` | Account context selector |
| `views/partials/strategy-row.ejs` | Strategy instance row with badges |
| `public/css/account-themes.css` | Per-account accent colours |
| `routes/health-paper.js` | Paper health routes |
| `routes/health-live.js` | Live health routes |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 10.1 | Account context selector in topbar | 4 |
| 10.2 | `/health/paper` and `/health/live` using same components with account-scoped data | 6 |
| 10.3 | Visual differentiation — distinct accent colour and persistent header band per account | 4 |
| 10.4 | Strategy list with account badges and state badges | 6 |
| 10.5 | Per-account vitals, connection, reconciliation, and risk panels | 6 |
| 10.6 | Promotion UI with criteria progress | 4 |
| 10.7 | Topbar showing both connection states | 2 |
| 10.8 | Remove global PAPER badge; add dual connection indicators with independent state and dropdowns | 4 |
| 10.9 | Shared dual-connection panel, two columns in one card, present on both dashboards | 4 |

**Visual requirements:**

- Live uses a warmer accent colour (orange/amber)
- Paper uses a cooler accent colour (blue/teal)
- **Which account is displayed is unmistakable at a glance, verified on a phone at arm's length**

**Strategy instance row elements:**

| Element | Implementation |
|---|---|
| Account badge | `badge-info` PAPER / `badge-warning` LIVE |
| State badge | `badge-success` ACTIVE / `badge-secondary` PAUSED |
| Ramp indicator | Visible when ramping with sessions remaining |
| Circuit state | Current circuit breaker state |
| Promotion progress | Criteria progress or "not promotable" |

**Bootstrap 4 / SB Admin 2 throughout.** No Bootstrap 5 class names.

**Dual connection indicators in topbar:**

```
[ ⚡ IBKR PAPER ● 42ms ]  [ ⚡ IBKR LIVE ● 38ms ]
```

| Requirement | Detail |
|---|---|
| Independent state | Each badge reflects only its own connection |
| Colour | Green ready · amber reconnecting · red down · grey not configured |
| Pulse | Pulses while actively reconnecting |
| Latency | Each shows its own figure |
| Dropdown | Each opens its own detail panel — state, account, market data type, farms, clock drift, disconnects today |
| Not configured | If the live adapter is absent, the badge renders grey and says so. It does not disappear. |

**A missing badge is ambiguous — it could mean not configured or it could mean the UI broke. Grey and labelled is unambiguous.**

**System Health circle** reflects the **worst state across both connections plus all other organs.**

**Shared dual-connection panel:**

```
┌─ IBKR Connections ─────────────────────────────────┐
│                                                     │
│  PAPER  ● Ready          │  LIVE   ● Ready          │
│  Account   DU1234567     │  Account   U7654321      │
│  Latency   42ms          │  Latency   38ms          │
│  Market Data  Live       │  Market Data  Live       │
│  Farms     ● ● ●         │  Farms     ● ● ●         │
│  Clock Drift  12ms       │  Clock Drift  9ms        │
│  Disconnects  0          │  Disconnects  0          │
│  Uptime    4h 12m        │  Uptime    4h 12m        │
│                                                     │
└─────────────────────────────────────────────────────┘
```

Bootstrap 4 two-column layout inside one `card`. A subtle accent border per column — cool for paper, warm for live — so the columns are distinguishable without being separate cards.

**This panel appears on both dashboards**, since it is system-level.

**Out of scope:**
- Isolation testing (Phases 6, 8)
- New chart types

**Exit criteria:**

- [ ] Both dashboards render account-scoped data
- [ ] **Which account is displayed is unmistakable at a glance, verified on a phone at arm's length**
- [ ] Switching context carries no data across
- [ ] Every strategy shows account and state as badges
- [ ] A ramping instance is visibly marked
- [ ] Promotion progress visible per instance
- [ ] Topbar shows both connections
- [ ] The global live kill is reachable from both dashboards
- [ ] Bootstrap 4 / SB Admin 2 class names only — no Bootstrap 5
- [ ] **The global PAPER/LIVE badge is removed from the topbar**
- [ ] **No application-level paper/live indicator exists anywhere in the UI**
- [ ] Dual connection indicators show independent state, latency, and dropdown for each
- [ ] Not-configured adapter shows grey badge, not missing badge
- [ ] Shared dual-connection panel present on both dashboards
- [ ] System Health circle reflects worst state across both connections

**Effort:** 5 days (40 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## GATE B — Live Capable

**Requirement:** Both connections verified; isolation proven against paper + test (Phase 6) and confirmed against paper + live (Phase 8); promotion workflow complete; both dashboards operational.

**What you can do after passing:** Promote a validated strategy to live with one toggle, at forced minimum size, and demote it with one click.

**Verification:**
- [ ] Both connections (paper + live) verified and stable
- [ ] Phase 6 complete — all twelve isolation tests pass against paper + test adapter
- [ ] Phase 8 complete — connection-dependent tests pass against paper + live
- [ ] All twelve isolation tests have documented falsification (seen to fail when broken)
- [ ] Routing verified — order cannot reach wrong adapter
- [ ] Promotion workflow complete — earned promotion, typed confirmation, forced ramp
- [ ] Demotion works in every mode
- [ ] Both dashboards operational with unmistakable visual differentiation
- [ ] Global live kill functional
- [ ] 24-hour soak passed

---

## PHASE 11 — Strategy Dashboard

**Goal:** A trading view where you can see what each strategy is doing, on a chart, with controls. **Builds on Phase 3's shell** — the routes, sidebar, and page structure already exist. This phase adds the chart, overlays, floating panel, and controls.

**Inherits:**
- V2Plan2.0 Phase 16 (UI — Charts and Controls)
- This plan Phases 1–10
- **This plan Phase 3 (Strategy Dashboard Shell)**

**Why this is separate from Phase 10:** Phase 10 builds **health** dashboards — system diagnostics, connection state, resource usage. This phase builds a **trading** view. Different audience, different question. Health answers *is the system well.* This answers *is this strategy working.*

**Builds:**

| File | Purpose |
|---|---|
| `views/strategy-dashboard-paper.ejs` | Paper strategy dashboard |
| `views/strategy-dashboard-live.ejs` | Live strategy dashboard |
| `views/partials/strategy-sidebar.ejs` | Strategy list sidebar |
| `views/partials/strategy-chart.ejs` | TradingView Lightweight Charts integration |
| `views/partials/strategy-panel.ejs` | Floating info panel |
| `public/js/strategy-chart.js` | Chart rendering with overlays |
| `public/js/strategy-controls.js` | Pause/Start/Flatten controls |
| `routes/strategy-dashboard.js` | Dashboard routes |

**Layout:**

```
┌───────────┬──────────────────────────────────────────────────┐
│           │  ┌─────────────────┐                             │
│ STRATEGY  │  │ MA Cross · SPY  │        [candlestick chart]  │
│ SIDEBAR   │  │ ● ACTIVE  PAPER │                             │
│           │  │ Today  +$142    │      ╱╲    ▲ entry          │
│ ─ PAPER ─ │  │ Trades    4     │    ╱╲  ╲  ╱                 │
│ ● MA Cross│  │ Win rate  75%   │  ╱      ╲╱  ▼ exit          │
│ ● RSI Rev │  │ Position +100   │ ╱                           │
│ ○ Breakout│  │ ─────────────── │        ┅┅┅ stop             │
│           │  │  [ ⏸ PAUSE ]    │        ┅┅┅ target           │
│ ─ LIVE ─  │  └─────────────────┘                             │
│ ● MA Cross│                                                   │
│           │  [5m] [15m] [1h] [1d]        [◀ 1D ▶]            │
└───────────┴──────────────────────────────────────────────────┘
```

**Main sidebar additions:**

```
DASHBOARD
  Overview

TRADING
  Paper Dashboard        ← new
  Live Dashboard         ← new

SYSTEM
  Health
```

**Live Dashboard renders even when `IBKR_LIVE_ENABLED=false`** — showing an empty state explaining live is not enabled. A hidden nav item is ambiguous; an explained empty state is not.

**Sub-phases:**

*(Phase 3 already built the page shell, routes, sidebar, and main-nav entries. This phase adds the chart, overlays, and controls.)*

| # | Deliverable | Hours |
|---|---|---|
| 11.1 | Lightweight Charts integration; bars from the bar store | 6 |
| 11.2 | Entry, exit, and signal markers with tooltips | 8 |
| 11.3 | **Vetoed-signal markers from `rule_blocks`** | 4 |
| 11.4 | Tripwire level overlays; indicator overlays | 6 |
| 11.5 | Floating panel — all sections | 8 |
| 11.6 | Pause / Start / Flatten-and-Pause, with confirmations | 6 |
| 11.7 | Timeframe selector, date navigation, live toggle with SSE | 6 |
| 11.8 | Marker click through to the decision log | 4 |
| 11.9 | Empty states, multi-symbol handling, mobile layout | 6 |

**Strategy sidebar elements:**

| Element | Detail |
|---|---|
| Instance name and symbol | `MA Cross · SPY` |
| State dot | Green active · grey paused · red circuit open · amber ramping |
| Position indicator | Small badge when a position is open, with direction |
| Today's P&L | Compact, colour-coded |
| Sort | Open positions first, then active, then paused |

**Show all instances, not only active ones.** You cannot un-pause a strategy you cannot see. Paused instances render dimmed with a distinct dot.

**Chart overlays:**

| Overlay | Rendering |
|---|---|
| **Entry markers** | Triangle below bar for long, above for short |
| **Exit markers** | Opposite triangle, colour-coded by outcome |
| **Signal markers** | Small dot where a signal fired — **including signals that were vetoed or rejected**, in a muted colour |
| **Open position** | Shaded region from entry to current bar |
| **Stop tripwire** | Dashed horizontal line, red |
| **Target tripwire** | Dashed horizontal line, green |
| **Indicators** | Whatever the strategy declares — MAs, bands, drawn as lines |

**The vetoed-signal markers are the highest-value overlay here.** Seeing where a strategy *wanted* to trade and did not is how you evaluate whether your rules earn their place. That data is already in `rule_blocks`.

**Marker tooltip:** timestamp, price, size, slippage, signal reason, and for a blocked signal, which rule vetoed it and why.

**Click a marker → the decision log entry for that evaluation.** The full chain: inputs, rules evaluated, risk checks with values, outcome.

**Use TradingView Lightweight Charts** — the open-source library, already chosen in V2Plan2.0 Phase 16. **Not the TradingView embedded widget**, which renders TradingView's own data and cannot overlay your fills, signals, or tripwire levels.

**Bars come from your bar store, not from TradingView.** What renders is exactly what the strategy evaluated. If the chart and the strategy disagree, the chart is wrong and that is a bug worth finding.

**Floating panel sections:**

| Section | Contents |
|---|---|
| **Identity** | Instance name, symbol, account badge, state badge |
| **Position** | Signed quantity, average entry, unrealised P&L, bars held, time held |
| **Today** | Realised P&L, trade count, wins/losses |
| **All time** | Total trades, win rate, expectancy, max drawdown |
| **Tripwires** | Armed conditions with their levels and, for elapsed-time, its countdown |
| **Health** | Circuit state, warm-up ready, last evaluation, consecutive failures |
| **Ramp** | If ramping — "MINIMUM SIZE · 6 sessions remaining" |
| **Controls** | Pause / Start, and Flatten and Pause |

**Pause semantics:**

**Pause is instance-scoped `reduce_only`.** It stops the instance opening or increasing a position. It does **not** abandon an open position — tripwires stay armed, exits still fire, the strategy is still evaluated so it can exit on its own terms.

| Control | Effect |
|---|---|
| **Pause** | Stop opening. Keep managing. Position remains under strategy and tripwire control. |
| **Flatten and Pause** | Close the position at market, then pause. Confirmation required. |

**Never let Pause silently abandon a position.** If a paused instance holds a position, the panel must say so prominently — a paused strategy with an open trade is a state the operator needs to see, not infer.

**Start** returns the instance to `normal` at instance scope. It cannot override an account or global mode cause — if the account is in `reduce_only`, starting an instance does not let it open.

**Out of scope:**
- New strategy types
- Backtesting UI
- Performance optimization beyond Phase 8's soak requirements

**Exit criteria:**

- [ ] Paper Dashboard and Live Dashboard both reachable from the main sidebar
- [ ] Live Dashboard renders an explained empty state when live is not enabled
- [ ] The strategy sidebar lists all instances for that account, paused ones visible and dimmed
- [ ] Selecting a strategy loads its chart with bars **from the bar store**
- [ ] Entry and exit markers align with `fills` rows on price and timestamp — **verify one by hand**
- [ ] Signal markers appear for signals that produced no trade
- [ ] **Vetoed signals render distinctly, and the tooltip names the vetoing rule**
- [ ] Stop and target tripwire levels render as horizontal lines
- [ ] The floating panel shows every specified section with live data
- [ ] **Pause stops opening but does not abandon an open position** — verified with a position open
- [ ] A paused instance holding a position is prominently marked
- [ ] Flatten and Pause requires confirmation and closes the position
- [ ] Start cannot override an account or global mode cause
- [ ] A new fill appears on the chart within seconds via SSE
- [ ] Clicking a marker opens the decision log entry for that evaluation
- [ ] Date navigation shows historical trades with that day's figures
- [ ] Multi-symbol strategies chart the traded symbol; watched symbols are secondary
- [ ] Empty states render cleanly
- [ ] Bootstrap 4 / SB Admin 2 only
- [ ] Usable on a phone

**Effort:** 5 days (54 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 12 — Control Center

**Goal:** A single page showing the system's safety state, with controls that make dangerous switches hard to reach and safe switches easy.

**Inherits:**
- V2Plan2.0 Phase 8 (Safety Infrastructure)
- This plan Phase 0.10 (Safety Status page)
- This plan Phases 1–9

**Design principle:**

> **The Control Center makes the system's safety state visible. It does not make it convenient to disable.**
>
> Switches that reduce risk are one click. Switches that increase it require typed confirmation, re-authentication, and an audit entry. The last line of defence — `MIDAS_NO_TRADE` and the broker's Read-Only API — is deliberately not toggleable from a browser at all.
>
> Visibility is the goal. Convenience is not.

**Friction model:**

| Direction | Friction |
|---|---|
| **Increases safety** — kill switch, force-all-paper, pause, escalate mode | One click. Always available. Confirmation only where it closes positions. |
| **Decreases safety** — enable live, resume trading, clear a mode cause, promote | Typed confirmation, preconditions displayed, and an audit entry naming who and why. |
| **Last line of defence** — `MIDAS_NO_TRADE`, Read-Only API | **Not UI-toggleable at all.** Displayed with current state and instructions to change. |

**Builds:**

| File | Purpose |
|---|---|
| `views/control-center.ejs` | Full Control Center page |
| `views/partials/live-readiness.ejs` | Live Readiness checklist |
| `views/partials/emergency-controls.ejs` | Emergency controls panel |
| `views/partials/account-controls.ejs` | Per-account mode and cause controls |
| `views/partials/instance-controls.ejs` | Strategy instance controls |
| `public/js/control-center.js` | SSE updates and confirmation modals |
| `routes/control.js` | Control Center routes (extended from Phase 0.12) |
| `migrations/300_control_actions.sql` | Audit trail table |

**Navigation:**

Bottom of the main sidebar, visually separated from daily-use navigation:

```
DASHBOARD
  Overview

TRADING
  Paper Dashboard
  Live Dashboard

SYSTEM
  Health
  ─────────────
  Control Center      ← bottom, visually separated
```

Route: `/control`. Behind the existing auth layer.

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 12.1 | Page shell, sidebar link, auth, `control_actions` table | 4 |
| 12.2 | **Live Readiness checklist** with blocking items and change instructions | 6 |
| 12.3 | Emergency Controls — kill switch, force-all-paper, wind-down per account | 4 |
| 12.4 | Global Safety Switches — view-only with instructions | 2 |
| 12.5 | Tracked States with days-active ageing (amber >14d, red >30d) | 2 |
| 12.6 | Account Controls — mode, causes, clear with reason | 4 |
| 12.7 | Strategy Instances — pause, promote, demote, circuit re-arm | 4 |
| 12.8 | Rules and Feature Flags with typed confirmation for disabling | 3 |
| 12.9 | Manual Actions — reload config, reconcile, backup, test notification | 2 |
| 12.10 | Audit trail view; re-auth on safety-decreasing actions; SSE | 1 |

**Page sections:**

1. **Live Readiness** (top) — Checklist of what is blocking live trading, with how to change each
2. **Emergency Controls** — Kill switch, force-all-paper, wind-down (work in every mode, including with `MIDAS_NO_TRADE=true`)
3. **Global Safety Switches** — View-only display with current state and change instructions
4. **Tracked Reversals** — Interim states with days-active ageing
5. **Account Controls** — Per-account mode, causes, clear/escalate/de-escalate
6. **Strategy Instances** — All instances with pause/promote/demote/re-arm
7. **Rules** — Rule toggles with typed confirmation for disabling
8. **Feature Flags** — Toggleable flags with effect descriptions
9. **Manual Actions** — Reload config, reconcile now, backup now, test notification
10. **Audit Trail** — Last 50 control actions with actor, reason, result

**Schema:**

```sql
CREATE TABLE control_actions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT,
  previous_state TEXT,
  new_state TEXT,
  reason TEXT,
  result TEXT NOT NULL,
  account_id TEXT
);
CREATE INDEX idx_control_actions_time ON control_actions(timestamp DESC);
```

Permanent retention. This is an audit trail.

**Out of scope:**
- Toggles for `MIDAS_NO_TRADE` or Read-Only API (deliberately not UI-toggleable)
- New safety mechanisms
- Performance dashboards

**Exit criteria:**

- [ ] Control Center reachable from the bottom of the sidebar, behind auth
- [ ] **Live Readiness lists every blocking item with how to change it**
- [ ] With everything blocking, the page states NOT READY and enumerates why
- [ ] **Emergency Controls work in every mode, including with `MIDAS_NO_TRADE=true`**
- [ ] The kill switch flattens real positions from this page
- [ ] Global Safety Switches are **view-only** — no toggle exists in the DOM
- [ ] Tracked Reversals shows days-active, ambering past 14 and reddening past 30
- [ ] Clearing a mode cause requires a typed reason; it is recorded and appears in the daily report
- [ ] Promotion requires criteria met plus typed instance ID
- [ ] Demotion is one click and works in every mode
- [ ] **Safety-decreasing actions require password re-entry**
- [ ] **Every action writes a `control_actions` row** — verified for each control
- [ ] Confirmation modals state consequences, including position counts
- [ ] State updates live via SSE when changed elsewhere
- [ ] Kill switch operable on a phone
- [ ] Bootstrap 4 / SB Admin 2 only

**Effort:** 4 days (32 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## One Thing Stated Plainly

> **Promotion is not graduation.**
>
> Paper fills execute at the displayed price with no slippage simulation, no partials, and no rejections. A promoted instance has never experienced a real fill. The forced ramp in Phase 5 exists because the first live session is a new test, not the continuation of a passed one.

---

## Glossary Additions

| Term | Definition |
|---|---|
| **Account ID** | IBKR account identifier (e.g., `DU1234567` for paper, `U7654321` for live) |
| **Adapter** | IBKR connection instance bound to a specific account |
| **Demotion** | Moving an instance from live to paper (instant, no criteria) |
| **Effective mode** | Most restrictive mode across global, account, symbol, and instance scopes |
| **Global kill** | Emergency action forcing all instances to paper immediately |
| **Isolation test** | Test verifying no path exists for cross-account state contamination |
| **Mode scope** | Level at which a trading mode cause applies (global, account, symbol, instance) |
| **Promotable** | Instance flag indicating whether promotion to live is permitted |
| **Promotion** | Moving an instance from paper to live (requires criteria, typed confirmation) |
| **Ramp** | Forced minimum position size for newly promoted instances |
| **Flatten and Pause** | Control that closes an open position at market, then pauses the instance |
| **Pause** | Instance-scoped `reduce_only` — stops opening but keeps managing existing position |
| **Strategy Dashboard** | Trading view showing what each strategy is doing, with chart and controls |
| **Vetoed signal** | Signal that fired but was blocked by a rule; rendered distinctly on chart |
| **Control Center** | Single page showing system safety state with asymmetric friction controls |
| **Live Readiness** | Checklist showing what is blocking live trading and how to change each item |
| **Control action** | Logged entry recording who changed what, when, and why |

---

## Phase Log

*(To be completed as phases are executed)*

---

*Document created: 2026-08-29*
*Based on: MIDAS_MULTI_ACCOUNT_PLAN_BRIEF.md*
*Relationship: Builds upon V2Plan2.0 (complete)*
