# LIVE_PAPER_UPDATE.md — Required Revisions

**For:** Claude Code
**Target:** `LIVE_PAPER_UPDATE.md`

The plan is well-structured and the seven phases are sound. Three changes are required, one of which is a sequencing correction that must be applied before any other work.

---

# PART 1 — CRITICAL: Add Phase 0, Baseline Remediation

## 1.1 — What the screenshot shows

The current Health Dashboard renders its layout correctly and **displays no data whatsoever.** Every field reads `--`:

- System Vitals: Overall, Mode, Accepting Work, Commit, Node — all `--`
- IBKR Connection: State, Latency, Account, Market Data, Clock Drift, Disconnects Today — all `--`
- Scheduler: Running, Market Phase, Drift, Skipped Ticks, Last Tick, Next Tick — all `--`
- Pipeline and Database: same
- Connection status: **stuck at "Connecting..."**

## 1.2 — Why this blocks everything downstream

**This is not a multi-account problem. It is a V2Plan2.0 Phase 15 defect.**

Phase 15's exit criteria included *"all twelve organs reflect real state, verified by inducing each amber and red condition."* A dashboard displaying `--` in every field cannot have satisfied that. Either the criteria were ticked without being tested, or the health aggregator, its endpoints, and the frontend were never connected end to end.

**The consequences for this plan:**

- **Phase 2** cannot verify "both connections establish independently" when zero currently establish
- **Phase 6** cannot extend a dashboard to two accounts when it displays nothing for one
- **Every isolation test in Phase 7** depends on observable state that is not currently observable
- If something fails during Phase 3, you cannot tell whether the partition broke or the dashboard was already broken

**Build multi-account on a working baseline, or you will be debugging two layers at once.**

## 1.3 — Insert PHASE 0 — Baseline Remediation

Before Phase 1. Follow the standard template.

**Goal:** One IBKR connection established and stable, and the existing Health Dashboard displaying real data in every panel.

**Framing to state in the phase:** this is V2Plan2.0 remediation, not new work. It closes exit criteria that were marked complete but are not.

### Sub-phases

| # | Deliverable | Hours |
|---|---|---|
| 0.1 | **Diagnose the connection failure.** Why is it stuck at "Connecting..."? Gateway running? Port correct — 4002 for paper Gateway, not 7497? API enabled? Trusted IP set? Client ID collision? Report the root cause before fixing. | 4 |
| 0.2 | **Establish and hold the paper connection.** Reaches `ready`, survives a forced disconnect, recovers unattended. | 4 |
| 0.3 | **Trace the health data path end to end.** Aggregator → endpoint → frontend fetch → render. Identify where it breaks. Report which layer. | 4 |
| 0.4 | **Populate System Vitals.** Overall, Mode, Accepting Work, Commit, Node, Connection — real values, updating. | 4 |
| 0.5 | **Populate every panel.** IBKR Connection, Scheduler, Pipeline, Database — every field showing real data. | 6 |
| 0.6 | **Verify against induced conditions.** Kill Gateway; watch the panels change. Restore; watch recovery. This is the test Phase 15 required and did not receive. | 4 |
| 0.7 | **Audit V2Plan2.0 Phase 15 exit criteria.** Untick anything not genuinely verified. Report the list. | 2 |

### Exit criteria

- [ ] IBKR paper connection reaches `ready` and holds
- [ ] Connection survives a forced disconnect and recovers unattended
- [ ] **No field on the Health Dashboard displays `--` when the system is running**
- [ ] Every System Vitals field shows a real value that changes when the underlying state changes
- [ ] Every panel — Connection, Scheduler, Pipeline, Database — is populated
- [ ] Killing Gateway visibly changes the dashboard within 10 seconds; restoring it visibly recovers
- [ ] The stale-data indicator works: a value past its refresh interval renders muted with its age
- [ ] SSE or polling confirmed working — state which is in use
- [ ] **A written audit of V2Plan2.0 Phase 15 criteria, with anything unverified unticked and reported**

**Effort:** 4 days (28 hours).

### 1.4 — Also add to Phase 0

**Report honestly on how this shipped.** Not to assign blame, but because the same gap may exist in other phases. One paragraph: which criteria were ticked without verification, and whether the same pattern appears elsewhere. This is exactly what the phase log's Deviations field is for.

---

# PART 2 — Topbar changes (revise Phase 6)

## 2.1 — Remove the global PAPER badge

`views/partials/topbar.ejs` currently shows a **PAPER** badge as a global application state. That is precisely the model this plan replaces.

**Remove it.** Paper versus live is a property of a strategy instance, not of the application. A global badge would be actively misleading once instances can differ — and dangerously so, since it would read PAPER while live instances trade.

**Add to Phase 6 exit criteria:**
- [ ] The global PAPER/LIVE badge is removed from the topbar
- [ ] No application-level paper/live indicator exists anywhere in the UI

