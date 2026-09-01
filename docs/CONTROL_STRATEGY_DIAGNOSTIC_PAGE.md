# CONTROL_STRATEGY_PLAN.md — New Phase 5: Control Strategy Diagnostic Page

**For:** Claude Code
**Target:** `CONTROL_STRATEGY_PLAN.md` — add as Phase 5

---

## Purpose, and how it differs from the Health Dashboard

| | Health Dashboard | Control Strategy Page |
|---|---|---|
| Question | Is the system well **right now**? | Is the pipeline **correct**, across hundreds of repetitions? |
| Data | Point-in-time state | Aggregate over cycles |
| Audience | Operator | Developer, debugging |
| Lifespan | Permanent | **Diagnostic — may be removed after the MVP proves out** |

**Route:** `/control-strategy` — standalone page, not in the sidebar, reached by URL. Behind auth.

**Every panel must answer: what failure does this reveal?** A panel that displays data without localizing a fault is decoration.

---

## The pipeline this page must make visible

Every stage a signal passes through, and therefore every place a cycle can die:

```
bar close → context builder → strategy evaluate → rules → risk gate →
sizer → reservation → intent translator → order builder → bracket
validator → journal → pacer → broker submit → ack → fill → position
update → tripwire arm → commission → slippage → decision log
```

Twenty stages. When cycle 47 fails, the page should tell you which one in under ten seconds.

---

# Section 1 — Harness Control

**Reveals:** nothing. It is the control surface.

| Element | Detail |
|---|---|
| Start / Stop | One click each |
| Instance selector | Which instances are running |
| Seed | Current seed, plus a "restart with seed" field for replaying a failure |
| Cycle counter | Completed · passed · failed |
| Uptime | How long the harness has run this session |
| Trades per hour | Actual rate, against expected |

**The seed field matters.** A failure at cycle 47 with seed 12345 must be reproducible by restarting with that seed.

---

# Section 2 — The Cycle Table

**The core of the page.** One row per cycle, newest first, live-updating.

**Reveals:** which specific cycles failed, and on which check.

| Column | Notes |
|---|---|
| # | Cycle number |
| Instance | Which instance |
| Dir | LONG / SHORT / FLIP |
| Phase | IDLE / OPENING / HOLDING / CLOSING |
| Opened | Timestamp |
| Held | Actual hold duration versus intended |
| Qty | Intended vs filled — **a mismatch is a sizer or fill-handling bug** |
| Entry | Decision price → fill price, with slippage in cents and bps |
| Exit | Same |
| Trips | Armed / disarmed count — **should always be 2 / 2** |
| Recon | Two indicators: while-open, when-flat |
| Checks | e.g. `10/10` — click to expand |
| P&L | Realised, net of commission |
| Outcome | `completed` · `stopped_out` · `failed` · `in_progress` |

**Row colouring:** green all checks passed · amber stopped out (a valid outcome, worth noticing) · red one or more checks failed.

**Click a row → the drill-down in Section 8.**

**Filters:** failed only · by instance · by direction · by outcome.

---

# Section 3 — Pipeline Funnel

**The highest-value diagnostic on the page.** Shows where evaluations drop out.

```
Evaluations                    847  ████████████████████
  ├─ Context built             847  ████████████████████
  ├─ Strategy evaluated        847  ████████████████████
  ├─ Signal produced           94   ██                    (753 no-change)
  ├─ Passed rules              94   ██
  ├─ Passed risk gate          93   ██                    (1 rejected)
  ├─ Sized                     93   ██
  ├─ Reserved                  93   ██
  ├─ Intent translated         93   ██
  ├─ Order built               93   ██
  ├─ Bracket validated         93   ██
  ├─ Journalled                93   ██
  ├─ Submitted                 93   ██
  ├─ Acknowledged              93   ██
  └─ Filled                    92   ██                    (1 pending)
```

**Reveals:** a stage where evaluations vanish unexpectedly. If 94 signals produced 90 orders, four went somewhere and this shows where.

**Each drop-out is clickable** and lists the reason — which rule vetoed, which risk check rejected, which validation failed.

**The `no-change` figure is a real check.** With 5-second bars and a 45-second hold, ~9 evaluations per cycle should produce exactly one signal. A rising signal-per-cycle ratio means the no-op delta detection is broken and duplicate orders are being generated.

---

# Section 4 — Order Lifecycle Timeline

**Reveals:** where latency lives, and which component is slow.

The six slippage fields are six timestamps. Render them as a horizontal timeline for the selected order:

```
decision ──── submit ──── ack ──── fill
    │  47ms     │  112ms   │  238ms  │
    │           │          │         │
  $612.34    $612.34   $612.35   $612.37

MIDAS overhead:  47ms   (decision → submit)
Network + IBKR: 112ms   (submit → ack)
Market:         238ms   (ack → fill)
Total slippage: 3¢ / 0.5 bps
```

**The three intervals localize a slowdown:**

