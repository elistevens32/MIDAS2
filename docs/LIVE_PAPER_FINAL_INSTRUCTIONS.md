# LIVE_PAPER_UPDATE.md — Final Pre-Development Instructions

**For:** Claude Code
**Target:** `LIVE_PAPER_UPDATE.md`

Two changes. The first is required — a genuine gap. The second is a sequencing choice.

---

# 1 — REQUIRED: Seed the Control Strategy instance

## The gap

**No phase in this plan creates a strategy instance.**

Phase 1 adds `account_id` to `strategy_instances`. Phase 8 builds a sidebar that lists instances. Nothing populates the table. Phase 8 would ship with a working list showing nothing.

The Control Strategy appears three times in the plan — in the superseded-constraints table, in Phase 0's "do not enable" list, and in Phase 4's `promotable: false` example — always as a reference, never as a row.

## The fix — new sub-phase 1.6

Add to Phase 1, after the schema work.

| # | Deliverable | Hours |
|---|---|---|
| 1.6 | Seed the Control Strategy instance, disabled, assigned to the placeholder account | 3 |

### What it seeds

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
  'MIGRATION_PLACEHOLDER',   -- reassigned to paper in Phase 0.10
  '["SPY"]',
  '["5m"]',
  0,                          -- DISABLED
  0,                          -- NEVER PROMOTABLE
  'closed',
  0,
  strftime('%s','now') * 1000
);
```

### Requirements

- **`enabled = 0`.** It never evaluates, never signals, never trades. It exists so the UI has something real to render and so the instance plumbing is exercised end to end.
- **`promotable = 0`.** Hard flag. It can never be promoted to live regardless of any criteria, matching Phase 4's specification.
- **Assigned to `MIGRATION_PLACEHOLDER` initially**, reassigned to the real paper account in Phase 0.10 alongside the other placeholder rows.
- **Config file created** at `config/strategies/control-strategy-001.yaml` with the schema header, matching the database row. The row and the file must agree.

### Why seed it disabled rather than not seeding at all

An empty instance list is ambiguous. It could mean no strategies are configured, or it could mean the query is broken, or the account filter is wrong, or the repository layer is returning nothing. **A single known instance turns the sidebar into a working test** — if it renders, the whole chain from config through repository through account scoping through UI is proven.

### Exit criteria

- [ ] The Control Strategy instance exists in `strategy_instances`
- [ ] `enabled = 0` and `promotable = 0`
- [ ] Its config file exists and matches the row
- [ ] The instance **never evaluates** — verified by confirming no decision-log rows are written for it
- [ ] Attempting to promote it fails, naming `promotable: false` as the reason
- [ ] Phase 0.10 reassigns it to the paper account with the other placeholder rows

### Also add to Phase 0.10

| # | Deliverable | Hours |
|---|---|---|
| 0.10.7 | Reassign the Control Strategy instance to the real paper account; verify it renders in the UI | 1 |

---

# 2 — RECOMMENDED: Pull the Strategy Dashboard shell forward

## The situation

Phase 8 sits after Gate B, at roughly day 45 of 45. That placement was deliberate — a trading view over an unproven partition is the wrong order — and the **full** Phase 8 should stay there.

But what you described wanting to see is narrower than Phase 8: **two routes, a sidebar listing strategies, and a disabled Control Strategy visible.** That has no dependency on isolation testing, promotion, or routing. It needs only the account model and something to list.

## The split

**New Phase 2.5 — Strategy Dashboard Shell. 1.5 days (12 hours).** After Phase 2, before Phase 3.

| # | Deliverable | Hours |
|---|---|---|
| 2.5.1 | Page shell with its own sidebar; `/strategies/paper` and `/strategies/live` routes | 4 |
| 2.5.2 | Main-sidebar links: **Paper Dashboard**, **Live Dashboard** | 2 |
| 2.5.3 | Strategy sidebar listing instances for that account, with state dots and badges | 4 |
| 2.5.4 | Empty chart area with an explained placeholder; empty states for both | 2 |

**Builds only the shell.** No chart, no markers, no floating panel, no controls.

### Exit criteria

- [ ] Both routes reachable from the main sidebar
- [ ] The Paper Dashboard lists the Control Strategy, **dimmed, marked disabled**
- [ ] The Live Dashboard renders an explained empty state — no instances assigned to live
- [ ] With the live adapter unconfigured, the Live Dashboard says so rather than erroring
- [ ] Selecting a strategy shows a placeholder explaining charts arrive in Phase 8
- [ ] Account context is unmistakable — accent colour and header band per account
- [ ] Bootstrap 4 / SB Admin 2 only

### What Phase 8 then does

Phase 8 keeps its position after Gate B and adds to an existing page rather than building from nothing: the chart, all overlays including vetoed signals, the floating panel, and every control.

**Renumber Phase 8's sub-phases** — 8.1 and 8.2 (shell and sidebar) move to Phase 2.5. Phase 8 drops from 6 days to 5.

## Why this is worth doing

You see the structure working at roughly day 17 instead of day 45. More usefully, **it exercises the account-scoped repository through a real UI early**, which is exactly the kind of thing that surfaces a partition bug while it is still cheap to fix. A sidebar that lists paper instances on the paper page and nothing on the live page is a live test of Phase 1's account scoping.

---

# 3 — Sequence and effort

| # | Phase | Days |
|---|---|---|
| 0 | Baseline Remediation | 5 |
| 1 | Account Model | **5** (+0.5 for seeding) |
| 2 | Dual Broker Adapters | 5.5 |
| **2.5** | **Strategy Dashboard Shell** | **1.5** |
| 3 | Partition the Safety Layer | 5.5 |
| ⟶ | GATE A — Isolation | |
| 4 | Routing and the Live Guard | 3 |
| 5 | Promotion Workflow | 5 |
| 6 | Dual Health Dashboards | 5 |
| 7 | Isolation Testing | 3 |
| ⟶ | GATE B — Live Capable | |
| 8 | Strategy Dashboard | **5** |
| 9 | Control Center | 4 |

**Total: 45.5 → 47.5 days.**

---

# 4 — Add a goals section to START HERE

State what the plan delivers, so completion is checkable against intent rather than against a phase list.

```markdown
## What this plan delivers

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
```

---

# ASSESSMENT

## Will the plan accomplish your three goals?

**Goal 1 — IBKR connection confirmed and maintained. Yes, and this is the plan's strongest area.**

Phase 0 establishes the live connection under broker-enforced read-only. Phase 0.10 cuts over to paper when IBKR activates it. Phase 0.11 tests whether both can hold real-time market data simultaneously — a dependency the whole design rests on and which is currently unverified. Phase 2 brings both up under independent supervision, with ten-cycle reconnect resource tests per account and an explicit criterion that killing one leaves the other at `ready`.

You get first confirmation at the end of Phase 0, around day 5.

**Goal 2 — Health Dashboard showing accurate data. Yes.**

Phase 0.5 through 0.8 trace the data path end to end, populate every panel, and verify against induced failures. The criterion is unambiguous: *no field displays `--` when the system is running*, and killing Gateway must visibly change the dashboard within ten seconds.

Phase 0.9's audit of V2Plan2.0's Phase 15 criteria is worth watching — it may reveal the same tick-without-testing pattern elsewhere.

**Goal 3 — Paper and Live Dashboards with a disabled Control Strategy. Yes, once §1 is applied.**

Without the instance seed, Phase 8 ships a working sidebar with nothing in it. With §1 and §2 applied, you see the shell at roughly day 17 and the full view at day 45.

## Is the plan ready to develop?

**Yes, once §1 is applied.** §2 is a sequencing preference, not a correctness issue.

The plan has been through four rounds of review. The blocking technical issues — the SQLite table rebuild, the placeholder account chicken-and-egg — are resolved. The definitions that were asserted rather than specified are now specified. The interim live-first state is tracked with a mechanism that prevents it becoming permanent.

## What I would watch during execution

**Phase 0.11, the simultaneous market data test.** This is the one genuine unknown in the plan. Market data subscriptions are username-specific, and whether IBKR permits two concurrent sessions consuming a shared entitlement is unverified. If it does not, one connection silently degrades to delayed data and the market-data-type check escalates that account to `reduce_only`. That would be a cost decision — a second subscription — and it is better discovered on day 6 than during Phase 2.

**Phase 1's table rebuild against real trade history.** Fifteen tables, every index dropped and recreated, run with MIDAS stopped. The backup-then-verify-then-migrate procedure is specified; the thing to watch is that the verification actually runs before the drop, not after.

**Phase 3's headline test.** A paper reconciliation break escalating paper only, with live continuing at `normal`. If that passes on the first attempt without the scope registry being wired, something is not being tested — investigate rather than accepting.
