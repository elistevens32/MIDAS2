# MIDAS — Live/Paper Multi-Account Trading Plan

**Status:** Phase 1, not started
**Purpose:** Enable simultaneous paper and live trading with per-strategy account routing
**Relationship:** Builds upon V2Plan2.0 (complete); does not extend or modify that document

---

## START HERE

**What this changes:** Paper versus live moves from a global application setting to a per-strategy-instance property. MIDAS holds two simultaneous IBKR connections. Each strategy instance declares which account it trades, and can be promoted from paper to live without a second deployment.

**Why:** Promoting a validated strategy should be a toggle, not an environment build-out. The alternative — a second MIDAS instance — means two deployments, two databases, two backups, two dashboards, and no single view of the system.

**What it does not change:** V2Plan2.0's architecture, its standing constraints, or its safety properties. This partitions state by account; it does not redesign anything.

**The risk being managed:** Live credentials become permanently present on the machine, and a routing defect could send a paper-intended order to a real account. Phases 4 and 7 exist entirely to make that impossible.

---

## CURRENT STATUS

**Phase:** 1 — Account Model
**Sub-phase:** Not started
**Last gate passed:** N/A
**Blocked on:** Nothing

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

These five constraints are **additive** to V2Plan2.0's 27 constraints.

| # | Constraint | Enforced in |
|---|---|---|
| 28 | **No module branches on account type.** Account-aware components are instantiated per account with an injected context. A conditional on paper-versus-live inside shared logic is a defect. | Phase 7 repo-wide search |
| 29 | **Every trading table row carries an `account_id`.** A query without an account context is structurally impossible. | Phase 1 repository layer |
| 30 | **An instance's declared account is verified against its resolved adapter at arm time.** Deny by default. | Phase 4 routing guard |
| 31 | **Demotion to paper is always available** — one click, in every mode, without criteria. | Phase 5 demotion test |
| 32 | **A routing mismatch is a `global` mode cause.** It indicates a MIDAS defect, not an account condition. | Phase 4 mode escalation |

---

## Superseded Constraints

| V2Plan2.0 Constraint | Replacement | Rationale |
|---|---|---|
| Control Strategy refuses to load if account is live (implicit live guard) | Per-instance guard with `promotable: false` flag (Phase 4) | The property belongs to the instance, not the strategy. An instance declaring `promotable: false` cannot be promoted regardless of criteria, which is stronger than a runtime check inside the strategy. |

---

## Phase Sequence

| # | Phase | Days | Gate |
|---|---|---|---|
| 1 | Account Model | 3 | |
| 2 | Dual Broker Adapters | 4 | |
| 3 | Partition the Safety Layer | 5 | |
| ⟶ | **GATE A — Isolation** | | Both connections independent; paper break does not affect live |
| 4 | Routing and the Live Guard | 3 | |
| 5 | Promotion Workflow | 4 | |
| 6 | Dual Dashboards | 4 | |
| 7 | Isolation Testing | 3 | |
| ⟶ | **GATE B — Live Capable** | | All twelve isolation tests pass and have been seen to fail |

**Total: 26 days.** Phases 1–4 are strictly sequential. Phases 5 and 6 may run in parallel after Phase 4. Phase 7 runs last and gates everything.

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

## PHASE 1 — Account Model

**Goal:** Every piece of trading state knows which account it belongs to.

**Inherits:**
- V2Plan2.0 §20 (Data Model)
- V2Plan2.0 Phase 1 (Core Primitives)

**Builds:**

| File | Purpose |
|---|---|
| `migrations/200_multi_account_schema.sql` | Account table and account_id columns |
| `src/core/account-registry.js` | Account lookup and validation |
| `src/core/account-repository.js` | Account-scoped query enforcement |
| `config/schemas/accounts.schema.json` | Account configuration validation |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 1.1 | `accounts` table with ID, type, Gateway port, enabled, display name, accent colour | 4 |
| 1.2 | Add `account_id` to all trading tables (positions, orders, fills, signals, etc.) | 6 |
| 1.3 | Migration assigning existing rows to paper account | 4 |
| 1.4 | Repository layer requiring account context for all queries | 6 |
| 1.5 | `strategy_instances` gains `account_id`, `promotable`, `promoted_at`, `ramp_sessions_remaining` | 4 |

**Out of scope:**
- Dual connections (Phase 2)
- Routing logic (Phase 4)
- UI changes (Phase 6)

**Exit criteria:**

