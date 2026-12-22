# MIDAS Multi-Account — Reordering Fix and Parallel Development Plan

**Plan:** `LIVE_PAPER_UPDATE.md`

**Part 1 must be applied before any development begins.**

---

# PART 1 — REQUIRED: Reorder the document

## The defect

Phases were renumbered. **The document sections were never physically moved.**

**Current document order:**
```
0 · GATE 0 · 1 · 2 · 3 · 4 · GATE A · 5 · 9 · 7 · 6 · 8 · 10 · GATE B · 11 · 12
```

**Two consequences:**

**Gate A is at line 933, ahead of Phase 6 at line 1206.** Gate A's stated requirement is *"all twelve isolation tests pass against paper plus the test adapter"* — that is Phase 6, appearing 273 lines later. **The gate currently precedes the work it verifies.**

**Phase 9 (Promotion Workflow) is at line 1018**, immediately after Phase 5 and before live enablement. Executed in document order, the promotion workflow gets built before isolation is proven and before a live account exists.

This is the ordering that keeps live credentials off the machine until Gate A passes. It has to be right in the body, not only in the table.

## The prompt

```
LIVE_PAPER_UPDATE.md has its phases correctly renumbered, but the section
blocks were never physically reordered. The Phase Sequence table is correct.
The document body is not.

Current document order:
  0, GATE 0, 1, 2, 3, 4, GATE A, 5, 9, 7, 6, 8, 10, GATE B, 11, 12

Required document order:
  0, GATE 0, 1, 2, 3, 4, 5, 6, GATE A, 7, 8, 9, 10, GATE B, 11, 12

Move the section blocks. Specifically:

1. Move "GATE A — Isolation Proven" (currently line ~933) to sit AFTER
   Phase 6, not after Phase 4. Gate A requires Phase 6's twelve isolation
   tests and currently precedes them by 273 lines.

2. Move "PHASE 6 — Isolation Testing (Paper + Test Adapter)" (currently
   ~1206) to sit immediately after Phase 5.

3. Move "PHASE 7 — Live Account Enablement" (currently ~1146) to sit
   immediately after Gate A.

4. Move "PHASE 8 — Isolation Testing (Paper + Live)" (currently ~1243) to
   sit immediately after Phase 7.

5. Move "PHASE 9 — Promotion Workflow" (currently ~1018) to sit immediately
   after Phase 8.

Change NOTHING else. No content edits, no renumbering, no cross-reference
changes. This is a reordering of section blocks only.

Then verify and report:
- Reading the document top to bottom produces the execution order above
- The Phase Sequence table matches the body exactly
- Every gate appears AFTER the phases it verifies
- No phase's Inherits block references a phase appearing later in the document

Report the line numbers of each phase heading after the move so I can
confirm.
```

**Ask for the line numbers back.** That is how you confirm the move happened rather than being reported as happened.

---

# PART 2 — Where three agents actually help

## The honest answer: two windows

This plan is mostly a dependency chain. Three agents are genuinely useful in **two places** and would create merge conflicts everywhere else.

| Phase | Depends on | Parallel? |
|---|---|---|
| 0 Baseline | — | **No** — one connection, one data path |
| 1 Account Model | 0 | **No** — database migration |
| 2 Adapter Registry | 1 | **Partly** — 2.8 test adapter is independent |
| 3 Dashboard Shell | 2 | **Yes** — independent of Phase 4 |
| 4 Partition Safety | 2 | Runs alongside 3 |
| 5 Routing | 4 | No |
| 6 Isolation (paper+test) | 5 | No |
| **GATE A** | | |
| 7 Live Enablement | 6 | **No** — single connection setup |
| 8 Isolation (paper+live) | 7 | **Yes** |
| 9 Promotion | 5, 7 | **Yes** |
| 10 Dual Health Dashboards | 7 | **Yes** |
| **GATE B** | | |
| 11 Strategy Dashboard | 3, 10 | **Yes** |
| 12 Control Center | 9, 10 | Runs alongside 11 |