| Interval | Slow means |
|---|---|
| decision → submit | MIDAS is slow — pacer queue, journal write, or order construction |
| submit → ack | Network or Gateway |
| ack → fill | Market conditions, or a limit price too far from the touch |

**Aggregate view:** p50 and p99 for each interval across all cycles. A rising decision→submit p99 is MIDAS degrading and nothing else will tell you.

---

# Section 5 — Market Data Ingestion

**Reveals:** stale or gapped data, which corrupts everything downstream silently.

| Metric | Failure it reveals |
|---|---|
| Bar arrival interval | Actual vs expected 5s. Drift means subscription problems. |
| Bars received / expected this session | **Gaps mean missed evaluations** |
| Last bar age | Should never exceed one interval plus settle |
| Market data type per symbol | **Must be 1 (live). Silent degradation to delayed is the killer.** |
| Snapshot age at decision time | **How stale was the price used to compute stop and target?** |
| Bar-close → evaluation start latency | Settle delay working as configured |
| Data farm status | Per farm, with last change |

**The snapshot-age metric is the one nobody thinks to measure.** If stop and target are computed from a quote that was 4 seconds old, the levels are wrong by whatever moved in those 4 seconds. Show it per cycle and in aggregate.

**Add a small bar-arrival sparkline** — 60 bars, showing interval consistency. Gaps and jitter are visible instantly.

---

# Section 6 — Live Position and Tripwires

**Reveals:** state divergence between MIDAS and IBKR, in real time.

**Current position, side by side:**

| | MIDAS | IBKR | Match |
|---|---|---|---|
| Quantity | +100 | +100 | ✓ |
| Avg entry | $612.34 | $612.34 | ✓ |
| Unrealised P&L | +$4.00 | +$4.00 | ✓ |

**A mismatch here is the reconciliation break, visible before the reconciler runs.**

**Armed tripwires:**

| Type | Level | Enforced by | Broker order ID | Live at IBKR |
|---|---|---|---|---|
| stop | $600.09 | broker | 1847 | ✓ |
| target | $624.59 | broker | 1848 | ✓ |

**"Live at IBKR" is verified by `reqAllOpenOrders`**, not assumed from local state. A tripwire recorded locally but absent at the broker is an unprotected position.

---

# Section 7 — P&L Verification

**You asked for P&L, and there is a genuine diagnostic use beyond profit.**

**P&L is not measuring performance here. It is verifying arithmetic.**

| Metric | Purpose |
|---|---|
| Expected P&L | Computed independently from fills: `(exit − entry) × qty − commission` |
| Recorded P&L | What the system computed |
| **Delta** | **Must be zero. Non-zero is a calculation bug.** |
| Commission: expected vs actual | Verifies commission reconciliation |
| Provisional vs final count | Positions still awaiting `commissionReport` |

**Session totals:** realised, unrealised, commission paid, trade count, average per trade.

Label the panel plainly: **"P&L here verifies calculation correctness. Profit is not a success criterion."** Otherwise someone reads it as performance.

**A non-zero delta is a real bug** — it means fills and P&L disagree, and that would corrupt every attribution figure later.

---

# Section 8 — Cycle Drill-Down

**Reveals:** everything about one cycle. Opens when a row is clicked.

**Tabs:**

**Checks** — all ten, each pass/fail, with the actual and expected values on failures.

**Timeline** — every event with timestamp: bar close · evaluation start · signal · rules · risk gate · sizing · reservation · intent · order built · journalled · queued · submitted · acked · filled · position updated · tripwires armed · commission · exit sequence · disarmed · reconciled.

**Decision log** — the raw rows for this cycle, both evaluations that produced signals and those that did not.

**IBKR messages** — every message exchanged during this cycle, with codes and text. **This is where you find the thing nothing else caught.**

**Orders** — every order, with full state transitions.

**Reconciliation** — both runs, with the envelope values used.

---

# Section 9 — Aggregate Health

**Reveals:** intermittent problems that no single cycle shows.

| Metric | Watch for |
|---|---|
| Check pass rate over time | A declining rate means degradation |
| Failures by check type | Which check fails most — the weakest link |
| Fill latency p50/p99 trend | Rising means Gateway or network degradation |
| Slippage distribution | Histogram in bps. Establishes the paper baseline for later live comparison. |
| Cycles by outcome | completed / stopped_out / failed |
| Reservations: created vs released | **A gap is a leak** |
| Tripwires: armed vs disarmed | **A gap is a leak** |
| Memory and listener counts | Flat over the session, or something accumulates |

**The two leak checks are the most valuable.** A reservation or tripwire that is never released will not fail any single cycle — it accumulates silently and eventually blocks trading or leaves stale orders at the broker.

---

# Section 10 — Raw Event Stream

**Reveals:** the thing nothing else caught.

Live-tailing feed, filterable by: IBKR messages · pipeline stages · orders · errors only.

Pausable, with search. Colour-coded by severity.

**Include IBKR error codes with their text.** An unrecognised code appearing repeatedly is a signal, and it belongs here.

---

# Schema