- [ ] `accounts` table exists with all required columns
- [ ] Every trading table has `account_id` NOT NULL with a foreign key
- [ ] Existing data migrates with no loss, assigned to paper account
- [ ] **A query without an account filter is structurally impossible** — repository layer rejects unscoped queries
- [ ] Migration runs up cleanly
- [ ] Migration runs down cleanly
- [ ] `strategy_instances.account_id` is validated against `accounts.id`
- [ ] `strategy_instances.promotable` defaults to `false`

**Effort:** 3 days (24 hours)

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

## PHASE 2 — Dual Broker Adapters

**Goal:** Two simultaneous IBKR connections, independently supervised.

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
| `config/gateway-live.yaml` | Live Gateway configuration |
| `config/gateway-paper.yaml` | Paper Gateway configuration |
| `systemd/midas-gateway-live.service` | Live Gateway systemd unit |
| `systemd/midas-gateway-paper.service` | Paper Gateway systemd unit |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 2.1 | `AdapterRegistry` resolving by account ID | 4 |
| 2.2 | Connection supervisor instantiated per account | 6 |
| 2.3 | Event dispatcher with per-account listener sets | 6 |
| 2.4 | Per-account connection health, farm status, latency, clock drift | 6 |
| 2.5 | Second Gateway configuration and systemd units | 4 |
| 2.6 | Client ID collision detection at startup | 6 |

**Out of scope:**
- Routing orders by account (Phase 4)
- Account-specific risk limits (Phase 3)
- UI showing both connections (Phase 6)

**Exit criteria:**

- [ ] Both connections establish independently
- [ ] **Killing the paper connection does not affect live** — verified by terminating paper Gateway
- [ ] Listener and timer counts asserted **per account** across ten reconnect cycles each
- [ ] Each adapter's `reqAllOpenOrders` returns only its own account's orders
- [ ] Client IDs differ; a collision refuses startup
- [ ] **Running with only the paper adapter configured works unchanged from today**
- [ ] Per-account health metrics exposed via health endpoint
- [ ] Per-account clock drift tracked independently