**Phases 0 and 1 must be single-agent and fully merged before any parallel work.** Phase 1 rebuilds fifteen tables. Three agents on separate branches means the second and third rebase over a schema migration — genuinely painful, and the kind of merge that silently loses an index.

## Coordination rules

**One branch per phase.** `mult-00-baseline`, `mult-04-partition`, and so on. Merged only when exit criteria and the hardening block are complete.

**Migration ranges, pre-allocated:**

| Phase | Range |
|---|---|
| 1 | 200–209 |
| 2 | 210–219 |
| 4 | 220–229 |
| 5 | 230–239 |
| 7 | 240–249 |
| 9 | 250–259 |
| 11 | 260–269 |
| 12 | 270–279 |

**Shared files:**

| File | Rule |
|---|---|
| `src/core/state-store.js` | Never edited after V2Plan2.0 Phase 1. Each phase adds its own registration file. |
| `package.json` | Each agent appends only its own dependencies |
| `LIVE_PAPER_UPDATE.md` | Each agent updates **only its own phase's** criteria and log. Only the last agent in a wave updates `CURRENT STATUS`. |

---

# WAVE 1 — Phase 0 · ONE agent · 5 days

**Two sessions.** Diagnosis and repair against the paper connection.

### Session 1 — 0.1 through 0.4

```
Read LIVE_PAPER_UPDATE.md — START HERE, Standing Constraints, Tracked
States, Environment Configuration, and PHASE 0 in full.

git checkout -b mult-00-baseline

Develop sub-phases 0.1 through 0.4 only.

0.1 — Verify current configuration. Report what .env points at, whether it
matches the now-active paper account DUR448597, and what the connection
attempt returns. Report BEFORE changing anything.

Note: a missing paper account explains the connection panel. It does NOT
explain Scheduler, Pipeline, and Database panels showing `--` — those do not
depend on IBKR. Expect at least one defect unrelated to the connection.

0.2 — MIDAS_NO_TRADE guard. A hard block at the ADAPTER BOUNDARY, right
before the socket. Not a mode, not a check inside business logic. It must
THROW, not return silently.

0.3 — Paper Gateway: IBC config outside the repo chmod 600, systemd unit,
port 4002, API enabled, auto-resubmit DISABLED.

0.4 — Connection reaches `ready`, survives forced disconnect, recovers
unattended. Account ID begins with 'D'. Market data confirmed REAL-TIME,
not delayed. The account ID from managedAccounts must match
IBKR_PAPER_ACCOUNT_ID exactly — a mismatch refuses to start.

Do not enable any strategy instance. No order submission for any reason.

Then run the session-close ritual.
```

### Session 2 — 0.5 through 0.11

```
Read LIVE_PAPER_UPDATE.md — PHASE 0, sub-phases 0.5 through 0.11.

Develop 0.5 through 0.11, then close out Phase 0.

0.5 — Trace the health data path: aggregator → endpoint → frontend fetch →
render. REPORT WHICH LAYER BREAKS before fixing.

0.6, 0.7 — Every field shows a real value that changes when the underlying
state changes.

0.8 — Kill Gateway. Watch panels change. Restore. Watch recovery.

0.9 — Audit V2Plan2.0 Phase 15 exit criteria. Untick anything not genuinely
verified. Report the list, and report whether the same tick-without-testing
pattern appears in other phases. That answer matters more than the fix.

0.11 — Verify paper equity matches the intended live balance via
reqAccountSummary. The reset itself is an operator action, self-service in
Client Portal.

Exit criterion, unambiguous: NO FIELD DISPLAYS `--` WHEN THE SYSTEM IS
RUNNING.

Then run the session-close ritual.
```

**⟶ GATE 0.** Merge before Wave 2.

---

# WAVE 2 — Phase 1 · ONE agent · 5 days

**Two sessions. Do not parallelize.** Fifteen table rebuilds against real trade history.

