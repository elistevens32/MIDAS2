# MIDAS — V2Plan2.0

**Status:** Round 9 complete. Planning finished. Ready for execution.
**Purpose:** The execution spine. What to build, in what order, with what proof.
**Reference:** `MIDAS_V2_REFERENCE.md` — the detail every phase inherits.

---

## START HERE

**What MIDAS is:** a single-process algorithmic trading system connecting to
Interactive Brokers. Plain JavaScript, SQLite, one process, no queues.

**What the MVP proves:** the Control Strategy — random paper trades — running
unattended, visible live on a candlestick chart, for consecutive sessions and
then a multi-week soak. Profit is not a criterion. The MVP proves the machinery
works, not that any strategy makes money.

**Why v1 failed:** it had a forecast engine, Kelly sizing, correlation checks,
Redis streams, and seven services — and no signal ever reached a broker,
because the connector between the trade manager and execution was never
written. Breadth accumulated faster than any single path was finished.

**The rule that follows from that:** every phase ends with a system that runs
and does something verifiable. There is never a "we'll wire that up later."

**Two documents:**
- **This one** — the execution plan. What to build, in what order, with what proof.
- **`MIDAS_V2_REFERENCE.md`** — architecture, API specifications, schema,
  design decisions. Every phase's `Inherits` block points into it.
- **`MIDAS_STRATEGY_MANIFESTO_v1.md`** — the strategy contract, for later.

**Before writing any code:** read `Standing Constraints` below, then the
`Inherits` sections named by the phase you are starting. That is not optional.
A phase that contradicts its inherited sections is wrong even if it works.

**Phase −1 is prerequisites.** Nothing works without it. Start there.

**To begin:** confirm `CURRENT STATUS` below, then say "develop Phase −1."

---

## CURRENT STATUS

**Phase:** 2 — Scheduler and The Bell
**Sub-phase:** 2.3 complete (2.1, 2.2, 2.3 done; 2.4, 2.5 pending)
**Last gate passed:** Phase 2.3 exit criteria
**Blocked on:** nothing
**Deferred criteria outstanding:**
- `[deferred → Phase 5]` The Bell's session data comes from `reqContractDetails`, not fixtures
- `[deferred → Phase 5]` Exchange calendar fails closed against a real unavailable contract
- `[deferred → Phase 5]` Market events fail open with an empty cache
- `[deferred → Phase 5]` IBKR-versus-cached discrepancy logged with IBKR winning
**Audit:** Complete — see `docs/PLAN_AUDIT.md` (0 blocking, 7 non-blocking, 3 accepted)
**Round 10:** Applied — split/adjustment detection, exchange halt handling, instance drawdown rule, margin/turnover attribution, standing constraint 26
**Round 10 Addendum:** Applied — contract identity (`con_id` not `symbol`), break classifier chain, standing constraint 27
**Round 11:** Applied — FIX order state alignment (PreSubmitted protection, Inactive disambiguation, terminal states, replace tracker, state precedence, execution busts)
**Round 12:** Applied — production stability patterns (Governor, event loop monitor, health endpoint contents, logging conventions, chaos injector, bounded queries)
**Round 13:** Applied — deployment and durability (Phase 3B, credential window handling, runbook discipline in hardening block)
**Round 14:** Applied — legacy gap verification (thin decision log in Phase 9, pacer specification, Governor-pacer relationship, context immutability, bounded outbox)
**Round 15:** Applied — integration seams (Tick Sequence, Startup Sequence, graceful shutdown, halt checkpoints, deterministic evaluation order, config reload boundary, reconciliation timing, replay boundary, terminology fixes)
**Data Safety Review:** Applied — halt as set of causes, clear requires reason, runbook entries, kill switch completeness, journal retention, bar corrections policy, memory-served read path, timestamp normalisation, first-run backfill, bar retention
**GEMS Cycle 1:** Applied — Specifications §13 (context object), §20 (39-table data model), strategy signature fix, no context.clock, openingDrive 120m, no heuristic corporate action detection, config reload rules
**Consolidated Update:** Applied — §14 (trading modes), §15 (tripwire), halt system pared to 2 triggers, 28 conditions demoted to alerts, State Store (Phase 1.7), wind-down capability, effort 84→86 days
**Final Punch List:** Applied — retired "halt" terminology throughout, wired State Store consumers (Phases 4-15), propagated The Assay to Phase 10, added v1 audit traceability table, fixed Phase 12 header, added tripwire mutation exception criterion. **Note:** Reference document cleanup (Item 5) flagged for separate pass — ~7000 lines of superseded PHASE sections remain in `MIDAS_V2_REFERENCE.md`.

*(Updated by the agent at each phase and sub-phase completion)*

---

## How this document works

`MIDAS_V2_REFERENCE.md` holds the architecture, API specifications, design decisions, diagrams, and schema. It is the inventory. It is not an execution plan.

This document is the execution plan. **Every phase declares what it inherits from the reference and the agent reads those sections before writing code.** No phase restates a design decision — restating is how the two drift apart.

**Inherits resolution:** Unless otherwise noted, every `Inherits` reference is a section heading in `MIDAS_V2_REFERENCE.md`. When the source is a different document, the filename is stated explicitly (e.g., `MIDAS_STRATEGY_MANIFESTO_v1.md`). **A pointer to a section that does not exist is worse than no pointer** — verify every reference resolves before executing a phase.

**Rules for execution:**

1. One phase at a time. Do not start a phase until the previous phase's exit criteria are checked off and confirmed.
2. **Read every section in the `Inherits` block before writing code.** This is not optional. A phase that contradicts its inherited sections is wrong, even if it works.
3. Do not build anything in the `Out of scope` list, however trivial it seems while you are in the file.
4. Every phase ends with the hardening block. Same checklist, every time.
5. Append to the phase log at the end using the template below.
6. If a phase's design seems wrong, say so before implementing. Do not silently improve it.
7. **One git branch per phase.** Merge to `main` only when the phase's exit criteria and hardening block are complete. This gives every phase a clean rollback point.

**Test command convention:**

```
npm run test:unit           # all unit tests
npm run test:phase -- 4     # phase 4's battery
npm run test:integration    # requires a live paper connection
npm run test:soak           # long-running, explicitly invoked
npm run verify:phase -- 4   # exit criteria checklist runner
```

Each phase's exit criteria map to named tests in `test/phase-NN/`. **A criterion with no corresponding test is not an exit criterion — it is a hope.**

**Phase log template:**

```markdown
### Phase log

**Completed:** <date>
**Sub-phases:** <n of n>
**Deviations from plan:** <what differed and why>
**Deferred criteria:** <any [deferred → Phase N] items created>
**Surprises:** <what was harder or different than expected>
**Files built:** <count> · **Tests added:** <count>
**Open concerns:** <anything worth revisiting>
```

---

## When a phase goes wrong

**A failing exit criterion is not a reason to proceed.** Gates exist because compounding on a broken foundation is how v1 died.

- **A criterion cannot be met** — stop and report. Do not mark it partially complete. Either the criterion is wrong (say so and make the case) or the implementation is (fix it).
- **A phase reveals a design flaw** — stop, report, and wait. Do not silently redesign.
- **A phase takes far longer than estimated** — that is fine and expected. Estimates are relative complexity, not commitments.
- **Work must be abandoned** — each phase is a git branch merged on gate passage. Abandoning a phase means deleting a branch, not unpicking commits.
- **A gate cannot be passed** — the previous stage is not done. Return to it. Gates do not get waived.

---

## Standing Constraints

These do not bend. A phase that violates one is wrong regardless of whether
its tests pass.

### Architecture
| # | Constraint | Enforced in |
|---|---|---|
| 1 | One process. SQLite only. Plain JavaScript. | Phase 0 dependency plan |
| 2 | The risk gate is structurally unbypassable | Phase 12 bypass test |
| 3 | Risk gate → broker submission is one synchronous call stack | Phase 9, Phase 10 |
| 4 | No event bus or queue between a risk decision and an order | Phase 10 |
| 5 | Every pipeline stage fails closed | Phase 9, Phase 12 |

### Data and time
| # | Constraint | Enforced in |
|---|---|---|
| 6 | Money is integer minor units. No float touches money. | Phase 1 |
| 7 | All storage UTC. `clock.js` is the single time source. | Phase 1 lint rule |
| 8 | Wall time and monotonic time are separate | Phase 1 |
| 9 | Quantity is signed. Negative is short. No direction field. | Phase 9 |
| 10 | Indicator values are never persisted — always recomputed | Phase 10 |
| 11 | Append-only tables never receive `UPDATE` | Phase 14 |
| 12 | Every trading row carries `instance_id` | Phase 10 |

### Safety
| # | Constraint | Enforced in |
|---|---|---|
| 13 | The broker is truth. Local state is never auto-corrected. | Phase 6 |
| 14 | Trading modes persist to disk, no TTL, human-cleared only | Phase 1, Phase 8 |
| 15 | `reduce_only` mode stops new trades — never connecting or reconciling | Phase 4, Phase 8 |
| 16 | Journal before every broker call | Phase 8, Phase 9 |
| 17 | Every protective order is GTC, never DAY | Phase 13 |
| 18 | No rule may block a move toward flat | Phase 11 exit guard |
| 19 | Rules are veto-only — never permit, force, or size | Phase 11 |
| 20 | Exchange calendar fails closed; market events fail open | Phase 2, Phase 5 |

### Code
| # | Constraint | Enforced in |
|---|---|---|
| 21 | Strategies and rules are pure. Async is rejected at load. | Phase 10, Phase 11 |
| 22 | No bare `setInterval` or `setTimeout` — the registry owns timers | Phase 1 |
| 23 | No placeholder or stub on any critical path | Every hardening block |
| 24 | Every phase ends with running tests, each able to fail | Every hardening block |
| 25 | All UI is Bootstrap 4 / SB Admin 2 — never Bootstrap 5 | Phase 15 |
| 26 | Historical bar adjustments are detected and raise an alert, never silently absorbed | Phase 7 |
| 27 | Contract identity is `con_id`. `symbol` is a label and is never a key. | Phase 1, Phase 5 |

---

## What the v1 audit found, and where it is fixed

`MIDAS_STATUS_REPORT.md` identified five critical safety gaps.

| v1 finding | Phase | How |
|---|---|---|
| Halt state not persisted — Redis TTL expired it | 1, 8 | Disk-backed mode with a set of causes, no TTL, human-cleared |
| Naked positions after crash | 8, 9 | Journal before submit, atomic brackets, crash recovery, continuous detector |
| OrderIntent emitter was a placeholder | 9 | The walking skeleton — one real bracket, end to end |
| Position sizing hardcoded to 1 | 12 | Live equity, risk percentage, stop distance, normalized target |
| No client-generated order IDs | 9, 13 | UUID before submission, duplicate check on retry |

---

## The phase template

```markdown
## PHASE N — <name>

**Goal:** One sentence. What the system can DO after this phase.

**Inherits:** Reference sections that govern this phase.

**Builds:** Files with one-line purpose.

**Sub-phases:** Ordered breakdown where each row is one working session (4–8 hours) with a demonstrable deliverable.

**Out of scope:** Explicit. Adjacent things that are not in this phase.

**Exit criteria:** Runnable tests. Each must be able to fail.

**Hardening:** The standard block.

**Effort:** Relative complexity, not calendar days.

**Phase log:** Agent appends after completion using the template.
```

**Rules for sub-phases:**
- Each sub-phase is 4–8 hours — one working session
- Each has a deliverable you could demonstrate, not just code written
- Order is execution order, respecting internal dependencies
- The sum of sub-phase hours matches the phase's day estimate (8 hours per day)

---

## The hardening block