```sql
CREATE TABLE control_cycles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cycle_number INTEGER NOT NULL,
  instance_id TEXT NOT NULL,
  account_id TEXT NOT NULL,
  direction TEXT NOT NULL,              -- long | short | flip
  seed TEXT NOT NULL,
  intended_hold_ms INTEGER NOT NULL,
  actual_hold_ms INTEGER,
  opened_at INTEGER,
  closed_at INTEGER,
  intended_qty INTEGER,
  filled_qty INTEGER,
  entry_order_id TEXT,
  exit_order_id TEXT,
  entry_decision_price_cents INTEGER,
  entry_fill_price_cents INTEGER,
  exit_decision_price_cents INTEGER,
  exit_fill_price_cents INTEGER,
  snapshot_age_ms INTEGER,              -- staleness of the quote used for stop/target
  tripwires_armed INTEGER,
  tripwires_disarmed INTEGER,
  recon_open_result TEXT,
  recon_flat_result TEXT,
  expected_pnl_cents INTEGER,
  recorded_pnl_cents INTEGER,
  commission_cents INTEGER,
  evaluations_count INTEGER,            -- should be ~9; more signals than 1 is a bug
  signals_count INTEGER,
  orders_count INTEGER,                 -- MUST be 1 for entry
  checks_passed TEXT,                   -- JSON array
  checks_failed TEXT,                   -- JSON array with actual vs expected
  outcome TEXT NOT NULL,
  failure_stage TEXT,                   -- which pipeline stage, if failed
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_cycles_number ON control_cycles(cycle_number DESC);
CREATE INDEX idx_cycles_failed ON control_cycles(cycle_number DESC)
  WHERE outcome = 'failed';

CREATE TABLE control_cycle_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  cycle_number INTEGER NOT NULL,
  stage TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  duration_us INTEGER,
  detail TEXT,
  FOREIGN KEY (cycle_number) REFERENCES control_cycles(cycle_number)
);
CREATE INDEX idx_cycle_events ON control_cycle_events(cycle_number, timestamp);
```

**`failure_stage` is what makes the funnel work.** Every failure records which of the twenty stages it died at.

---

# Sub-phases

**Phase 5 — Control Strategy Diagnostic Page. 3 days (24 hours).**

| # | Deliverable | Hours |
|---|---|---|
| 5.1 | Page shell at `/control-strategy`, auth, schema, SSE | 3 |
| 5.2 | Harness control — start, stop, seed, restart-with-seed | 2 |
| 5.3 | Cycle table with filters and row colouring | 4 |
| 5.4 | **Pipeline funnel with clickable drop-outs** | 4 |
| 5.5 | Order lifecycle timeline, per-order and aggregate | 3 |
| 5.6 | Market data panel with snapshot-age and bar sparkline | 2 |
| 5.7 | Live position and tripwires, MIDAS vs IBKR side by side | 2 |
| 5.8 | P&L verification with the delta check | 1 |
| 5.9 | Cycle drill-down, all six tabs | 3 |

Aggregate health and the raw event stream fold into 5.3 and 5.9.

---

# Exit criteria

- [ ] Reachable at `/control-strategy`, behind auth, not in the sidebar
- [ ] Harness starts and stops from the page
- [ ] **Restarting with a recorded seed reproduces the identical cycle sequence**
- [ ] Cycle table updates live via SSE; failed cycles are visually obvious
- [ ] **The funnel shows the drop-out at every stage, and each is clickable to its reason**
- [ ] **Evaluations-to-signals ratio is displayed — a rising ratio catches broken no-op detection**
- [ ] Order timeline shows all three intervals with p50/p99 aggregates
- [ ] **Snapshot age at decision time is recorded per cycle and shown in aggregate**
- [ ] Market data type is verified continuously, not once — silent degradation surfaces here
- [ ] **Live position shows MIDAS and IBKR side by side, with mismatches highlighted**
- [ ] **Tripwire "live at IBKR" is verified via `reqAllOpenOrders`, not assumed**
- [ ] **P&L delta is computed and displayed; non-zero is flagged as a bug**
- [ ] **Reservations created versus released, and tripwires armed versus disarmed — gaps flagged as leaks**
- [ ] Drill-down shows all six tabs including raw IBKR messages
- [ ] A deliberately induced failure — kill Gateway mid-cycle — appears correctly with `failure_stage` populated
- [ ] Bootstrap 4 / SB Admin 2

---

# The three panels that earn the page

If the build has to be trimmed, keep these:

**The pipeline funnel.** It converts "something failed" into "it failed at the risk gate" in one glance. Everything else is detail once you know the stage.

**The reservation and tripwire leak counters.** These catch the failure class that no single cycle reveals — slow accumulation that eventually blocks trading or leaves stale orders at the broker.

**The P&L delta.** A non-zero delta means fills and P&L calculation disagree, which would silently corrupt every attribution figure the system ever produces.

---

# One thing to state in the plan

> This page is a diagnostic instrument, not an operational dashboard. It may
> be removed once the pipeline is proven. Build it to be informative rather
> than beautiful, and do not let its requirements shape the architecture it
> observes.