### Session 3 — 1.1 through 1.3 · HIGHEST RISK

```
Read LIVE_PAPER_UPDATE.md — PHASE 1 in full.

git checkout -b mult-01-account-model

Develop 1.1, 1.2, and 1.3 only.

BEFORE TOUCHING THE DATABASE:
- Stop MIDAS. This runs against a stopped system, outside market hours.
- Verify the Litestream replica is current.
- Take a VACUUM INTO snapshot and VERIFY THE RESTORE WORKS.

SQLite cannot ALTER TABLE to add a NOT NULL column with a foreign key. Each
table requires a full rebuild: create new → copy → verify → drop → rename →
recreate every index.

NON-NEGOTIABLE ORDERING: row-count and checksum verification runs BEFORE THE
DROP, INSIDE THE TRANSACTION, aborting on mismatch. If verification runs
after the drop, a bad rebuild is unrecoverable except from backup.

Enumerate EVERY existing index per table before starting. A rebuild silently
drops them, and a missing index is a performance failure that looks like a
code bug.

1.3 — Validation beyond row counts: per-table checksums, ten-row spot checks,
PRAGMA foreign_key_check returning zero, sum of quantity per symbol in
positions unchanged, sum of commission in fills unchanged. Those last two
verify the NUMBERS survived, not just the rows.

Report before restarting MIDAS. Reconcile against the broker before enabling
anything.

Then run the session-close ritual.
```

### Session 4 — 1.4 through 1.8

```
Read LIVE_PAPER_UPDATE.md — PHASE 1, sub-phases 1.4 onward.

Develop the remaining sub-phases, then close out Phase 1.

1.4 — Repository layer. The mechanism, not an assertion:
- Scoped tables reachable ONLY through AccountRepository
- db.js does NOT export a raw handle — only getAccountRepository(accountId)
- A test importing the raw handle FAILS AT MODULE RESOLUTION

1.6 — Mode cause scope registry as a CONFIG FILE, not a parameter. Raising
an unregistered cause type is an error. A caller passing its own scope is a
defect invisible until a paper break stops live trading.

1.7 — Seed the Control Strategy: enabled = 0, promotable = 0, with a matching
config file. It never evaluates — verify no decision-log rows are written for
it. Promoting it must fail, naming promotable: false.

1.8 — Reassign MIGRATION_PLACEHOLDER rows to the real paper account; delete
the placeholder; verify zero remain.

Then run the session-close ritual.
```

**Merge before Wave 3.**

---

# WAVE 3 — Phase 2 · TWO agents · 5 days

Agent B's test adapter implements an interface and touches no production code. Genuinely independent.

### Agent A — Phase 2, sub-phases 2.0 through 2.7

```
You are Agent A. Agent B is building the test adapter on branch
mult-02-test-adapter in parallel. Do not touch src/broker/test-adapter/ or
migrations outside range 210-219.

git checkout -b mult-02-adapter-registry

Read LIVE_PAPER_UPDATE.md — PHASE 2 in full, plus Environment Configuration.

Develop 2.0 through 2.7.

2.0 — .env.example with every key and a comment, no values. Verify no IBKR
password appears anywhere in the repo. MIDAS never holds credentials — IBC
authenticates, MIDAS connects to an authenticated socket.

2.2, 2.3 — One codebase, instantiated per account. NOT duplicated, NOT
abstracted over. NO conditional on account type inside shared logic — that
is a defect and the failure mode this design exists to prevent.

A CONFIGURED ACCOUNT IS NOT A REQUIRED ACCOUNT. The system must run correctly
with exactly ONE account registered. No code path may assume two exist.

2.6 — Client ID collision enforced by the unique partial index on
accounts.client_id, at the DATABASE level. A startup check alone can be
bypassed or reordered.

Then run the session-close ritual.
```

### Agent B — Sub-phase 2.8, the test adapter

