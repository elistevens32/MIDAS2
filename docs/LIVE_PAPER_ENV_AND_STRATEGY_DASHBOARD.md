# LIVE_PAPER_UPDATE.md — Environment Configuration and Strategy Dashboard

**For:** Claude Code
**Target:** `LIVE_PAPER_UPDATE.md`

Two additions. The environment specification is required before Phase 2 can run. The Strategy Dashboard is a new Phase 8.

---

# PART 1 — Environment configuration

## 1.1 — The distinction that matters

**MIDAS never handles IBKR credentials.**

IBC authenticates the Gateway using a username and password in its own config file. MIDAS connects to an already-authenticated socket and knows nothing about the login. Your IBKR password appears in **IBC's config, not `.env`, and never in the repository.**

| Layer | Holds | Where |
|---|---|---|
| **IBC** | IBKR username and password | `~/ibc/config-paper.ini`, `~/ibc/config-live.ini` — outside the repo, `chmod 600` |
| **`.env`** | Socket coordinates and account IDs | Repo root, gitignored |
| **MIDAS** | Neither | Reads `.env` only |

This means a compromised repository cannot expose your IBKR login.

## 1.2 — The `.env` specification

Add this to the plan as a named section, and create `.env.example` with these keys and no values.

```bash
# ─────────────────────────────────────────────────────────────
# IBKR — PAPER ACCOUNT
# ─────────────────────────────────────────────────────────────

# Where the paper Gateway is listening.
# 127.0.0.1 if Gateway runs on the same host as MIDAS.
IBKR_PAPER_HOST=127.0.0.1

# Socket port. IB GATEWAY paper is 4002.
# (TWS paper is 7497 — different application, different port.)
IBKR_PAPER_PORT=4002

# Client ID. Any integer, but MUST differ from the live client ID.
# Leave gaps so additional connections can be added later.
IBKR_PAPER_CLIENT_ID=10

# Paper account ID. Always begins with 'D'.
# Found in: Client Portal → Settings → Account Number, or the
# Gateway title bar, or the managedAccounts callback on connect.
IBKR_PAPER_ACCOUNT_ID=DU1234567

# Whether MIDAS instantiates this adapter at all.
IBKR_PAPER_ENABLED=true


# ─────────────────────────────────────────────────────────────
# IBKR — LIVE ACCOUNT
# ─────────────────────────────────────────────────────────────

IBKR_LIVE_HOST=127.0.0.1

# IB GATEWAY live is 4001. (TWS live is 7496.)
IBKR_LIVE_PORT=4001

# MUST differ from IBKR_PAPER_CLIENT_ID. A collision is detected
# at startup and refuses to start.
IBKR_LIVE_CLIENT_ID=20

# Live account ID. Does NOT begin with 'D'.
IBKR_LIVE_ACCOUNT_ID=U7654321

# HARD GATE. When false, the live adapter is never instantiated,
# no live connection is attempted, and no instance can route to it —
# regardless of any instance config. Leave false until Gate B passes.
IBKR_LIVE_ENABLED=false


# ─────────────────────────────────────────────────────────────
# SAFETY
# ─────────────────────────────────────────────────────────────

# Global live kill. When true, every instance is forced to paper
# regardless of its own configuration. Overrides IBKR_LIVE_ENABLED.
MIDAS_FORCE_ALL_PAPER=false


# ─────────────────────────────────────────────────────────────
# EXISTING — confirm these are present
# ─────────────────────────────────────────────────────────────

TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
HEALTHCHECK_HEARTBEAT_URL=
HEALTHCHECK_TRADING_LOOP_URL=
HEALTHCHECK_RECONCILIATION_URL=
HEALTHCHECK_DAILY_REPORT_URL=
HEALTHCHECK_BACKUP_URL=
HEALTHCHECK_PREOPEN_URL=
DATABASE_PATH=./data/midas.db
LITESTREAM_REPLICA_PATH=
NODE_ENV=production
```

## 1.3 — Where each value comes from

