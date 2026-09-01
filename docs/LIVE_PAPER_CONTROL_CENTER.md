# LIVE_PAPER_UPDATE.md — Addition: The Control Center

**For:** Claude Code
**Target:** `LIVE_PAPER_UPDATE.md`

Add **Phase 9 — Control Center**, plus a minimal read-only version pulled forward into Phase 0.

---

## 1 — The design principle

**A Control Center that makes dangerous switches easy to reach is itself a risk surface.** `MIDAS_NO_TRADE` exists precisely because it is hard to remove by accident. A one-click browser toggle undoes that.

So the page follows the same asymmetric friction already applied to promotion:

| Direction | Friction |
|---|---|
| **Increases safety** — kill switch, force-all-paper, pause, escalate mode | One click. Always available. Confirmation only where it closes positions. |
| **Decreases safety** — enable live, resume trading, clear a mode cause, promote | Typed confirmation, preconditions displayed, and an audit entry naming who and why. |
| **Last line of defence** — `MIDAS_NO_TRADE`, Read-Only API | **Not UI-toggleable at all.** Displayed with current state and instructions to change. |

**The page is primarily an inventory, secondarily a control panel.** Visibility solves the black-box problem. Toggleability is granted selectively.

---

## 2 — Navigation

Bottom of the main sidebar, separated from daily-use navigation:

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

---

## 3 — Page sections

### Section 1 — Live Readiness (top, most prominent)

**The most valuable thing on this page.** A rendered checklist of exactly what is blocking live trading right now.

```
┌─ LIVE READINESS ──────────────────────────────────┐
│                                                    │
│  ✗ NOT READY — 4 items outstanding                 │
│                                                    │
│  ✗ MIDAS_NO_TRADE is true                          │
│      Blocks all orders at the adapter boundary     │
│      → Remove from .env and restart                │
│                                                    │
│  ✗ Read-Only API enabled on live Gateway           │
│      IBKR refuses all orders on this connection    │
│      → Gateway → Configure → API → uncheck         │
│                                                    │
│  ✗ IBKR_LIVE_ENABLED is false                      │
│      Live adapter is not instantiated              │
│      → Set true in .env and restart                │
│                                                    │
│  ✗ Gate B not passed                               │
│      Isolation testing incomplete (Phase 7)        │
│      → 12 isolation tests, 0 passing               │
│                                                    │
│  ✓ Paper connection established                    │
│  ✓ Live connection established                     │
│  ✓ Both accounts reconciling clean                 │
│                                                    │
└────────────────────────────────────────────────────┘
```

Each blocking item states **what it blocks** and **how to change it**. Items that are not UI-toggleable say so and give the exact steps.

**This is the section that answers "what do I still need to do."**

### Section 2 — Emergency Controls

Always visible, always available, in **every mode**. Red-bordered card, top of the controls area.

| Control | Effect | Friction |
|---|---|---|
| **KILL SWITCH** | Cancel all children, confirm, flatten all positions on all accounts, set mode `flatten` | Confirmation modal |
| **Force All Paper** | Every instance forced to paper regardless of config | Confirmation modal |
| **Wind Down — Paper** | Stop opening; close via exit logic; force-flatten after grace | Confirmation modal |
| **Wind Down — Live** | Same, live account | Typed confirmation |

**These work regardless of `MIDAS_NO_TRADE`.** Reducing risk is never blocked. State that explicitly — it is the one exception to the trade block, and it must be deliberate rather than accidental.

### Section 3 — Global Safety Switches (view-only)

Displayed with state and change instructions. **No toggles.**

| Switch | State | Where it lives | How to change |
|---|---|---|---|
| `MIDAS_NO_TRADE` | ● TRUE — orders blocked | `.env` | Edit and restart |
| `IBKR_LIVE_ENABLED` | ● FALSE — adapter not instantiated | `.env` | Edit and restart |
| `MIDAS_FORCE_ALL_PAPER` | ● FALSE | `.env` | Edit and restart, or use Emergency Controls |
| Read-Only API — Paper | ● Disabled | IB Gateway | Gateway → Configure → API |
| Read-Only API — Live | ● **ENABLED** | IB Gateway | Gateway → Configure → API |

**Why view-only:** these are the last line of defence. Requiring a file edit and a restart means a browser session — compromised, mistaken, or left open on a phone — cannot remove them.

### Section 4 — Tracked Reversals

The interim-state table, rendered live.

| Reversal | Reverses | Restore by | Days active | Status |
|---|---|---|---|---|
| Read-Only API on live | V2Plan2.0 Phase −1 | Gate B | 3 | ● Active |
| `MIDAS_NO_TRADE=true` | — | Gate B | 3 | ● Active |
| Live before isolation proven | Phase 4 sequencing | Gate B | 3 | ● Active |

**"Days active" is the important column.** A temporary measure with a rising number is a measure becoming permanent by accident. Amber past 14 days, red past 30.

### Section 5 — Account Controls

Per account, side by side:

| Element | Detail |
|---|---|
| Current mode | Badge — `normal` / `reduce_only` / `wind_down` / `flatten` |
| Active mode causes | Each with scope, source, raised-at, and clear condition |
| Clear a cause | **Requires a typed reason.** Recorded and shown in the daily report. |
| Escalate mode | One click, no reason required |
| De-escalate | Typed confirmation plus a reason |
| Connection state | Live status, latency, account ID |

**Repeated clears of the same cause within a window are flagged** — that pattern means either a recurring bug or a wrong threshold.

### Section 6 — Strategy Instances

Table, all instances, both accounts.