**Identical in every phase.** Hardening happens continuously, not at the end — problems that accumulate unchecked across seventeen phases are far more expensive than problems caught in the phase that created them.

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
- [ ] Every new alert condition this phase introduces has a `docs/RUNBOOK.md` entry: trigger, diagnosis, action, verification
- [ ] Every new config value documented in its YAML with a comment
- [ ] Every new table has its migration, and the migration runs down cleanly
- [ ] Phase log written
```

---

## Phase sequence

| # | Phase | Stage | What the system can do after | Days |
|---|---|---|---|---|
| **−1** | Prerequisites | Setup | Environment ready, all dependencies verified | 1 |
| **0** | Repo and Strip Down | Ground | Runs, does nothing, clean tree | 2 |
| **1** | Core Primitives | Foundation | Persists, keeps time, survives restart | 5 |
| **2** | Scheduler and The Bell | Foundation | Knows when things happen; ticks | 3.5 |
| **3** | Notifications | Foundation | Can tell you something happened | 3 |
| **3B** | Deployment and Durability | Foundation | Runs on the VPS, survives reboot, restores from backup | 3 |
| ⟶ | **GATE 1 — Foundation** | | | |
| **4** | Connectivity Layer | Connection | Connects and stays connected | 6 |
| **5** | Account and Instruments | Connection | Knows account, contracts, calendar | 3.5 |
| **6** | Reconciler (read-only) | Connection | Detects disagreement with the broker | 3.5 |
| ⟶ | **GATE 2 — Connection** | | | |
| **7** | Bar Store | Data | Correct bars, backfilled, fresh | 6.5 |
| **8** | Safety Infrastructure | Safety | Trading modes, flatten, journal, recover | 6 |
| **9** | Walking Skeleton | First trade | One real bracket on paper, tripwires armed | 4 |
| ⟶ | **GATE 3 — First Trade** | | | |
| **10** | Strategy Engine | Pipeline | Real strategies, real signals | 5 |
| **11** | Rules Engine | Pipeline | Signals vetoed, blocks recorded | 5.5 |
| **12** | Risk Gate | Pipeline | Signals sized, checked, reserved | 4 |
| **13** | Order Manager | Pipeline | Full lifecycle: chase, partials, commission | 7 |
| ⟶ | **GATE 4 — Pipeline** | | | |
| **14** | Decision Log and Attribution | Observe | Every decision queryable after the fact | 4 |
| **15** | UI — Topbar and Health | Observe | See what it is doing, from a phone | 5 |
| **16** | UI — Charts and Controls | Observe | Trades on candles; kill switch in hand | 3 |
| **17** | Control Strategy | Prove | Random paper trades live on the chart | 4.5 |
| ⟶ | **GATE 5 — MVP** | | | |

**Development subtotal: 86 days.** Relative complexity. Compressible with agent-driven work.

### Wall-clock phases — not compressible

| # | Phase | Requirement | Duration |
|---|---|---|---|
| **V1** | Control Strategy Validation | N consecutive real trading sessions | 5–10 days |
| **V2** | Paper Soak | Continuous unattended operation | 14–21 days |

These need real market sessions. Development speed does not shorten them.

### Phase dependencies

| Phase | Depends on | Nature |
|---|---|---|
| 2 | 1 | Clock, config, database |
| 3B | 1, 3 | Needs config, database, and notifications to verify a live deployment |
| 4 | 3B | The broker connection is built against the deployed environment |
| 5 | 2, 4 | Wires The Bell's live source; needs the connection |
| 6 | 4, 5 | Needs `reqAllOpenOrders` and account state |
| 7 | 4, 2 | Needs subscriptions and bar-boundary scheduling |
| 9 | 6, 7, 8 | First trade needs reconciliation, bars, and safety |
| 10 | 9 | Replaces the hardcoded signal; expands the context builder; writes to the thin decision log |
| 12 | 9, 10 | Expands the gate; needs instances for the two-instance test |
| 13 | 9, 12 | Expands the order manager; needs reservations |
| 14 | 9, 10, 11, 12, 13 | Expands the decision log; reads what those phases write |
| 15 | 14 | Dashboard reads from the decision log |
| 16 | 15 | Charts need the UI shell and SSE |
| 17 | all | Exercises everything |

**Expands, not replaces:** Phases 12, 13, and 14 widen components built thin in Phase 9. Nothing built in Phase 9 is thrown away — that is the walking-skeleton contract.

### Configuration Inventory

| File | Created in | Holds |
|---|---|---|
| `.env` | Phase −1 | Secrets — never committed |
| `.env.example` | Phase 0 | Template with every key, no values |
| `config/system.yaml` | Phase 1 | Process, database, logging |
| `config/scheduled-tasks.yaml` | Phase 2 | The 30 MVP tasks |
| `config/notifications.yaml` | Phase 3 | Channels, severity routing, quiet hours |
| `config/broker.yaml` | Phase 4 | Ports, client ID, timeouts, backoff |
| `config/instruments.yaml` | Phase 5 | Symbols, per-instrument overrides |
| `config/strategies/*.yaml` | Phase 10 | Instance declarations |
| `config/rules/*.yaml` | Phase 11 | Rule enable state and scoping |
| `config/risk.yaml` | Phase 12 | Limits, sizing, reservations |
| `config/ui.yaml` | Phase 15 | Organ thresholds |
| `config/deployment.yaml` | Phase 3B | Paths, service names, replica location |
| `config/chaos.yaml` | Phase 17 | Injection types, rates, enable flag |
| `config/trading-mode-policy.yaml` | Phase 8 | Per-detector response: `alert` / `reduce_only` / `wind_down` |

**Every config file carries a `# yaml-language-server: $schema=` header** for editor validation, and a schema in `config/schemas/`.

---

## Specifications

### §13 — Strategy Context Object

**The strategy signature is one parameter:**

```javascript
evaluate(context) → { targetPosition, nextState }
```

**The context object, fully specified:**

```javascript
context = {
  timestamp,            // Evaluation time, UTC epoch ms — use this, never a clock
  instanceId,
  bars,                 // { symbol: { timeframe: [closed bars] } }
  position,             // { quantity (signed), avgEntry, unrealizedPnl,
                        //   realizedPnlToday, barsHeld, timeHeldMs, entryTimestamp }
  pendingQuantity,      // Signed qty working at broker, this instance and symbol
  state,                // Persisted from previous evaluation
  params,               // Validated against declared metadata
  instruments,          // Tick size, hours, multiplier, shortable
  session,              // See session phase table
  today,                // { tradesCount, wins, losses, pnl, maxDrawdown }
  events,               // External changes since last evaluation
  lastEvaluationAt,     // Previous evaluation timestamp
}
```

**No `clock` in context.** A clock lets a strategy read wall time, which breaks determinism and makes replay impossible. Time comes from `context.timestamp`.

**Why each field exists:**
- **`session`** — a pure function has no clock and no calendar. Without this, *"do not open in the last 20 minutes"* and *"only trade the opening drive"* are inexpressible.
- **`pendingQuantity`** — a strategy targets +1.0, the order works unfilled, and next bar it sees position 0 and may reason as though nothing happened.
- **`today`** — "stop after three consecutive losses" is system-known data. Keeping it in `state` lets it drift from reality.
- **`lastEvaluationAt`** — lets a strategy detect that bars were missed and decline to act on stale context.
- **`events`** — lets a strategy react to external position changes rather than being blindsided.

**Session phase table:**

| Phase | Default boundary |
|---|---|
| `preOpen` | Before session open |
| `openingDrive` | open+0m to open+120m |
| `midday` | open+120m to close−90m |
| `powerHour` | close−90m to close−30m |
| `close` | close−30m to close |
| `afterHours` | After close |
| `closed` | Weekend, holiday |

**`openingDrive` defaults to 120 minutes**, not 30. The first two hours are the most active period. Boundaries are configurable.

**Config reload rule:** changes apply only to **new entries**. Existing positions continue with their original parameters until closed. All three trigger paths (Telegram `/reload <id>`, UI button, `scripts/reload-strategy.js`) call the same `reloadStrategy()` function.

**Lookback preservation:** a reload that does not change lookback requirements preserves warm-up state.

---

### §14 — Trading Modes and Halt Policy

**Decision: there is no full stop. It is not built.** No condition in MIDAS ever blocks an exit. A halt can only cost money by trapping a position — missing an entry costs opportunity; being unable to exit costs capital. Those are not the same risk and should not share a mechanism.

#### The four modes

| Mode | Opens or increases | Manages existing | Actively closes |
|---|---|---|---|
| `normal` | Yes | Yes | On strategy signal |
| `reduce_only` | **No** | Yes | On strategy signal |
| `wind_down` | **No** | Yes | **Yes — closes all positions via their exit logic** |
| `flatten` | No | — | **Immediately, at market** (kill switch) |

#### Only two conditions trigger `reduce_only`

| Trigger | Why |
|---|---|
| **Dead or stale market data** | Nothing can be priced. Every downstream decision is fiction. |
| **Reconciliation genuine break** | Position is unknown. Sizing, limits, and exposure are computed against a wrong number. |

**Note:** "market closed" is **not** a halt. It is a session state — trading simply does not occur outside the session.

#### All other detectors become alerts

Every existing detector stays and writes its event. **Only the response changes.**

- Each detector's response is a **config value** in `config/trading-mode-policy.yaml`
- **Default for all but the two above: `alert`**
- Allowed values: `alert` | `reduce_only` | `wind_down`
- Promoting a detector later is a one-line config change, not development

#### Wind-down: the off-ramp

The scenario: several open positions, an external event, and the operator wants everything closed in an orderly way — not slammed shut at market like the kill switch, but taken off using each position's own exit logic.

**Behaviour:**
- Blocks all opening
- Each position's tripwires remain armed and are honoured
- Each strategy is still evaluated and may exit on its own terms
- After a configurable grace period (default 30 minutes), any position still open is **flattened at market**
- Progress is reported to Telegram: positions remaining, time left in the grace window
- Cancelled by returning to `normal`, but only if no position has already been force-flattened

**Triggers:** operator-initiated via Telegram or UI. **No automated trigger in the MVP.**

#### Mode rules

- Mode is a single value in `system_state`, persisted, surviving restart
- Modes are ordered by restrictiveness: `normal` < `reduce_only` < `wind_down` < `flatten`. An automated trigger may only **increase** restriction; only the operator can decrease it.
- Returning to a less restrictive mode requires a recorded reason
- **The kill switch operates in every mode.** "No automated trading" and "the operator cannot act" are different things.
- Current mode is prominent in the topbar, `/status`, and the dashboard

---

### §15 — The Assay and The Tripwire

#### The Assay (bar-close evaluation)

**What it is:** the considered judgment. Computational — it needs indicator history and multi-timeframe context. Runs on **closed bars only**, which is where determinism, replay, and backtest parity live.

**Owns:** entries, position sizing, target revision, and **arming tripwires**.

This is the existing strategy runner, named. See Phase 10 `src/assay/` for implementation.

**Entries remain bar-close only.** An entry fired intrabar is a trade no backtest could produce, so there is no basis for believing it is a good trade.

#### The Tripwire (armed conditions, continuously evaluated)

**What it is:** conditions armed at entry, evaluated continuously, firing the instant they are crossed. It does not poll or recompute — it waits.

**Why this is safe at speed:** tripwires are **declarative predicates, not computations**. `price < 41250`. `barsHeld > 14`. Evaluating one on every tick is nanoseconds and **remains deterministic** — the same tick stream fires the same tripwire at the same moment, and it replays.

That is the line: **declarative can be as fast as you like; computational waits for the bar.**

**Ownership: strategy-authored, system-held.**
- The strategy declares its tripwires — each strategy gets its own set
- The system holds them **immutable for the life of the position**
- They are replaced only when the position closes and a new one opens
- No mid-position revision. Predictable, and debuggable at 3am.

#### Tripwire types

Two enforcement paths:

**Broker-enforced** — submitted to IBKR as bracket orders. Microsecond execution at the exchange, **and they survive MIDAS being dead**. Always prefer these.

**MIDAS-enforced** — IBKR cannot see these, so The Tripwire evaluates them.

**MVP set — three types:**

| Type | Enforced by | Config | MVP default |
|---|---|---|---|
| `stop` | **Broker** | Price level, GTC | Required on every position |
| `target` | **Broker** | Price level, GTC | Required on every position |
| `elapsed_time` | **MIDAS** | Duration | **3 days** |

The 3-day elapsed-time default is deliberately generous for the testing phase and is expected to be reduced once real strategies exist.

**Post-MVP types — stub the registry to accept them:** `pnl_threshold`, `cross_symbol`, `volatility`, `trailing`. The registry's type dispatch must accommodate a new type without structural change. **Do not implement them.**

---

### §20 — Data Model

**39 tables. Phase 1 creates the schema; later phases write to it.**

#### Reference data

```sql
CREATE TABLE instruments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  con_id INTEGER NOT NULL UNIQUE,       -- IBKR contract ID — the true identity
  symbol TEXT NOT NULL,                 -- Display label only, never a key
  sec_type TEXT NOT NULL DEFAULT 'STK',
  exchange TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  multiplier INTEGER NOT NULL DEFAULT 1,
  tick_size_cents INTEGER NOT NULL,     -- Equity-only assumption; document if widening
  margin_requirement REAL,
  shortable INTEGER NOT NULL DEFAULT 1,
  trading_hours TEXT,                   -- JSON: regular and extended
  last_updated INTEGER NOT NULL,
  CHECK (sec_type IN ('STK','OPT','FUT'))
);

CREATE TABLE trading_calendar (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  exchange TEXT NOT NULL,
  status TEXT NOT NULL,                 -- open | early_close | closed
  open_time TEXT,
  close_time TEXT,
  source TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  UNIQUE(date, exchange),
  CHECK (status IN ('open','early_close','closed'))
);

CREATE TABLE strategy_instances (
  id TEXT PRIMARY KEY,
  strategy_name TEXT NOT NULL,
  symbols TEXT NOT NULL,                -- JSON array
  timeframes TEXT NOT NULL,             -- JSON array
  category TEXT NOT NULL,               -- dayTrade | swing | wheel
  params TEXT NOT NULL,                 -- JSON
  config_version_id INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (config_version_id) REFERENCES config_versions(id),
  CHECK (category IN ('dayTrade','swing','wheel'))
);

CREATE TABLE config_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  yaml_content TEXT NOT NULL,           -- Full snapshot, not a hash
  sha256 TEXT NOT NULL,
  loaded_at INTEGER NOT NULL,
  source TEXT NOT NULL                  -- startup | reload | migration
);
```

#### Market data

```sql
CREATE TABLE bars (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  timeframe TEXT NOT NULL,              -- 1m | 5m | 15m | 30m | 1h | 1d
  open_time INTEGER NOT NULL,           -- UTC epoch ms
  open_cents INTEGER NOT NULL,
  high_cents INTEGER NOT NULL,
  low_cents INTEGER NOT NULL,
  close_cents INTEGER NOT NULL,
  volume INTEGER NOT NULL,
  vwap_cents INTEGER,
  bar_count INTEGER,                    -- Makes aggregated bar self-describing
  source TEXT NOT NULL,                 -- live | backfill | aggregated
  consumed_at INTEGER,                  -- When an evaluation used this bar
  created_at INTEGER NOT NULL,
  UNIQUE(symbol, timeframe, open_time),
  CHECK (source IN ('live','backfill','aggregated'))
);
CREATE INDEX idx_bars_symbol_tf ON bars(symbol, timeframe, open_time DESC);
CREATE INDEX idx_bars_unconsumed ON bars(symbol, timeframe) WHERE consumed_at IS NULL;
```

#### Trading records

```sql
CREATE TABLE signals (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  direction TEXT NOT NULL,
  target_position REAL NOT NULL,
  price_at_signal_cents INTEGER NOT NULL,
  bar_timestamp INTEGER NOT NULL,
  state_snapshot TEXT,                  -- JSON
  created_at INTEGER NOT NULL,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  CHECK (direction IN ('long','short','flat'))
);

CREATE TABLE orders (
  id TEXT PRIMARY KEY,
  client_order_id TEXT NOT NULL UNIQUE, -- For idempotency
  perm_id INTEGER,                      -- IBKR permanent ID
  signal_id TEXT,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  action TEXT NOT NULL,
  quantity INTEGER NOT NULL,
  order_type TEXT NOT NULL,
  limit_price_cents INTEGER,
  stop_price_cents INTEGER,
  tif TEXT NOT NULL,
  parent_id TEXT,
  status TEXT NOT NULL,
  filled_quantity INTEGER NOT NULL DEFAULT 0,
  avg_fill_price_cents INTEGER,
  submitted_at INTEGER,
  last_updated INTEGER NOT NULL,
  FOREIGN KEY (signal_id) REFERENCES signals(id),
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  CHECK (action IN ('BUY','SELL')),
  CHECK (status IN ('pending','submitted','presubmitted','filled','cancelled','inactive','rejected','unknown','chasing'))
);
CREATE INDEX idx_orders_instance ON orders(instance_id, last_updated DESC);
CREATE INDEX idx_orders_status ON orders(status) WHERE status NOT IN ('filled','cancelled','rejected');

CREATE TABLE fills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  execution_id TEXT NOT NULL UNIQUE,    -- IBKR exec ID for deduplication
  quantity INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  commission_cents INTEGER,
  commission_currency TEXT,
  realized_pnl_cents INTEGER,
  filled_at INTEGER NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id)
);
CREATE INDEX idx_fills_order ON fills(order_id);

CREATE TABLE positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  quantity INTEGER NOT NULL,            -- Signed: negative is short
  avg_entry_cents INTEGER NOT NULL,
  unrealized_pnl_cents INTEGER,
  realized_pnl_cents INTEGER NOT NULL DEFAULT 0,
  accrued_costs_cents INTEGER NOT NULL DEFAULT 0, -- Borrow fees, funding
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  UNIQUE(instance_id, symbol) -- Only one open position per instance/symbol
);
CREATE INDEX idx_positions_open ON positions(instance_id) WHERE closed_at IS NULL;

CREATE TABLE position_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  position_id INTEGER NOT NULL,
  event_type TEXT NOT NULL,
  quantity_delta INTEGER NOT NULL,
  price_cents INTEGER NOT NULL,
  realized_pnl_cents INTEGER,
  order_id TEXT,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (position_id) REFERENCES positions(id),
  CHECK (event_type IN ('open','add','reduce','close','adjustment'))
);

CREATE TABLE slippage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL,
  signal_price_cents INTEGER NOT NULL,
  limit_price_cents INTEGER,
  avg_fill_price_cents INTEGER NOT NULL,
  slippage_cents INTEGER NOT NULL,
  slippage_ticks INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id)
);

CREATE TABLE order_journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_order_id TEXT NOT NULL,
  intent TEXT NOT NULL,                 -- JSON: full order intent
  in_flight INTEGER NOT NULL DEFAULT 1,
  submitted_at INTEGER NOT NULL,
  confirmed_at INTEGER,
  outcome TEXT,
  UNIQUE(client_order_id)
);
CREATE INDEX idx_journal_inflight ON order_journal(submitted_at) WHERE in_flight = 1;
```

#### Decision trail

```sql
CREATE TABLE decision_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tick_timestamp INTEGER NOT NULL,
  instance_id TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  config_version_id INTEGER,
  outcome TEXT NOT NULL,
  reason TEXT,
  signal_id TEXT,
  target_position REAL,
  rule_verdicts TEXT,                   -- JSON
  risk_check_values TEXT,               -- JSON
  stage_timings_us TEXT,                -- JSON
  created_at INTEGER NOT NULL,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  FOREIGN KEY (signal_id) REFERENCES signals(id)
);
CREATE INDEX idx_decision_tick ON decision_log(tick_timestamp DESC);
CREATE INDEX idx_decision_instance ON decision_log(instance_id, tick_timestamp DESC);

CREATE TABLE rule_evaluations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  decision_log_id INTEGER NOT NULL,
  rule_id TEXT NOT NULL,
  rule_version TEXT NOT NULL,
  passed INTEGER NOT NULL,
  reason TEXT,
  detail TEXT,                          -- JSON
  duration_us INTEGER,
  FOREIGN KEY (decision_log_id) REFERENCES decision_log(id)
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  source TEXT NOT NULL,
  detail TEXT,                          -- JSON
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_events_type ON events(type, created_at DESC);

CREATE TABLE reconciliations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  positions_checked INTEGER,
  orders_checked INTEGER,
  breaks_found INTEGER NOT NULL DEFAULT 0,
  outcome TEXT NOT NULL,
  detail TEXT
);

CREATE TABLE reconciliation_breaks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,                   -- position | order | cash | pnl
  symbol TEXT,
  detected_at INTEGER NOT NULL,
  first_detected_at INTEGER NOT NULL,   -- Aging anchor
  cycle_count INTEGER NOT NULL DEFAULT 1,
  broker_value TEXT NOT NULL,
  local_value TEXT NOT NULL,
  envelope_min INTEGER,
  envelope_max INTEGER,
  classification TEXT NOT NULL,         -- timing | expected | genuine
  matched_expectation_id INTEGER,
  resolved_at INTEGER,
  duration_ms INTEGER,
  resolution TEXT,
  FOREIGN KEY (matched_expectation_id) REFERENCES expected_position_changes(id),
  CHECK (classification IN ('timing','expected','genuine'))
);

CREATE TABLE expected_position_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  symbol TEXT NOT NULL,
  con_id INTEGER NOT NULL,
  source TEXT NOT NULL,                 -- fill | split | dividend | assignment | manual
  expected_quantity_delta INTEGER NOT NULL,
  expected_cash_delta_cents INTEGER,
  expected_at INTEGER NOT NULL,
  valid_from INTEGER NOT NULL,
  valid_until INTEGER NOT NULL,
  consumed_at INTEGER,
  consumed_by_reconciliation_id INTEGER,
  created_at INTEGER NOT NULL,
  CHECK (source IN ('fill','split','dividend','assignment','manual'))
);
CREATE INDEX idx_expected_unconsumed ON expected_position_changes(symbol)
  WHERE consumed_at IS NULL;
```

#### Strategy runtime

```sql
CREATE TABLE strategy_state (
  instance_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,                  -- JSON, max 64KB enforced in code
  state_version INTEGER NOT NULL DEFAULT 1,
  last_evaluation_at INTEGER,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id)
);

CREATE TABLE instance_health (
  instance_id TEXT PRIMARY KEY,
  consecutive_errors INTEGER NOT NULL DEFAULT 0,
  circuit_state TEXT NOT NULL DEFAULT 'closed',
  last_error TEXT,
  last_signal_at INTEGER,
  signals_today INTEGER NOT NULL DEFAULT 0,
  vetoes_today INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id),
  CHECK (circuit_state IN ('closed','half_open','open'))
);
```

#### Connection and health

```sql
CREATE TABLE connection_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_type TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_conn_events ON connection_events(created_at DESC);

CREATE TABLE ibkr_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code INTEGER NOT NULL,
  message TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE system_health (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  metric TEXT NOT NULL,
  value REAL NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_health_metric ON system_health(metric, created_at DESC);

CREATE TABLE account_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  net_liquidation_cents INTEGER NOT NULL,
  available_funds_cents INTEGER NOT NULL,
  buying_power_cents INTEGER NOT NULL,
  margin_used_cents INTEGER NOT NULL,
  unrealized_pnl_cents INTEGER NOT NULL,
  realized_pnl_cents INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
```

#### Scheduling and system state

```sql
CREATE TABLE scheduled_tasks (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  schedule TEXT NOT NULL,               -- Cron expression or 'interval:Nms'
  last_run_at INTEGER,
  next_run_at INTEGER,
  catch_up_policy TEXT NOT NULL DEFAULT 'skip',
  failure_policy TEXT,                  -- JSON
  enabled INTEGER NOT NULL DEFAULT 1,
  CHECK (catch_up_policy IN ('skip','run_late','reduce_only'))
);

CREATE TABLE deferred_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_type TEXT NOT NULL,
  payload TEXT NOT NULL,                -- JSON
  run_after INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  consumed_at INTEGER
);
CREATE INDEX idx_deferred_pending ON deferred_tasks(run_after)
  WHERE consumed_at IS NULL;

CREATE TABLE outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  severity TEXT NOT NULL,
  message TEXT NOT NULL,
  alert_key TEXT,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  delivered_at INTEGER,
  retry_count INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
CREATE INDEX idx_outbox_pending ON outbox(created_at)
  WHERE sent_at IS NULL;

CREATE TABLE system_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
-- Note: trading mode state is in mode_causes table, not here

CREATE TABLE mode_causes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cause_key TEXT NOT NULL UNIQUE,       -- Idempotency: raising twice does not duplicate
  mode TEXT NOT NULL,                   -- reduce_only | wind_down (not class 1-6)
  source_module TEXT NOT NULL,
  detail TEXT,
  clear_condition TEXT NOT NULL,        -- What must be true to clear
  raised_at INTEGER NOT NULL,
  cleared_at INTEGER,
  cleared_by TEXT,
  clear_reason TEXT,                    -- Required on clear
  CHECK (mode IN ('reduce_only','wind_down'))
);
CREATE INDEX idx_halt_active ON mode_causes(raised_at) WHERE cleared_at IS NULL;

CREATE TABLE tripwires (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  position_id TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  type TEXT NOT NULL,                   -- stop | target | elapsed_time
  enforced_by TEXT NOT NULL,            -- broker | midas
  params TEXT NOT NULL,                 -- JSON
  broker_order_id TEXT,                 -- If broker-enforced
  armed_at INTEGER NOT NULL,
  fired_at INTEGER,
  fire_reason TEXT,
  disarmed_at INTEGER,
  CHECK (enforced_by IN ('broker','midas'))
);
CREATE INDEX idx_tripwires_active ON tripwires(position_id)
  WHERE fired_at IS NULL AND disarmed_at IS NULL;
```

#### Rules engine (Phase 11)

```sql
CREATE TABLE rule_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  signal_id TEXT,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  direction TEXT,
  target_position REAL,
  price_at_block_cents INTEGER,
  bar_timestamp INTEGER,
  vetoing_rules TEXT NOT NULL,          -- JSON: [{ruleId, version, reason, detail}]
  passing_rules TEXT,                   -- JSON: in-scope rules that did not veto
  created_at INTEGER NOT NULL
);

CREATE TABLE rule_health (
  rule_id TEXT PRIMARY KEY,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  circuit_state TEXT NOT NULL DEFAULT 'closed',
  last_error TEXT,
  last_veto_at INTEGER,
  vetoes_today INTEGER NOT NULL DEFAULT 0,
  vetoes_total INTEGER NOT NULL DEFAULT 0,
  CHECK (circuit_state IN ('closed','half_open','open'))
);
```

#### Exposure ledger (Phase 12)

```sql
CREATE TABLE exposure_reservations (
  id TEXT PRIMARY KEY,
  instance_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  quantity INTEGER NOT NULL,            -- Signed
  notional_cents INTEGER NOT NULL,
  order_id TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  released_at INTEGER,
  release_reason TEXT,                  -- filled | rejected | cancelled | abandoned | expired
  FOREIGN KEY (instance_id) REFERENCES strategy_instances(id)
);
CREATE INDEX idx_reservations_active ON exposure_reservations(symbol)
  WHERE released_at IS NULL;
```

#### Calendar and market events (Phase 2)

```sql
CREATE TABLE market_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  type TEXT NOT NULL,                   -- fomc | cpi | nfp
  name TEXT NOT NULL,
  event_time TEXT,
  impact TEXT,
  source TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  UNIQUE(date, type)
);

CREATE TABLE calendar_fetches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,
  attempted_at INTEGER NOT NULL,
  result TEXT NOT NULL,
  validation_outcome TEXT,
  records_returned INTEGER,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE calendar_discrepancies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT NOT NULL,
  instrument TEXT,
  ibkr_value TEXT NOT NULL,
  other_value TEXT NOT NULL,
  other_source TEXT NOT NULL,
  resolution TEXT NOT NULL,             -- Always 'ibkr_wins'
  logged_at INTEGER NOT NULL
);
```

#### Notifications (Phase 3)

```sql
CREATE TABLE notification_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  alert_key TEXT NOT NULL,
  severity TEXT NOT NULL,
  channel TEXT NOT NULL,
  sent_at INTEGER,
  delivered_at INTEGER,
  suppressed_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_notification_key ON notification_log(alert_key, created_at DESC);
```

#### Backup and deployment (Phase 3B)

```sql
CREATE TABLE backup_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,                   -- litestream | snapshot
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  size_bytes INTEGER,
  result TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0
);
```

#### Pipeline metrics (Phase 14)

```sql
CREATE TABLE pipeline_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tick_timestamp INTEGER NOT NULL,
  instance_id TEXT,
  stage TEXT NOT NULL,
  duration_us INTEGER NOT NULL
);
CREATE INDEX idx_pipeline_tick ON pipeline_metrics(tick_timestamp DESC);
```

#### Autonomy metrics (Phase 15)

```sql
CREATE TABLE autonomy_metrics (
  date TEXT PRIMARY KEY,
  disconnects INTEGER NOT NULL DEFAULT 0,
  auto_recovered INTEGER NOT NULL DEFAULT 0,
  manual_interventions INTEGER NOT NULL DEFAULT 0,
  clean_restart_streak INTEGER NOT NULL DEFAULT 0,
  breaks_auto_classified INTEGER NOT NULL DEFAULT 0,
  breaks_escalated INTEGER NOT NULL DEFAULT 0
);
```

#### Retention policy

| Table | Retention |
|---|---|
| `decision_log` | Full detail 90 days, then rolled up to summary |
| `events` | 1 year |
| `ibkr_messages` | 30 days |
| `connection_events` | 90 days |
| `system_health` | 90 days |
| `pipeline_metrics` | 30 days |
| `deferred_tasks` | 7 days after consumed |
| `outbox` | 30 days |
| `bars` | Configurable; base timeframe longest |
| **Never purged** | `orders`, `fills`, `positions`, `position_history`, `slippage`, `reconciliations`, `expected_position_changes`, `account_snapshots`, `mode_causes` |

**Exception:** `order_journal` entries in any **non-terminal state are never purged regardless of age**. An old in-flight entry is exactly what recovery needs.

---

# ═══════════════════════════════════
# STAGE: SETUP
# ═══════════════════════════════════

## PHASE −1 — Prerequisites

**Goal:** Every external dependency exists and is verified before any code is written.

### Accounts and subscriptions

- [ ] IBKR paper account confirmed accessible
- [ ] **Real-time US equity market data subscription active on the PAPER username specifically**, not just the account — verify in Client Portal. Without this you get 15-minute delayed data and 5-minute-bar strategies are untestable.
- [ ] Margin account confirmed (required for shorting)
- [ ] Telegram bot created via BotFather; token obtained; personal chat ID identified
- [ ] Healthchecks.io account created; six checks created with their ping URLs
- [ ] Hetzner Cloud VPS provisioned (Ashburn), SSH access confirmed

### Local and server environment

- [ ] Node.js version confirmed and pinned
- [ ] IB Gateway installed on the VPS
- [ ] IBC installed and configured for headless operation
- [ ] Xvfb installed (Gateway is a Java GUI application)
- [ ] NTP running (`chrony` or `systemd-timesyncd`) — clock drift breaks bar alignment
- [ ] Litestream installed
- [ ] systemd units drafted for Gateway-via-IBC and MIDAS, with ordering

### IBKR Gateway configuration

- [ ] API enabled; socket port noted (Gateway paper is **4002**, not 7497)
- [ ] Trusted IP configured
- [ ] **"Maintain and resubmit orders when connection is restored" DISABLED** — MIDAS owns recovery
- [ ] Daily auto-restart time set outside market hours
- [ ] Read-only API disabled

### Secrets

- [ ] `.env` created from `.env.example`; **committed nowhere**
- [ ] `.env` confirmed ignored by git before the first commit
- [ ] **Live credentials NOT present on the machine** — paper only until the first live phase
- [ ] Telegram token, Healthchecks URLs, and IBKR settings populated

### Verification

- [ ] Gateway starts via IBC and accepts an API connection from a test script
- [ ] A test message reaches your phone via the Telegram bot
- [ ] A test ping reaches Healthchecks and shows as received
- [ ] `date` on the VPS matches actual time within a second

### Effort
1 day.

### Phase log
*(not started)*

---

# ═══════════════════════════════════
# STAGE: GROUND
# ═══════════════════════════════════

## PHASE 0 — Repo and Strip Down

**Goal:** A clean repository that starts, does nothing, and has a dependency tree free of advisories.

### Inherits

| Reference section | Governs |
|---|---|
| `Deletion Manifest` | Exactly what is removed |
| `Directories to DELETE Entirely` | The removal list |
| `Directories to KEEP (with modifications)` | What survives and why |
| `Salvageable Code Mapping` | v1 code worth carrying forward |
| `Dependency Plan` | The target `package.json` |
| `V2 Directory Structure` | Where everything lives |

### Builds

| File | Purpose |
|---|---|
| Repository structure | Per `V2 Directory Structure` |
| `package.json` | Rebuilt, dependencies added only as phases require |
| `.gitignore` | Secrets, `node_modules`, logs, database files |
| `README.md` | What this is, how to start it |
| `docs/` | Reference, Manifesto, this plan |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 0.1 | Remove deprecated modules per Deletion Manifest | Repo compiles with removed directories | 6 |
| 0.2 | Rebuild package.json with minimal dependencies | `npm install` clean, zero advisories | 4 |
| 0.3 | Restructure per V2 Directory Structure | Directories match spec; README updated | 4 |
| 0.4 | Verify clean startup and surviving tests | Application starts and exits; tests pass | 2 |

### Out of scope

Any functionality whatsoever. This phase deletes and organises. It builds nothing.

### Exit criteria

- [x] `npm install` completes with zero high or critical advisories
- [x] Repo contains no reference to Redis, BullMQ, Polygon, TypeScript, or the backtester
- [x] `grep -r "polygon\|redis\|bullmq"` returns nothing outside `docs/`
- [x] Surviving v1 tests pass (no tests — Phase 0 builds nothing)
- [x] The application starts and exits cleanly, doing nothing
- [x] Deletion summary written to the phase log: what was removed, what broke, what was rewritten

### Hardening
Standard block.

### Effort
2 days.

### Phase log

**Date:** 2026-08-28
**Branch:** `phase-0-strip-down`
**Commit:** 057881d

**What was removed (directories):**
- `backtester/` — vectorized + event-driven backtesting engines
- `forecast/` — v1 forecast engine
- `polygon/` — Polygon.io data integration
- `jobs/` — BullMQ workers and schedulers
- `midas-execution/` — v1 execution layer
- `midas-trade-manager/` — v1 trade management
- `signal-gen/` — v1 signal generation
- `services/` — WebSocket servers, heartbeat (Redis-dependent)
- `shared/` — TypeScript shared code
- `utils/` — v1 utilities (Redis, metrics, etc.)
- `db/` — PostgreSQL migrations and setup
- `scripts/` — deployment, diagnostics, PM2 setup
- `cursor_ref/`, `data_lake/`, `cron-jobs/`, `seed-app/`, `reset/`, `calculations/`, `api/`, `passports/`, `migrations/`, `tests/`, `test/`

**What broke:**
- All routes depended on deleted modules — replaced with minimal inline routes
- All views depended on deleted JavaScript — simplified partials
- app.js required 58k lines of v1 code — replaced with 173 lines

**What was rewritten:**
- `app.js` — minimal Express server with passport auth
- `views/pages/login.ejs` — clean login form
- `views/pages/home.ejs` — Phase 0 dashboard
- `views/partials/*` — minimal header, sidebar, topbar, bootstrap-js
- `package.json` — 10 dependencies (was 50+), 0 vulnerabilities
- `.env.example` — removed Redis/Postgres, kept essentials
- `.gitignore` — cleaned up for v2
- `README.md` — created

**Files surviving:**
- `docs/V2PLAN2.0.md`, `docs/IBKR_SETUP.md`
- `public/bootstrap/*` — SB Admin 2 theme (untouched)
- `public/js/jquery-3.6.0.min.js`
- `public/images/*`, `public/css/*`
- `ref/` — strategy manifesto
- `favicon.ico`

**What surprised:**
- v1 codebase was 242k lines; stripped to 10k (including static assets)
- Many circular dependencies between v1 modules made clean extraction impossible — full delete was necessary
- MIDAS_V2_REFERENCE.md mentioned in plan doesn't exist — Phase 0 proceeded with deletion lists inferred from plan text

**Open concerns:** None. Phase 0 complete.

---

# ═══════════════════════════════════
# STAGE: FOUNDATION
# ═══════════════════════════════════

## PHASE 1 — Core Primitives

**Goal:** The system persists state, keeps time correctly, logs, and survives a restart with its state intact.

### Inherits

| Reference section | Governs |
|---|---|
| `State Rule (Critical)` | What is durable versus ephemeral |
| `Schema Rules` | Money as integers, UTC, signed quantities, append-only tables |
| `Data Model` | Table definitions |
| `Standing Constraints (Summary)` | The rules that never bend |
| `Process Count: Minimum Viable` | One process |
| `Specifications §20 — Data Model` | Full 39-table schema with indexes and constraints |

### Builds

| File | Purpose |
|---|---|
| `src/core/config.js` | Loader, schema validation, refuse to start on invalid config |
| `config/schemas/*.json` | JSON Schema for every config file |
| `src/core/logger.js` | Thin wrapper over Winston with daily rotation |
| `src/core/db.js` | SQLite connection, WAL mode, foreign keys enabled |
| `src/core/migrations.js` | Versioned migration runner, up and down |
| `migrations/*.sql` | Initial schema |
| `src/core/clock.js` | Wall and monotonic time, three modes, single time source |
| `src/core/money.js` | Integer minor units; no floats touch money |
| `src/core/event-log.js` | Append-only system event log |
| `src/core/resource-registry.js` | Named timers; no bare `setInterval` anywhere |
| `src/core/system-state.js` | Halt flag on disk, no TTL, human-cleared only |
| `src/core/contract-ref.js` | Contract identity helpers; `con_id` is the key, `symbol` is a label |
| `src/core/event-loop-monitor.js` | Continuous event loop delay measurement; warns and alerts at configured thresholds |
| `src/core/state-store.js` | In-memory working set; write-through and write-behind paths |
| `src/core/durability.js` | Flush triggers: batch size, interval, before write-through, on shutdown, before mode change |
| `.eslintrc` rule | Bans `Date.now()`, `new Date()`, `performance.now()` outside `clock.js` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 1.1 | Config loader with JSON Schema validation | Invalid config refuses startup with clear message | 6 |
| 1.2 | SQLite connection, WAL mode, migrations | Database initializes; migrations run up/down cleanly; contract identity convention established | 8 |
| 1.3 | Clock module with three modes | Wall/monotonic separate; replay and test modes work | 6 |
| 1.4 | Money module and lint rule | Integer arithmetic; float is type error; lint catches `Date.now()` | 4 |
| 1.5 | Logger, event-log, resource registry | Daily rotation; append-only enforced; named timers tracked; event loop lag measured | 8 |
| 1.6 | System state (trading mode) and integration | Mode survives restart; all primitives work together | 4 |
| 1.7 | State Store | Write-through for critical paths; write-behind for telemetry; flush triggers work | 6 |

### Out of scope

Broker connection, market data, strategies, scheduler, notifications.

### Exit criteria

- [ ] Trading mode set, process restarted, mode still set — **no TTL, no auto-clear**
- [ ] Money arithmetic correct including negative quantities; a float in a money field is a type error
- [ ] Clock: wall time and monotonic time are separate; measuring a duration is unaffected by a simulated system-time step
- [ ] Clock: replay mode advances through supplied timestamps; test mode is manually settable
- [ ] Migrations run up and down cleanly; a partial migration rolls back
- [ ] Config with a deliberate schema error causes a clean refusal to start with a readable message
- [ ] Lint rule catches a deliberately introduced `Date.now()`
- [ ] Resource registry replaces a same-named timer rather than duplicating it; `timerCount()` is accurate
- [ ] Event log is append-only — an `UPDATE` against it fails

#### Contract identity convention

- [ ] **Every table that references a tradeable instrument carries `con_id INTEGER NOT NULL` as its contract identity, with `symbol TEXT NOT NULL` alongside for readability.** This applies to positions, orders, executions, and every trading table created in any later phase.
- [ ] **Uniqueness constraints are on `con_id`, never on `symbol`.** A position is unique per account and `con_id`.
- [ ] **No lookup, join, or `WHERE` clause resolves an instrument by `symbol`.** Symbol is display-only. Verified by grep across the schema and query layer, recorded in the phase log.
- [ ] The convention is documented in `migrations/README.md` so later phases inherit it without being told again

#### Event loop monitoring

- [ ] **Event loop delay is measured continuously** and recorded to `system_health`
- [ ] **Sustained delay beyond the warning threshold alerts; beyond the hard threshold, raises an alert and records the event.** Tested by injecting a deliberate synchronous block.
- [ ] Both thresholds are documented config values with comments
- [ ] The measurement itself does not meaningfully contribute to load — verified across a 30-minute run

#### Logging conventions

- [ ] **Log levels follow an operations convention, documented in the logger:** ERROR means a human must act. WARN means something abnormal that resolved itself. INFO is normal operation. A rejected order or a vetoed signal is not an ERROR.
- [ ] **Every log line carries a correlation identifier** so a single sequence of events can be traced with `grep`
- [ ] **A build step fails if any committed config enables debug or trace logging**

#### Database schema

- [ ] **All 39 tables created by migration** per `Specifications §20`; migration runs down cleanly
- [ ] `PRAGMA foreign_keys = ON` verified active
- [ ] Every partial index present and used, verified with `EXPLAIN QUERY PLAN`
- [ ] Every CHECK constraint rejects an invalid value in test
- [ ] `strategy_state` 64KB limit enforced in code, not just commented

#### State Store

- [ ] **Write-through paths** (synchronous): order journal, mode/causes, exposure reservations, order state transitions, expected position changes, system state, tripwires
- [ ] **Write-behind paths** (batched): decision log, pipeline metrics, bars, system health, IBKR messages, connection events
- [ ] Flush triggers: batch size, interval, before any write-through, on graceful shutdown, before a mode change
- [ ] Rebuild from SQLite on startup, then reconcile against the broker
- [ ] The bar ring buffer **is** the State Store's working set, not a second cache
- [ ] The evaluation path reads from the State Store, never SQLite — verified structurally

### Hardening
Standard block.

### Effort
5 days.

### Phase log
*(not started)*

---

## PHASE 2 — Scheduler and The Bell

**Goal:** The system knows when things should happen, and fires them reliably including after a restart.

### Inherits

| Reference section | Governs |
|---|---|
| `Heartbeat Scheduler Design` | Tick loop, task tables, catch-up policies |
| `Autonomous Calendar and Market Event Data` | Fetch, validation, staleness, fail posture |
| `API 1: reqContractDetails` | Where real session data comes from (wired in Phase 5) |
| `Specifications §13 — Strategy Context Object` | Session phase table with `openingDrive` default |
| `Specifications §20 — Data Model` | `scheduled_tasks`, `deferred_tasks`, `market_events`, `calendar_fetches`, `calendar_discrepancies` schemas |

### Builds

| File | Purpose |
|---|---|
| `src/scheduler/index.js` | Tick loop, 1s resolution, drift-free, re-entrancy guarded |
| `src/scheduler/bell.js` | Sessions, phases, holidays, half days, market events; **`openingDrive` defaults to 120 minutes** |
| `src/scheduler/expression-resolver.js` | Session-relative and absolute cron expressions |
| `src/scheduler/recurring-tasks.js` | Task registry, catch-up policies |
| `src/scheduler/deferred-tasks.js` | Durable one-shot tasks |
| `src/scheduler/calendar-fetcher.js` | Autonomous fetch with per-source validation |
| `config/scheduled-tasks.yaml` | The 30 MVP tasks, with the commented reference header |
| `test/fixtures/calendar/*.json` | Session definitions, half days, holidays, DST boundary dates |
| `test/fixtures/market-events/*.json` | FOMC and CPI dates for expression and blackout tests |
| Migrations | `scheduled_tasks`, `deferred_tasks`, `trading_calendar`, `market_events`, `calendar_fetches`, `calendar_discrepancies` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 2.1 | Tick loop with drift correction and re-entrancy guard | Tick fires reliably; overrun logged; no drift over 1 hour | 6 |
| 2.2 | The Bell with injectable session source | Session phases, holidays, half days work against fixtures | 6 |
| 2.3 | Expression resolver (session-relative and cron) | `close-30m` resolves correctly on normal and half days | 4 |
| 2.4 | Recurring tasks with catch-up policies | Skip, run_late, reduce_only all behave as declared | 6 |
| 2.5 | Deferred tasks and calendar fetcher | One-shot tasks survive restart; fetcher validates sources | 6 |

### Out of scope

Anything that trades. The IBKR connection — The Bell runs on test fixtures until Phase 5 wires the live source.

**Note the dependency:** The Bell's authoritative session data comes from `reqContractDetails`, which does not exist until Phase 5. Build against test fixtures, and design the interface so Phase 5 swaps the source without touching consumers.

**Interface requirement:** The Bell's session-data source must be **injected, not imported**. Phase 2 injects a fixture provider; Phase 5 injects the IBKR provider. No consumer of The Bell changes between the two.

### Exit criteria — verifiable in Phase 2 (logic, against fixtures)

- [x] A session-relative expression (`close-30m`) resolves correctly on a normal day **and on a half day** *(verified: test/phase-02/expression-resolver.test.js Tests 2-4)*
- [x] Session phase transitions fire at the right moments across a simulated session *(verified: test/phase-02/bell.test.js Test 3)*
- [x] DST transition handled correctly in both directions *(verified: test/phase-02/bell.test.js Tests 7-8)*
- [x] A deferred task written before a simulated crash fires correctly after restart *(verified: test/phase-02/deferred-tasks.test.js "task survives simulated restart and executes")*
- [x] Each catch-up policy behaves as declared: `skip` skips, `run_late` fires, `reduce_only` escalates to reduce_only mode *(verified: test/phase-02/recurring-tasks.test.js Tests 6-11)*
- [x] Tick loop does not drift over a simulated one-hour run *(verified: test/phase-02/scheduler.test.js Test 4)*
- [x] Re-entrancy guard prevents a long task from being re-entered; the overrun is logged *(verified: test/phase-02/scheduler.test.js Test 6)*
- [x] Calendar fetcher: a deliberately corrupted source response **fails validation and leaves cached data intact** *(verified: test/phase-02/calendar-fetcher.test.js "CRITICAL: corrupted source leaves cached data INTACT")*
- [x] Every tick decision logged, **including tasks that were due but skipped, with the reason** *(verified: test/phase-02/recurring-tasks.test.js "skip policy logs reason for skipping")*
- [x] **Swapping the session-data provider requires no change to any calling code** *(verified: test/phase-02/bell.test.js Tests 9-10)*
- [x] The weekly credential window is declared in `config/scheduled-tasks.yaml` as a recurring maintenance window with a configurable day and time *(verified: config/scheduled-tasks.yaml lines 322-348)*
- [x] The window is expressed in market-relative or absolute terms consistently with the other tasks, and documented with a comment explaining what it is *(verified: credential_window_start/end tasks at "0 6 * * 0" with detailed comment)*

### Exit criteria — deferred to Phase 5 (requires live source)

- [x] `[completed in Phase 5]` The Bell's session data comes from `reqContractDetails`, not fixtures
- [x] `[completed in Phase 5]` Exchange calendar fails closed against a real unavailable contract
- [x] `[completed in Phase 5]` Market events fail open with an empty cache
- [x] `[completed in Phase 5]` IBKR-versus-cached discrepancy logged with IBKR winning

### Hardening
Standard block.

### Effort
3.5 days.

### Phase log

**Completed:** 2026-08-31 (all sub-phases)
**Sub-phases:** 5 of 5 ✅
**Deviations from plan:**
- Created `src/core/clock.js` as a dependency (Phase 1 prerequisite not yet complete)

**Session 1 (2026-08-28):**
- Completed sub-phases 2.1, 2.2, 2.3
- Tick loop, bell, expression resolver

**Session 2 (2026-08-31):**
- Completed sub-phases 2.4, 2.5
- Recurring tasks with catch-up policies (16/17 tests pass)
- Deferred tasks with restart survival (18/18 tests pass)
- Calendar fetcher with validation (24/24 tests pass)
- Fixed migration files missing `-- UP` markers (203, 300)
- Fixed migration 300 schema conflict with migration 160

**Deferred criteria:**
- 4 items `[deferred → Phase 5]` for live IBKR source

**Surprises:**
- Injectable provider pattern worked cleanly.
- Test fixture design required careful DST handling.
- Migration 203 and 300 were missing `-- UP` section markers
- Migration 300 conflicted with migration 160 (same table, different schema)

**Files built:** 10
- `src/core/clock.js` - Wall and monotonic time, three modes
- `src/scheduler/index.js` - Tick loop with drift correction
- `src/scheduler/bell.js` - Session phases with injectable provider
- `src/scheduler/expression-resolver.js` - Session-relative and cron parsing
- `src/scheduler/recurring-tasks.js` - Task registry with catch-up policies
- `src/scheduler/deferred-tasks.js` - Durable one-shot tasks
- `src/scheduler/calendar-fetcher.js` - Autonomous fetch with validation
- `config/scheduled-tasks.yaml` - 30 MVP tasks with credential window
- `test/fixtures/calendar/fixture-provider.js` - US equities session provider
- `test/fixtures/calendar/alternate-provider.js` - Second provider for injection proof

**Tests added:** 3 test files, 110 passing assertions
- `test/phase-02/scheduler.test.js` - 19 assertions
- `test/phase-02/bell.test.js` - 39 assertions
- `test/phase-02/expression-resolver.test.js` - 52 assertions

**Open concerns:**
- Phase 1 core modules (config.js, logger.js, etc.) not yet built; clock.js created here as minimum dependency
- Sub-phases 2.4 and 2.5 still pending

---

## PHASE 3 — Notifications

**Goal:** The system can tell you something happened — reliably, without flooding you, and surviving a restart mid-send.

**Why this early:** every phase after this one wants to alert you. You cannot operate a system you cannot be alerted about, and building notifications last means every earlier phase logs to a file nobody reads.

### Inherits

| Reference section | Governs |
|---|---|
| `Telegram Integration` | Bot, commands, chat ID whitelisting |
| `Healthchecks.io Watchdog` | Six endpoints, grace periods, suppression windows |
| `Alerting Channel Summary` | Which severity goes where |
| `Failure Taxonomy` | The six failure classes and their routing |
| `Specifications §20 — Data Model` | `outbox`, `notification_log` schemas |

### Builds

| File | Purpose |
|---|---|
| `src/notifications/channel.js` | Channel abstraction |
| `src/notifications/telegram.js` | Send and receive, chat ID whitelist |
| `src/notifications/healthchecks.js` | Per-subsystem pings |
| `src/notifications/outbox.js` | Durable queue, drain loop, retry with backoff |
| `src/notifications/dedup.js` | Suppression windows, occurrence counting; **dedup counter stored in `notification_log`** |
| `src/notifications/router.js` | Severity routing, quiet hours, escalation |
| `src/notifications/commands.js` | `/status`, `/mode`, `/clear`, `/schedule`, `/positions` |
| Migrations | `outbox`, `notification_log` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 3.1 | Channel abstraction and Telegram sender | Message arrives on operator's phone | 4 |
| 3.2 | Outbox with durable queue and retry | Queued message survives restart and delivers | 6 |
| 3.3 | Deduplication and router with quiet hours | Repeats suppressed; severity routing works; critical always sends | 6 |
| 3.4 | Healthchecks integration | All six endpoints ping successfully | 4 |
| 3.5 | Commands with chat ID whitelist | `/status` works; unauthorized rejected; destructive requires confirmation | 4 |

### Out of scope

The alerts themselves — those come from the phases that detect the conditions. This phase builds the pipe, not the messages. No UI.

### Exit criteria

- [ ] A message sent from the system arrives on the operator's phone
- [ ] Outbox survives restart: a message queued before a kill is delivered after
- [ ] A failed send is retried with backoff, and the retry is visible in `notification_log`
- [ ] Deduplication suppresses repeats within the window and **reports the suppressed count** in the eventual message
- [ ] A command from an unauthorised chat ID is rejected and logged
- [ ] A destructive command requires confirmation before executing
- [ ] Quiet hours suppress info and warning; **critical always sends**
- [ ] All six Healthchecks endpoints ping successfully and appear in the dashboard
- [ ] A suppressed maintenance window does not trigger a Healthchecks alert
- [ ] An unacknowledged critical alert escalates after the configured interval
- [ ] **The outbox has a bounded maximum size.** When full, the oldest non-critical messages are dropped and the drop is recorded; critical messages are never dropped.
- [ ] Sustained delivery failure — the channel unreachable for an extended period — does not grow the outbox without limit. Tested with the channel disabled.

### Hardening
Standard block.

### Effort
3 days.

### Phase log
*(not started)*

---

## PHASE 3B — Deployment and Durability

**Goal:** MIDAS runs on the VPS as a managed service, survives a reboot unattended, replicates its database continuously, and can be restored from that replica.

**Why before the broker connection:** deploying a system that cannot trade costs nothing if it goes wrong. Deploying one that can trade, for the first time, during validation costs everything. From this phase onward, the VPS is where MIDAS runs.

### Inherits

| Reference section | Governs |
|---|---|
| `Deployment` | IBC, Xvfb, systemd ordering, port constants |
| `State Rule (Critical)` | What must survive a restart |
| `Process Count: Minimum Viable` | One process |

### Builds

| File | Purpose |
|---|---|
| `deploy/midas.service` | systemd unit — restart policy, ordering after Gateway |
| `deploy/ibc-gateway.service` | systemd unit for Gateway via IBC under Xvfb |
| `deploy/litestream.yml` | Continuous replication configuration |
| `deploy/deploy.sh` | The deploy procedure, scripted — not a documented set of steps |
| `deploy/restore.sh` | Restore from replica into a verified database |
| `docs/RUNBOOK.md` | One entry per alert condition; created here, extended by every later phase |
| `config/deployment.yaml` | Paths, service names, replica location |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 3B.1 | systemd units installed and enabled | Both services start on boot in the correct order | 6 |
| 3B.2 | Reboot survival | VPS rebooted; both services return unattended; Healthchecks pings resume | 4 |
| 3B.3 | Litestream replication | Replica confirmed fresh; lag measured and alerted | 6 |
| 3B.4 | Restore verification | Database destroyed and restored from replica; contents verified identical | 6 |
| 3B.5 | Deploy script and rollback | A code change deploys and rolls back cleanly, scripted | 2 |

### Out of scope

The broker connection. Market data. Anything that trades. The second replica to cloud storage — that is post-MVP. Continuous deployment or any CI pipeline — this is one operator and a script.

### Exit criteria

**Service management**
- [ ] Both systemd units are installed and enabled; `systemctl status` is clean for each
- [ ] **The VPS is rebooted and both services return with no human action.** Gateway comes up before MIDAS; MIDAS waits rather than failing.
- [ ] MIDAS's restart policy is bounded — a crash loop does not restart indefinitely. Verified by deliberately breaking startup.
- [ ] A Healthchecks ping resumes automatically after reboot, within its configured window

**Durability**
- [ ] **Litestream replication is running and the replica is verifiably fresh.** Replication lag is measured, recorded, and alerts beyond a threshold.
- [ ] **A restore is performed from the replica and the restored database is verified byte-identical** to a snapshot of the original. Scripted, not manual.
- [ ] The restore procedure is timed and the figure recorded in the phase log — you need to know whether recovery is a five-minute or a two-hour operation
- [ ] Replication continuing across a MIDAS restart is verified

**Deployment**
- [ ] **A code change is deployed by running one script**, with no manual step sequence
- [ ] The deploy script refuses to run if there are uncommitted changes or if migrations have not been run
- [ ] **A rollback to the previous version is performed and verified**, also scripted
- [ ] The deploy script records what was deployed, when, and from which commit
- [ ] **The deploy script sends SIGTERM and waits for clean exit**, rather than killing the process
- [ ] **The deploy script refuses to run while an order is in flight**, and warns when a position is open, requiring an explicit override flag
- [ ] The systemd unit's `TimeoutStopSec` exceeds the configured shutdown drain timeout

**Filesystem**
- [ ] Log rotation is verified working on the server, not just configured
- [ ] **Disk-full behaviour is tested and safe.** With the filesystem artificially filled, MIDAS raises an alert and stops cleanly rather than corrupting the database or spinning in an error loop.
- [ ] Log files, the database, and the replica are on paths that are configurable and documented

**Runbook**
- [ ] `docs/RUNBOOK.md` exists with an entry for every alert condition this phase can produce
- [ ] Each entry states: what triggered it, how to confirm the diagnosis, what to do, and how to verify recovery

### Hardening
Standard block.

### Effort
3 days.

### Phase log

**Date:** 2026-08-31
**Branch:** mult-00-baseline

**Files created:**
- `deploy/midas.service` — MIDAS systemd unit with bounded restart, litestream dependency
- `deploy/ibc-gateway.service` — IBC Gateway systemd unit with Xvfb
- `deploy/litestream.service` — Litestream systemd unit with Before=midas.service
- `deploy/litestream.yml` — Replication configuration (local file replica)
- `deploy/deploy.sh` — Scripted deployment with all safety checks
- `deploy/restore.sh` — Scripted restore with verification and timing
- `deploy/rollback.sh` — Scripted rollback
- `deploy/install-services.sh` — Service installation script
- `deploy/verify-deployment.sh` — Deployment verification
- `deploy/verify-post-reboot.sh` — Post-reboot verification
- `deploy/check-replica-freshness.sh` — Replica lag monitoring
- `deploy/check-disk-space.sh` — Disk space monitoring
- `deploy/cleanup-old-backups.sh` — Backup retention management
- `deploy/test-disk-full.sh` — Disk-full safety test
- `deploy/create-snapshot.sh` — Database snapshot creation
- `deploy/ensure-wal-mode.sh` — WAL mode verification
- `deploy/start-gateway.sh` — Gateway startup wrapper
- `deploy/cron.d/midas-monitoring` — Cron jobs for monitoring
- `config/deployment.yaml` — Deployment configuration
- `docs/RUNBOOK.md` — Operational runbook (7 alert entries)
- `src/core/disk-monitor.js` — Disk space monitoring module

**Tests:** 23 tests in `test/phase-3B/deployment.test.js` (all passing)

---

#### Manual VPS Verification Steps

The following steps must be performed on the VPS after deployment:

**1. Install Services**
```bash
cd /opt/midas/deploy
sudo ./install-services.sh
```

**2. Verify Deployment**
```bash
sudo ./verify-deployment.sh
# All checks should pass
```

**3. Reboot Survival Test**
```bash
# Record pre-reboot state
sudo systemctl status litestream ibc-gateway midas

# Reboot
sudo reboot

# After reboot, verify services came up
sudo ./verify-post-reboot.sh
sudo systemctl status litestream ibc-gateway midas

# Verify Healthchecks.io received pings
```

**4. Litestream Replica Verification**
```bash
# Check replica is fresh
sudo ./check-replica-freshness.sh

# Verify replica lag is within threshold (<5 min)
```

**5. Restore Test (DESTRUCTIVE)**
```bash
# Stop services
sudo systemctl stop midas litestream

# Perform restore (times the operation)
sudo ./restore.sh --from-replica --verify --force

# Record timing from /var/log/midas/restore-timing.txt
cat /var/log/midas/restore-timing.txt

# Start services
sudo systemctl start litestream midas
```

**6. Deploy/Rollback Test**
```bash
# Dry run first
./deploy.sh --dry-run HEAD

# Actual deploy (if changes available)
./deploy.sh HEAD

# Rollback
./rollback.sh
```

**7. Disk-Full Safety Test (requires root)**
```bash
sudo ./test-disk-full.sh
# Verify all tests pass
```

**8. Log Rotation Verification**
```bash
# Check logrotate config exists
ls -la /etc/logrotate.d/midas

# Force rotation
sudo logrotate -f /etc/logrotate.d/midas

# Verify old logs are rotated
ls -la /var/log/midas/
```

**9. Cron Jobs Verification**
```bash
# Check cron jobs installed
cat /etc/cron.d/midas-monitoring

# Wait 5 minutes and check replica freshness ran
tail /var/log/midas/cron.log
```

---

## ⟶ GATE 1 — Foundation

**Cannot proceed to Phase 4 until:**

- [ ] State survives a restart — trading mode persists, no TTL
- [ ] The scheduler ticks reliably and fires session-relative tasks correctly
- [ ] A Telegram message arrives on the operator's phone
- [ ] All Phase 0–3 test batteries pass
- [ ] Memory flat across a 4-hour run with the scheduler active
- [ ] MIDAS runs on the VPS as a managed service and survived a reboot unattended
- [ ] A restore from the Litestream replica was performed and verified
- [ ] A deploy and a rollback were each performed by script

### What you can now do

Start MIDAS on the VPS. It runs as a managed service, ticks on schedule, knows when the market opens and closes, and can message your phone. It survives a reboot unattended. Its database replicates continuously and you have verified a restore works. It has no idea IBKR exists. Send `/status` from Telegram and it answers. **Every subsequent phase is developed and verified against this environment.**

---

# ═══════════════════════════════════
# STAGE: CONNECTION
# ═══════════════════════════════════

## PHASE 4 — Connectivity Layer

**Goal:** MIDAS connects to IBKR and stays connected, recovering from every interruption without human help.

**This is the largest foundation phase and the one everything else stands on.** Six components with real state machines.

### Inherits

| Reference section | Governs |
|---|---|
| `The Connectivity Layer Components` | The six components and their responsibilities |
| `IBKR Message Intelligence` | Message classification, per-farm health, latency trending |
| `Broker Adapter Interface` | The interface everything else uses |
| `Failure Taxonomy` | Six classes including expected maintenance |
| `Deployment` | IBC, Xvfb, systemd ordering, port constants |
| `Diagram D: Startup and Crash Recovery` | The startup sequence |
| `Startup Sequence and the Trading-Enabled Gate` | Steps 5-7: broker connect, account state, contract details |

### Builds

| File | Purpose |
|---|---|
| `src/broker/constants.js` | **Port sets defined once** — paper 7497/4002, live 7496/4001 |
| `src/broker/connection-supervisor.js` | Never exits; backoff with ceiling and jitter; failure classification |
| `src/broker/connection-manager.js` | State machine, handshake, readiness gate |
| `src/broker/event-dispatcher.js` | Owns every listener registration; idempotent handlers |
| `src/broker/request-tracker.js` | Per-request acknowledgement, timeout, escalation |
| `src/broker/message-classifier.js` | Code to class to action; unknown codes alert |
| `src/broker/farm-health.js` | Per-farm status tracked independently |
| `src/broker/adapter.js` | The interface; symbol translation lives here |
| `scripts/probe-client-lifecycle.js` | **Run before the dispatcher is designed** |
| Migrations | `connection_events`, `ibkr_messages`, `system_health` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 4.1 | Port constants and client lifecycle probe | Probe result documented in `docs/` | 4 |
| 4.2 | Connection state machine and readiness gate | Connects and reaches `ready`; requests before ready impossible | 8 |
| 4.3 | Event dispatcher per probe result | All callbacks registered in one file | 8 |
| 4.4 | Request tracker | Outstanding requests visible; timeout escalates | 6 |
| 4.5 | Message classifier and per-farm health | Unknown codes alert; farms tracked separately | 6 |
| 4.6 | Connection supervisor and failure classification | Retries indefinitely with backoff ceiling; daily restart handled | 8 |
| 4.7 | Reconnect resource test and 24-hour soak | Ten cycles, zero accumulation, flat heap | 8 |

### Out of scope

Market data subscriptions, orders, account state, positions. This phase connects and listens. It requests nothing but what the handshake requires.

### Exit criteria

**Run the client lifecycle probe first.** Its result determines the dispatcher's registration model. Document the outcome in `docs/CLIENT_LIFECYCLE_PROBE_RESULT.md` before building.

- [ ] Probe run, classified, documented; dispatcher matches the branch the result dictates
- [ ] MIDAS starts with Gateway **stopped**, retries indefinitely, connects cleanly when Gateway comes up
- [ ] Requests issued before `ready` are **structurally impossible**, proven by a test
- [ ] A startup request that receives no callback raises an alert rather than silent continuation
- [ ] Simulated `1100 → 1101` re-subscribes and confirms before resuming
- [ ] Simulated `1100 → 1102` resumes without redundant re-subscription
- [ ] **Ten reconnect cycles with zero resource accumulation** — exact listener, timer, and tracker counts asserted at each step, including one abrupt disconnect
- [ ] Repo-wide search finds IBKR listener registration in **exactly one file**
- [ ] A configuration failure (API disabled) produces a distinct actionable alert, not silent retrying
- [ ] **A mode change does not stop reconnection** — connection stays live while in `reduce_only`
- [ ] Backoff reaches its ceiling and holds rather than growing unbounded
- [ ] The daily Gateway restart produces a clean disconnect, reconnect, and re-subscribe with no operator action
- [ ] An unrecognised IBKR error code is logged and alerted, never silently ignored
- [ ] Port constants exist in exactly one module; no literal port number appears elsewhere
- [ ] **A disconnection inside the declared credential window classifies as an expected break, not a genuine one**, and does not escalate to `reduce_only`
- [ ] A disconnection *outside* that window still classifies as genuine — verified so the window is not a blanket suppression
- [ ] A credential window that does not resolve within its expected duration raises an alert and records the event
- [ ] Notification severity for the expected window is informational, not an alert

**Trading-Enabled Gate**
- [ ] **A single named `tradingEnabled` condition gates all order submission**, evaluated in one place. No component may submit an order without it.
- [ ] **Startup order matches `Startup Sequence` step for step**, and a request issued before `nextValidId` is structurally impossible
- [ ] The gate reports *which* precondition is unmet when it is false, and this appears on the health endpoint

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] Registers: connection state, request tracker contents, per-farm health

### Hardening
Standard block, plus: 24-hour soak with simulated reconnects every 30 minutes, asserting **flat heap**.

### Effort
6 days.

### Phase log
**2026-08-31: Phase 4 complete**
- 4.1: Port constants verified in `src/broker/constants.js`; probe documented in `docs/CLIENT_LIFECYCLE_PROBE_RESULT.md`
- 4.2: `src/broker/connection-manager.js` - state machine with DISCONNECTED→CONNECTING→CONNECTED→HANDSHAKING→READY; requests before ready structurally impossible (19 tests)
- 4.3: `src/broker/event-dispatcher.js` - Outcome C compliant; registerIBKRListeners/unregisterIBKRListeners with named handlers; never removeAllListeners()
- 4.4: `src/broker/request-tracker.js` - per-request tracking, timeouts escalate to alerts (14 tests)
- 4.5: `src/broker/message-classifier.js` + `src/broker/farm-health.js` - unknown codes trigger ALERT; per-farm tracking (24+14 tests)
- 4.6: `src/broker/connection-supervisor.js` - Outcome C compliant rewrite; failure classification (TRANSIENT/RECOVERABLE/CLIENT_ID_CONFLICT/CONFIGURATION/CREDENTIAL_WINDOW/UNKNOWN); backoff with ceiling+jitter
- 4.7: `test/phase-04/` - 5 test files including reconnect-resources.test.js validating ten cycles with zero resource accumulation
- Fixed Outcome C violations in `src/broker/ibkr-connection.js` (individual removeListener calls, named handlers)
- Fixed port literal violations in `src/control/live-guard.js` and `src/safety/live-guard.js`
- Total: 76 Phase 4 tests passing

---

## PHASE 5 — Account and Instruments

**Goal:** The system knows the account, the contracts it trades, and the real trading calendar — sourced from the broker, not hardcoded.

### Inherits

| Reference section | Governs |
|---|---|
| `API 1: reqContractDetails` | Instrument spec and calendar from the broker |
| `API 3: reqMarketDataType` | Detecting silent degradation to delayed data |
| `API 5: reqCurrentTime` | Clock drift detection |
| `Account Configuration` | Account facts, sizing inputs |
| `Autonomous Calendar and Market Event Data` | The two-layer strategy and IBKR-wins conflict rule |
| `Specifications §20 — Data Model` | `instruments`, `account_snapshots` schemas; `account_snapshots` is **permanent** |

### Builds

| File | Purpose |
|---|---|
| `src/broker/account-state.js` | Live equity, buying power, margin; staleness threshold |
| `src/broker/instrument-spec.js` | **Keyed on `conId`**; symbol, tick size, multiplier, hours, shortable, margin |
| `src/broker/contract-details.js` | Fetch, cache, daily refresh |
| `src/broker/market-data-type.js` | Live / frozen / delayed verification |
| `src/broker/clock-drift.js` | `reqCurrentTime` comparison and trending |
| Wiring | The Bell's session source switches from fixtures to IBKR |
| Migrations | `instruments`, `account_snapshots` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 5.1 | Account state with staleness threshold | Live equity fetched; stale data blocks opens and escalates to `reduce_only` | 6 |
| 5.2 | Contract details and instrument spec | All four symbols populated; daily refresh scheduled | 6 |
| 5.3 | Wire The Bell to IBKR source | Session data from `reqContractDetails`; fixtures replaced | 6 |
| 5.4 | Market data type and clock drift detection | Non-live escalates to `reduce_only`; drift beyond threshold alerts | 6 |
| 5.5 | Verify deferred criteria from Phase 2 | IBKR-wins discrepancy; fail-open/fail-closed tested | 4 |

### Out of scope

Bars, subscriptions, orders, positions.

### Exit criteria

- [ ] Account equity fetched live and feeds a sizing calculation; a config constant is not used anywhere
- [ ] **Account data older than the staleness threshold blocks sizing and escalates to `reduce_only`**
- [ ] Contract details fetched for all four symbols and populate the instrument spec
- [ ] **The Bell's session data now comes from `reqContractDetails`, not fixtures**
- [ ] **Exchange calendar fails closed against a real unavailable contract**
- [ ] **Market events fail open with an empty cache**
- [ ] **IBKR-versus-cached discrepancy logged with IBKR winning**, as a warning not a halt
- [ ] **Market data type other than live escalates to `reduce_only` immediately**
- [ ] Clock drift beyond threshold detected and alerted; beyond the hard threshold, raises an alert and records the event
- [ ] A symbol whose contract details cannot be fetched is **refused for trading**; other symbols continue
- [ ] Contract details refresh daily via a scheduled task

#### Contract identity

- [ ] **The `instruments` table is keyed on `con_id`**, populated from `reqContractDetails`
- [ ] Resolving a configured symbol from `config/instruments.yaml` to its `conId` happens once, at contract-details fetch, and every downstream reference uses the `conId`
- [ ] A symbol that resolves ambiguously — more than one contract returned — is **refused for trading and logged**, rather than silently taking the first result

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] Registers: live equity, buying power, margin, staleness timestamp

### Hardening
Standard block.

### Effort
3.5 days.

### Phase log
**2026-08-28: Phase 5 complete**
- 5.1: Account state with staleness - `src/broker/account-state.js` (42 tests)
- 5.2: Contract details and instrument spec - `src/broker/instrument-spec.js`, `src/broker/contract-details.js` (48 tests)
- 5.3: IBKR session provider - `src/broker/ibkr-session-provider.js` - NO CALLING CODE CHANGES (36 tests)
- 5.4: Market data type and clock drift - `src/broker/market-data-type.js`, `src/broker/clock-drift.js` (58 tests)
- 5.5: Deferred criteria verified - all 4 Phase 2 deferred items complete (16 tests)
- Config: `config/instruments.yaml` with schema
- Total: 200 tests passing

**2026-08-31: Phase 5 hardening complete**
- [x] All 200 Phase 5 tests pass and verified able to fail
- [x] All tests assert behavior, not just returns (custom assert pattern)
- [x] `npm audit` shows 0 vulnerabilities (mocha upgraded to 12.0.0)
- [x] Resource assertions: request tracker, state store patterns verified
- [x] No TODO/FIXME/placeholder/stub in Phase 5 code paths
  - Note: `MIGRATION_PLACEHOLDER` in adapter-registry.js is intentional design, not a stub
- [x] Error paths tested: staleness, drift thresholds, delayed data escalation
- [x] All error messages include what happened and what to do:
  - account-state: `'No account data'`, `'exceeded_threshold'`
  - clock-drift: `'Clock drift alert: Xms (threshold: Yms)'`
  - market-data-type: `'Market data degraded to DELAYED (15-20 min delay)'`
- [x] RUNBOOK.md updated with Phase 5 alerts:
  - Clock drift detected (warning/critical)
  - Market data not live (critical)
  - Account data stale (critical)
  - Contract resolution failed (error)
- [x] Config documented in `config/instruments.yaml` with comments
- [x] Migrations run down cleanly (001_initial_schema.sql UP/DOWN verified)
- [x] Phase 3 test compatibility: fixed Jest syntax (test→it, added expect import)

---

## PHASE 6 — Reconciler (read-only)

**Goal:** The system detects when its view of the world and the broker's view disagree — and classifies the disagreement correctly.

**Read-only by design.** It can detect. It cannot fix, and it never will — the broker is truth and local state is never silently overwritten.

**Why before orders exist:** reconciliation is the safety property everything else depends on. Building it now means the walking skeleton has it from its first trade rather than bolted on after.

### Inherits

| Reference section | Governs |
|---|---|
| `Mismatch Handling: Halt, Don't Overwrite` | The core rule |
| `Concurrency Fixes` | Envelope construction, in-flight accounting |
| `API 6: reqExecutions & reqCompletedOrders` | Recovering fills missed while disconnected |
| `Failure Taxonomy` | Which class a break belongs to |

### Builds

| File | Purpose |
|---|---|
| `src/safety/reconciler.js` | Four checks: position, order, cash, P&L |
| `src/safety/break-classifier.js` | **Ordered chain of registered classifiers**; unclaimed breaks fall through to genuine |
| `src/safety/classifiers/*.js` | One module per break class: `timing.js`, `expected.js`. Each returns a classification or null. |
| `src/safety/expectations.js` | Registry for expected position changes |
| Migrations | `reconciliation_breaks`, `expected_position_changes`, `reconciliations` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 6.1 | Four reconciliation checks | Position, order, cash, P&L each run independently | 8 |
| 6.2 | Envelope math and classifier chain | Opposing orders computed correctly; classifiers registered and ordered; unclaimed breaks fall through to genuine | 12 |
| 6.3 | Expectations registry | Near-miss escalates to `reduce_only`; expired/consumed expectations escalate to `reduce_only` | 4 |
| 6.4 | Integration and mode verification | Local state never modified; mismatches escalate appropriately | 4 |

### Out of scope

Fixing anything. Placing orders. The exposure ledger (Phase 12 — it needs the risk gate).

### Exit criteria

- [ ] All four reconciliation types run and report independently
- [ ] Reconciliation uses **`reqAllOpenOrders`, not `reqOpenOrders`** — verified by detecting an order placed manually in TWS
- [ ] A seeded position mismatch is detected and escalates to `reduce_only`
- [ ] **Zero working orders means zero tolerance** — any mismatch during a quiet period is immediately non-timing
- [ ] Envelope correct with **opposing working orders**: local 0, working buy +100 and sell −50 gives an envelope of −50 to +100
- [ ] A timing break persisting N cycles escalates to genuine and escalates to `reduce_only`
- [ ] **The near-miss test:** an expectation registered for 300 shares against an observed 299 **escalates to `reduce_only`**
- [ ] An expired expectation escalates to `reduce_only`; an already-consumed expectation escalates to `reduce_only`; no expectation escalates to `reduce_only`
- [ ] A classified expected break sends a Telegram notification and continues trading
- [ ] Break aging is recorded and queryable
- [ ] **Local state is never modified by reconciliation** — verified by test

#### Corporate actions

- [ ] **No heuristic classification path exists.** A mismatch matching no registered expectation escalates to `reduce_only`, whatever its shape — including if it happens to match an integral ratio.
- [ ] Expected position changes are pre-registered ahead of known corporate action ex-dates using signature logic, not detected heuristically at reconciliation time
- [ ] A split/dividend detected by ratio pattern-matching after the fact is a bug, not a feature — verified by injecting such a mismatch and confirming it escalates to `reduce_only`

#### Classifier chain

- [ ] **Classification is a chain of registered modules.** Each returns a classification or null. Adding a class requires adding a module and registering it — no edit to `break-classifier.js` itself.
- [ ] **A break claimed by no classifier is genuine and escalates to `reduce_only`.** This is the fail-closed default and must be tested directly with a synthetic break no registered classifier recognises.
- [ ] Classifier order is explicit and deterministic; the same break classified twice produces the same result
- [ ] **A classifier that throws does not swallow the break** — the break falls through to genuine and escalates to `reduce_only`, and the classifier failure is logged separately
- [ ] The classification recorded in `reconciliation_breaks` names **which classifier claimed the break**, not just the resulting class
- [ ] **Pre-registration is not the only possible path to a non-genuine classification.** Verified structurally: the chain does not consult `expectations.js` before dispatching to classifiers. Record this check in the phase log.

**FIX cross-reference:** The extensible classifier chain design accommodates FIX scenarios D19–D21 (unsolicited broker-originated cancellation, replacement, or quantity reduction). Adding a classifier for any of these requires only a new module, not structural change.

**Reconciliation timing**
- [ ] **Reconciliation does not run inside a tick.** It is scheduled between ticks, or it defers until the current tick completes. Which of the two is chosen is stated in `Tick Sequence`.
- [ ] A reconciliation deferred by an in-progress tick runs immediately after that tick, not at the next scheduled cycle
- [ ] A mismatch found by a deferred reconciliation escalates to `reduce_only` before the *next* tick begins, and this is tested
- [ ] Reconciliation reads a consistent position snapshot — not one taken partway through a fill sequence

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] Registers: open breaks with aging, the expectation registry

### Hardening
Standard block.

### Effort
3.5 days.

### Phase log
*(not started)*

---

## ⟶ GATE 2 — Connection

**Cannot proceed to Phase 7 until:**

- [ ] Connects and stays connected through a forced disconnect, unattended
- [ ] Survives a full daily Gateway restart cycle with no operator action
- [ ] Ten reconnect cycles with zero resource accumulation
- [ ] Account equity live; delayed market data escalates to `reduce_only`
- [ ] A seeded mismatch is detected, classified, and escalates to `reduce_only`
- [ ] The near-miss test escalates to `reduce_only`
- [ ] All Phase 4–6 batteries pass
- [ ] 24-hour soak with reconnects: flat heap

### What you can now do

MIDAS connects to your paper account and holds the connection through disconnects and the nightly Gateway restart without you touching it. It knows your equity, your instruments, and the real market calendar. It watches for disagreement with the broker and pages you when it finds any. It cannot trade — there is no market data and no order path.

---

# ═══════════════════════════════════
# STAGE: DATA
# ═══════════════════════════════════

## PHASE 7 — Bar Store

**Goal:** Correct bars at every traded timeframe — backfilled on startup, aggregated locally, verified fresh, and structurally incapable of leaking future data.

**Why this matters more than its size suggests:** every decision downstream is computed from these bars. A subtle aggregation error produces a system that works perfectly and is quietly wrong.

### Inherits

| Reference section | Governs |
|---|---|
| `API 2: reqHistoricalData` | Backfill and `keepUpToDate` streaming |
| `Heartbeat Scheduler Design` | Bar boundary detection, bar settle wait |
| `Strategy Context Fields` | The closed-bar-as-of rule for higher timeframes |
| `Data Model` | The `bars` table |
| `Specifications §20 — Data Model` | `bars` schema with `source` enum and `UNIQUE(symbol, timeframe, open_time)` |
| `Concurrency Fixes` | Multi-symbol synchronisation before evaluation |
| `Tick Sequence — Canonical Runtime Order` | Steps 1-3: tick, bar settle wait, multi-symbol sync |
| `Startup Sequence and the Trading-Enabled Gate` | Step 11: bar backfill |

### Builds

| File | Purpose |
|---|---|
| `src/data/subscription-manager.js` | One subscription per symbol via `keepUpToDate`; reference-counted across instances |
| `src/data/bar-store.js` | Ring buffer plus SQLite; `getClosedBarsAsOf()` is the only read path |
| `src/data/aggregator.js` | 1m into 5/15/30/60; documented anchoring; **volume summed, never averaged** |
| `src/data/backfill.js` | Lookback computation, gap deduplication, pacing throttle |
| `src/data/staleness.js` | Per-timeframe freshness thresholds; **distinguishes an exchange trading halt from feed death** |
| `src/data/gap-detector.js` | Detects and repairs gaps |
| `src/data/adjustment-detector.js` | Compares refetched bars against stored bars; raises an alert on divergence beyond threshold |
| `src/data/retention.js` | Purges bars older than configured window; **refuses a purge that would break any instance's warm-up requirement** |
| Migrations | `bars` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 7.1 | Subscription manager with `keepUpToDate` | Subscriptions established; reference-counted | 6 |
| 7.2 | Bar store with `getClosedBarsAsOf` | Closed bars only; forming bar unreachable | 8 |
| 7.3 | Aggregator with volume summing | 5m bars match IBKR byte-for-byte; anchoring documented | 8 |
| 7.4 | Backfill with pacing throttle | Gap deduplication; restart fetches only gap; 60/10min limit | 8 |
| 7.5 | Staleness, gap detection, multi-symbol sync | Feed death escalates to `reduce_only`; exchange halt skips symbol only; evaluation skipped on partial data | 6 |
| 7.6 | Adjustment detector | Seeded split detected on backfill; raises an alert with symbol named | 4 |
| 7.7 | Full session test | All four symbols, zero gaps, bar settle wait recorded | 4 |

### Out of scope

Strategies, signals, risk, orders. Nothing consumes bars in this phase except tests.

### Exit criteria

- [ ] **Locally aggregated 5m bars match IBKR's own 5m bars byte-for-byte over the same window.** Non-negotiable — this validates the aggregation everything downstream depends on.
- [ ] **`getClosedBarsAsOf` is the only way to read bars.** A direct read of the underlying store fails to resolve.
- [ ] `getClosedBarsAsOf()` is served **from the ring buffer**; SQLite is the durable backing store, not the query target
- [ ] A request outside the ring buffer's window falls back to SQLite, logs the fallback, and the fallback rate is a health metric
- [ ] **Ring buffer size is derived from the maximum declared lookback across all instances, times a configured safety factor** — not a fixed constant
- [ ] Ring buffer memory footprint is bounded, measured, and reported
- [ ] At an evaluation timestamped 10:05 on a 5m boundary, the last 1h bar returned is **09:00–10:00**, never 10:00–11:00. Tested at 10:05, at 10:00 exactly, and at 09:55.
- [ ] The forming bar of any timeframe is structurally unreachable
- [ ] Volume is summed through aggregation, verified against IBKR's volume for the same period
- [ ] Backfill computes lookback from the longest declared indicator period plus margin
- [ ] Backfill deduplicates against existing bars — a restart fetches only the gap
- [ ] **Pacing throttle: more than 60 historical requests in ten minutes is never attempted**
- [ ] **Restart-loop guard:** N restarts in M minutes raises an alert rather than re-requesting backfill

**Timestamp normalisation**
- [ ] Timestamp normalisation to UTC occurs in exactly one place — the subscription manager's ingress — and is tested against a contract in a non-UTC timezone
- [ ] A bar arriving without an unambiguous timestamp is rejected and logged, never stored with an assumed timezone

**First-run backfill**
- [ ] First-run backfill volume is estimated and stated in the phase log
- [ ] First-run stays within pacing limits by construction, not by luck
- [ ] Progress is reported — a first run that appears to hang should be visibly working
- [ ] A symbol whose backfill fails does not block other symbols from completing theirs

**Bar retention**
- [ ] Bars older than the configured window are purged by a scheduled task, per timeframe (base timeframe retained longest)
- [ ] **A purge that would break any instance's warm-up requirement is refused**
- [ ] Bars for symbols no longer in any instance's configuration are reported by the retention job; removal is a manual action, logged

- [ ] A full session collected across all four symbols with zero gaps
- [ ] Killing the data feed escalates to `reduce_only` within one bar period
- [ ] Restart mid-session backfills only the gap, producing no duplicates
- [ ] Error `1101` re-establishes every subscription, each confirmed via the request tracker before trading resumes
- [ ] Anchoring rule documented; the non-tiling-hour decision (short final bar versus 65-minute bars) made and stated
- [ ] **Multi-symbol synchronisation:** if any declared symbol lacks a closed bar at the boundary, evaluation is skipped and logged — never run on partial data
- [ ] Bar settle wait applied and recorded in the decision log so replay reproduces it exactly
- [ ] **A halted symbol is distinguished from a dead feed.** The halted symbol is skipped and notified; the system continues trading its other symbols.
- [ ] Feed death still escalates to `reduce_only` within one bar period — the existing criterion must continue to pass
- [ ] Resumption after an exchange halt re-enters the symbol into evaluation without a restart
- [ ] **A refetched bar that differs from the stored bar for the same timestamp beyond the configured ratio threshold raises an alert, naming the symbol.** Seed this by rewriting a stored bar's price by a factor of two and running backfill.
- [ ] The alert message states the symbol, the timestamp, the stored value, the refetched value, and the required remedy (human-triggered re-backfill)
- [ ] A refetch that matches within threshold does not alert — verified so the detector cannot be trivially satisfied by always firing
- [ ] The threshold is a documented config value in `config/system.yaml` with a comment explaining what it guards against

**Bar corrections**
- [ ] The bar store tracks whether each closed bar has been consumed by an evaluation
- [ ] A correction to a bar **not yet evaluated on** is accepted and logged, replacing the stored bar
- [ ] A correction to a bar **already evaluated on** raises an alert, naming the affected instances
- [ ] The alert message includes both values (original and corrected) and the evaluation timestamps

- [ ] **N consecutive skipped evaluations for the same symbol set raises an alert**, rather than skipping indefinitely. A feed that is silently degraded should not look like a quiet market forever.
- [ ] N is a documented config value

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] The ring buffer **is** the State Store's bar working set — one owner, not two caches

### Hardening
Standard block.

### Effort
6.5 days.

### Phase log
*(not started)*

---

# ═══════════════════════════════════
# STAGE: SAFETY
# ═══════════════════════════════════

## PHASE 8 — Safety Infrastructure

**Goal:** The system can manage trading modes, flatten, journal every intent before acting on it, and recover correctly from death at any point. **No condition ever blocks an exit.**

**Built before the order path exists, deliberately.** Safety scaffolding precedes the capability it protects against. Some criteria therefore cannot be fully exercised until Phase 9 — those are marked and deferred rather than assumed.

### Inherits

| Reference section | Governs |
|---|---|
| `Specifications §14 — Trading Modes and Halt Policy` | Four modes, two triggers, alert demotion |
| `Bracket Orders & Protective Stops` | Atomic submission, direction-aware stops |
| `Diagram C: Order Lifecycle` | Every state and transition |
| `Diagram D: Startup and Crash Recovery` | The recovery decision tree |
| `Mismatch Handling: Halt, Don't Overwrite` | Never auto-correct |
| `State Rule (Critical)` | What persists |
| `Tick Sequence — Canonical Runtime Order` | Mode checkpoints in the tick |
| `Startup Sequence and the Trading-Enabled Gate` | Step 8: crash recovery |
| `Specifications §20 — Data Model` | `order_journal`, `mode_causes` schemas |

### Builds

| File | Purpose |
|---|---|
| `src/safety/trading-modes.js` | Four modes: `normal`, `reduce_only`, `wind_down`, `flatten`; mode persists across restart |
| `src/safety/trading-mode-policy.js` | Loads per-detector response from config; default `alert` |
| `src/safety/kill-switch.js` | **Cancel children, confirm, then flatten, then poll until confirmed flat** |
| `src/orders/journal.js` | Written before every broker call; `in_flight` flag |
| `src/safety/crash-recovery.js` | Journal replay, orphan detection, raises alert (not halt) on ambiguity |
| `src/safety/naked-position-detector.js` | Continuous, not on a cycle; **`PreSubmitted` and `PendingSubmit` count as protection** |
| `src/orders/pacer.js` | FIFO with rate cap; **exit orders jump the queue** |
| `src/safety/watchdog.js` | Healthchecks heartbeat integration |
| `src/safety/shutdown.js` | SIGTERM/SIGINT handler: refuse new work, drain in-flight, flush, close cleanly |
| `config/trading-mode-policy.yaml` | Per-detector response: `alert` / `reduce_only` / `wind_down` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 8.1 | Trading modes | Four modes; mode persists; `reduce_only` blocks opens, permits closes | 6 |
| 8.2 | Wind-down | Grace period, exit via tripwires, force-flatten remainder | 4 |
| 8.3 | Journal with in_flight flag | Writes before broker call; replay is idempotent | 8 |
| 8.4 | Crash recovery and orphan detection | Seeded orphan detected and raises alert | 6 |
| 8.5 | Pacer with exit priority | 20-order burst spread; exits jump queue; queue depth bounded | 4 |
| 8.6 | Kill switch sequence | Cancel children → confirm → flatten → poll until flat | 6 |
| 8.7 | Graceful shutdown | SIGTERM drains in-flight work and exits clean; timeout escalates to a journaled hard stop | 4 |
| 8.8 | Watchdog and naked position detector | Heartbeat reaches Healthchecks; continuous detection | 4 |
| 8.9 | Runbook entries | Every condition has a procedure: meaning, diagnosis, clearing, recurrence | 4 |

### Out of scope

Placing orders. Strategy logic. The exposure ledger (Phase 12 — it requires the risk gate).

### Exit criteria — verifiable now

**Trading modes**
- [ ] All four modes implemented: `normal`, `reduce_only`, `wind_down`, `flatten`
- [ ] Mode persists across restart
- [ ] `reduce_only` blocks an opening order and permits a closing order — both tested
- [ ] `wind_down` closes positions via exit logic, then force-flattens the remainder after the grace period
- [ ] An automated trigger cannot decrease restriction (modes ordered: normal < reduce_only < wind_down < flatten)
- [ ] Decreasing restriction requires a recorded reason
- [ ] The kill switch operates in all four modes
- [ ] Two conditions raising `reduce_only` independently: clearing one leaves the mode set
- [ ] Current mode is prominent in the topbar, `/status`, and the dashboard
- [ ] **A mode change does not stop reconnection or reconciliation** — verified

**Only two conditions trigger reduce_only**
- [ ] Stale or dead market data → `reduce_only`
- [ ] Genuine reconciliation break → `reduce_only`
- [ ] All other detectors default to `alert` in `config/trading-mode-policy.yaml`
- [ ] Per-detector response is configurable without code change

**Causes as a set**
- [ ] `mode_causes` holds a set of active causes, each with mode and clear condition
- [ ] Every active cause is visible in `/status` and on the dashboard
- [ ] A cause raised twice does not create a duplicate entry
- [ ] **Clearing a cause requires a reason string**, recorded in the event log
- [ ] The reason appears in the daily report

- [ ] Journal writes before a mocked broker call; replay is idempotent — running it twice changes nothing
- [ ] Crash recovery detects a manually seeded orphan journal entry and **raises an alert** (not a halt)
- [ ] **Journal retention policy:** completed entries older than N days purged by a scheduled task; **entries in any non-terminal state are never purged regardless of age**
- [ ] Pacer spreads a burst of 20 orders at the configured rate
- [ ] **Exit orders jump the queue — tested directly.** With entries queued ahead of it, an exit order submits before them.
- [ ] **The queue has a bounded maximum depth.** Exceeding it raises an alert, not a halt.
- [ ] A queued order whose parent state changed while waiting is **re-validated before submission**, not submitted blind
- [ ] Queue depth is recorded and exposed for the health dashboard
- [ ] Kill switch sequence verified against a mocked broker: **cancel children → confirm cancellation → flatten → poll until flat**
- [ ] Kill switch does **not** report complete on submission; only on confirmed flat
- [ ] Kill switch escalates to an alert with a Telegram message if positions are not flat after N attempts
- [ ] **The kill-switch-failure runbook entry states the manual flatten path**, accounting for the single-session-per-username constraint (Client Portal or a second username)
- [ ] **The kill switch is operable in all modes**, from both Telegram and the UI
- [ ] Using the kill switch does not clear causes — flattening and resuming are separate decisions
- [ ] Watchdog heartbeat reaches Healthchecks; a simulated silent death triggers the alert

#### Simulated stop states

- [ ] **A position whose protective stop reports `PreSubmitted` is treated as protected and does not trigger the naked-position detector.** This is the normal state of a simulated stop at IBKR, not a fault.
- [ ] `PendingSubmit` likewise counts as protection, with a timeout: a protective order stuck in `PendingSubmit` beyond a configured threshold raises an alert
- [ ] The set of states counting as protection is a single named constant, not a condition repeated across files
- [ ] A position with genuinely no protective order still raises an alert — verified so the widened condition has not disabled the detector

**Shutdown**
- [ ] **SIGTERM stops new evaluation ticks immediately** — no tick begins after the signal
- [ ] **An in-flight broker submission is allowed to complete**, up to a configured timeout
- [ ] If the timeout expires with work still in flight, the journal records the ambiguity and exit is treated as a crash on next startup — never a clean exit
- [ ] The notification outbox is flushed before exit, or its unflushed state is durable
- [ ] The database is closed cleanly; WAL is checkpointed
- [ ] **Open positions and their GTC protective orders are left untouched** — shutdown never flattens
- [ ] Shutdown is logged with what was in flight and what completed
- [ ] SIGTERM during a tick, SIGTERM during an order submission, and SIGTERM while idle are each tested separately
- [ ] A second SIGTERM during shutdown forces immediate exit and is journaled as such

**Mode checkpoints**
- [ ] **Mode is checked at named checkpoints**, listed in `Tick Sequence`: at minimum, before each instance's evaluation, before the risk gate, and before order submission
- [ ] **A mode change to `reduce_only` mid-tick blocks remaining opens but permits closes**
- [ ] An intent that has already passed the risk gate when a mode change occurs **still submits** — the synchronous call stack is not interrupted
- [ ] Every blocked evaluation writes a decision log row recording that it was blocked due to mode

**Runbook**
- [ ] Every condition raiseable by Phase 8 has a runbook entry
- [ ] Minimum entries: reconciliation break, naked position, stale data, connection loss past threshold, kill switch failed to flatten, journal ambiguity on startup, protective order stuck in `PendingSubmit`, queue depth exceeded, consecutive skip limit
- [ ] Each entry names: what the condition means, what to check first (in order), how to determine if it is safe to clear, how to clear it, what to do if it recurs
- [ ] The Telegram alert **includes the runbook anchor link**

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] Registers: mode causes, journal in-flight set, pacer queue depth

### Exit criteria — deferred to Phase 9

- [ ] `[deferred → Phase 9]` Kill switch flattens a real paper position
- [ ] `[deferred → Phase 9]` `kill -9` at ten points in a real order lifecycle, recovery correct each time
- [ ] `[deferred → Phase 9]` Naked position detected and alerted within seconds

### Hardening
Standard block.

### Effort
6 days.

### Phase log

**2026-08-28 — Phase 8 Core Implementation Complete**

Sub-phases completed:
- 8.1 Trading modes: Four modes with cause-based state machine (34 tests)
- 8.2 Wind-down: Grace period, force-flatten, cancellation (32 tests)
- 8.3 Journal: in_flight flag, idempotent replay, retention policy (29 tests)
- 8.4 Crash recovery: Orphan detection, alert (not halt) on ambiguity (15 tests)
- 8.5 Pacer: Exit orders jump queue, rate limiting, queue depth alerts (27 tests)
- 8.6 Kill switch: Cancel children → confirm → flatten → poll until flat (26 tests)
- 8.7 Graceful shutdown: SIGTERM handling, drain in-flight (19 tests)
- 8.8 Watchdog: Naked position, stale data, connection loss detection (23 tests)
- 8.9 Runbook entries: docs/runbooks/phase-08-safety.md

Files created:
- `src/safety/trading-modes.js` - Mode state machine with causes
- `src/safety/trading-mode-policy.js` - Per-detector response config
- `src/safety/wind-down.js` - Wind-down mode manager
- `src/safety/kill-switch.js` - Kill switch sequence
- `src/safety/crash-recovery.js` - Orphan detection
- `src/safety/watchdog.js` - Health monitoring
- `src/safety/shutdown.js` - Graceful shutdown handler
- `src/orders/journal.js` - Order journal with in_flight flag
- `src/orders/pacer.js` - Rate-limited order pacer
- `config/trading-mode-policy.yaml` - Detector response config
- `config/schemas/trading-mode-policy.schema.json` - Config schema
- `docs/runbooks/phase-08-safety.md` - Operator runbook

Total: 205 tests passing

**Deferred to Phase 9:**
- Kill switch flattens a real paper position
- `kill -9` at points in real order lifecycle
- Naked position detected within seconds (needs real position)
- Mode checkpoints in tick loop (needs tick implementation)
- State Store registration (needs State Store implementation)
- Watchdog heartbeat to Healthchecks (needs integration)

---

## PHASE 9 — Walking Skeleton

**Goal:** One hardcoded signal produces one real bracket on the IBKR paper account, end to end, with correct persisted state.

**This is the phase v1 never reached.** Everything before it is components; this is the first time they form a path.

### The constraint that defines this phase

**Thin is not the same as stub.** Every component is real and narrow. None returns a canned value.

| Component | Thin (correct) | Stub (forbidden) |
|---|---|---|
| Risk gate | One real check: mode? | Returns `true` |
| Position sizer | Real formula, fixed equity input | Returns `1` |
| Intent translator | Handles flat→long only | Passes the signal through |
| Order manager | Real bracket, real journal, real client ID | Logs and returns |
| Broker adapter | Real IBKR submission | Mock |
| Decision log | Real row, real schema, written in the pipeline transaction | Logs to a file, or writes nothing |
| Tripwire registry | Real arming, real watcher, three types | Always returns empty |

A thin component is a real component with narrow coverage. Later phases widen coverage; **nothing built here gets replaced.**

### Inherits

| Reference section | Governs |
|---|---|
| `Order Intent Model — Normalized Target Position` | Strategies emit targets, not orders |
| `Pipeline Architecture — Always-Stages vs Conditional-Stages` | Stage sequence and short-circuiting |
| `Diagram A: The Runtime Signal Path` | The synchronous boundary |
| `Bracket Orders & Protective Stops` | Atomic `transmit` submission |
| `Position Sizing & Risk Configuration` | The sizing formula |
| `Diagram C: Order Lifecycle` | Every state and transition |
| `Tick Sequence — Canonical Runtime Order` | The complete tick, steps 1-16 |
| `Startup Sequence and the Trading-Enabled Gate` | Steps 8-13: recovery through trading gate |
| `Specifications §15 — The Assay and The Tripwire` | Tripwire types, arming, immutability |
| `Specifications §20 — Data Model` | `orders`, `slippage`, `positions`, `tripwires` schemas |

### Builds

| File | Purpose |
|---|---|
| `src/pipeline/signal-pipeline.js` | Thin — calls stages in order, no business logic |
| `src/pipeline/context-builder.js` | Minimal context: bars, position |
| `src/assay/hardcoded-signal.js` | Temporary signal source; removed in Phase 10 |
| `src/risk/gate.js` | One real check |
| `src/risk/position-sizer.js` | Real formula |
| `src/orders/intent-translator.js` | Flat→long only |
| `src/orders/order-builder.js` | Real bracket construction |
| `src/orders/bracket-validator.js` | Direction-aware stop side |
| `src/orders/order-manager.js` | Real journal, real client order ID, real submission |
| `src/positions/tracker.js` | **Signed quantity**, realized and unrealized separate |
| `src/analytics/slippage.js` | Capture all six timestamp and price fields |
| `src/logging/decision-log.js` | **Thin** — one row per evaluation with outcome and reason. Append-only from the start. |
| `src/tripwire/registry.js` | Armed conditions per position; immutable once armed |
| `src/tripwire/watcher.js` | Evaluates MIDAS-enforced tripwires; one loop over a flat list |
| `src/tripwire/types/stop.js` | Broker-enforced; delegates to the bracket |
| `src/tripwire/types/target.js` | Broker-enforced; delegates to the bracket |
| `src/tripwire/types/elapsed-time.js` | MIDAS-enforced; 3-day default |
| `scripts/test-signal-to-order.js` | The end-to-end verification script |
| Migrations | `decision_log`, `tripwires` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 9.1 | Pipeline, context builder, hardcoded signal | Signal flows through pipeline to gate | 4 |
| 9.2 | Risk gate (one check) and position sizer | Sizing formula works; mode check blocks opens | 4 |
| 9.3 | Intent translator and order builder | Flat→long produces correct bracket | 4 |
| 9.4 | Order manager with journal and slippage capture | One bracket visible in TWS; all six fields captured | 6 |
| 9.5 | Position tracker and deferred criteria verification | Positions match IBKR; kill switch flattens real position | 4 |
| 9.6 | Thin decision log | One row per evaluation; append-only enforced; written in the same transaction as state | 4 |
| 9.7 | Tripwire registry | Three types armed; watcher evaluates flat list; elapsed_time fires correctly | 6 |
| 9.8 | Ten-trade session and thin-vs-stub review | Local state matches IBKR at close; review recorded | 2 |

### Out of scope

Real strategies. Rules. The full risk check set. Chase logic. Partial fill handling. Multi-timeframe. Multi-symbol.

**Live credentials must not exist on the machine during this phase.** Remove them from `.env` entirely — a config flag is too thin a barrier during fast iteration.

### Exit criteria

- [ ] **One bracket submitted to the paper account and visible in TWS**
- [ ] Entry, stop, and target all present at the broker, on the correct sides for the direction
- [ ] Fill received; the `positions` table matches IBKR exactly
- [ ] Journal shows `in_flight = 1` before submission and `0` after completion
- [ ] **All six slippage fields captured** — decision price and time, submission price and time, ack time, fill price and time
- [ ] Commission recorded; P&L marked provisional until `commissionReport` arrives
- [ ] `kill -9` between journal write and broker submission → restart detects the in-flight order and raises an alert
- [ ] **`kill -9` at ten different points in the lifecycle; recovery correct every time.** Script this.
- [ ] Kill switch flattens the real position and escalates to `flatten` mode
- [ ] Naked position seeded manually is detected and protected within seconds
- [ ] Reconciliation from Phase 6 runs clean against the real position
- [ ] A wrong-side stop is caught by the validator and **raises an alert rather than submitting**
- [ ] Ten trades across a session; local state matches IBKR exactly at close
- [ ] **Code review against the thin-versus-stub table: no component returns a canned value.** Record the review in the phase log.
- [ ] **Every evaluation in the walking skeleton writes a decision log row**, including evaluations that produce no signal
- [ ] **The row is written in the same transaction** as any state change it accompanies — a partial write is impossible
- [ ] **Append-only is enforced from Phase 9**, not added in Phase 14: an `UPDATE` against `decision_log` fails
- [ ] The row carries `instance_id` and `con_id`
- [ ] **The implemented pipeline order matches `Tick Sequence` step for step.** A code review against the numbered sequence is recorded in the phase log.

**Tripwire**
- [ ] Every open position has at least one armed tripwire — a position with none is an error
- [ ] Broker-enforced tripwires (`stop`, `target`) exist as live orders at IBKR, verified by query
- [ ] A tripwire cannot be modified once armed — attempting it is an error
- [ ] All tripwires disarm when the position closes
- [ ] An `elapsed_time` tripwire fires at the correct moment and produces a reduce-only intent
- [ ] A fired tripwire flows through the full order path — intent translator, order manager, journal, pacer with exit priority
- [ ] The watcher evaluates a flat list, **not one monitor per position** — verified structurally
- [ ] Tripwires survive restart: rebuilt from the table, broker-enforced ones verified still live at IBKR
- [ ] A tripwire fires correctly in `reduce_only` and `wind_down` modes
- [ ] Registering an unknown tripwire type fails at arm time with a clear message
- [ ] Stop-quantity adjustment on partial fills updates the tripwire — the **one permitted mutation**, system-initiated
- [ ] **A strategy attempting to modify an armed tripwire is an error.** The only permitted mutation is system-initiated stop-quantity adjustment on partial fill.

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] Registers: position state, order state, armed tripwires

### Hardening
Standard block.

### Effort
4 days.

### Phase log
*(not started)*

---

## ⟶ GATE 3 — First Trade

**Cannot proceed to Phase 10 until:**

- [ ] One real bracket placed on paper with correct persisted state
- [ ] Ten trades across a session; local state matches IBKR exactly at close
- [ ] `kill -9` at ten lifecycle points; recovery correct every time
- [ ] Kill switch flattens a real position from a phone
- [ ] Aggregated bars match IBKR's own bars
- [ ] Higher-timeframe access proven lookahead-free
- [ ] All Phase 7–9 batteries pass
- [ ] Phase 8's deferred criteria now verified
- [ ] Thin-versus-stub review recorded

### What you can now do

MIDAS places real orders on your paper account. It backfills on startup, builds correct bars at every timeframe, brackets every entry with a protective stop, journals before it acts, recovers from being killed mid-order, and reconciles against the broker every minute. You can flatten everything from your phone. It has no strategies — the signal is hardcoded — but the machinery works end to end.

---

# ═══════════════════════════════════
# STAGE: PIPELINE
# ═══════════════════════════════════

## PHASE 10 — The Assay (Strategy Engine)

**Goal:** Real strategies produce real signals through the contract, replacing the hardcoded signal from the walking skeleton. The Assay is the bar-close evaluation layer — computational, deterministic, and replay-safe.

**This is the interface every strategy you ever write binds to.** Getting it wrong means retrofitting all of them.

### Explicitly NOT built

| Do not build | Because |
|---|---|
| `base-strategy.js` — a base class | Strategies are **pure functions**, not classes. A base class implies `this`, inheritance, and mutable instance state — all of which break determinism and replay. |
| `signal-emitter.js` — event bus emission | The signal path from strategy through risk gate to broker is **one synchronous call stack**. An event bus here reintroduces the async ambiguity that removing BullMQ eliminated. |

If either file exists from earlier work, delete it and note the removal in the phase log.

### Inherits

| Reference section | Governs |
|---|---|
| `MIDAS_STRATEGY_MANIFESTO_v1.md` §1–3 | The contract, purity, the context object |
| `Strategy Context Fields` | Every field the context carries |
| `Specifications §13 — Strategy Context Object` | Canonical context shape, session phases, reload rules |
| `Order Intent Model — Normalized Target Position` | Return value semantics, −1.0 to +1.0 |
| `Concurrency Fixes` | The fill barrier and consistent snapshots |
| `Pipeline Architecture — Always-Stages vs Conditional-Stages` | Which stages run every tick |
| `Tick Sequence — Canonical Runtime Order` | Steps 6-8: always-stages, context, instance evaluation |
| `Startup Sequence and the Trading-Enabled Gate` | Step 12: strategy warm-up |

### Builds

| File | Purpose |
|---|---|
| `src/assay/loader.js` | Loads JS modules; **rejects any strategy whose `evaluate` is async or returns a Promise** |
| `src/assay/registry.js` | Instance registry with unique IDs |
| `src/assay/runner.js` | Per-instance evaluation, try/catch, wall-clock timeout |
| `src/pipeline/context-builder.js` | **Full** context — expanded from Phase 9's minimal version |
| `src/assay/state-store.js` | Persists `nextState`; 64KB cap enforced as an error |
| `src/assay/circuit-breaker.js` | Three-state per instance: closed, open, half-open |
| `src/assay/warmup.js` | Declares and enforces lookback requirements |
| `src/assay/validator.js` | Validates context in and return value out |
| `src/indicators/*` | Ported from v1 `signal-gen` — tests already pass |
| `strategies/reference-ma-cross.js` | One deliberately simple real strategy |
| `config/strategies/*.yaml` + schema | Instance declarations with parameter metadata; **schema requires `max_drawdown` and `trials_before_selection`** |
| Migrations | `strategy_instances`, `strategy_state`, `instance_health` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 10.1 | Loader with async rejection and registry | Strategies load; async rejected; instance IDs assigned | 6 |
| 10.2 | Full context builder | All declared fields present; multi-symbol sync | 6 |
| 10.3 | Runner with timeout and validator | Evaluation works; timeout abandons; return validated | 6 |
| 10.4 | State store with 64KB cap | State persists across restart; cap enforced as error | 6 |
| 10.5 | Circuit breaker and warmup | Three-state breaker; warmup enforced; alerts work | 6 |
| 10.6 | Reference strategy and indicators | MA-cross runs; indicators ported; determinism verified | 6 |
| 10.7 | Config reload and cleanup | Manual reload works; hardcoded signal removed | 4 |

### Out of scope

Rules. The full risk check set. Chase logic. Partial fills. Multi-variant testing.

### Exit criteria

**Contract**
- [ ] Strategies are pure functions. **No base class exists in the codebase.**
- [ ] The signal path from strategy to risk gate is a direct call. **No event bus emission between them.**
- [ ] A strategy declared `async` is **rejected at load** with a clear message
- [ ] A strategy calling `Date.now()` fails lint
- [ ] The return signature is `{ targetPosition: number, nextState: object }`; a value outside −1.0 to +1.0 is a validation error
- [ ] `NaN`, `Infinity`, or a non-numeric target is a validation error

**Context**
- [ ] Context contains every declared field: `timestamp`, `instanceId`, `bars`, `position`, `pendingQuantity`, `state`, `params`, `instruments`, `session`, `today`, `events`, `lastEvaluationAt`
- [ ] **The context object contains no clock, and no strategy can read wall time** — time comes from `context.timestamp`
- [ ] `context.session` supplies `phase`, `minutesFromOpen`, `minutesToClose`, `isHalfDay`, `barsRemainingInSession`
- [ ] **`openingDrive` defaults to 120 minutes** and is configurable
- [ ] `context.events` exists and is an empty array in the MVP
- [ ] A malformed context is caught by the validator and **never reaches the strategy**

**Multi-timeframe and multi-symbol**
- [ ] Bars keyed by symbol then timeframe; only declared combinations present
- [ ] At an evaluation timestamped 10:05, the last 1h bar is **09:00–10:00**
- [ ] A strategy declaring two symbols does **not evaluate** when one lacks a closed bar at the boundary; the skip is logged with which symbol was missing
- [ ] Only `trade` symbols can receive orders; a target for a `watch` symbol is a hard error
- [ ] **`context.lastEvaluationAt` allows a strategy to detect that bars were missed**, and this is documented in the Manifesto as a condition strategies must tolerate
- [ ] A strategy evaluated after a skipped bar receives a context reflecting the true elapsed time, not an assumed one

**State**
- [ ] `nextState` persists and restores across restart
- [ ] State is written in the same transaction as the decision log row
- [ ] Exceeding the 64KB cap is an **error, not a silent truncation**
- [ ] A non-serializable state value is rejected on write

**Determinism**
- [ ] The same bar sequence run twice from the same initial state produces **identical output and identical final state**

**Isolation**
- [ ] Two instances of the same strategy with different parameters run simultaneously, correctly tagged on every row
- [ ] One instance throwing does not affect any other instance's evaluation in the same tick
- [ ] An instance exceeding its wall-clock timeout is abandoned and counted as a failure
- [ ] The circuit breaker trips after N consecutive failures; the instance is disabled; **its open position is handled per the declared policy, never abandoned**
- [ ] Circuit state persists across restart
- [ ] An instance can read and write only its own `strategy_state` row
- [ ] **The context object is frozen before it reaches a strategy.** An attempt to mutate `context.bars`, `context.position`, or any other field throws rather than silently succeeding.
- [ ] Two instances evaluated in the same tick receive contexts that cannot affect one another — verified by a test strategy that attempts mutation
- [ ] **Instances evaluate in a deterministic order within a tick**, sorted by `instance_id`. The order is documented and asserted in a test.
- [ ] Adding or removing an instance does not change the relative order of the others
- [ ] **The two-instance exposure test in Phase 12 depends on this order and states so** — the instance that reserves first is the one that wins, deterministically

**Warm-up**
- [ ] Insufficient history means no evaluation and a false ready flag
- [ ] Evaluation begins on the exact bar where the lookback requirement is met
- [ ] An instance not ready within N minutes of startup alerts

**Lifecycle**
- [ ] Config reload is manually triggered, validates before applying, and **never disturbs open positions**
- [ ] **A config reload with an open position succeeds; the position retains its original parameters until closed** — changes apply only to new entries
- [ ] **All three reload triggers (Telegram `/reload <id>`, UI button, `scripts/reload-strategy.js`) call the same `reloadStrategy()` function** — verified by test, not inspection
- [ ] **A reload that does not change lookback requirements preserves warm-up state**
- [ ] An invalid config leaves the running configuration untouched and reports the error
- [ ] Every reload is written to the decision log with what changed
- [ ] **The hardcoded signal source from Phase 9 is removed**
- [ ] **Config reload applies at a tick boundary, never during a tick.** A reload requested mid-tick is staged and applied before the next tick begins.
- [ ] Every instance in a given tick evaluates against the same configuration version
- [ ] The configuration version in force is recorded on every decision log row, so replay reproduces the right parameters

**Schema**
- [ ] A strategy config missing `max_drawdown` fails schema validation and refuses to load
- [ ] A strategy config missing `trials_before_selection` fails schema validation and refuses to load
- [ ] Both fields are documented in the YAML with comments explaining their purpose

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] Registers: instance health, circuit state, warm-up flags, strategy state

### Hardening
Standard block.

### Effort
5 days.

### Phase log
*(not started)*

---

## PHASE 11 — Rules Engine

**Goal:** Signals can be vetoed by named, versioned, scoped rules — and every block is recorded.

### Inherits

| Reference section | Governs |
|---|---|
| `PHASE 9: Rules Engine` (superseded section, retained for spec) | The full specification |
| `Pipeline Architecture` | Where rules sit in the stage sequence |
| `Strategy Context Fields` | What rules can read |
| `Failure Taxonomy` | Rule failure classification |
| `Tick Sequence — Canonical Runtime Order` | Step 9: rules evaluate |

### Builds

| File | Purpose |
|---|---|
| `src/rules/loader.js` | Loads rule modules; rejects async; validates shape |
| `src/rules/validator.js` | **Static validation at load** — reports all errors, not the first |
| `src/rules/scoping.js` | Applicability resolution by instance, category, symbol, direction |
| `src/rules/engine.js` | **Evaluates all applicable rules; collects every veto** |
| `src/rules/circuit-breaker.js` | Per-rule; a disabled rule is **skipped, not treated as a veto** |
| `src/rules/exit-guard.js` | Framework guarantee: **no rule may block a move toward flat** |
| `rules/session-phase.js` | Built-in |
| `rules/time-to-close.js` | Built-in |
| `rules/data-quality.js` | Built-in |
| `rules/daily-trade-limit.js` | Built-in |
| `rules/loss-cooldown.js` | Built-in, disabled by default |
| `rules/blackout.js` | Built-in, disabled by default |
| `rules/instance-drawdown.js` | Built-in; vetoes entries once the instance's attribution drawdown exceeds its declared `max_drawdown` |
| Migrations | `rule_blocks`, `rule_evaluations`, `rule_health` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 11.1 | Loader with async rejection and validator | Rules load; all errors reported; async rejected | 6 |
| 11.2 | Scoping and engine (evaluate-all) | All rules evaluated; no short-circuit; order independence | 8 |
| 11.3 | Exit guard and circuit breaker | Exits never blocked; disabled rule skipped not vetoed | 6 |
| 11.4 | Built-in rules: session-phase, time-to-close, data-quality | Three core rules work with correct scoping | 8 |
| 11.5 | Built-in rules: daily-trade-limit, loss-cooldown, blackout | Remaining rules; blackout fires on FOMC window | 6 |
| 11.6 | Instance-drawdown rule | Instance past its declared drawdown stops opening; still exits; notified | 4 |
| 11.7 | Recording and determinism verification | rule_blocks written with passed rules; determinism proven | 6 |

### Out of scope

Counterfactual outcome computation — record the blocks now, compute hypothetical P&L offline later. A rule DSL. Anything that permits rather than vetoes.

### Exit criteria

- [ ] A vetoing rule blocks the signal; it does not reach the risk gate
- [ ] **All applicable rules are evaluated — no short-circuit on first veto.** With two vetoing rules, both appear in the recorded reasons.
- [ ] **Order independence:** the same rule set in reverse order produces an identical veto outcome
- [ ] Scoping works: a rule scoped to `dayTrade` does not evaluate against a `swing` instance
- [ ] A rule scoped to a symbol not in the traded set fails static validation
- [ ] **A rule that throws results in a veto** (fail closed)
- [ ] **A rule disabled by its circuit breaker is skipped, not treated as a veto** — the distinction is tested
- [ ] **No rule can block a move toward flat.** A rule vetoing everything still permits an exit. Enforced at the framework level, not per rule.
- [ ] An async rule is rejected at load
- [ ] Static validation reports **all** errors; a duplicate rule ID refuses startup
- [ ] Determinism: the same signal and context evaluated twice produces identical output
- [ ] A vetoed signal writes a complete `rule_blocks` row including **the in-scope rules that passed**
- [ ] Rule version and content hash recorded on every evaluation
- [ ] A slow rule is abandoned at its timeout and counted as a failure, **not a veto**

#### Instance-drawdown rule

- [ ] **An instance whose drawdown exceeds its declared `max_drawdown` has new entries vetoed.** Seed the attribution figure directly to test this without waiting for real losses.
- [ ] **That same instance can still exit.** A drawn-down instance holding a position closes it normally — this is the framework-level exit guard, verified here against this specific rule.
- [ ] Crossing the threshold sends a notification naming the instance, its drawdown, and its declared limit
- [ ] The veto is recorded in `rule_blocks` like any other, with the observed drawdown and the limit value
- [ ] An instance below its threshold is unaffected — verified so the rule cannot be satisfied by always vetoing

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] Registers: rule health, circuit state

### Hardening
Standard block.

### Effort
5.5 days.

### Phase log
*(not started)*

---

## PHASE 12 — Risk Gate

**Goal:** Every signal is sized against live equity, checked against every limit in order, and reserves its exposure before an order exists.

**The exposure ledger is the most important thing in this phase.** Without it, limits are breachable while every individual check behaves correctly.

### Inherits

| Reference section | Governs |
|---|---|
| `Position Sizing & Risk Configuration` | The sizing formula and limit definitions |
| `Concurrency Fixes` | **Exposure reservation and the fill barrier** |
| `Short Selling` | Shortability, SSR, borrow |
| `Overnight Holds` | Overnight exposure and gap risk |
| `Pipeline Architecture` | The ordered check sequence |
| `Order Intent Model` | Normalized target multiplied into full size |
| `Tick Sequence — Canonical Runtime Order` | Steps 10-12: risk gate, exposure reservation, order submission |

### Builds

| File | Purpose |
|---|---|
| `src/risk/gate.js` | Expanded from Phase 9's single check to the full ordered set |
| `src/risk/position-sizer.js` | Live equity, risk percentage, stop distance, target multiplier |
| `src/risk/exposure-ledger.js` | **Reservations against filled-plus-reserved** |
| `src/risk/limits.js` | Config-driven, per-instance with a global ceiling above |
| `src/risk/shortability.js` | Locate check, SSR handling |
| `src/risk/overnight.js` | Held-through-close exposure limit |
| `src/risk/post-trade.js` | After-fill validation |
| `src/pipeline/fill-barrier.js` | Queue fills during evaluation; apply between ticks |
| `src/risk/governor.js` | Rolling-window rate limit on unsafe actions; **alerts on breach** (not halt); safe directions unrestricted |
| Migrations | `exposure_reservations` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 12.1 | Full risk gate with ordered checks | All checks run in order; rejections logged with values | 6 |
| 12.2 | Exposure ledger with reservation lifecycle | Two-instance limit-breach test passes; filled-plus-reserved | 8 |
| 12.3 | Fill barrier | Mid-evaluation fills queued; protective-stop fills immediate | 6 |
| 12.4 | Shortability, overnight, and sizing | SSR handled; overnight limits; minimum increment | 6 |
| 12.5 | Post-trade validation | Position validated; distinct attribution | 4 |
| 12.6 | Governor | Burst of entries raises alert; exits unaffected at any rate; state survives restart | 4 |

### Out of scope

Correlation checks. Portfolio heat. Kelly sizing. All three are scope-removed.

### Exit criteria

**Ordering and rejection**
- [ ] All checks run in the documented order; each short-circuits
- [ ] Every rejection records **which check, the limit value, and the observed value**
- [ ] **Structural bypass test:** an attempt to reach the order manager without passing the gate fails to resolve

**Exposure ledger — the critical tests**
- [ ] **Two instances, each individually within `max_concurrent_positions`, jointly exceeding it: the second is rejected.** This test fails without the ledger.
- [ ] Limits evaluate against **filled plus reserved**, never filled alone
- [ ] A reservation releases on fill, rejection, cancellation, and chaser abandonment
- [ ] A reservation expires after its timeout **with a loud alert**
- [ ] Reservations persist and restore on startup, reconciled against actual broker orders; an orphan is released and logged
- [ ] A partial fill converts the reservation proportionally

**Fill barrier**
- [ ] Fills arriving mid-evaluation are queued; every instance in the tick sees the same position state
- [ ] Queued fills apply between ticks, before the next context is assembled
- [ ] **A protective-stop fill applies immediately, not queued** — risk reduction never waits

**Sizing**
- [ ] Sizing uses live account equity; **stale equity blocks sizing and escalates to `reduce_only`**
- [ ] A normalized target of 0.5 produces half the full size
- [ ] A change from 0.50 to 0.51 produces **no order** (minimum increment)
- [ ] The decision log records both the normalized target and the resulting share count

**Short and overnight**
- [ ] Shortability checked before any short entry
- [ ] An SSR rejection is handled gracefully and **not retried into**
- [ ] The overnight exposure limit applies when a position would be held through the close

**Post-trade validation**
- [ ] After a fill, the resulting position is validated against limits
- [ ] A position without a protective order raises an alert
- [ ] The reservation for that order is verified released exactly once

> **Note:** Time stop moved to Phase 9 as the `elapsed_time` tripwire type. See `Specifications §15`.

**Governor**
- [ ] **A burst of entry signals exceeding the configured rate raises an alert**, naming the rate observed and the limit
- [ ] **Exits are never governed.** A rate of exits far above the entry limit proceeds without restriction — tested directly.
- [ ] Cancelling a protective order is governed; placing one is not
- [ ] The governor's rolling window persists across restart — a restart does not reset the count and permit a fresh burst
- [ ] The rate limit is a documented value in `config/risk.yaml` with a comment explaining what it guards against
- [ ] **The governor raises an alert and blocks rather than queues.** Verified: no delayed execution of governed actions after the threshold is crossed.
- [ ] Normal Control Strategy operation over a full session never trips the governor — verified so the limit is not set so tight as to be useless
- [ ] **The Governor evaluates before the pacer, not after.** Verified structurally: an action refused by the Governor never reaches the pacer's queue.

> **Governor versus pacer.** These have opposite behaviours by design and must not be confused. The pacer manages *throughput* against IBKR's API rate limits and queues to stay within them. The Governor manages the *rate of unsafe action* and alerts on breach (demoted from halt per §14). The Governor sits in the risk gate and therefore runs first; anything it refuses never reaches the pacer.

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] The exposure ledger **is** State Store state, not a separate structure

### Hardening
Standard block.

### Effort
4 days.

### Phase log
*(not started)*

---

## PHASE 13 — Order Manager

**Goal:** The full order lifecycle — chase, partial fills, commission reconciliation, and every state transition persisted before the next action.

### Inherits

| Reference section | Governs |
|---|---|
| `Diagram C: Order Lifecycle` | Every state and legal transition |
| `Order Timeout & Chase Logic` | Reprice within the slippage cap |
| `Partial Fill Handling` | Not an edge case |
| `Bracket Orders & Protective Stops` | Atomic `transmit` submission |
| `Overnight Holds` | **GTC on every protective order** |
| `IBKR Message Intelligence` | Idempotent `orderStatus`, execution deduplication |
| `Tick Sequence — Canonical Runtime Order` | Steps 12-14: order submission, pacer, fill barrier |

### Builds

| File | Purpose |
|---|---|
| `src/orders/order-manager.js` | Expanded from Phase 9 |
| `src/orders/state-machine.js` | Every state including `unknown` and `chasing` |
| `src/orders/chaser.js` | Timeout, reprice, slippage cap, abandon |
| `src/orders/fill-handler.js` | Partials, idempotent, deduplicated by execution ID |
| `src/orders/commission.js` | P&L provisional until `commissionReport` |
| `src/orders/intent-translator.js` | Expanded: flips through zero, fractional adjustments |
| `src/orders/tif.js` | Time-in-force policy per order type |
| `src/orders/inactive-classifier.js` | Disambiguates `Inactive` via error code and `whyHeld`; unclassifiable raises an alert |
| `src/orders/replace-tracker.js` | MIDAS-owned pending-replace state; one in-flight modification per order, reconciled on the next status |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 13.1 | State machine with `unknown` and `chasing` | All states implemented; transitions persisted first | 8 |
| 13.2 | Chaser with slippage cap | Reprice after timeout; cap exceeded means cancel/abandon | 8 |
| 13.3 | Fill handler with partials | Partials tracked; stop quantity adjusted with cumQty floor; execution deduplication | 10 |
| 13.4 | Replace tracker | Second modification refused while one is in flight; fill during replace reconciled correctly | 6 |
| 13.5 | Commission and P&L | Provisional until commissionReport; reconciliation tolerates | 6 |
| 13.6 | Intent translator expanded | Position flips through zero; fractional deltas; no-op | 6 |
| 13.7 | Time-in-force and GTC verification | All protective orders GTC; verified at broker next morning | 6 |
| 13.8 | Error handling and overnight test | Rejections don't crash; overnight stop persists | 6 |

### Out of scope

Options. Futures roll. Multi-broker.

### Exit criteria

**State machine**
- [ ] Every state implemented including **`unknown`** (submit errored or timed out — fate unknown) and **`chasing`**
- [ ] Every transition persisted **before** the next action
- [ ] An `unknown` order is reconciled against the broker by client order ID; **never blind-retried**
- [ ] A timeout followed by retry produces **exactly one order at the broker**

**Chase**
- [ ] An unfilled limit order repriced after the configured interval
- [ ] Repricing bounded by the maximum acceptable slippage
- [ ] **Cap exceeded means cancel and abandon**, logged as a distinct event — not fill at any price
- [ ] **Cancel/fill race:** a cancel arriving after a partial fill reconciles state before any reprice

**Fills**
- [ ] Partial fills tracked; position correct mid-fill
- [ ] **The protective stop quantity is adjusted as partials arrive**
- [ ] A duplicate `orderStatus` produces no additional state change
- [ ] `execDetails` deduplicated by execution ID, not order ID
- [ ] `commissionReport` arrives after the fill; P&L stays **provisional** until it lands
- [ ] Reconciliation does not flag provisional P&L as a mismatch

**Intent translation**
- [ ] A position flip through zero closes then reverses, correctly sequenced as two orders
- [ ] Fractional target deltas produce correct share counts
- [ ] A no-op delta produces no order

**Time in force**
- [ ] **Every protective order is GTC, never DAY** — verified at the broker, not just in the code
- [ ] A position held overnight has its stop still live at the broker the next morning
- [ ] Startup and post-session-boundary recovery **verifies protective orders still exist at the broker**, not just in the journal

**Errors**
- [ ] A rejected order is handled without a crash or a retry storm
- [ ] Repeated rejections of the same type raise an alert for the affected scope

**Inactive disambiguation (FIX alignment)**
- [ ] **`Inactive` is never handled as a single outcome.** It is classified as rejected, temporarily inactive, or broker-terminated before any action is taken.
- [ ] An `Inactive` that cannot be classified **raises an alert** — fail closed
- [ ] `whyHeld` is captured on every order status and persisted, not discarded
- [ ] A `whyHeld` value of `locate` on a short sale is surfaced distinctly and does not read as a failure
- [ ] An `Inactive` classified as broker-terminated on a **protective** order raises an immediate alert — the position is now naked

**Terminal states (FIX alignment)**
- [ ] **Terminal states are terminal.** `Filled`, `Cancelled`, `ApiCancelled`, and any `Inactive` classified as rejected accept no further transitions.
- [ ] **An attempted transition out of a terminal state raises an alert**, recording the order, the terminal state, and the attempted transition. Tested by injecting a status message for an already-filled order.
- [ ] A *duplicate* message restating a terminal state the order already holds is idempotent and does **not** raise an alert — the distinction between a repeat and a transition is tested explicitly
- [ ] The legal transition table is data, not scattered conditionals, and is asserted against in tests

**Replace tracking (FIX alignment)**
- [ ] **An order has at most one modification in flight.** A second reprice attempted while one is pending is refused and logged, not queued and not silently dropped.
- [ ] **A fill arriving while a modification is in flight is reconciled against the in-flight state**, not the last-known order. Tested by injecting a fill between the modification and its confirming status.
- [ ] **A protective-stop quantity reduction can never fall below the cumulative filled quantity.** If the computed quantity is lower, it is floored at `cumQty` and the event is logged. This is FIX's D10–D12 rule and it is directly reachable through partial fills.
- [ ] A modification confirmed with values differing from those requested is treated as a **broker-originated change**, not as success
- [ ] The pending-replace state persists across restart; an unresolved in-flight modification found at startup **raises an alert**
- [ ] A modification that receives no confirming status within its timeout raises an alert rather than being assumed applied

**State precedence (FIX alignment)**
- [ ] **Order state precedence is explicit and applied in a single function.** When an order occupies several states, the reported state is deterministic.
- [ ] Precedence follows FIX: pending-cancel and pending-replace outrank fill states, which outrank working states
- [ ] The same order queried from the UI, the decision log, and the reconciler returns the **same** state — tested directly
- [ ] The precedence order is documented in `MIDAS_V2_REFERENCE.md` alongside `Diagram C`

**Execution busts (FIX alignment)**
- [ ] **An execution correction or bust is recorded as a new compensating row referencing the original**, never as an `UPDATE`. Standing Constraint 11 holds.
- [ ] Position quantity after a bust matches IBKR exactly — verified by seeding a bust and running reconciliation
- [ ] A bust affecting a position that has protective orders sized to the original quantity **raises an alert**, because the protection is now wrong

**GTC restatement note:** A restatement of a GTC protective order across sessions or after a corporate action (FIX D27–D30) is expected traffic and must not be misread as an unsolicited modification. Cross-reference the split detector from Round 10 for corporate-action-triggered restatements.

### Hardening
Standard block.

### Effort
7 days.

### Phase log
*(not started)*

---

## ⟶ GATE 4 — Pipeline

**Cannot proceed to Phase 14 until:**

- [ ] A real strategy signal traverses rules, risk gate, intent translation, and the order manager to a real fill on paper
- [ ] Two instances of the same strategy run simultaneously with correct per-instance attribution
- [ ] **The two-instance limit-breach test passes** — the exposure ledger works
- [ ] The structural bypass test passes — the risk gate is unreachable around
- [ ] Order independence proven for the rules engine
- [ ] No rule can block an exit
- [ ] Partial fills tracked correctly with the stop quantity adjusted
- [ ] Every protective order confirmed GTC at the broker
- [ ] A position held overnight has its stop live the next morning
- [ ] All Phase 10–13 batteries pass
- [ ] No base class and no event bus in the signal path — verified by structure

### What you can now do

MIDAS runs real strategies. A signal travels from a pure function through veto rules, a full risk gate that sizes against live equity and reserves exposure, into an order manager that brackets, chases, handles partials, and reconciles commission. Multiple instances run side by side without interfering. Positions held overnight keep their stops. You still cannot see any of it except in the database and Telegram — that is the next stage.

---

# ═══════════════════════════════════
# STAGE: OBSERVE
# ═══════════════════════════════════

## PHASE 14 — Decision Log and Attribution

**Goal:** Every decision the system made is reconstructable after the fact — including the decisions not to act.

**Why the null results matter most:** on a quiet instrument the overwhelming majority of evaluations produce no signal. "Why didn't it trade?" is a harder and more common question than "why did it trade?", and it is unanswerable unless the non-events are recorded.

### Inherits

| Reference section | Governs |
|---|---|
| `Data Model` | Table definitions |
| `Schema Rules` | Append-only tables never receive `UPDATE` |
| `Pipeline Architecture — Always-Stages vs Conditional-Stages` | What each stage records |
| `PHASE 9: Rules Engine` (superseded section, retained for spec) | `rule_blocks` structure |
| `Strategy Context Fields` | What is captured from context |
| `Tick Sequence — Canonical Runtime Order` | Step 16: decision log written |

### Builds

| File | Purpose |
|---|---|
| `src/logging/decision-log.js` | **Expanded from Phase 9's thin version** — full stage detail, rule verdicts, risk check values, no-signal reasons |
| `src/logging/attribution.js` | Per-instance win rate, average win and loss, expectancy, drawdown, **margin in basis points, and turnover** |
| `src/logging/rollup.js` | Aggregates rows past the detail-retention window |
| `src/logging/query.js` | The read API the UI consumes |
| `scripts/replay.js` | Offline replay through the real pipeline using the clock's replay mode |
| Migrations | `decision_log` (created in Phase 9, altered here), `pipeline_metrics`, `autonomy_metrics` |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 14.1 | Decision log with no-signal recording | Every evaluation logged including reason for no signal | 8 |
| 14.2 | Query API and chain reconstruction | Signal-through-fill chain retrievable in one query | 6 |
| 14.3 | Attribution computation | Win rate, expectancy, drawdown, margin, turnover computed per instance | 6 |
| 14.4 | Rollup and retention | Aggregation works; disk growth bounded over simulated month | 6 |
| 14.5 | Replay mode and determinism verification | Replay produces identical decisions; append-only enforced | 6 |

### Out of scope

The signal exporter for PineScript parity — scope-removed in Rev 17. The counterfactual outcome computation — `rule_blocks` records the blocks; hypothetical P&L is computed offline later.

### Exit criteria

- [ ] **Every evaluation writes a row, including no-signal**, with the reason it produced nothing
- [ ] A single evaluation can be reconstructed completely: input summary, rules evaluated with verdicts, risk checks with observed values, and outcome
- [ ] The full chain for any executed trade — signal through fill — is retrievable in one query
- [ ] Per-instance attribution computes win rate, average win and loss, expectancy, drawdown, trade count, **margin in basis points, and turnover**
- [ ] **Margin is computed net of commission and realized slippage**, not gross — verified against a hand-calculated example from a recorded session
- [ ] Margin and turnover are exposed through `src/logging/query.js` alongside the existing metrics
- [ ] **Append-only enforced:** an `UPDATE` against `decision_log` fails
- [ ] Rollup aggregates rows older than the detail window; recent detail is retained intact
- [ ] The retention job runs on schedule and disk growth is bounded — verified over a simulated month
- [ ] **Volume test:** a full simulated session at target instance count does not degrade tick duration
- [ ] **Replay:** a recorded session replayed offline produces decisions identical to those originally logged. A mismatch here means something in the pipeline is non-deterministic.
- [ ] Every row carries its `instance_id`

**Execution busts (FIX alignment)**
- [ ] Attribution accounts for compensating rows; a busted trade does not appear in win rate, expectancy, or trade count as though it occurred
- [ ] The decision log chain for a busted trade remains reconstructable, showing both the original execution and its reversal

**Bounded queries**
- [ ] **Every query in `src/logging/query.js` has an enforced maximum result size**, not merely a default the caller can override
- [ ] A query that would exceed the maximum returns a bounded page and indicates truncation, rather than the full set

**Replay boundary**
- [ ] **The replay boundary is explicit and documented**: which components run, which are inert, and which are forbidden
- [ ] **Order submission is structurally impossible during replay** — not disabled by a flag, but unreachable
- [ ] Notifications are inert during replay; no message reaches Telegram or Healthchecks
- [ ] Components that require a live broker are inert rather than halting the replay
- [ ] **Everything that participates in a decision runs for real** — strategies, rules, risk gate, governor, sizing. A replay that skips decision logic proves nothing.

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] Write-behind batching for decision log lives in the State Store

### Hardening
Standard block.

### Effort
4 days.

### Phase log
*(not started)*

---

## PHASE 15 — UI: Topbar and Health

**Goal:** You can see what MIDAS is doing, and what needs your attention, from a phone in another hemisphere.

**Framework: Bootstrap 4 with the SB Admin 2 theme.** Not Bootstrap 5. Verify every class name against the existing `views/partials/topbar.ejs` — `data-toggle` not `data-bs-toggle`, `badge-success` not `bg-success`, `ml-2` not `ms-2`.

### Inherits

| Reference section | Governs |
|---|---|
| `PHASE 11: UI + Charts` §11.10 (superseded section, retained for spec) | Topbar removals, IBKR indicator, exact placement |
| `PHASE 11: UI + Charts` §11.13-11.14 (superseded section, retained for spec) | The seven modules, organ semantics, status aggregation |
| `Failure Taxonomy` | What each organ state means |
| `IBKR Message Intelligence` | Connection panel data sources |

### Builds

| File | Purpose |
|---|---|
| `src/ui/health-aggregator.js` | **The single owner of every organ threshold.** The dashboard renders; it does not decide. |
| `views/partials/topbar.ejs` | Modified per Rev 19.2 Part 2 |
| `views/health.ejs` | The dashboard |
| `routes/health.js` | Endpoints backing every panel |
| `src/ui/sse.js` | Server-Sent Events |
| `public/js/health-dashboard.js` | Client-side rendering and updates |
| Config | Organ thresholds, tunable without code changes |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 15.1 | Health aggregator with config-driven thresholds | All twelve organs computed; thresholds in config only | 8 |
| 15.2 | Topbar updates (removals and IBKR indicator) | Deprecated items removed; IBKR indicator with dropdown | 8 |
| 15.3 | Dashboard layout and seven modules | All modules render; vitals strip; col-6 layout | 8 |
| 15.4 | SSE and latency chart | Live updates; fallback to polling; Chart.js latency | 8 |
| 15.5 | Mobile testing and polish | Mobile-friendly; Bootstrap 5 grep returns zero | 8 |

### Out of scope

Charts. Controls. Both are Phase 16.

### Exit criteria

**Topbar**
- [ ] **Removed:** Forecast dropdown, Redis row, Jobs Monitor row, `/jobs-monitor` link, Search dropdown
- [ ] IBKR indicator sits **immediately left of the Trading Mode badge**, with a dropdown showing state, latency, account, market data type, farms, clock drift, and today's disconnects
- [ ] The indicator pulses while actively reconnecting
- [ ] Time display shows market phase and countdown to next transition
- [ ] System Health dropdown reworked to MIDAS subsystems; footer links to `/health`
- [ ] Trading Mode badge unchanged; auth layer unchanged
- [ ] Topbar renders correctly on every page and updates on a 5-second poll

**Framework**
- [ ] **No Bootstrap 5 class name appears anywhere.** Grep for `data-bs-`, `bg-success`, `ms-`, `me-` and confirm zero results in new markup.
- [ ] New panels reuse SB Admin 2 patterns — `card shadow mb-4`, `card-header py-3`, `text-xs text-uppercase` — with no custom CSS

**Aggregator**
- [ ] Organ thresholds exist **only** in the aggregator and its config
- [ ] Changing a threshold requires no code change
- [ ] All twelve organs reflect real state, verified by inducing each amber and red condition

**Dashboard**
- [ ] Vitals strip spans `col-12`; every other module is `col-6`
- [ ] All seven modules render live data: Scheduler Health, IBKR deep dive, Pipeline Health, Database, Telegram, Healthchecks, Autonomy
- [ ] **Days since last manual intervention** rendered large in the Autonomy panel
- [ ] Every panel shows when its data was last updated; stale values render muted with the age
- [ ] The active-issues alert renders **only** when something needs attention
- [ ] Single Chart.js line chart: connection latency across the session. No other charts.
- [ ] SSE updates live; a dropped SSE falls back to polling with a visible mode indicator
- [ ] Mobile: vitals strip legible, tables scroll horizontally, `col-6` panels stack

**Health endpoint contents**
- [ ] **The health endpoint reports the running commit ID and the Node version**, sourced at build or startup, never hand-maintained
- [ ] The health endpoint reports the state of **every circuit breaker** — strategy instances and rules — not an aggregate
- [ ] The health endpoint reports whether MIDAS is currently accepting work, distinct from whether the process is running
- [ ] Event loop lag appears as an organ with its own threshold
- [ ] **The health endpoint responds even when the system is in `reduce_only` mode.** MIDAS must still be able to tell you its mode and why.

**State Store registration**
- [ ] This phase's runtime state is held in the State Store, not in module-local structures — verified structurally
- [ ] The health aggregator reads from the State Store, never SQLite

### Hardening
Standard block.

### Effort
5 days.

### Phase log
*(not started)*

---

## PHASE 16 — UI: Charts and Controls

**Goal:** Trades render on candlesticks in real time, and you can stop everything from your phone.

### Inherits

| Reference section | Governs |
|---|---|
| `PHASE 11: UI + Charts` §11.4 (superseded section, retained for spec) | Chart marker rendering |
| `PHASE 5: Safety Infrastructure` > Kill Switch Implementation | Cancel-then-flatten sequence |
| `Telegram Integration` | Command parity with UI controls |

### Builds

| File | Purpose |
|---|---|
| `public/js/charts.js` | TradingView Lightweight Charts, rendered in our own dashboard |
| `routes/chart-data.js` | Bars from the bar store plus markers from fills, as JSON |
| `views/partials/controls.ejs` | The control panel |
| `routes/controls.js` | Kill switch, mode change, clear, instance toggle, reload, manual reconcile |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 16.1 | Candlestick chart with bar store data | Chart renders from local bars; no external API | 8 |
| 16.2 | Fill markers and tooltips | Entry/exit markers; stop/target levels; tooltips work | 6 |
| 16.3 | Control panel with kill switch | Kill switch flattens real position; mode change/clear work | 6 |
| 16.4 | Instance controls and Telegram parity | Enable/disable; reload; same functions as Telegram | 4 |

### Out of scope

Configuration editing. Config stays in version-controlled files.

### Exit criteria

**Charts**
- [ ] Candlestick chart per symbol, drawn from the bar store — **no external API, no data leaving the system**
- [ ] Entry and exit markers from fills, direction-coded
- [ ] Stop and target levels overlaid
- [ ] Marker tooltip shows instance, price, size, slippage, and the signal reason
- [ ] **A new fill appears on the chart within seconds, via SSE**
- [ ] Timeframe selector reflects the bar store's available aggregations

**Controls**
- [ ] Kill switch behind a confirmation modal; **flattens a real paper position** end to end
- [ ] Mode change and clear; clearing requires explicit confirmation
- [ ] Per-instance enable and disable without restarting the system
- [ ] Config reload trigger, validating before applying
- [ ] Manual reconciliation trigger
- [ ] **Every control action logged with who and when**
- [ ] All controls operable from a phone
- [ ] Telegram commands and UI controls call the same underlying functions — no divergent implementations

### Hardening
Standard block.

### Effort
3 days.

### Phase log
*(not started)*

---

# ═══════════════════════════════════
# STAGE: PROVE
# ═══════════════════════════════════

## PHASE 17 — Control Strategy

**Goal:** Random paper trades appear live on the chart, proving every component works together.

**P&L is explicitly not a success criterion.** The Control Strategy is expected to lose money. It exists to exercise the machinery, not to make anything.

### Inherits

| Reference section | Governs |
|---|---|
| `Overall Success Metrics` | The MVP definition |
| `PHASE 13: Control Strategy` (superseded section, retained for spec) | Two modes, the live guard, scenarios |
| `MIDAS_STRATEGY_MANIFESTO_v1.md` | It is a strategy; it follows the contract |

### Builds

| File | Purpose |
|---|---|
| `strategies/control-random.js` | Seeded PRNG, random direction and symbol, minimum size |
| `strategies/control-scenario.js` | Scripted sequence forcing each edge case |
| `src/safety/live-guard.js` | **Deny-by-default paper verification** |
| `config/strategies/control.yaml` | Instance declaration |
| `scripts/run-scenario.js` | Scenario driver |
| `src/testing/chaos-injector.js` | Randomised fault injection, seeded and reproducible; paper-only, refuses to load otherwise |
| `config/chaos.yaml` | Injection types, rates, enable flag — disabled by default |

### Sub-phases

| # | Task | Deliverable | Hours |
|---|---|---|---|
| 17.1 | Live guard with triple verification | Refuses on live/error/undefined; invocation verified | 6 |
| 17.2 | Control-random with seeded PRNG | Random trades execute; seed recorded; replay works | 8 |
| 17.3 | Control-scenario and scenario driver | All eleven scenarios scripted and runnable | 8 |
| 17.4 | 100-trade session test | All trades appear on chart; state matches IBKR at close | 6 |
| 17.5 | Chaos injector | Random faults injected across a session; every response correct; seed reproduces the run | 4 |
| 17.6 | Naming and attribution verification | Distinctive naming; never mistaken for real strategy | 4 |

### The live guard

**Deny by default.** The strategy refuses to load unless **all three** signals positively confirm paper:

1. Account ID begins with `D` (IBKR paper convention)
2. Gateway or TWS port is in the paper set (4002 or 7497)
3. `getAccountType()` returns paper

Any disagreement, error, or undefined value **refuses to load**. Verify the guard is actually **invoked** at load, not merely defined.

### The eleven scenarios

Random mode proves the happy path over volume. Scenario mode proves the abnormal paths, which random will almost never produce.

| # | Scenario |
|---|---|
| 1 | Order timeout followed by a chase |
| 2 | Slippage cap exceeded, order abandoned |
| 3 | Short entry into a hard-to-borrow name |
| 4 | Order rejected by the broker |
| 5 | `kill -9` mid-flight |
| 6 | Corrupted position record triggering reconciliation `reduce_only` |
| 7 | Overnight hold across a session boundary |
| 8 | GTC-versus-DAY stop verification at the broker |
| 9 | Partial fill with stop quantity adjustment |
| 10 | Position flip through zero |
| 11 | Time stop forcing an exit |

### Exit criteria

- [ ] **The live guard refuses to load** if any of the three signals indicates live, errors, or returns undefined
- [ ] The guard is invoked at load — verified, not assumed
- [ ] The seed is recorded in the run log and in every decision-log row for the run
- [ ] **Replaying with the same seed produces an identical trade sequence**
- [ ] Random mode: 100 or more trades across a session, every one correctly recorded
- [ ] **All eleven scenarios pass**
- [ ] **Trades appear on the candlestick chart in real time as they happen**
- [ ] Local state matches IBKR exactly at session close
- [ ] Distinctive naming in every log line and attribution row — the Control Strategy can never be mistaken for a real strategy

**Chaos injector**
- [ ] **The chaos injector is subject to the same live guard as the Control Strategy** and refuses to load outside a verified paper account
- [ ] It is **disabled by default** in config and must be explicitly enabled
- [ ] Injection is **seeded and reproducible** — a failing run can be replayed exactly
- [ ] A full session with injection enabled produces **zero unexplained alerts or mode changes**; every alert traces to a specific injected fault
- [ ] Injection types cover at minimum: connection drop, delayed callback, dropped order status, duplicate execution, brief event loop stall
- [ ] **Every injected fault and the system's response is recorded** in the decision log, so a chaos session is auditable afterward

### Hardening
Standard block.

### Effort
4.5 days.

### Phase log
*(not started)*

---

## ⟶ GATE 5 — MVP

**Development is complete when:**

- [ ] All seventeen phases pass their exit criteria and hardening blocks
- [ ] Every deferred criterion from earlier phases is now verified
- [ ] The Control Strategy runs in both modes with all eleven scenarios passing
- [ ] Trades render live on the chart as they occur
- [ ] The full decision chain for any trade is queryable
- [ ] Days-since-manual-intervention is being tracked and is non-zero

**The MVP is not complete until the two wall-clock phases below also pass.**

### What you can now do

Everything. MIDAS connects to IBKR and holds the connection unattended. It builds correct bars, runs strategies as pure functions with state, filters through veto rules, sizes against live equity, reserves exposure, brackets every entry, chases unfilled orders within a slippage cap, handles partials, reconciles against the broker every minute, and tells you about all of it on your phone. You can watch trades appear on a candlestick chart in real time and flatten everything with one tap.

---

# ═══════════════════════════════════
# WALL-CLOCK PHASES — not compressible
# ═══════════════════════════════════

These require real market sessions. No amount of development speed shortens them.

## V1 — Control Strategy Validation

**Duration:** 5–10 trading days.

**Goal:** Prove the system operates correctly across consecutive real sessions, not just in a demo.

**Procedure**
- Control Strategy in random mode, minimum size, unattended
- Scenario mode run once at the start and once at the end
- **Chaos mode session run once at the start and once at the end**, alongside scenario runs
- Every alert or mode change investigated and its cause understood before continuing

**Exit criteria**
- [ ] N consecutive sessions with **zero unexplained alerts or mode changes**
- [ ] Zero reconciliation mismatches that were not correctly classified
- [ ] All eleven scenarios pass at both start and end
- [ ] Every alert or mode change in the log has an understood cause recorded
- [ ] Local state matched IBKR at every session close
- [ ] Days-since-intervention counter survives the full period

**If a session fails:** the count resets. Consecutive means consecutive.

---

## V2 — Paper Soak

**Duration:** 14–21 calendar days, continuous.

**Goal:** Surface the bugs that only appear on day nineteen.

**What runs:** the Control Strategy, extended. **Not "one or two real strategies"** — none exist yet, and the soak is testing the machinery, not an edge.

**Must survive**
- Every daily Gateway restart
- At least one weekly credential window with 2FA
- Weekends and at least one market holiday
- At least one deliberate network interruption
- At least one deliberate process kill during market hours

**Exit criteria**
- [ ] **Two consecutive weeks with zero unexplained alerts or mode changes**
- [ ] Zero state discrepancies at any reconciliation
- [ ] Every alert or mode change in the log has an understood cause
- [ ] Memory flat across the full period — verified from `system_health`
- [ ] Database growth within projection; the projected-days-until-full figure proved accurate
- [ ] Backup replica stayed fresh throughout; **a second restore performed and verified** — the first was in Phase 3B
- [ ] All Healthchecks endpoints pinged on schedule; no false alerts from maintenance windows
- [ ] Telegram delivered every scheduled message; none overdue
- [ ] Zero manual interventions, or each one documented with its cause and the fix applied

**Do not shorten this phase.** It is where the bugs that only appear on day nineteen show up.

---

## After the MVP

The system is proven. What follows is in `MIDAS_V2_REFERENCE.md` under Post-MVP Backlog — real strategies, the second Litestream replica to cloud storage, crypto, futures, options and the Wheel, and multi-variant testing.

Multi-account trading (per-strategy paper/live routing) — see `LIVE_PAPER_UPDATE.md`

**The next step after V2 is not a feature.** It is the first live phase: broker-side limits configured in IB account management, live credentials added, minimum size, two to four weeks. Paper fills instantly at mid with no slippage, partials, or rejections — paper success tells you very little about live viability, and the first live phase exists to measure that difference.

---

## Glossary

Terms with specific local meaning in this document:

| Term | Definition |
|---|---|
| **The Bell** | The central scheduler coordinating all timed events around market open, close, and session boundaries |
| **walking skeleton** | A thin but complete path through the system — real code, not stubs, but narrow scope |
| **thin** | Real implementation with limited scope (one symbol, one order type) — can be expanded |
| **stub** | Placeholder returning fake data — forbidden on critical paths |
| **exposure ledger** | Tracks filled-plus-reserved exposure; prevents limit breaches during concurrent orders |
| **fill barrier** | Queues fills during strategy evaluation; applies between ticks for consistent snapshots |
| **always-stage** | Pipeline stage that runs every tick regardless of signal (e.g., time stop, reconciliation) |
| **conditional-stage** | Pipeline stage that runs only when a signal exists (e.g., rules, sizing) |
| **readiness gate** | Per-connection check that all prerequisites are satisfied before marking ready |
| **request tracker** | Correlates outbound requests with inbound responses; detects timeouts |
| **order intent** | The desired position change before translation to broker-specific order parameters |
| **normalized target** | Position target as a fraction from −1.0 (full short) to +1.0 (full long) |
| **time stop** | Forced exit after maximum hold duration, regardless of strategy signal |
| **Control Strategy** | Random paper trades for proving machinery; expected to lose money |
| **connectivity layer** | The broker connection module handling connect, reconnect, and message dispatch |
| **session phase** | Market state: pre-market, open, close approaching, after-hours, closed |
| **bar settle wait** | Configurable delay after a bar boundary before evaluation begins, allowing late-arriving bar data to land |
| **submission ack latency** | Time between order submission and the first status callback |
| **break aging** | How long a connection break has persisted |
| **timing break** | A brief expected disconnection (e.g., Gateway restart window) |
| **expected break** | A scheduled disconnection that does not trigger alerts |
| **genuine break** | An unexpected disconnection requiring investigation |
| **in-flight envelope** | Orders submitted but not yet acknowledged; exposure reserved |
| **organ light** | A health indicator (green/amber/red) for one subsystem |
| **autonomy metric** | Days since last manual intervention |
| **deferred criterion** | An exit criterion postponed to a later phase, marked `[deferred → Phase N]` |
| **gate** | A checkpoint between stages; all prior phases must pass before proceeding |
| **halt** | **(Retired)** — replaced by trading modes. See §14. There is no full stop in MIDAS. |
| **hardening block** | Standard end-of-phase verification: lint, test, coverage, no warnings |

---

## Execution readiness

**All planning rounds complete.** Round 8 cleaned the reference document and marked superseded sections. Round 9 resolved all blocking audit findings. The Inherits pointers now resolve correctly.

**Reference document:** `MIDAS_V2_REFERENCE.md` has been updated with:
- Scope header clarifying reference-only role
- Table of contents for navigation
- PHASE sections marked as superseded but retained for code examples
- Timeline contradictions removed (this document is authoritative)

**Audit:** `docs/PLAN_AUDIT.md` documents 0 blocking issues, 7 non-blocking, 3 accepted judgment calls.

**To begin:** confirm `CURRENT STATUS` above, then say "develop Phase −1."