| Variable | Source |
|---|---|
| `*_HOST` | `127.0.0.1` unless Gateway runs on a different machine |
| `*_PORT` | Fixed by IBKR. **Gateway: 4002 paper, 4001 live.** Confirm in Gateway → Configure → API → Settings. |
| `*_CLIENT_ID` | Your choice. Any integer, must be unique per connection. |
| `IBKR_PAPER_ACCOUNT_ID` | Client Portal → Settings → Account Number. Begins with `D`. |
| `IBKR_LIVE_ACCOUNT_ID` | Same, for the live account. Does not begin with `D`. |
| `*_ENABLED` | Your choice. Start with live disabled. |

## 1.4 — Two Gateway instances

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

## 1.5 — Add to Phase 2

**New sub-phase 2.0 — Environment and Gateway configuration.** 4 hours, before any adapter code.

**Exit criteria:**
- [ ] `.env.example` contains every key with a comment, no values
- [ ] `.env` is gitignored; a repo scan finds no IBKR credentials
- [ ] IBC configs exist for both, outside the repo, `chmod 600`
- [ ] Both Gateway systemd units start on boot with staggered restart times
- [ ] Both accept API connections on their respective ports — verified with a test script
- [ ] Client ID collision is detected at startup and refuses to start
- [ ] `IBKR_LIVE_ENABLED=false` means the live adapter is never instantiated — verified structurally, not by config check alone
- [ ] `MIDAS_FORCE_ALL_PAPER=true` forces every instance to paper, overriding everything

---

# PART 2 — New PHASE 8: Strategy Dashboard

## 2.1 — What this is, and why it is separate

Phase 6 builds **health** dashboards — system diagnostics, connection state, resource usage. Phase 8 builds a **trading** view: what each strategy is doing, on a chart, with controls.

Different audience, different question. Health answers *is the system well.* This answers *is this strategy working.*

Add as Phase 8, after Phase 7. **Effort: 6 days.**

## 2.2 — Layout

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

**New page with its own sidebar**, separate from the main navigation. Reachable from the main sidebar as **Paper Dashboard** and **Live Dashboard**.

## 2.3 — Main sidebar additions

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

## 2.4 — Strategy sidebar

Lists instances for **this account only**. Grouped by state.

| Element | Detail |
|---|---|
| Instance name and symbol | `MA Cross · SPY` |
| State dot | Green active · grey paused · red circuit open · amber ramping |
| Position indicator | Small badge when a position is open, with direction |
| Today's P&L | Compact, colour-coded |
| Sort | Open positions first, then active, then paused |

**Show all instances, not only active ones.** You cannot un-pause a strategy you cannot see. Paused instances render dimmed with a distinct dot.

## 2.5 — The chart

**Use TradingView Lightweight Charts** — the open-source library, already chosen in V2Plan2.0 Phase 16. **Not the TradingView embedded widget**, which renders TradingView's own data and cannot overlay your fills, signals, or tripwire levels. That distinction is the whole point of the view.

**Overlays:**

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

**Controls:** timeframe selector limited to the strategy's declared timeframes. Date range navigation. A "live" toggle that pins to the latest bar and updates via SSE.

## 2.6 — The floating panel

Top-left, over the chart, compact, semi-transparent, collapsible.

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

## 2.7 — Pause semantics (specify this carefully)

**Pause is instance-scoped `reduce_only`.** It stops the instance opening or increasing a position. It does **not** abandon an open position — tripwires stay armed, exits still fire, the strategy is still evaluated so it can exit on its own terms.

That reuses the mode machinery already built rather than inventing a second mechanism.

**Two separate controls:**

| Control | Effect |
|---|---|
| **Pause** | Stop opening. Keep managing. Position remains under strategy and tripwire control. |
| **Flatten and Pause** | Close the position at market, then pause. Confirmation required. |

**Never let Pause silently abandon a position.** If a paused instance holds a position, the panel must say so prominently — a paused strategy with an open trade is a state the operator needs to see, not infer.

