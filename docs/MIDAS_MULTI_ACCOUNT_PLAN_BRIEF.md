# MIDAS — Multi-Account Trading: Plan Creation Brief

**For:** Claude Code
**Task:** Create a **new, standalone** phased implementation plan at `MIDAS_MULTI_ACCOUNT_PLAN.md`.

---

## Read this first — what this is and is not

**This is a NEW plan document.** It is not an extension of `V2PLAN2_0.md` and it does not continue that document's phase numbering.

| | |
|---|---|
| **New file** | `MIDAS_MULTI_ACCOUNT_PLAN.md` |
| **Phase numbering** | Starts at **Phase 1**. Independent sequence. |
| **Relationship to V2Plan2.0** | V2Plan2.0 is **complete and closed**. This plan modifies the system it built. |
| **Do not** | Add phases to V2Plan2.0, renumber anything in it, or mark it incomplete |

**When both documents apply:** V2Plan2.0's Standing Constraints remain in force unless this plan explicitly supersedes one. Where this plan changes a constraint, it says so and states the replacement.

**Follow V2Plan2.0's document structure.** Same phase template, same hardening block, same session-close ritual, same gate concept. An operator moving between the two documents should find identical shapes.

---

## Required document structure

```
MIDAS_MULTI_ACCOUNT_PLAN.md
├── START HERE                          — what this changes and why, under one page
├── CURRENT STATUS                      — phase, sub-phase, last gate, blocked on
├── How this document works             — execution rules, same as V2Plan2.0
├── Relationship to V2PLAN2_0.md        — what carries forward, what changes
├── Verified facts                      — the IBKR constraints this rests on
├── The architectural principle         — one codebase, instantiated per account
├── New Standing Constraints            — five, additive to V2Plan2.0's
├── Superseded Constraints              — any V2Plan2.0 constraint this replaces
├── Phase sequence table                — at a glance
├── Phase template                      — same seven sections as V2Plan2.0
├── The hardening block                 — identical to V2Plan2.0's
├── Phases 1–7                          — the executable spine
├── Gates                               — two
├── Glossary additions                  — account-scoped terms only
└── Phase log
```

---

## START HERE — write it to this effect

> **What this changes:** paper versus live moves from a global application
> setting to a per-strategy-instance property. MIDAS holds two simultaneous
> IBKR connections. Each strategy instance declares which account it trades,
> and can be promoted from paper to live without a second deployment.
>
> **Why:** promoting a validated strategy should be a toggle, not an
> environment build-out. The alternative — a second MIDAS instance — means
> two deployments, two databases, two backups, two dashboards, and no
> single view of the system.
>
> **What it does not change:** V2Plan2.0's architecture, its standing
> constraints, or its safety properties. This partitions state by account;
> it does not redesign anything.
>
> **The risk being managed:** live credentials become permanently present on
> the machine, and a routing defect could send a paper-intended order to a
> real account. Phases 4 and 7 exist entirely to make that impossible.

---

## Verified facts — include these with sources

| Fact | Consequence for the design |
|---|---|
| Paper and live are **completely separate accounts** — independent equity, margin, buying power, positions | Per-account budgets are correct, not a workaround |
| **One Gateway session cannot serve both.** Two instances on separate ports: 4001 live, 4002 paper | Dual adapters are mandatory, not optional |
| IBKR will not transfer positions into a paper account, even for information | No shared state exists at the broker to reconcile |
| Paper accounts start with **$1,000,000** simulated equity | See the operational note below |
| Paper fills execute at the displayed price with **no slippage simulation** | Promotion is the start of a new test, not a graduation |

**Operational note — add to the deployment checklist:**

> Reset the paper account balance in Client Portal to match the intended
> live balance. At $1M paper versus $100K live, a strategy sized at 1% of
> equity trades ten times the shares on paper. Smaller live orders fill more
> easily, so paper's already-optimistic fills become even less representative,
> and paper never exercises real position sizes.

---

## The architectural principle — state it prominently

> **One codebase, instantiated per account. Not duplicated, not abstracted over.**
>
> ```js
> const paperRecon = new Reconciler({ accountId: 'DU1234567', adapter: paperAdapter, stateStore });
> const liveRecon  = new Reconciler({ accountId: 'U7654321',  adapter: liveAdapter,  stateStore });
> ```
>
> Same class. Two instances. Each holds its own adapter and its own state
> partition. **No `if (isPaper)` branches anywhere** — a conditional on
> account type inside shared logic is the failure mode this design exists
> to prevent.

---

## New Standing Constraints — five, additive

1. **No module branches on account type.** Account-aware components are instantiated per account with an injected context. A conditional on paper-versus-live inside shared logic is a defect.
2. **Every trading table row carries an `account_id`.** A query without an account context is structurally impossible.
3. **An instance's declared account is verified against its resolved adapter at arm time.** Deny by default.
4. **Demotion to paper is always available** — one click, in every mode, without criteria.
5. **A routing mismatch is a `global` mode cause.** It indicates a MIDAS defect, not an account condition.

## Superseded Constraints — one