## 2.2 — Two connection indicators in the topbar

Replace the single `IBKR` badge with two, each independently coloured:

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

**That last point matters.** A missing badge is ambiguous — it could mean not configured or it could mean the UI broke. Grey and labelled is unambiguous.

**System Health circle** reflects the **worst state across both connections plus all other organs.**

**Add to Phase 6 sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 6.8 | Remove global PAPER badge; add dual connection indicators with independent state and dropdowns | 4 |

## 2.3 — Both connections in one Health Dashboard box

You asked whether both accounts could share a Bootstrap box. **Yes, and for the connection panel specifically it is the right choice.**

The distinction worth drawing:

| Concern | Scope | Where it lives |
|---|---|---|
| **Connection health** | System-level | **One shared panel, both accounts side by side** |
| Positions, orders, strategies, P&L | Account-level | **Separate dashboards** |

Connection health is infrastructure — you want both at once, because "is my plumbing up" is a single question. Positions are account state, and mixing those is how you misread which account you are looking at.

**The shared connection panel:**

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

**Add to Phase 6 sub-phases:**

| # | Deliverable | Hours |
|---|---|---|
| 6.9 | Shared dual-connection panel, two columns in one card, present on both dashboards | 4 |

**Phase 6 effort rises from 4 days to 5.**

---

# PART 3 — Strengthen Phase 2's connection verification

Phase 2's criteria cover independence but not the operator-facing question: **are both actually connected, and can I see it?**

**Add to Phase 2 exit criteria:**

- [ ] **Both connections reach `ready` simultaneously and hold for a full session**
- [ ] Each connection's account ID is confirmed correct — paper begins with `D`, live does not
- [ ] Each reports its own latency, farm status, and clock drift independently
- [ ] **Both are visible in the topbar and in the shared connection panel** — a connection that works but cannot be seen is not verified
- [ ] Killing paper leaves live at `ready`, visibly, in the UI
- [ ] Killing live leaves paper at `ready`, visibly, in the UI
- [ ] Both recover independently after their respective Gateway restarts
- [ ] A client ID collision between the two is detected and refuses startup

**Add a sub-phase:**

| # | Deliverable | Hours |
|---|---|---|
| 2.7 | Both connections verified live and visible: dual Gateway running, both `ready`, both rendering in the UI | 4 |

**Phase 2 effort rises from 4 days to 4.5.**

---

# PART 4 — Smaller corrections

## 4.1 — Phase 6 depends on Phase 0

Add Phase 0 to Phase 6's `Inherits`. Building dual dashboards requires a working single dashboard.

## 4.2 — Update the phase sequence table

| # | Phase | Days |
|---|---|---|
| **0** | **Baseline Remediation** | **4** |
| 1 | Account Model | 3 |
| 2 | Dual Broker Adapters | 4.5 |
| 3 | Partition the Safety Layer | 5 |
| ⟶ | **GATE A — Isolation** | |
| 4 | Routing and the Live Guard | 3 |
| 5 | Promotion Workflow | 4 |
| 6 | Dual Dashboards | 5 |
| 7 | Isolation Testing | 3 |
| ⟶ | **GATE B — Live Capable** | |

**Total: 26 → 31.5 days.**

## 4.3 — Add a gate after Phase 0

**GATE 0 — Baseline.** Cannot proceed to Phase 1 until:

- [ ] One IBKR connection established and stable
- [ ] Every Health Dashboard field displays real data
- [ ] Inducing a failure visibly changes the dashboard
- [ ] The V2Plan2.0 Phase 15 audit is complete and reported

*What you can do: open the Health Dashboard and see what MIDAS is actually doing. Kill Gateway and watch it notice.*

**This gate exists because everything after it depends on being able to observe the system.**

## 4.4 — Add to START HERE

> **Before this plan begins:** MIDAS currently shows no IBKR connection and a
> Health Dashboard with no data. Phase 0 fixes that. Multi-account work
> cannot be verified on a system whose state cannot be observed.

## 4.5 — Add a standing constraint

> **A dashboard field that cannot display real data is a defect, not a
> placeholder.** A panel rendering `--` in normal operation means the data
> path is broken and must be treated as such.

---

# Priority

| # | Change | Why |
|---|---|---|
| 1 | **Insert Phase 0 and Gate 0** | Nothing downstream is verifiable without it |
| 2 | Remove the global PAPER badge (6.8) | Actively misleading once instances differ |
| 3 | Dual connection indicators in the topbar (6.8) | The operator's primary at-a-glance check |
| 4 | Shared dual-connection panel (6.9) | Connection health is system-level, not per-account |
| 5 | Strengthen Phase 2 verification (2.7) | A connection that cannot be seen is not verified |
| 6 | Sequence table, gate, START HERE, constraint | Consistency |