**Effort:** 4 days (32 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 3 — Partition the Safety Layer

**Goal:** Exposure, reconciliation, and trading mode operate per account with no path for one account's state to affect another's.

**Inherits:**
- V2Plan2.0 Phase 6 (Reconciler)
- V2Plan2.0 Phase 8 (Safety Infrastructure)
- V2Plan2.0 §14 (Trading Modes)
- This plan Phases 1, 2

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
| 3.1 | Exposure ledger instantiated per account; limits, reservations account-scoped | 8 |
| 3.2 | Reconciler instantiated per account with own adapter and break partition | 8 |
| 3.3 | Trading mode with scope: global, account, symbol, instance | 8 |
| 3.4 | Effective mode calculation (most restrictive across all scopes) | 6 |
| 3.5 | Fill barrier per account — paper fill cannot enter live tick queue | 6 |
| 3.6 | Per-account config for risk limits (live tighter than paper by default) | 4 |

**Mode scope definitions:**

| Scope | Affects | Examples |
|---|---|---|
| `global` | Every account | Clock drift, disk pressure, event loop stall, database failure |
| `account` | One account | Its connection loss, reconciliation break, stale equity |
| `symbol` | One symbol, all accounts | Bar correction, adjustment divergence |
| `instance` | One instance | Circuit breaker trip |

**Out of scope:**
- Routing orders (Phase 4)
- Promotion logic (Phase 5)
- UI changes (Phase 6)

**Exit criteria:**

- [ ] **A paper reconciliation break escalates paper only; live continues at `normal`** — the headline test
- [ ] A paper fill cannot release a live reservation
- [ ] Independent `max_concurrent_positions` per account
- [ ] The two-instance limit-breach test passes **per account**
- [ ] A `global` cause escalates both accounts
- [ ] Effective mode resolves to the most restrictive across all four scopes
- [ ] **The fill barrier operates per account** — a paper fill does not enter the live tick's queue
- [ ] Per-account risk limits configurable via separate files
- [ ] Live limits default materially tighter than paper

**Effort:** 5 days (40 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## GATE A — Isolation

**Requirement:** Both connections independent; a paper break does not affect live; reservations cannot cross accounts; per-account limits independent.

**What you can do after passing:** Run both connections with full state partitioning. No routing yet — every instance is still paper.

**Verification:**
- [ ] Paper connection failure does not affect live connection
- [ ] Paper reconciliation break does not escalate live mode
- [ ] Reservation made on paper account cannot be released by live fill
- [ ] Each account has independent position/exposure limits
- [ ] Global causes affect both accounts

---

## PHASE 4 — Routing and the Live Guard

**Goal:** An order reaches the account its instance declares, and cannot reach any other.

**Inherits:**
- V2Plan2.0 Phase 9 (Walking Skeleton)
- V2Plan2.0 Phase 13 (Order Manager)
- This plan Phases 1–3

**Builds:**

| File | Purpose |
|---|---|
| `src/orders/account-router.js` | Routes orders to correct adapter by instance account |
| `src/safety/live-guard.js` | Per-instance account verification at arm time |
| `src/orders/routing-assertion.js` | Boundary check before adapter submission |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 4.1 | Routing resolved at intent translation (instance → account → adapter) | 6 |
| 4.2 | Per-instance live guard with triple verification | 6 |
| 4.3 | Routing assertion at the adapter boundary | 4 |
| 4.4 | `promotable` enforcement — `false` blocks promotion unconditionally | 4 |
| 4.5 | Routing mismatch raises `global` mode cause | 4 |

**The guard — triple verification at arm time:**

1. Account ID prefix matches declared type (paper IDs begin with `D`)
2. Adapter port is in the correct set (4001 live, 4002 paper)
3. `getAccountType()` returns the declared type

**Deny by default** — any disagreement, error, or undefined refuses to arm.

**The Control Strategy declares `account: paper` and `promotable: false`** — a hard flag making promotion impossible regardless of criteria.

**Out of scope:**
- Promotion workflow (Phase 5)
- Demotion workflow (Phase 5)
- UI for routing (Phase 6)

**Exit criteria:**

- [ ] An instance declaring paper routes to paper, always
- [ ] **An order cannot reach an adapter other than its instance's** — enforced at boundary, verified by attempting it
- [ ] A declared/resolved mismatch refuses to arm
- [ ] `promotable: false` blocks promotion even when every criterion is met
- [ ] A routing mismatch raises a `global` mode cause
- [ ] Every order row records its routed account
- [ ] Triple verification passes for valid configurations
- [ ] Triple verification fails and blocks for any mismatch

**Effort:** 3 days (24 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 5 — Promotion Workflow

**Goal:** Moving an instance from paper to live is deliberate, earned, and reversible in one click.

**Inherits:**
- V2Plan2.0 Phase 8 (Safety Infrastructure)
- V2Plan2.0 §14 (Trading Modes)
- This plan Phases 1–4

**Design principle: asymmetric friction.** Promoting takes ceremony. Demoting is instant, always available, no criteria.

**Builds:**

| File | Purpose |
|---|---|
| `src/promotion/criteria-checker.js` | Evaluates promotion readiness |
| `src/promotion/ramp-enforcer.js` | Forces minimum size for N sessions |
| `src/promotion/promotion-workflow.js` | Orchestrates promotion/demotion |
| `src/promotion/global-kill.js` | Forces all instances to paper |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 5.1 | Earned promotion criteria: min trades, sessions, no halts, positive expectancy, max drawdown | 8 |
| 5.2 | Forced ramp — newly promoted runs at minimum size for N sessions | 6 |
| 5.3 | Typed confirmation — promotion requires typing instance ID | 4 |
| 5.4 | Demotion — one click, no criteria, available in every mode | 4 |
| 5.5 | Global live kill — forces every instance to paper immediately | 6 |
| 5.6 | Telegram notifications for promotion/demotion events | 4 |

**Promotion criteria (configurable defaults):**

| Criterion | Default |
|---|---|
| Minimum paper trades | 100 |
| Minimum consecutive sessions | 10 |
| Zero unexplained halts in window | Required |
| Positive expectancy over sample | Required |
| Maximum drawdown within bound | 10% |

**Out of scope:**
- UI for promotion (Phase 6)
- Isolation testing (Phase 7)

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

**Effort:** 4 days (32 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 6 — Dual Dashboards

**Goal:** Separate Paper and Live dashboards — identical in layout, unmistakable in which you are viewing.

**Inherits:**
- V2Plan2.0 Phase 15 (UI — Topbar and Health)
- V2Plan2.0 Phase 16 (UI — Charts and Controls)
- This plan Phases 1–5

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
| 6.1 | Account context selector in topbar | 4 |
| 6.2 | `/health/paper` and `/health/live` using same components with account-scoped data | 6 |
| 6.3 | Visual differentiation — distinct accent colour and persistent header band per account | 4 |
| 6.4 | Strategy list with account badges and state badges | 6 |
| 6.5 | Per-account vitals, connection, reconciliation, and risk panels | 6 |
| 6.6 | Promotion UI with criteria progress | 4 |
| 6.7 | Topbar showing both connection states | 2 |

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

**Out of scope:**
- Isolation testing (Phase 7)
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

**Effort:** 4 days (32 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## PHASE 7 — Isolation Testing

**Goal:** Prove no path exists for one account's state to affect another's.

**Inherits:**
- All previous phases
- V2Plan2.0 hardening requirements

**Everything else in this plan is plumbing; this verifies the plumbing does not leak.**

**Builds:**

| File | Purpose |
|---|---|
| `test/isolation/reservation-isolation.test.js` | Reservation cannot cross accounts |
| `test/isolation/position-isolation.test.js` | Position state is account-scoped |
| `test/isolation/limit-isolation.test.js` | Limits enforce per account |
| `test/isolation/reconciliation-isolation.test.js` | Breaks are account-scoped |
| `test/isolation/connection-isolation.test.js` | Connection failure is account-scoped |
| `test/isolation/mode-isolation.test.js` | Mode causes respect scope |
| `test/isolation/routing-isolation.test.js` | Orders cannot cross accounts |
| `test/isolation/fill-barrier-isolation.test.js` | Fill queues are account-scoped |
| `test/isolation/tripwire-isolation.test.js` | Tripwires are account-scoped |
| `test/isolation/decision-log-isolation.test.js` | Decision log partitioned by account |
| `test/isolation/global-cause-propagation.test.js` | Global causes affect both |
| `test/isolation/demotion-under-load.test.js` | Demotion works under active trading |

**Sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 7.1 | Implement twelve isolation tests | 8 |
| 7.2 | Falsification — deliberately break each partition and confirm test fails | 8 |
| 7.3 | Repo-wide search for conditionals on account type in shared modules | 4 |
| 7.4 | Ten-cycle reconnect resource test per account | 2 |
| 7.5 | 24-hour soak with both connections: flat heap, no cross-account leakage | 2 |

**The Twelve Isolation Tests:**

| # | Test | Verifies |
|---|---|---|
| 1 | Reservation isolation | Paper reservation not released by live fill |
| 2 | Position isolation | Paper position change does not affect live position |
| 3 | Limit isolation | Paper limit breach does not block live |
| 4 | Reconciliation isolation | Paper break does not escalate live mode |
| 5 | Connection isolation | Paper disconnect does not affect live |
| 6 | Mode isolation | Account-scoped cause only affects that account |
| 7 | Routing isolation | Order cannot reach wrong adapter |
| 8 | Fill barrier isolation | Paper fill cannot enter live tick queue |
| 9 | Tripwire isolation | Paper tripwire fire does not affect live |
| 10 | Decision log partitioning | Queries are account-scoped |
| 11 | Global cause propagation | Global cause affects both accounts |
| 12 | Demotion under load | Demotion completes cleanly during active trading |

**The falsification requirement:** For every isolation test, **deliberately break the partition and confirm the test fails.** Remove an account filter from a query, route an order to the wrong adapter, share a reservation ledger. Confirm each is caught. Restore.

> An isolation suite that has never been observed failing is not evidence of isolation.

**Out of scope:**
- New features
- Performance optimization

**Exit criteria:**

- [ ] All twelve isolation tests pass
- [ ] All twelve isolation tests verified to fail when partition is deliberately broken
- [ ] **A repo-wide search finds no conditional on account type inside shared modules**
- [ ] Ten-cycle reconnect resource test passes per account
- [ ] 24-hour soak with both connections: flat heap, no cross-account leakage
- [ ] Falsification log documents each test's failure mode when partition is broken

**Effort:** 3 days (24 hours)

### Hardening (all phases)

*(Same checklist as Phase 1)*

### Phase log

*(To be completed)*

---

## GATE B — Live Capable

**Requirement:** All twelve isolation tests pass and have been seen to fail; routing verified; promotion workflow complete; both dashboards operational.

**What you can do after passing:** Promote a validated strategy to live with one toggle, at forced minimum size, and demote it with one click.

**Verification:**
- [ ] All twelve isolation tests pass
- [ ] All twelve isolation tests have documented falsification (seen to fail when broken)
- [ ] Routing verified — order cannot reach wrong adapter
- [ ] Promotion workflow complete — earned promotion, typed confirmation, forced ramp
- [ ] Demotion works in every mode
- [ ] Both dashboards operational with unmistakable visual differentiation
- [ ] Global live kill functional
- [ ] 24-hour soak passed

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

---

## Phase Log

*(To be completed as phases are executed)*

---

*Document created: 2026-08-29*
*Based on: MIDAS_MULTI_ACCOUNT_PLAN_BRIEF.md*
*Relationship: Builds upon V2Plan2.0 (complete)*