```
You are Agent B. Agent A is building the adapter registry on branch
mult-02-adapter-registry in parallel. Do not touch src/broker/ outside
src/broker/test-adapter/, and use no migration numbers.

git checkout -b mult-02-test-adapter

Read LIVE_PAPER_UPDATE.md — PHASE 2, sub-phase 2.8, and the Architectural
Principle.

Build the test adapter.

It implements the same interface as the IBKR adapter, backed by an
in-process simulator. It is what makes Phase 4's partition work and Phase 6's
isolation tests fully verifiable without a live connection.

MUST:
- Implement the full adapter interface: connect, disconnect, positions,
  orders, account summary, subscriptions
- Maintain independent position and order state
- Support deliberate failure injection: disconnect, reject, delay, return a
  mismatch
- NEVER touch the network

MUST NOT:
- Appear in any production code path
- Be selectable from the UI
- Be instantiated outside tests

Register `test` as a permitted account type with enabled = 0 in production
config.

This is the tool the isolation property is proven with. If it does not
faithfully implement the interface, Phase 6 proves nothing.

Then run the session-close ritual.
```

**Merge A first, then B rebases.**

---

# WAVE 4 — Phases 3 and 4 · TWO agents

Phase 3 is 1.5 days, Phase 4 is 5.5. Agent B finishes early — see the note below.

### Agent A — Phase 4, Partition the Safety Layer · HIGHEST RISK

```
You are Agent A. Agent B is building the Strategy Dashboard Shell (Phase 3)
in parallel. Do not touch views/, routes/, or public/. Migrations 220-229.

git checkout -b mult-04-partition

Read LIVE_PAPER_UPDATE.md — PHASE 4 in full.

Develop 4.1 through 4.6.

THIS IS THE HIGHEST-RISK PHASE. A fill on one account releasing a
reservation on another is a capital-loss path.

One module, instantiated per account. Not two copies. Not an abstraction
over two implementations.

Mode ordering, defined once in a constant and imported everywhere:
  normal (0) < reduce_only (1) < wind_down (2) < flatten (3)
  effectiveMode = MAX(global, account, symbol, instance)

Scope comes from the registry built in 1.6, NOT from the calling module.

THE HEADLINE TEST: a reconciliation break on the TEST account escalates the
test account only. PAPER CONTINUES AT `normal`.

If that passes on the first attempt without the scope registry being wired,
something is not being tested. Investigate rather than accepting.

Also required:
- A fill on one account CANNOT release a reservation on another — verify by
  attempting it
- Exhausting one account's max_concurrent_positions does NOT block the other
- The two-instance limit-breach test passes PER ACCOUNT
- The fill barrier is per account; a protective-stop fill applies
  immediately, not queued

Then run the session-close ritual.
```

### Agent B — Phase 3, Strategy Dashboard Shell

```
You are Agent B. Agent A is building the safety layer partition (Phase 4) in
parallel. Do not touch src/risk/, src/reconciliation/, src/safety/, or any
migration.

git checkout -b mult-03-dashboard-shell

Read LIVE_PAPER_UPDATE.md — PHASE 3 in full.

Develop 3.1 through 3.4.

SHELL ONLY. No chart, no markers, no floating panel, no controls. Those are
Phase 11.

- New page with its own sidebar, separate from main navigation
- Routes /strategies/paper and /strategies/live
- Main-sidebar links: Paper Dashboard, Live Dashboard
- Strategy sidebar listing instances FOR THAT ACCOUNT ONLY
- Placeholder chart area explaining charts arrive in Phase 11

The Paper Dashboard must list the Control Strategy, dimmed and marked
disabled. The Live Dashboard shows an explained empty state — no instances
assigned to live, and the live adapter is not configured.

This is a live test of Phase 1's account scoping. Paper instances on the
paper page, nothing on the live page. If that works, the chain from config
through repository through account filtering to render is proven.

Bootstrap 4 / SB Admin 2 only. Grep for data-bs-, bg-success, ms-, me- and
confirm zero results in new markup.

Then run the session-close ritual.
```