**Start** returns the instance to `normal` at instance scope. It cannot override an account or global mode cause — if the account is in `reduce_only`, starting an instance does not let it open.

## 2.8 — Gaps worth closing

**Multi-symbol strategies.** A strategy watching DIA to trade SPY has two symbols. **Chart the traded symbol; show watched symbols as a secondary pane or an overlay line.** Markers only ever appear on the traded symbol.

**Empty states.** A strategy with no trades yet renders a chart with no markers and a panel showing zeros — not a spinner, not an error. State it explicitly.

**Historical review.** Date navigation lets you look at last Tuesday. The floating panel then shows *that day's* figures, not today's. Make the switch obvious.

**Instances sharing a symbol.** Two instances on SPY: markers are filtered to the selected instance only. Optionally a toggle to show all instances on this symbol, colour-coded — genuinely useful for spotting whether two strategies are fighting each other.

**Chart data source.** Bars come from your bar store, not from TradingView. What renders is exactly what the strategy evaluated. If the chart and the strategy disagree, the chart is wrong and that is a bug worth finding.

## 2.9 — Sub-phases

| # | Deliverable | Hours |
|---|---|---|
| 8.1 | Page shell, own sidebar, main-nav entries for both accounts | 6 |
| 8.2 | Strategy sidebar with state dots, position indicators, sorting | 6 |
| 8.3 | Lightweight Charts integration; bars from the bar store | 6 |
| 8.4 | Entry, exit, and signal markers with tooltips | 8 |
| 8.5 | **Vetoed-signal markers from `rule_blocks`** | 4 |
| 8.6 | Tripwire level overlays; indicator overlays | 6 |
| 8.7 | Floating panel — all sections | 8 |
| 8.8 | Pause / Start / Flatten-and-Pause, with confirmations | 6 |
| 8.9 | Timeframe selector, date navigation, live toggle with SSE | 6 |
| 8.10 | Marker click through to the decision log | 4 |
| 8.11 | Empty states, multi-symbol handling, mobile layout | 6 |

**Effort: 6 days (66 hours).**

## 2.10 — Exit criteria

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

---

# PART 3 — Plan updates

## 3.1 — Sequence table

| # | Phase | Days |
|---|---|---|
| 0 | Baseline Remediation | 4 |
| 1 | Account Model | 3 |
| 2 | Dual Broker Adapters | **5** (+0.5 for 2.0) |
| 3 | Partition the Safety Layer | 5 |
| ⟶ | **GATE A — Isolation** | |
| 4 | Routing and the Live Guard | 3 |
| 5 | Promotion Workflow | 4 |
| 6 | Dual Health Dashboards | 5 |
| 7 | Isolation Testing | 3 |
| ⟶ | **GATE B — Live Capable** | |
| **8** | **Strategy Dashboard** | **6** |

**Total: 31.5 → 38 days.**

## 3.2 — Rename Phase 6

"Dual Dashboards" → **"Dual Health Dashboards"**, so it is distinguishable from Phase 8.

## 3.3 — Phase 8 sits after Gate B

Deliberately. The Strategy Dashboard is where you will spend your time day to day, but it is observability rather than safety. Isolation must be proven first — a beautiful trading view over an unproven partition is the wrong order.

## 3.4 — Add a standing constraint

> **Pause is instance-scoped `reduce_only`, never abandonment.** A paused
> instance keeps its tripwires armed and is still evaluated so it can exit.
> Closing a position is a separate, explicitly confirmed action.

---

# Priority

| # | Item | Why |
|---|---|---|
| 1 | `.env` specification and sub-phase 2.0 | Phase 2 cannot run without it |
| 2 | The IBC/`.env` credential separation | MIDAS must never hold IBKR credentials |
| 3 | `IBKR_LIVE_ENABLED` as a structural gate | Not a config check — the adapter must not instantiate |
| 4 | Phase 8 with pause semantics | The daily-use view; pause is the part easy to get dangerously wrong |
| 5 | Vetoed-signal markers | How you learn whether rules earn their place |
| 6 | Sequence, rename, constraint | Consistency |
