# Phase 5: Control Strategy Diagnostic Page

## Overview

Build a diagnostic page at `/control-strategy` that provides real-time visibility into the test harness pipeline, localizes failures to specific stages, and catches accumulation problems (leaks).

**Key Characteristics:**
- Standalone page behind auth, NOT in sidebar
- Diagnostic instrument - informative over beautiful
- Real-time updates via SSE with polling fallback
- Bootstrap 4 / SB Admin 2 styling

---

## Files to Create

| File | Purpose |
|------|---------|
| `routes/control-strategy.js` | Express router with API endpoints |
| `views/pages/control-strategy.ejs` | Main page shell |
| `views/partials/control-strategy/harness-control.ejs` | Start/stop, seed, counters |
| `views/partials/control-strategy/cycle-table.ejs` | Live-updating cycle table |
| `views/partials/control-strategy/pipeline-funnel.ejs` | 20-stage pipeline funnel |
| `views/partials/control-strategy/order-timeline.ejs` | Order lifecycle visualization |
| `views/partials/control-strategy/market-data.ejs` | Bar arrival, staleness |
| `views/partials/control-strategy/position-tripwires.ejs` | MIDAS vs IBKR comparison |
| `views/partials/control-strategy/pnl-verification.ejs` | P&L delta verification |
| `views/partials/control-strategy/cycle-drilldown.ejs` | Modal with 6 tabs |
| `public/js/control-strategy.js` | Client-side JavaScript |
| `src/ui/control-strategy-aggregator.js` | Server-side data aggregation |

## Files to Modify

| File | Change |
|------|--------|
| `app.js` | Add route: `app.use('/control-strategy', ensureAuthenticated, controlStrategyRoutes)` |

---

## Implementation Phases

### Phase 5.1: Page Shell & SSE (Foundation)

1. Create `routes/control-strategy.js`:
   - `GET /` - Render page
   - `GET /sse` - SSE endpoint
   - `GET /status` - Polling fallback JSON

2. Create `views/pages/control-strategy.ejs`:
   - Standard partials (header, topbar, footer)
   - SSE status badge
   - Container divs for all panels

3. Create `public/js/control-strategy.js`:
   - IIFE pattern (follow control-center.js)
   - `connectSSE()` with reconnection
   - `startPolling()` fallback (5s interval)

4. Modify `app.js` to mount route

### Phase 5.2: Harness Control Panel

Create `harness-control.ejs`:
- Start/Stop buttons
- Seed input + "Restart with seed" button
- Counters: cycles completed / passed / failed
- Uptime and trades/hour

Endpoints:
- `POST /start` - Start harness with seed
- `POST /stop` - Stop harness
- `GET /metrics` - Aggregated metrics

### Phase 5.3: Cycle Table (Core Visibility)

Create `cycle-table.ejs`:
- 14 columns: #, Instance, Dir, Phase, Opened, Held, Qty, Entry, Exit, Trips, Recon, Checks, P&L, Outcome
- Row coloring: green (pass), amber (stopped_out/session_end), red (failed)
- STUCK banner at top (unmissable)
- Filters: failed only, by instance, by outcome

Endpoints:
- `GET /cycles` - Recent cycles (paginated)
- `GET /cycles/:id` - Single cycle detail

### Phase 5.4: Pipeline Funnel (CRITICAL)

Create `pipeline-funnel.ejs`:
```
Evaluations                    847  ████████████████████
  ├─ Context built             847  ████████████████████
  ├─ Strategy evaluated        847  ████████████████████
  ├─ Signal produced           94   ██  (753 no-change)
  ├─ Passed rules              94   ██
  ├─ Passed risk gate          93   ██  (1 rejected)
  ...
  └─ Filled                    92   ██  (1 pending)
```

- Each drop-out is clickable to show reason
- Evaluations-to-signals ratio displayed

Query:
```sql
SELECT stage, COUNT(*) as count FROM control_cycle_events
WHERE timestamp > ? GROUP BY stage
```

### Phase 5.5: Order Lifecycle Timeline

Create `order-timeline.ejs`:
- Horizontal: decision → submit → ack → fill
- Milliseconds between each stage
- Price at each stage, slippage
- P50/P99 aggregates

### Phase 5.6: Market Data Panel