**When Agent B finishes early** (roughly day 2 of 6), it may write **Phase 6's isolation test scaffolding and falsification harness** against the test adapter — structure and fixtures only, not assertions against Phase 4's unfinished implementation. Tell it explicitly that the tests will not pass yet and that is expected.

---

# WAVE 5 — Phases 5 and 6 · ONE agent · 5.5 days

```
Single agent. Phases 3 and 4 are merged.

git checkout -b mult-05-routing

Read LIVE_PAPER_UPDATE.md — PHASE 5 and PHASE 6 in full.

Develop Phase 5, then Phase 6.

PHASE 5 — the live guard, per instance. Triple verification at arm time:
  1. Account ID prefix matches the declared type — paper begins with 'D'
  2. Adapter port is in the correct set — 4002 paper, 4001 live
  3. getAccountType() returns the declared type

DENY BY DEFAULT. Any disagreement, error, or undefined refuses to arm.

An order cannot reach an adapter other than its instance's account —
enforced AT THE ADAPTER BOUNDARY, verified by attempting it.

A routing mismatch raises a GLOBAL mode cause. A routing bug is a MIDAS
defect, not an account condition, and it should stop everything.

PHASE 6 — 6.2 IS THE DELIVERABLE THAT MATTERS. For every isolation test,
DELIBERATELY BREAK THE PARTITION AND CONFIRM THE TEST FAILS. Remove an
account filter from a query. Route an order to the wrong adapter. Share a
reservation ledger. Confirm each is caught. Restore.

An isolation suite that has never been observed failing is not evidence of
isolation. Produce a falsification log documenting each test's failure mode.

Then run the session-close ritual and produce a Gate A readiness report.
```

**⟶ GATE A.** `MIDAS_NO_TRADE` removed. Tracked-states table empty.

---

# WAVE 6 — Phase 7 · ONE agent · 2.5 days

**This is where live credentials first appear on the machine.**

```
Single agent. Gate A has passed. Isolation is proven.

git checkout -b mult-07-live-enablement

Read LIVE_PAPER_UPDATE.md — PHASE 7 in full.

Develop 7.1 through 7.7.

This phase establishes and verifies a connection. NOTHING MORE.
- No instance is assigned to live
- Nothing is promoted
- No live order is placed

7.1 — Live IBC config, systemd unit, restart staggered 30+ MINUTES from
paper. Two Gateways restarting together produces two disconnects at once,
and two 2FA prompts if either needs one.

7.4 — THE SIMULTANEOUS MARKET DATA TEST. This is the only genuine unknown in
the plan. Start paper Gateway, confirm a real-time quote. Leave running.
Start live Gateway, confirm a real-time quote. Return to paper and confirm
STILL real-time. Run both 15 minutes, re-check both.

If either degrades to delayed, STOP AND REPORT. A second market data
subscription may be required — a cost decision. Do not proceed until
resolved.

7.6 — Verify the Phase 5 live-guard branch against the REAL live account.
Close every [deferred → Phase 7] criterion.

7.7 — Killing paper leaves live at `ready`, VISIBLY in the UI. Killing live
leaves paper at `ready`, visibly.

Then run the session-close ritual.
```

---

# WAVE 7 — Phases 8, 9, 10 · THREE agents · 5 days

**The one window where three agents genuinely help.** All three depend on Phase 7 and on nothing from each other.

### Agent A — Phase 8, Isolation Testing (Paper + Live)

```
You are Agent A. Agents B and C are building Promotion (9) and Dual Health
Dashboards (10) in parallel. Do not touch src/promotion/, views/, or routes/.

git checkout -b mult-08-isolation-live

Read LIVE_PAPER_UPDATE.md — PHASE 8 in full.

Re-run the connection-dependent isolation tests against paper plus LIVE,
confirming the property proven in Phase 6 holds against two real brokers:
connection isolation, routing isolation, mode isolation, reconciliation
isolation.

Plus: ten-cycle reconnect resource test PER REAL ACCOUNT, and a 24-hour soak
with both connections asserting flat heap and no cross-account leakage.

No live order is placed. No instance is assigned to live.

Then run the session-close ritual.
```