V2Plan2.0's live guard ("the Control Strategy refuses to load if the account is live") is replaced by the per-instance guard in Phase 4. State the replacement explicitly so the change is traceable.

---

## The seven phases

Write each in V2Plan2.0's full template. Content below is the specification; expand it into Goal, Inherits, Builds, Out of scope, Sub-phases, Exit criteria, Hardening, Effort, Phase log.

### PHASE 1 — Account Model · 3 days

**Goal:** Every piece of trading state knows which account it belongs to.

The foundation. Retrofitting this later means reworking every table and every query.

**Builds:** `accounts` table (ID, type, Gateway port, enabled, display name, accent colour). `account_id` added to `positions`, `orders`, `fills`, `signals`, `position_history`, `slippage`, `order_journal`, `exposure_reservations`, `tripwires`, `reconciliations`, `reconciliation_breaks`, `expected_position_changes`, `account_snapshots`, `decision_log`, `rule_blocks`. Migration assigning existing rows to paper. `strategy_instances` gains `account_id`, `promotable`, `promoted_at`, `ramp_sessions_remaining`. Instance config schema gains `account`.

**Key exit criteria:** every trading table has `account_id` NOT NULL with a foreign key · existing data migrates with no loss · **a query without an account filter is structurally impossible** — enforce via a repository layer requiring an account context · migration runs down cleanly.

### PHASE 2 — Dual Broker Adapters · 4 days

**Goal:** Two simultaneous IBKR connections, independently supervised.

**Builds:** `AdapterRegistry` resolving by account ID. Connection supervisor, event dispatcher, and request tracker each **instantiated per account** with separate listener sets and resource registries. Per-account connection health, farm status, latency, clock drift. Second Gateway configuration and systemd units.

**Out of scope:** routing orders by account — that is Phase 4. This phase connects and reads.

**Key exit criteria:** both connections establish independently · **killing the paper connection does not affect live** · listener and timer counts asserted **per account** across ten reconnect cycles each · each adapter's `reqAllOpenOrders` returns only its own account's orders · client IDs differ; a collision refuses startup · **running with only the paper adapter configured works unchanged from today**.

### PHASE 3 — Partition the Safety Layer · 5 days

**Goal:** Exposure, reconciliation, and trading mode operate per account with no path for one account's state to affect another's.

**The highest-risk phase.** A paper fill releasing a live reservation is a capital-loss path.

**3.1 Exposure ledger per account** — instantiated per account; limits, reservations, and filled-plus-reserved all account-scoped. Config gains per-account risk blocks. State as guidance that **live limits should start materially tighter than paper.**

**3.2 Reconciler per account** — one module, two instances, each with its own adapter, envelope math, and break partition.

**3.3 Trading mode with scope** — mode causes gain a `scope`:

| Scope | Affects | Examples |
|---|---|---|
| `global` | Every account | Clock drift, disk pressure, event loop stall, database failure |
| `account` | One account | Its connection loss, reconciliation break, stale equity |
| `symbol` | One symbol, all accounts | Bar correction, adjustment divergence |
| `instance` | One instance | Circuit breaker trip |

**Effective mode for an instance = the most restrictive of its global, account, symbol, and instance modes.**

**Key exit criteria:** **a paper reconciliation break escalates paper only; live continues at `normal`** — the headline test · a paper fill cannot release a live reservation · independent `max_concurrent_positions` per account · the two-instance limit-breach test passes **per account** · a `global` cause escalates both · effective mode resolves to the most restrictive across all four scopes · **the fill barrier operates per account** — a paper fill does not enter the live tick's queue.

### PHASE 4 — Routing and the Live Guard · 3 days

**Goal:** An order reaches the account its instance declares, and cannot reach any other.

**Builds:** routing resolved at intent translation (instance → account → adapter). Per-instance live guard. Routing assertion at the adapter boundary. `promotable` enforcement.

**The guard, inverted.** Every instance declares its account, and the guard verifies the adapter it routes to actually is that account. Triple verification at arm time: account ID prefix matches the declared type (paper IDs begin with `D`) · adapter port is in the correct set · `getAccountType()` returns the declared type. **Deny by default** — any disagreement, error, or undefined refuses to arm.

**The Control Strategy declares `account: paper` and `promotable: false`** — a hard flag making promotion impossible regardless of criteria. Stronger than the previous guard, because it is a property of the instance rather than a check inside the strategy.

**Key exit criteria:** an instance declaring paper routes to paper, always · **an order cannot reach an adapter other than its instance's** — enforced at the boundary, verified by attempting it · a declared/resolved mismatch refuses to arm · `promotable: false` blocks promotion even when every criterion is met · a routing mismatch raises a `global` mode cause · every order row records its routed account.

### PHASE 5 — Promotion Workflow · 4 days

**Goal:** Moving an instance from paper to live is deliberate, earned, and reversible in one click.

**Design principle: asymmetric friction.** Promoting takes ceremony. Demoting is instant, always available, no criteria.