| Column | Control |
|---|---|
| Instance and symbol | — |
| Account | Badge, and the promote/demote action |
| State | Active / Paused toggle — one click |
| Circuit | State, and a manual re-arm after a trip |
| Ramp | Sessions remaining, if ramping |
| Position | Open position indicator |
| Actions | Pause · Flatten and Pause · Promote · Demote |

**Promote** requires: criteria met, `promotable: true`, and typing the instance ID.
**Demote** is one click, always, no criteria.

### Section 7 — Rules

| Column | Control |
|---|---|
| Rule ID and version | — |
| Enabled | Toggle |
| Scope | Which instances, categories, symbols |
| Vetoes today / all-time | — |
| Circuit state | Manual re-arm |

**Disabling a rule decreases safety** — typed confirmation, and the reason is logged.

### Section 8 — Feature Flags

| Flag | State | Notes |
|---|---|---|
| Reactive layer | ● Disabled | Requires tick subscriptions — post-MVP |
| Blackout rule | ● Disabled | Enable to halt around FOMC/CPI |
| Loss cooldown rule | ● Disabled | |

Toggleable, with the effect of each stated inline.

### Section 9 — Manual Actions

One-click, all logged:

- **Reload config** — validates before applying
- **Reconcile now** — per account
- **Backup now** — `VACUUM INTO` snapshot
- **Send test notification** — verifies the Telegram path end to end
- **Re-run health check** — forces an aggregator refresh

### Section 10 — Audit Trail

The last 50 control actions: timestamp, actor, action, reason where required, result.

**Every toggle on this page writes an audit row.** A control panel without an audit trail cannot answer "who turned that off and when."

---

## 4 — Cross-cutting requirements

**Auth.** Behind the existing layer. **Safety-decreasing actions require password re-entry**, even in an active session — the same reason banks re-prompt before a transfer.

**Every action is logged** to `control_actions`: timestamp, user, action, previous state, new state, reason, result.

**Confirmation modals state consequences**, not just "are you sure." *"This will close 3 open positions at market on the LIVE account."*

**State is live.** Toggles reflect actual system state via SSE, not the state at page load. A switch flipped elsewhere updates here.

**Mobile-usable.** The kill switch in particular must be reachable and operable on a phone.

**Bootstrap 4 / SB Admin 2.**

---

## 5 — Schema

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

---

## 6 — Sub-phases

**PHASE 9 — Control Center. Effort: 4 days (32 hours).**

| # | Deliverable | Hours |
|---|---|---|
| 9.1 | Page shell, sidebar link, auth, `control_actions` table | 4 |
| 9.2 | **Live Readiness checklist** with blocking items and change instructions | 6 |
| 9.3 | Emergency Controls — kill switch, force-all-paper, wind-down per account | 4 |
| 9.4 | Global Safety Switches — view-only with instructions | 2 |
| 9.5 | Tracked Reversals with days-active ageing | 2 |
| 9.6 | Account Controls — mode, causes, clear with reason | 4 |
| 9.7 | Strategy Instances — pause, promote, demote, circuit re-arm | 4 |
| 9.8 | Rules and Feature Flags | 3 |
| 9.9 | Manual Actions | 2 |
| 9.10 | Audit trail view; re-auth on safety-decreasing actions; SSE | 1 |

### Exit criteria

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

---

## 7 — Pull a minimal version forward into Phase 0

The Readiness checklist and Tracked Reversals are **most valuable during the interim**, which is now. Both are read-only displays of state that already exists.

**Add sub-phase 0.12 — Safety Status page. 4 hours.**

Read-only. No controls. Shows:

- Live Readiness checklist with blocking items
- Global Safety Switches with current state
- Tracked Reversals with days active
- Both connection states

**Exit criteria:**
- [ ] Reachable at `/control`, sidebar link present
- [ ] Accurately reflects `MIDAS_NO_TRADE`, `IBKR_LIVE_ENABLED`, and Read-Only API state per Gateway
- [ ] **No control, toggle, or button exists on the page** — read-only in this phase
- [ ] Tracked Reversals shows all three interim reversals with days active

Phase 9 then adds the controls to an existing page rather than building from nothing.

---

## 8 — Sequence update

| # | Phase | Days |
|---|---|---|
| 0 | Baseline Remediation | **5** (+0.5 for 0.12) |
| 1–7 | *(unchanged)* | 23 |
| 8 | Strategy Dashboard | 6 |
| **9** | **Control Center** | **4** |

**Total: 38 → 42.5 days.**

---

## 9 — One thing to state in the plan

> **The Control Center makes the system's safety state visible. It does not
> make it convenient to disable.**
>
> Switches that reduce risk are one click. Switches that increase it require
> typed confirmation, re-authentication, and an audit entry. The last line of
> defence — `MIDAS_NO_TRADE` and the broker's Read-Only API — is deliberately
> not toggleable from a browser at all.
>
> Visibility is the goal. Convenience is not.

---

## Priority

| # | Item | Why |
|---|---|---|
| 1 | Phase 0.12 read-only Safety Status | Valuable now, during the interim |
| 2 | Live Readiness checklist | Answers "what is left" without reconstructing it from memory |
| 3 | Global switches view-only | The last line of defence must not be one click |
| 4 | Emergency Controls in every mode | Reducing risk is never blocked |
| 5 | Audit trail | A control panel without one cannot answer who changed what |
| 6 | Tracked Reversals ageing | Stops temporary becoming permanent |
| 7 | Re-auth on safety-decreasing actions | A left-open session should not be able to enable live |