### Agent B — Phase 9, Promotion Workflow

```
You are Agent B. Agents A and C are working Phases 8 and 10 in parallel. Do
not touch test/isolation/, views/, or routes/. Migrations 250-259.

git checkout -b mult-09-promotion

Read LIVE_PAPER_UPDATE.md — PHASE 9 in full.

Design principle: ASYMMETRIC FRICTION. Promoting takes ceremony. Demoting is
instant, always available, no criteria.

Expectancy = (winRate × avgWin) − (lossRate × avgLoss), over CLOSED trades in
the window, NET OF COMMISSION.

A halt is "explained" when cleared with a non-empty reason. Count unexplained
causes in the window.

Forced ramp: minimum size for N sessions REGARDLESS of instance config. The
ramp cap is a CEILING on the sizer's output, not a replacement. System-
enforced; the strategy cannot opt out.

Auto-demotion triggers close or hand off the open position per a DECLARED
policy, and require FULL RE-QUALIFICATION to promote again.

Demotion: one click, no criteria, works in EVERY mode.

Then run the session-close ritual.
```

### Agent C — Phase 10, Dual Health Dashboards

```
You are Agent C. Agents A and B are working Phases 8 and 9 in parallel. Do
not touch src/promotion/, test/isolation/, or src/risk/.

git checkout -b mult-10-health-dashboards

Read LIVE_PAPER_UPDATE.md — PHASE 10 in full.

REMOVE the global PAPER badge from the topbar. Paper versus live is a
property of a strategy instance, not the application. A global badge would
read PAPER while live instances trade.

Add two connection indicators, independently coloured, each with its own
dropdown. If the live adapter is unconfigured, the badge renders GREY AND
LABELLED — not absent. A missing badge is ambiguous: not configured, or UI
broken?

Shared dual-connection panel: two columns in ONE Bootstrap card, present on
both dashboards. Connection health is system-level; positions are not.

Note: the promotion UI (criteria progress) depends on Agent B's Phase 9
criteria checker. Build it last, or stub the data source and wire it after
Phase 9 merges.

Bootstrap 4 / SB Admin 2. Grep for data-bs-, bg-success, ms-, me- and confirm
zero results.

Then run the session-close ritual.
```

**Merge order:** A first (test-only, fewest shared files), then B, then C rebases.

**⟶ GATE B.**

---

# WAVE 8 — Phases 11 and 12 · TWO agents · 5 days

Prompts when you reach them — both depend on what Waves 5 through 7 actually produce.

---

# Summary

| Wave | Agents | Phases | Days |
|---|---|---|---|
| 1 | **1** | 0 | 5 |
| 2 | **1** | 1 | 5 |
| 3 | 2 | 2 ‖ 2.8 | 5 |
| 4 | 2 | 4 ‖ 3 | 5.5 |
| 5 | **1** | 5 → 6 | 5.5 |
| 6 | **1** | 7 | 2.5 |
| 7 | **3** | 8 ‖ 9 ‖ 10 | 5 |
| 8 | 2 | 11 ‖ 12 | 5 |

**~38.5 elapsed days against 50 sequential.**

Five of eight waves are single or double agent. That is the dependency chain, not a failure to parallelize — Phase 1 is a database migration, Phase 4 is the partition work everything else rests on, and Phase 7 is a single connection setup. Splitting any of them creates more coordination cost than it saves.

**Two things to watch:**

**Do not start Wave 3 until Phase 1 is merged.** Three branches rebasing over a fifteen-table schema migration is where an index silently goes missing.

**Each agent updates only its own phase's criteria and log.** An agent that ticks another phase's boxes is ticking tests it never ran.