Create `market-data.ejs`:
- Bar arrival interval (actual vs 5s expected)
- Bars received vs expected (gaps = missed evaluations)
- Last bar age
- Market data type (must be 1 = live)
- Snapshot age at decision time

### Phase 5.7: Position & Tripwires

Create `position-tripwires.ejs`:
- Side-by-side: MIDAS vs IBKR
- Quantity, avg entry, unrealized P&L
- Match indicators
- Armed tripwires with "Live at IBKR" status (verified via reqAllOpenOrders)

### Phase 5.8: P&L Verification (CRITICAL)

Create `pnl-verification.ejs`:
- Expected P&L: computed from fills
- Recorded P&L: what system calculated
- **Delta: must be zero** (non-zero = bug)
- Commission: expected vs actual

### Phase 5.9: Cycle Drill-Down Modal

Create `cycle-drilldown.ejs` (Bootstrap modal with 6 tabs):
1. **Checks** - All 10, pass/fail, actual vs expected
2. **Timeline** - Every event with timestamp
3. **Decision Log** - Raw rows for this cycle
4. **IBKR Messages** - All broker messages
5. **Orders** - Order state transitions
6. **Reconciliation** - Both runs

### Phase 5.10: Leak Counters (CRITICAL)

Add to aggregator:
- Reservations: created vs released (gap = leak)
- Tripwires: armed vs disarmed (gap = leak)
- Hold duration histogram (single bar = PRNG bug)
- Consecutive failure count

---

## API Endpoints Summary

```
GET  /control-strategy           # Render page
GET  /control-strategy/sse       # SSE stream
GET  /control-strategy/status    # Polling JSON
POST /control-strategy/start     # Start harness
POST /control-strategy/stop      # Stop harness
GET  /control-strategy/metrics   # Aggregated metrics
GET  /control-strategy/cycles    # Recent cycles
GET  /control-strategy/cycles/:id         # Cycle detail
GET  /control-strategy/cycles/:id/checks  # Check details
GET  /control-strategy/cycles/:id/timeline # Event timeline
GET  /control-strategy/funnel    # Pipeline funnel
GET  /control-strategy/dropouts/:stage    # Dropout reasons
GET  /control-strategy/latency   # Order latency p50/p99
GET  /control-strategy/market-data        # Market data health
GET  /control-strategy/position  # Current position
GET  /control-strategy/tripwires # Armed tripwires
GET  /control-strategy/pnl       # P&L verification
GET  /control-strategy/leaks     # Leak counters
```

---

## Page Layout

```
+----------------------------------------------------------+
| STUCK BANNER (red, pulsing if applicable)                 |
+----------------------------------------------------------+
| Harness Control (full width)                              |
| [Start] [Stop] | Seed: [____] [Restart] | Cycles: 47/45/2 |
+----------------------------------------------------------+
| Pipeline Funnel (col-lg-4)     | Cycle Table (col-lg-8)   |
+----------------------------------------------------------+
| Order Timeline (col-lg-6)      | Market Data (col-lg-6)   |
+----------------------------------------------------------+
| Position & Tripwires (col-lg-6)| P&L Verification (col-6) |
+----------------------------------------------------------+
```

---

## Priority Order (if trimmed)

The three panels that earn the page:
1. **Pipeline Funnel** - Localizes "failed" to "failed at risk gate"
2. **Leak Counters** - Catches slow accumulation problems
3. **P&L Delta** - Non-zero = calculation bug

Minimum viable order:
1. 5.1 Page shell + SSE
2. 5.2 Harness control
3. 5.3 Cycle table
4. 5.4 Pipeline funnel (CRITICAL)
5. 5.8 P&L verification (CRITICAL)
6. 5.10 Leak counters (CRITICAL)
7. Remaining as time permits

---

## Verification

- [ ] Page reachable at `/control-strategy`, behind auth
- [ ] NOT in sidebar navigation
- [ ] Harness starts/stops from page
- [ ] Restarting with seed reproduces identical sequence
- [ ] Cycle table updates live via SSE
- [ ] Failed cycles visually obvious (red row)
- [ ] STUCK state shows unmissable banner
- [ ] Funnel shows drop-outs, each clickable
- [ ] P&L delta displayed; non-zero flagged
- [ ] Leak counters show armed vs disarmed delta
- [ ] Drill-down shows all 6 tabs