**5.1 Earned promotion** — the system refuses to promote an instance that has not met configurable criteria: minimum paper trades (default 100) · minimum consecutive sessions (10) · zero unexplained halts in that window · positive expectancy over the sample · maximum drawdown within bound. The UI shows progress against each. **This is worth more than a confirmation dialog — a dialog can be clicked through at 2am; criteria cannot.**

**5.2 Forced ramp** — a newly-promoted instance runs at minimum size for N sessions **regardless of its configuration**. System-enforced; the strategy cannot opt out. `ramp_sessions_remaining` decrements per session and is visible.

**5.3 Typed confirmation** — promotion requires typing the instance ID, not clicking Yes.

**5.4 Demotion and the global kill** — demote to paper is one click, no criteria, available in every mode. A **global live kill** forces every instance to paper regardless of individual config. Declare whether demotion flattens open live positions or hands them to `wind_down`.

**Key exit criteria:** promotion refused when any criterion is unmet, naming which · `promotable: false` blocks unconditionally · typed confirmation required · a promoted instance runs at minimum size for N sessions, system-enforced · demotion works in every mode · the global kill forces every instance to paper immediately · every promotion and demotion logged with who, when, and criteria state · Telegram notification on each.

### PHASE 6 — Dual Dashboards · 4 days

**Goal:** Separate Paper and Live dashboards — identical in layout, unmistakable in which you are viewing.

**Builds:** account context selector in the topbar · `/health/paper` and `/health/live` using the same components with account-scoped data · **visual differentiation beyond a badge** — a distinct accent colour and persistent header band per account, live using a warmer accent · strategy list with badges · per-account vitals, connection, reconciliation, and risk panels · promotion UI with criteria progress · topbar showing both connection states.

**Strategy instance row:** account badge (`badge-info` PAPER / `badge-warning` LIVE) · state badge (`badge-success` ACTIVE / `badge-secondary` PAUSED) · ramp indicator when ramping · circuit state · promotion progress or "not promotable".

**Bootstrap 4 / SB Admin 2 throughout.** No Bootstrap 5 class names.

**Key exit criteria:** both dashboards render account-scoped data · **which account is displayed is unmistakable at a glance, verified on a phone at arm's length** · switching context carries no data across · every strategy shows account and state as badges · a ramping instance is visibly marked · promotion progress visible per instance · topbar shows both connections · the global live kill is reachable from both.

### PHASE 7 — Isolation Testing · 3 days

**Goal:** Prove no path exists for one account's state to affect another's.

**Everything else in this plan is plumbing; this verifies the plumbing does not leak.**

**The twelve isolation tests:** reservation isolation · position isolation · limit isolation · reconciliation isolation · connection isolation · mode isolation · routing isolation · fill barrier isolation · tripwire isolation · decision log partitioning · global cause propagation · demotion under load.

**The falsification requirement.** For every isolation test, **deliberately break the partition and confirm the test fails.** Remove an account filter from a query, route an order to the wrong adapter, share a reservation ledger. Confirm each is caught. Restore.

> An isolation suite that has never been observed failing is not evidence of isolation.

**Key exit criteria:** all twelve pass · all twelve verified to fail when the partition is deliberately broken · **a repo-wide search finds no conditional on account type inside shared modules** · ten-cycle reconnect resource test passes per account · 24-hour soak with both connections: flat heap, no cross-account leakage.

---

## Gates — two

**GATE A — Isolation (after Phase 3):** both connections independent · a paper break does not affect live · reservations cannot cross accounts · per-account limits independent. *What you can do: run both connections with full state partitioning. No routing yet — every instance is still paper.*

**GATE B — Live capable (after Phase 7):** all twelve isolation tests pass and have been seen to fail · routing verified · promotion workflow complete · both dashboards operational. *What you can do: promote a validated strategy to live with one toggle, at forced minimum size, and demote it with one click.*

---

## Phase sequence

| # | Phase | Days |
|---|---|---|
| 1 | Account Model | 3 |
| 2 | Dual Broker Adapters | 4 |
| 3 | Partition the Safety Layer | 5 |
| ⟶ | **GATE A — Isolation** | |
| 4 | Routing and the Live Guard | 3 |
| 5 | Promotion Workflow | 4 |
| 6 | Dual Dashboards | 4 |
| 7 | Isolation Testing | 3 |
| ⟶ | **GATE B — Live capable** | |

**26 days.** Phases 1–4 are strictly sequential. 5 and 6 may run in parallel after 4. 7 runs last and gates everything.

---

## One thing to state plainly in the plan

> **Promotion is not graduation.**
>
> Paper fills execute at the displayed price with no slippage simulation, no
> partials, and no rejections. A promoted instance has never experienced a
> real fill. The forced ramp in Phase 5 exists because the first live session
> is a new test, not the continuation of a passed one.

---

## Deliverable

`MIDAS_MULTI_ACCOUNT_PLAN.md`, complete, following V2Plan2.0's structure and template throughout. Set `CURRENT STATUS` to Phase 1, not started.

**Do not modify `V2PLAN2_0.md`** except to add one line under its post-MVP backlog:

```
Multi-account trading (per-strategy paper/live routing) — see
MIDAS_MULTI_ACCOUNT_PLAN.md
```
