# SIG_GEN_BACKTEST - Ultimate Backtester Implementation Plan

**Status:** 📋 PLANNING  
**Version:** 1.0  
**Last Updated:** December 2024  
**Purpose:** Build the Ultimate Backtesting UI and back-end infrastructure for MIDAS Signal Gen

**⚠️ CRITICAL:** This plan builds the single best backtesting platform in the retail/prop world — what every 8-9 figure systematic trader uses (or wishes they had) today.

**Core Principle:** Live trading performance must match backtest performance within ±3% net P&L over any 12-month period. Anything less is unacceptable in 2025.

---

## Executive Summary

This implementation plan creates the Ultimate Backtester for MIDAS Signal Gen — a world-class backtesting system that combines everything that works at the institutional level:

- **Zero lookahead bias** — Perfect live/backtest alignment
- **Dark Forest integration** — Regime-aware filtering and validation
- **Bulletproof validation** — Monte Carlo, walk-forward, shadow mode
- **10-Tab Dashboard** — Comprehensive UI replacing the current stub
- **Single Source of Truth** — Reuses Run Engine bar cache (already used by Signal Gen live)

**Goal:** Build the most accurate, trustworthy, and insightful backtesting system ever shipped to retail traders.

**Success Metric:** Live vs Backtest P&L deviation < 3% over 12 months.

---

## Table of Contents

1. [Overview](#overview)
2. [Core Principles](#core-principles)
3. [Phased Implementation Plan](#phased-implementation-plan)
4. [Technical Architecture](#technical-architecture)
5. [File Structure](#file-structure)
6. [Success Metrics](#success-metrics)
7. [Integration Points](#integration-points)

---

## Overview

The Ultimate Backtester replaces the current "Coming Soon" stub page (`views/pages/signal-gen-backtests.ejs`) with a production-grade backtesting system that:

1. **Eliminates Live/Backtest Divergence** — Uses exact same data and logic as live trading
2. **Validates Strategy Robustness** — Monte Carlo, walk-forward, parameter stability
3. **Provides Forensic Analysis** — Trade-by-trade breakdown with regime context
4. **Enables Trust** — Live shadow mode proves backtest accuracy

### Current State

- **UI:** Placeholder page at `/signal-gen-backtests` showing "Coming Soon"
- **Backend:** No backtesting engine exists
- **Data:** Signal Gen uses Run Engine bar cache (good foundation)
- **Integration:** Signal Gen strategies exist and are deployed live

### Target State

- **UI:** 10-tab comprehensive dashboard with world-class visualizations
- **Backend:** Vectorized + event-driven hybrid engine with full validation suite
- **Data:** Single source of truth bar cache (reused from Run Engine)
- **Integration:** Seamless backtest → live deployment workflow

---

## Core Principles

### Principle 1: Single Source of Truth

**Why:** Eliminates 95% of live/backtest divergence.

**Implementation:**
- Reuse Run Engine bar cache (already used by Signal Gen live)
- Backtester reads exactly the same bars live system sees
- No separate data pipeline

### Principle 2: 100% Deterministic

**Why:** No rounding differences, exact same data.

**Implementation:**
- Use exact same PreResampler.js logic from Signal Gen (already battle-tested)
- Enforce RTH-only bars, skip first/last 15min, exact IBKR session times
- Use futures_contracts table + volume-weighted rollover logic (same as live)

### Principle 3: Exact Code Replay

**Why:** Prevents reimplementation bugs.

**Implementation:**
- Run live Signal Generator code bar-by-bar (not reimplemented logic)
- Full TSN Filter Chain: ADX, VIX, Session, Consecutive Loss, ATR Spike, Forecast Engine, Dark Forest Health
- Exact Trade Manager Logic: Portfolio heat, drawdown, correlation, sector limits

### Principle 4: Realistic Execution Simulation

**Why:** Prevents fake fills.

**Implementation:**
- Real IBKR fee schedule + regime-aware slippage model
- Statistical fill model calibrated to real IBKR fill data (2025 standard)
- Parent LIMIT → children STP+LMT with realistic fill modeling
- Partial fills, gap fills, session boundary handling
- Regime-aware slippage multipliers:
  - STRONG_TREND → 0.1-0.2 tick
  - RANGING → 0.25-0.5 tick
  - HIGH_VOL / CRASH → 1–8 ticks (derived from historical data)

### Principle 5: Trust Layer

**Why:** Proves edge hasn't been arbitraged away.

**Implementation:**
- Live vs Backtest Shadow Mode: Run backtester in parallel with live trading
- Monte Carlo + Walk-Forward: Test strategy robustness
- Parameter Stability Heatmap: Detect over-optimization
- Toxicity & Half-Life Recalculation: Dark Forest validation

---

## Phased Implementation Plan

### Phase 1 — Foundation & Data Integrity (2.5 weeks – NON-NEGOTIABLE)

**Goal:** Eliminate data divergence between live and backtest.

**Why Critical:** This phase eliminates 95% of live/backtest divergence. Skipping this guarantees failure.

#### Feature 1.1: Single Source of Truth Bar Cache

**Why It's Mandatory:** Eliminates 95% of live/backtest divergence.

**Implementation:**
- Reuse Run Engine bar cache (already used by Signal Gen live)
- Backtester reads exactly the same bars live system sees
- No separate data pipeline

**Tasks:**
- [ ] Create `backtester/engine/dataLoader.js` that reads from Run Engine bar cache
- [ ] Verify bar cache format matches Signal Gen expectations
- [ ] Add Redis caching layer for backtest data access
- [ ] Unit tests: Verify backtester reads same bars as Signal Gen live

**Deliverables:**
- ✅ Backtester reads from Run Engine bar cache
- ✅ No data divergence between live and backtest
- ✅ Unit tests passing

---

#### Feature 1.2: 100% Deterministic Resampling

**Why It's Mandatory:** No rounding differences, exact same data.

**Implementation:**
- Use exact same PreResampler.js logic from Signal Gen (already battle-tested)
- Ensure identical resampling results

**Tasks:**
- [ ] Import PreResampler.js from Signal Gen (don't reimplement)
- [ ] Verify resampling produces identical results
- [ ] Add deterministic seed for reproducibility
- [ ] Unit tests: Compare resampled bars with Signal Gen output

**Deliverables:**
- ✅ Deterministic resampling working
- ✅ Identical results to Signal Gen
- ✅ Unit tests passing

---

#### Feature 1.3: Tick-Perfect Session Handling

**Why It's Mandatory:** Prevents fake fills at open/close.

**Implementation:**
- Enforce RTH-only bars
- Skip first/last 15min
- Exact IBKR session times

**Tasks:**
- [ ] Implement session filter: RTH-only bars
- [ ] Skip first 15 minutes of session
- [ ] Skip last 15 minutes of session
- [ ] Use exact IBKR session times (same as live)
- [ ] Unit tests: Verify session boundaries match live

**Deliverables:**
- ✅ Session handling matches live exactly
- ✅ No fake fills at open/close
- ✅ Unit tests passing

---

#### Feature 1.4: Active Contract Rollover Simulation

**Why It's Mandatory:** No fake continuity bias.

**Implementation:**
- Use futures_contracts table + volume-weighted rollover logic (same as live)
- Simulate contract rollover exactly as live system does

**Tasks:**
- [ ] Read futures_contracts table structure
- [ ] Implement volume-weighted rollover logic (match live)
- [ ] Handle contract expiration dates
- [ ] Unit tests: Verify rollover matches live behavior

**Deliverables:**
- ✅ Contract rollover simulation working
- ✅ Matches live rollover logic
- ✅ Unit tests passing

---

#### Feature 1.5: Trade Cost Modeling

**Why It's Mandatory:** Realistic P&L calculation.

**Implementation:**
- Real IBKR fee schedule
- Commission, exchange fees

**Tasks:**
- [ ] Research IBKR fee schedule (per contract, per exchange)
- [ ] Add commission calculation
- [ ] Add exchange fees
- [ ] Unit tests: Verify cost calculations match IBKR

**Deliverables:**
- ✅ Trade cost modeling accurate
- ✅ Unit tests passing

---

#### Feature 1.6: Bar Construction Parity (CRITICAL)

**Why It's Mandatory:** Live Signal Gen uses volume-weighted bars (or time-weighted on close) from the Run Engine. If the backtester uses simple OHLC aggregation, it leads to a 5-15% P&L divergence on intraday strategies.

**Implementation:**
- Force the backtester to use the exact same bar builder as live (`run-engine/barBuilder.js` or whatever creates the Redis cache)
- No separate bar construction logic

**Tasks:**
- [ ] Identify exact bar builder used by Run Engine (check `run-engine/barBuilder.js` or equivalent)
- [ ] Import bar builder directly (don't reimplement)
- [ ] Verify backtester uses exact same bar construction method
- [ ] Add unit test: Compare first 1000 bars live vs backtest (must be bit-identical)
- [ ] Document bar construction method in backtest metadata

**Deliverables:**
- ✅ Bar construction parity verified
- ✅ Bit-identical bars (first 1000 bars test passing)
- ✅ No P&L divergence from bar construction
- ✅ Unit tests passing

---

#### Feature 1.7: Regime-Aware Slippage + Fill Calibration (CRITICAL)

**Why It's Mandatory:** Fixed 0.25 tick slippage is amateur. In CRASH_MODE, you can experience 3-8 ticks of adverse slippage. The 2025 standard requires a statistical fill model calibrated to real IBKR fill data.

**Implementation:**
- Regime-aware slippage multipliers:
  - STRONG_TREND → 0.1-0.2 tick
  - RANGING → 0.25-0.5 tick
  - HIGH_VOL / CRASH → 1–8 ticks (derived from historical data)
- Statistical fill model calibrated to real IBKR fill data
- Fill probability curves based on order type and market conditions

**Tasks:**
- [ ] Research historical IBKR fill data (if available) or use industry-standard fill models
- [ ] Implement regime-aware slippage multipliers
- [ ] Create statistical fill model (fill probability curves)
- [ ] Calibrate fill model to IBKR order types (LIMIT, STP, LMT)
- [ ] Add volatility-based slippage adjustment
- [ ] Unit tests: Verify slippage matches expected ranges per regime

**Deliverables:**
- ✅ Regime-aware slippage working
- ✅ Statistical fill model calibrated
- ✅ Fill probability curves implemented
- ✅ Unit tests passing

**Phase 1 Success Criteria:**
- ✅ All 7 features implemented
- ✅ Unit tests passing
- ✅ Data integrity verified (backtest bars = live bars)
- ✅ Bar construction parity verified (bit-identical test passing)
- ✅ No data divergence

---

### Phase 2 — Core Backtesting Engine (3 weeks)

**Goal:** Build the core backtesting engine that replays Signal Gen strategies exactly.

#### Feature 2.1: Vectorized + Event-Driven Hybrid Engine

**Why:** Speed for <1h timeframes, prevents lookahead for >4h.

**Implementation:**
- Vectorized for speed on <1h timeframes
- Event-driven for >4h (prevents lookahead)

**Tasks:**
- [ ] Design hybrid engine architecture
- [ ] Implement vectorized engine for <1h timeframes
- [ ] Implement event-driven engine for >4h timeframes
- [ ] Add timeframe detection logic
- [ ] Performance benchmarks: <8 seconds for 10y daily data

**Deliverables:**
- ✅ Hybrid engine working
- ✅ Performance targets met
- ✅ No lookahead bias

---

#### Feature 2.2: Exact Signal Gen Replay

**Why:** Prevents reimplementation bugs.

**Implementation:**
- Run live Signal Generator code bar-by-bar (not reimplemented logic)
- Import Signal Gen strategies directly

**Tasks:**
- [ ] Design strategy replay architecture
- [ ] Import Signal Gen strategy classes
- [ ] Replay strategies bar-by-bar
- [ ] Verify signal generation matches live
- [ ] Unit tests: Compare backtest signals vs live signals

**Deliverables:**
- ✅ Exact Signal Gen replay working
- ✅ Signals match live exactly
- ✅ Unit tests passing

---

#### Feature 2.3: Full TSN Filter Chain

**Why:** Must apply all live filters.

**Implementation:**
- ADX Filter
- VIX Filter
- Session Filter
- Consecutive Loss Filter
- ATR Spike Filter
- Forecast Engine Filter
- Dark Forest Health Filter

**Tasks:**
- [ ] Import all TSN filters from Signal Gen
- [ ] Apply filters in exact same order as live
- [ ] Verify filter logic matches live
- [ ] Unit tests: Compare filtered signals vs live

**Deliverables:**
- ✅ All TSN filters applied
- ✅ Filter order matches live
- ✅ Unit tests passing

---

#### Feature 2.4: Exact Trade Manager Logic

**Why:** Portfolio-level risk must match live.

**Implementation:**
- Portfolio heat check
- Drawdown limits
- Correlation limits
- Sector limits
- 100% identical to live

**Tasks:**
- [ ] Import Trade Manager risk logic
- [ ] Apply portfolio heat check
- [ ] Apply drawdown limits
- [ ] Apply correlation limits
- [ ] Apply sector limits
- [ ] Unit tests: Compare risk checks vs live

**Deliverables:**
- ✅ Trade Manager logic applied
- ✅ Risk checks match live
- ✅ Unit tests passing

---

#### Feature 2.7: Liquidity & Regime Position Caps (CRITICAL)

**Why:** Trade Manager replay exists, but no explicit liquidity cap. Large positions can cause slippage blowups in low-liquidity regimes.

**Implementation:**
- Hard cap: min(Kelly, 0.5% of 20-day avg daily volume)
- CRASH_MODE → 0.1% cap
- HIGH_VOL → 0.3% cap
- Cannot be disabled (hard override)

**Tasks:**
- [ ] Design liquidity cap architecture
- [ ] Calculate 20-day average daily volume per symbol
- [ ] Implement hard cap: min(Kelly, 0.5% of avg volume)
- [ ] Add regime-specific caps:
  - CRASH_MODE → 0.1%
  - HIGH_VOL → 0.3%
- [ ] Enforce hard override (cannot be disabled)
- [ ] Integrate with Trade Manager position sizing
- [ ] Unit tests: Verify caps are enforced

**Deliverables:**
- ✅ Liquidity caps working
- ✅ Regime-specific caps working
- ✅ Hard override enforced
- ✅ Unit tests passing

---

#### Feature 2.5: Exact Execution Simulation

**Why:** Realistic fill modeling prevents fake fills and ensures accurate P&L.

**Implementation:**
- Parent LIMIT → children STP+LMT with realistic fill modeling
- Statistical fill model calibrated to real IBKR fill data (2025 standard)
- Fill probability curves based on:
  - Order type (LIMIT, STP, LMT)
  - Market conditions (regime, volatility)
  - Time of day (session boundaries)
- Partial fills (volume-weighted)
- Gap fills (realistic gap handling)
- Session boundary handling (no fills outside RTH)

**Tasks:**
- [ ] Design execution simulation architecture
- [ ] Implement parent LIMIT order logic
- [ ] Implement child STP+LMT order logic
- [ ] Integrate statistical fill model (from Feature 1.7)
- [ ] Add fill probability curves for each order type
- [ ] Add partial fill simulation (volume-weighted)
- [ ] Add gap fill simulation (realistic gap handling)
- [ ] Add session boundary handling (no fills outside RTH)
- [ ] Calibrate fill model to IBKR historical data
- [ ] Unit tests: Verify execution matches live behavior

**Deliverables:**
- ✅ Execution simulation working
- ✅ Statistical fill model integrated
- ✅ Fill probability curves implemented
- ✅ Realistic fill modeling
- ✅ Unit tests passing

---

#### Feature 2.6: Execution Algo Simulation (Large Size)

**Why:** For large positions (>50 contracts or >$5M notional), bracket orders are insufficient. Need TWAP/VWAP/POV execution algos to simulate realistic large-size fills.

**Implementation:**
- Optional TWAP / VWAP / POV modes
- Uses historical volume curves per symbol & time-of-day
- Required when position >50 contracts or >$5M notional
- Default: bracket orders (for small size)

**Tasks:**
- [ ] Design execution algo simulation architecture
- [ ] Implement TWAP (Time-Weighted Average Price) mode
- [ ] Implement VWAP (Volume-Weighted Average Price) mode
- [ ] Implement POV (Percentage of Volume) mode
- [ ] Build historical volume curves per symbol & time-of-day
- [ ] Add position size detection (>50 contracts or >$5M notional)
- [ ] Auto-select execution algo based on position size
- [ ] Default to bracket orders for small positions
- [ ] Unit tests: Verify algo fills match expected patterns

**Deliverables:**
- ✅ Execution algo simulation working
- ✅ TWAP/VWAP/POV modes implemented
- ✅ Historical volume curves integrated
- ✅ Auto-selection based on position size
- ✅ Unit tests passing

**Phase 2 Success Criteria:**
- ✅ Core engine working
- ✅ Signal Gen replay exact
- ✅ All filters applied
- ✅ Trade Manager logic applied
- ✅ Execution simulation realistic
- ✅ Performance targets met (<8 seconds for 10y daily)

---

### Phase 2.5 — R-Multiple Calculation & Reporting (3–4 days)

**Goal:** Add R-Multiple (Reward-to-Risk) as a first-class metric across the entire MIDAS stack — the single most important predictor of long-term survival after Sharpe.

**Why R-Multiples Matter (2025 Best Practice):**
- Van Tharp, Andrea Unger, and every surviving 7-figure trader use R as primary filter
- Average R > 2.0 + Win% > 40% = geometric compounding machine
- Average R < 1.5 = slow death even with high Sharpe

**Implementation (Exact Specs):**

#### Feature 2.5.1: Database Changes

**Why It's Mandatory:** Store R-Multiple data at trade and strategy level for analysis and filtering.

**Implementation:**
```sql
ALTER TABLE trades ADD COLUMN IF NOT EXISTS initial_risk DECIMAL(12,4);
ALTER TABLE trades ADD COLUMN IF NOT EXISTS r_multiple DECIMAL(12,4);
ALTER TABLE trades ADD COLUMN IF NOT EXISTS r_category VARCHAR(10); -- 'R2+', 'R3+', etc.

ALTER TABLE strategies ADD COLUMN IF NOT EXISTS avg_r_multiple DECIMAL(8,4);
ALTER TABLE strategies ADD COLUMN IF NOT EXISTS r_multiple_distribution JSONB; -- { "R0_1": 12, "R1_2": 45, "R2_3": 78, "R3plus": 34 }
```

**Tasks:**
- [ ] Create database migration script
- [ ] Add `initial_risk` column to `trades` table
- [ ] Add `r_multiple` column to `trades` table
- [ ] Add `r_category` column to `trades` table
- [ ] Add `avg_r_multiple` column to `strategies` table
- [ ] Add `r_multiple_distribution` JSONB column to `strategies` table
- [ ] Add existence checks to skip if columns already exist
- [ ] Unit tests: Verify columns created correctly

**Deliverables:**
- ✅ Database columns added
- ✅ Migration script complete
- ✅ Unit tests passing

---

#### Feature 2.5.2: Backtester Calculation (Core Logic)

**Why It's Mandatory:** R-Multiple must be calculated at trade entry and exit to track reward-to-risk ratio.

**Implementation:**
In `backtester/engine/tradeExecutor.js` or equivalent:

```javascript
// At trade entry
const initialRisk = entryPrice - stopPrice;  // or ATR-based risk
trade.initial_risk = initialRisk;

// At trade exit
const profit = exitPrice - entryPrice;
const rMultiple = initialRisk > 0 ? profit / initialRisk : 0;
trade.r_multiple = rMultiple;

// Categorize
if (rMultiple >= 3) trade.r_category = 'R3+';
else if (rMultiple >= 2) trade.r_category = 'R2+';
else if (rMultiple >= 1) trade.r_category = 'R1+';
else trade.r_category = 'R<1';
```

**Tasks:**
- [ ] Locate trade executor in backtester engine
- [ ] Add initial risk calculation at trade entry (entryPrice - stopPrice or ATR-based)
- [ ] Store `initial_risk` in trade record
- [ ] Calculate R-Multiple at trade exit (profit / initial_risk)
- [ ] Store `r_multiple` in trade record
- [ ] Categorize R-Multiple (R3+, R2+, R1+, R<1)
- [ ] Store `r_category` in trade record
- [ ] Handle edge cases (initial_risk = 0, negative values)
- [ ] Unit tests: Verify R-Multiple calculations

**Deliverables:**
- ✅ R-Multiple calculated at trade level
- ✅ Initial risk stored
- ✅ R-Multiple stored
- ✅ R-Category assigned
- ✅ Unit tests passing

---

#### Feature 2.5.3: Strategy-Level Aggregation

**Why It's Mandatory:** Aggregate R-Multiple metrics at strategy level for filtering and analysis.

**Implementation:**
In backtest summary:

```javascript
avg_r_multiple = trades.reduce((sum, t) => sum + t.r_multiple, 0) / trades.length;

r_multiple_distribution = countByCategory(trades.map(t => t.r_category));
```

**Tasks:**
- [ ] Calculate average R-Multiple across all trades
- [ ] Count trades by R-category (R<1, R1+, R2+, R3+)
- [ ] Build R-Multiple distribution JSONB object
- [ ] Store `avg_r_multiple` in strategy record
- [ ] Store `r_multiple_distribution` in strategy record
- [ ] Update backtest summary calculation
- [ ] Unit tests: Verify aggregation logic

**Deliverables:**
- ✅ Average R-Multiple calculated
- ✅ R-Multiple distribution calculated
- ✅ Strategy-level metrics stored
- ✅ Unit tests passing

---

#### Feature 2.5.4: Alpha Miner Integration

**Why It's Mandatory:** Filter out strategies with poor R-Multiple performance before deployment.

**Implementation:**
Add to strategy validation (Phase 6 — Brutal OOS):

```javascript
if (candidate.avg_r_multiple < 1.8) → REJECT
if (candidate.r_multiple_distribution.R2plus < 35%) → REJECT

// Bonus elite filter — prevents "high win% + tiny winners" traps
if (candidate.win_rate > 0.65 && candidate.avg_r_multiple < 2.2) {
  candidate.reject("High win% but low R — illusion of safety");
}
```

**Tasks:**
- [ ] Locate Alpha Miner strategy validation logic
- [ ] Add R-Multiple validation check: `avg_r_multiple >= 1.8`
- [ ] Add R-Multiple distribution check: `R2plus >= 35%`
- [ ] **Add bonus elite filter: reject high win% (>65%) with low R (<2.2)**
- [ ] Reject strategies failing R-Multiple criteria
- [ ] Add validation error messages
- [ ] Unit tests: Verify rejection logic

**Deliverables:**
- ✅ Alpha Miner R-Multiple validation working
- ✅ Strategies rejected if avg R < 1.8
- ✅ Strategies rejected if R2+ < 35%
- ✅ Bonus elite filter: High win% (>65%) with low R (<2.2) rejected
- ✅ Unit tests passing

---

#### Feature 2.5.5: UI Updates (Trade Explorer + Overview Tab + R-Multiple Tab)

**Why It's Mandatory:** Display R-Multiple metrics in dashboard for analysis and decision-making.

**Implementation:**
- Add column: R-Multiple (in Trade Explorer table)
- **Add dedicated Tab 10: R-Multiple Analysis** with comprehensive R-Multiple visualization
- Add chart: R-Multiple Distribution Histogram (bar chart: R<1, R1–2, R2–3, R3+)
- Add metric: Average R = 2.37 (big bold number)
- Color code: green ≥2.0, yellow 1.5–2.0, red <1.5

**Tasks:**
- [ ] Add R-Multiple column to Trade Explorer table
- [ ] **Create Tab 10: R-Multiple Analysis** (dedicated tab for R-Multiple visualization)
- [ ] Create R-Multiple Distribution Histogram chart (D3 bar chart) in new tab
- [ ] Add Average R-Multiple metric display (big bold number)
- [ ] Implement color coding (green/yellow/red based on value)
- [ ] Add R-Multiple to Overview tab metrics panel (summary metric)
- [ ] Add R-Multiple targets table with achievement indicators
- [ ] Add trade-level R-Multiple breakdown table
- [ ] Add R-Multiple tooltip/hover information
- [ ] Unit tests: Verify UI components render correctly

**Deliverables:**
- ✅ R-Multiple column in Trade Explorer
- ✅ **Tab 10: R-Multiple Analysis tab created**
- ✅ R-Multiple Distribution Histogram chart in dedicated tab
- ✅ Average R-Multiple metric displayed
- ✅ Color coding working
- ✅ R-Multiple targets table working
- ✅ UI updates complete

---

#### Feature 2.5.6: Decay Radar Alert

**Why It's Mandatory:** Alert when R-Multiple decays below acceptable thresholds.

**Implementation:**
In `jobs/weeklyDecayReporter.js`:

```javascript
if (strategy.avg_r_multiple < 1.7 && previous_avg_r > 2.0) {
  alert("R-MULTIPLE DECAY: Strategy at risk of death");
}
```

**Tasks:**
- [ ] Locate `weeklyDecayReporter.js` job
- [ ] Add R-Multiple decay detection logic
- [ ] Compare current avg_r_multiple with previous value
- [ ] Alert if R-Multiple drops below 1.7 and was previously > 2.0
- [ ] Include R-Multiple decay in email alert
- [ ] Include R-Multiple decay in Slack notification
- [ ] Unit tests: Verify decay detection logic

**Deliverables:**
- ✅ R-Multiple decay detection working
- ✅ Alert triggered on decay
- ✅ Email and Slack notifications include R-Multiple decay
- ✅ Unit tests passing

---

#### Feature 2.5.7: R-Multiple Metrics & Targets (Elite Tier)

**Why It's Mandatory:** Define elite-tier targets for R-Multiple performance.

**Metrics & Targets:**

| Metric | Target (Elite Tier) |
|--------|---------------------|
| Average R-Multiple | ≥ 2.0 |
| % of trades R ≥ 2.0 | ≥ 35% |
| % of trades R ≥ 3.0 | ≥ 12% |
| Max consecutive R < 1 | ≤ 6 |

**Tasks:**
- [ ] Document R-Multiple targets in code comments
- [ ] Add target validation in Alpha Miner
- [ ] Display targets in UI (as reference)
- [ ] Add target achievement indicators (green/yellow/red)
- [ ] Unit tests: Verify target validation logic

**Deliverables:**
- ✅ R-Multiple targets documented
- ✅ Target validation in Alpha Miner
- ✅ UI displays targets and achievement status
- ✅ Unit tests passing

---

**Phase 2.5 Success Criteria:**
- ✅ All 7 features implemented
- ✅ Database columns added
- ✅ R-Multiple calculated at trade level
- ✅ Strategy-level aggregation working
- ✅ Alpha Miner integration complete
- ✅ UI updates complete (Trade Explorer + Overview)
- ✅ Decay Radar alert working
- ✅ All unit tests passing
- ✅ Every trade has `r_multiple`
- ✅ Every strategy shows Average R and R-Distribution
- ✅ Alpha Miner rejects anything with Avg R < 1.8
- ✅ Decay Radar alerts if R drops
- ✅ Dashboard shows R-Multiple histogram

**Final Deliverables:**
- ✅ Every trade has `r_multiple`
- ✅ Every strategy shows Average R and R-Distribution
- ✅ Alpha Miner rejects anything with Avg R < 1.8
- ✅ Decay Radar screams if R drops
- ✅ Dashboard shows R-Multiple histogram

---

### Phase 3 — Validation Suite (The "Trust Layer") – 2 weeks

**Goal:** Prove strategy robustness and detect overfitting.

#### Validation 3.1: Live vs Backtest Shadow Mode (Trust Meter)

**Purpose:** Prove backtest accuracy matches live.

**Pass Criteria:** <3% P&L deviation over 3 months

**Implementation:**
- Run backtester in parallel with live trading
- Compare P&L in real-time
- Alert if deviation >3%
- Permanent banner showing deviation on all tabs

**Tasks:**
- [ ] Design shadow mode architecture
- [ ] Create parallel backtest runner (runs with live trading)
- [ ] Compare P&L in real-time
- [ ] Add alerting if deviation >3%
- [ ] Dashboard: Trust Meter tab (formerly Live Shadow)
- [ ] Add permanent banner component

**Deliverables:**
- ✅ Shadow mode working
- ✅ Real-time P&L comparison
- ✅ Alerting working
- ✅ Dashboard tab complete

---

#### Validation 3.2: Monte Carlo + Walk-Forward

**Purpose:** Test strategy robustness.

**Pass Criteria:** >1000 runs, no >15% deviation from base case

**Implementation:**
- Run 1000+ Monte Carlo simulations
- Walk-forward analysis
- Detect parameter instability

**Tasks:**
- [ ] Design Monte Carlo architecture
- [ ] Implement random walk simulation
- [ ] Run 1000+ simulations
- [ ] Calculate deviation from base case
- [ ] Walk-forward analysis
- [ ] Dashboard: Monte Carlo Lab tab

**Deliverables:**
- ✅ Monte Carlo working
- ✅ Walk-forward analysis working
- ✅ Robustness metrics calculated
- ✅ Dashboard tab complete

---

#### Validation 3.3: Parameter Stability Heatmap

**Purpose:** Detect over-optimization.

**Pass Criteria:** Stable profit zone >6 months

**Implementation:**
- Test parameter combinations
- Create heatmap visualization
- Identify stable profit zones

**Tasks:**
- [ ] Design parameter stability architecture
- [ ] Test parameter combinations
- [ ] Create heatmap visualization
- [ ] Identify stable profit zones
- [ ] Dashboard: Strategy DNA tab

**Deliverables:**
- ✅ Parameter stability analysis working
- ✅ Heatmap visualization
- ✅ Stable profit zones identified
- ✅ Dashboard tab complete

---

#### Validation 3.4: Toxicity & Half-Life Recalculation

**Purpose:** Dark Forest validation.

**Pass Criteria:** Must match Alpha Miner results

**Implementation:**
- Recalculate toxicity and half-life from backtest
- Compare with Alpha Miner results
- Verify consistency

**Tasks:**
- [ ] Import Dark Forest metrics from Alpha Miner
- [ ] Recalculate from backtest results
- [ ] Compare with Alpha Miner results
- [ ] Verify consistency
- [ ] Dashboard: Dark Forest tab

**Deliverables:**
- ✅ Dark Forest validation working
- ✅ Metrics match Alpha Miner
- ✅ Dashboard tab complete

---

#### Validation 3.5: Regime-Specific Performance

**Purpose:** Understand when strategy works/fails.

**Pass Criteria:** No strategy works in all regimes

**Implementation:**
- Break down P&L by Forecast Engine regime
- Identify regime-specific performance
- Visualize regime breakdown

**Tasks:**
- [ ] Import Forecast Engine regimes
- [ ] Break down P&L by regime
- [ ] Calculate regime-specific metrics
- [ ] Visualize regime breakdown
- [ ] Dashboard: Regime Report tab

**Deliverables:**
- ✅ Regime-specific analysis working
- ✅ Performance breakdown by regime
- ✅ Dashboard tab complete

**Phase 3 Success Criteria:**
- ✅ All 5 validations implemented
- ✅ Pass criteria met
- ✅ Dashboard tabs complete
- ✅ Trust layer proven

---

### Phase 4 — UI/UX: The 10-Tab Backtester Dashboard (4 weeks)

**Goal:** Replace current stub with world-class 10-tab dashboard with professional D3.js visualizations.

**Visualization Strategy:** All visualizations are **strategy-specific**. Users select a strategy, and all charts display data for that specific strategy, enabling deep analysis and study of individual strategy performance.

**Key Features:**
- **Strategy Selector:** Dropdown/selector at top of dashboard to choose strategy
- **Per-Strategy Data Loading:** All charts load and display data for selected strategy
- **Strategy-Specific Analysis:** Each tab shows metrics, trades, and visualizations for the selected strategy
- **Optional Multi-Strategy Comparison:** Compare 2-3 strategies side-by-side (advanced feature)

**Visualization Build Order (Recommended):**
- **Week 1:** Equity Curve + Underwater (with regime shading & live overlay) — THE KING
- **Week 2:** Rolling Sharpe + Monthly Heatmap — Pro-level insight
- **Week 3:** Parameter Stability Heatmap + Regime Bar Chart — Overfitting detection
- **Week 4:** Trade Scatter + Decay Radar — Forensic capability

---

## Phase 4.1: Strategy Selection & Data Loading

### Strategy Selector Component

**File:** `public/js/backtest/StrategySelector.js`

**Purpose:** Allow users to select which strategy's backtest data to analyze. All visualizations update based on selected strategy.

**Implementation:**
- Dropdown/selector component at top of dashboard
- Lists all strategies with available backtests
- Shows strategy name, last backtest date, status (ACTIVE/EXPIRED)
- Auto-loads most recent backtest for selected strategy
- Updates all charts when strategy changes

**Tasks:**
- [ ] Create `public/js/backtest/StrategySelector.js`
- [ ] Design strategy selector UI component
- [ ] Fetch list of strategies with backtests from API
- [ ] Display strategy name, last backtest date, status
- [ ] Implement strategy selection handler
- [ ] Emit event when strategy changes
- [ ] Auto-select most recent backtest for strategy
- [ ] Add loading state during strategy switch

**Deliverables:**
- ✅ Strategy selector component working
- ✅ Strategy list populated from API
- ✅ Strategy selection updates all charts
- ✅ Loading states working

---

### Strategy-Specific Data Loading

**Purpose:** Load backtest data for selected strategy and make it available to all visualizations.

**Implementation:**
- API endpoint: `GET /api/backtest/:strategyId/latest` or `GET /api/backtest/:strategyId/:runId`
- Loads all backtest data for selected strategy:
  - Equity curve data
  - Trade list
  - Metrics (CAGR, Sharpe, Max DD, etc.)
  - Regime breakdown
  - Dark Forest metrics
  - Shadow mode comparison (if available)
- Caches data in memory for fast chart updates
- All charts read from same data source

**Tasks:**
- [ ] Design data loading architecture
- [ ] Create API endpoint: `GET /api/backtest/:strategyId/latest`
- [ ] Create API endpoint: `GET /api/backtest/:strategyId/:runId` (for specific backtest)
- [ ] Load equity curve data
- [ ] Load trade list
- [ ] Load metrics
- [ ] Load regime breakdown
- [ ] Load Dark Forest metrics
- [ ] Load shadow mode data (if available)
- [ ] Cache data in memory
- [ ] Emit data-loaded event for charts

**Deliverables:**
- ✅ Strategy-specific data loading working
- ✅ API endpoints created
- ✅ Data caching working
- ✅ All charts receive data updates

---

## Phase 4.2: D3.js Visualization Implementation

### Top 3 Most Important Visualizations (95% of Insight)

These three visualizations alone provide 95% of the insight. Everything else is bonus. **All visualizations display data for the selected strategy.**

#### Visualization 1: Equity Curve + Underwater Plot (Rank 1 - THE KING)

**File:** `public/js/backtest/charts/EquityCurveChart.js`

**D3 Chart Type:** Dual-axis area + line combo

**Why It's Mandatory:** This is the #1 chart every pro trader looks at first. No exceptions.

**Implementation:**
```javascript
// D3 Chart Type: Dual-axis area + line
const equityLine = d3.line()
  .x(d => xScale(new Date(d.date)))
  .y(d => yEquityScale(d.equity));

const drawdownArea = d3.area()
  .x(d => xScale(new Date(d.date)))
  .y1(d => yDrawdownScale(d.drawdown))
  .y0(yDrawdownScale(0));
```

**Axes:**
- **X-Axis:** Date (time) — daily or intraday timestamps
- **Y-Axis Left:** Equity ($ or log scale)
- **Y-Axis Right:** Drawdown % (0% to -100%)

**Features (MUST Include):**
- ✅ Hover tooltip: Date, Equity, Return%, Drawdown%, Regime (from Forecast Engine)
- ✅ Regime background shading (color blocks for STRONG_BULL, CRASH_MODE, etc.)
- ✅ Live trading line overlaid in brighter color (when shadow mode active)
- ✅ Max drawdown marker + label
- ✅ Peak equity line (horizontal dashed)

**Why Pros Live By This Chart:** One glance tells you if the strategy is dying, if drawdowns are clustering, and if live is diverging.

**Tasks:**
- [ ] Create `public/js/backtest/charts/EquityCurveChart.js`
- [ ] Implement dual-axis area + line chart
- [ ] **Accept strategy-specific data as input (equity curve for selected strategy)**
- [ ] **Subscribe to strategy selection changes**
- [ ] **Update chart when strategy changes**
- [ ] Add regime background shading
- [ ] Add live trading overlay
- [ ] Add hover tooltip with all metrics
- [ ] Add max drawdown marker
- [ ] Add peak equity line
- [ ] Unit tests: Verify chart renders correctly

**Deliverables:**
- ✅ Equity Curve + Underwater chart complete
- ✅ Strategy-specific data display working
- ✅ Chart updates on strategy change
- ✅ All features implemented
- ✅ Regime shading working
- ✅ Live overlay working

---

#### Visualization 2: Rolling Sharpe / Return Chart (Rank 2)

**File:** `public/js/backtest/charts/RollingMetricsChart.js`

**D3 Chart Type:** line + area (confidence band)

**Why It's Mandatory:** Instantly shows if performance is stable or decaying.

**Implementation:**
```javascript
// D3 Chart Type: line + area (confidence band)
const sharpeLine = d3.line()
  .x(d => xScale(new Date(d.date)))
  .y(d => yScale(d.rollingSharpe252));

// Optional: add ±1σ band using d3.area()
```

**Axes:**
- **X-Axis:** Date (time)
- **Y-Axis:** Rolling Sharpe Ratio (252-day) — horizontal line at 1.0 and 1.5

**Features:**
- ✅ Color code: green (>1.5), yellow (1.0–1.5), red (<1.0)
- ✅ Add second line: Rolling CAGR (252d)
- ✅ Highlight periods where Sharpe < 0.8 → auto-flag as "decaying"
- ✅ Confidence band (±1σ) using d3.area()

**Tasks:**
- [ ] Create `public/js/backtest/charts/RollingMetricsChart.js`
- [ ] Implement line chart with confidence band
- [ ] **Accept strategy-specific rolling metrics data as input**
- [ ] **Subscribe to strategy selection changes**
- [ ] **Update chart when strategy changes**
- [ ] Add color coding (green/yellow/red)
- [ ] Add second line for Rolling CAGR
- [ ] Add auto-flag for decaying periods (Sharpe < 0.8)
- [ ] Add horizontal reference lines (1.0, 1.5)
- [ ] Unit tests: Verify chart renders correctly

**Deliverables:**
- ✅ Rolling Sharpe chart complete
- ✅ Strategy-specific data display working
- ✅ Chart updates on strategy change
- ✅ Confidence band working
- ✅ Decay detection working

---

#### Visualization 3: Monthly Returns Heatmap (Rank 3 - The Seasonality Killer)

**File:** `public/js/backtest/charts/MonthlyHeatmap.js`

**D3 Chart Type:** Custom grid with rect + text

**Why It's Mandatory:** One glance = see seasonality, regime shifts, and blowup months.

**Implementation:**
```javascript
// D3: Custom grid with rect + text
const colorScale = d3.scaleSequential(d3.interpolateRdYlGn)
  .domain([-30, 30]); // -30% to +30% monthly return
```

**Grid Layout:**
- **X-Axis:** Months (Jan Feb ... Dec)
- **Y-Axis:** Years (2015 ↑ 2025)

**Each Cell:**
- Background color = monthly return %
- Text = return % formatted
- Hover: show win rate, # trades, regime that month

**Bonus Feature:**
- Click a cell → zoom to that month's equity curve

**Tasks:**
- [ ] Create `public/js/backtest/charts/MonthlyHeatmap.js`
- [ ] Implement custom grid with d3.scaleBand()
- [ ] **Accept strategy-specific monthly returns data as input**
- [ ] **Subscribe to strategy selection changes**
- [ ] **Update heatmap when strategy changes**
- [ ] Add color scale (RdYlGn: -30% to +30%)
- [ ] Add cell hover tooltip (win rate, # trades, regime)
- [ ] Add click handler to zoom to month's equity curve
- [ ] Unit tests: Verify heatmap renders correctly

**Deliverables:**
- ✅ Monthly Returns Heatmap complete
- ✅ Strategy-specific data display working
- ✅ Heatmap updates on strategy change
- ✅ Color coding working
- ✅ Hover tooltip working
- ✅ Click-to-zoom working

---

### Full Visualization Suite (9 Charts Total)

#### Complete Chart List by Tab

| Tab | Chart Name | D3 Type | Priority | File |
|-----|------------|---------|----------|------|
| **Overview** | Equity Curve + Underwater | area + line | 1 | `EquityCurveChart.js` |
| **Overview** | Rolling Sharpe / CAGR | line + band | 1 | `RollingMetricsChart.js` |
| **Overview** | Monthly Returns Heatmap | heatmap grid | 1 | `MonthlyHeatmap.js` |
| **Strategy DNA** | Parameter Stability Heatmap | 2D heatmap (d3.contour) | 2 | `ParameterStabilityChart.js` |
| **Regime Report** | Returns by Regime (bar chart) | grouped bar | 2 | `RegimeBarChart.js` |
| **Trade Explorer** | Trade Outcome Scatter | scatter (size = P&L) | 2 | `TradeScatterChart.js` |
| **Decay Radar** | 90-Day Rolling Metrics vs Original | dual line | 1 | `DecayRadarChart.js` |
| **What-If Lab** | Equity Curve Comparison (multi) | multiple lines | 2 | `WhatIfComparisonChart.js` |
| **Trust Meter** | Live vs Backtest Equity Overlay | dual line | 1 | `TrustMeterChart.js` |
| **R-Multiple Analysis** | R-Multiple Distribution Histogram | bar chart | 1 | `RMultipleHistogram.js` |

---

### Reusable D3 Component Pattern (Pro Tip)

**File:** `public/js/backtest/charts/BaseChart.js`

Create a master component that all charts inherit from for consistent look & feel:

```javascript
// public/js/backtest/charts/BaseChart.js
class BaseChart {
  constructor(strategyId) {
    this.strategyId = strategyId;
    this.data = null;
  }
  
  // Strategy-specific methods
  setStrategy(strategyId) { ... }
  loadStrategyData(strategyId) { ... }
  updateOnStrategyChange() { ... }
  
  // Visualization methods
  addRegimeShading(regimes) { ... }
  addLiveOverlay(liveData) { ... }
  addHoverTooltip() { ... }
  addWatermark(text) { ... }  // "MIDAS Ultimate Backtester 2025"
}
```

**Tasks:**
- [ ] Create `public/js/backtest/charts/BaseChart.js`
- [ ] Add strategy ID tracking (`strategyId` property)
- [ ] Implement `setStrategy()` method (updates strategy ID)
- [ ] Implement `loadStrategyData()` method (loads data for strategy)
- [ ] Implement `updateOnStrategyChange()` method (refreshes chart)
- [ ] Implement `addRegimeShading()` method
- [ ] Implement `addLiveOverlay()` method
- [ ] Implement `addHoverTooltip()` method
- [ ] Implement `addWatermark()` method
- [ ] Subscribe to strategy selection events
- [ ] All chart classes inherit from BaseChart

**Deliverables:**
- ✅ BaseChart class complete
- ✅ Strategy-specific data loading integrated
- ✅ All charts inherit from BaseChart
- ✅ Charts update automatically on strategy change
- ✅ Consistent look & feel across all charts

---

#### Tab 1: Overview

**What It Shows (Strategy-Specific):**
- **Strategy Selector** — Dropdown at top to select which strategy to analyze
- **Monthly Returns Heatmap** (Visualization 3 - The Seasonality Killer) — **FIRST CHART (top-left)** — Shows monthly returns for selected strategy
- **Equity Curve + Underwater Plot** (Visualization 1 - THE KING) — Shows equity curve for selected strategy
- **Rolling Sharpe / CAGR Chart** (Visualization 2) — Shows rolling metrics for selected strategy
- Key metrics: CAGR, Sharpe ratio, Max drawdown, Win rate, Profit factor, SQN, Average R-Multiple (all for selected strategy)

**Why It's Elite:** One-glance health check. These three charts alone provide 95% of the insight. Monthly Heatmap is the FIRST thing every pro looks at. **All data is strategy-specific, enabling deep analysis of individual strategies.**

**Visualization Order (Critical):**
1. **Strategy Selector** — Top of page (allows selection of strategy to analyze)
2. **Monthly Returns Heatmap** — **MUST BE TOP-LEFT (first thing eye hits)** — See `Phase 4.2: Visualization 3` above
3. **Equity Curve + Underwater Plot** — See `Phase 4.2: Visualization 1` above
4. **Rolling Sharpe / CAGR Chart** — See `Phase 4.2: Visualization 2` above

**Tasks:**
- [ ] Design Overview tab layout
- [ ] **Add Strategy Selector component at top of page**
- [ ] **Place Monthly Returns Heatmap at top-left (FIRST CHART)**
- [ ] Implement Monthly Returns Heatmap (Visualization 3) — **PRIMARY VIEW**
- [ ] Implement Equity Curve + Underwater chart (Visualization 1)
- [ ] Implement Rolling Sharpe / CAGR chart (Visualization 2)
- [ ] **Load strategy-specific data when strategy selected**
- [ ] **Update all charts when strategy changes**
- [ ] Calculate all metrics (CAGR, Sharpe, Max DD, Win%, Profit Factor, SQN, Average R-Multiple) for selected strategy
- [ ] Display metrics in clean UI panel (strategy-specific)
- [ ] Add real-time updates
- [ ] Ensure all charts inherit from BaseChart

**Deliverables:**
- ✅ Overview tab complete
- ✅ Strategy selector integrated
- ✅ Monthly Heatmap positioned FIRST (top-left)
- ✅ All 3 priority visualizations implemented
- ✅ All charts display strategy-specific data
- ✅ Charts update on strategy change
- ✅ All metrics displayed (strategy-specific)
- ✅ Charts working with regime shading and live overlay

---

#### Tab 2: Strategy DNA

**What It Shows:**
- **Parameter Stability Heatmap** (2D heatmap using d3.contour)
- Optimization surface
- Walk-forward matrix

**Why It's Elite:** Instantly spot curve-fitting.

**Visualizations:**
- **Parameter Stability Heatmap** — 2D heatmap showing stable profit zones

**Tasks:**
- [ ] Design Strategy DNA tab layout
- [ ] Create `public/js/backtest/charts/ParameterStabilityChart.js`
- [ ] Implement 2D heatmap using d3.contour
- [ ] Create optimization surface visualization
- [ ] Create walk-forward matrix
- [ ] Add interactive filtering
- [ ] Inherit from BaseChart for consistent styling

**Deliverables:**
- ✅ Strategy DNA tab complete
- ✅ Parameter Stability Heatmap working
- ✅ All visualizations working
- ✅ Curve-fitting detection visible

---

#### Tab 3: Regime Report

**What It Shows:**
- **Returns by Regime** (grouped bar chart)
- P&L broken down by Forecast Engine regime (STRONG_BULL, CRASH_MODE, etc.)
- Win% by regime
- Performance metrics by regime

**Why It's Elite:** See exactly when strategy dies.

**Visualizations:**
- **Returns by Regime Bar Chart** — Grouped bar chart showing performance per regime

**Tasks:**
- [ ] Design Regime Report tab layout
- [ ] Create `public/js/backtest/charts/RegimeBarChart.js`
- [ ] Implement grouped bar chart using d3
- [ ] Break down P&L by regime
- [ ] Calculate win% by regime
- [ ] Create regime performance visualization
- [ ] Add regime filtering
- [ ] Inherit from BaseChart for consistent styling

**Deliverables:**
- ✅ Regime Report tab complete
- ✅ Regime Bar Chart working
- ✅ Regime breakdown working
- ✅ Performance visualization working

---

#### Tab 4: Dark Forest

**What It Shows:**
- Live toxicity vs backtest
- Half-life comparison
- Predator score vs backtest

**Why It's Elite:** Prove edge hasn't been arbitraged away.

**Tasks:**
- [ ] Design Dark Forest tab layout
- [ ] Display live toxicity vs backtest
- [ ] Display half-life comparison
- [ ] Display predator score comparison
- [ ] Add health indicators

**Deliverables:**
- ✅ Dark Forest tab complete
- ✅ All metrics displayed
- ✅ Health indicators working

---

#### Tab 5: Trade Explorer

**What It Shows:**
- **Trade Outcome Scatter** (scatter plot with size = P&L)
- Full trade list table
- Entry/exit bars
- Regime context
- Fill quality
- TSN filters triggered

**Why It's Elite:** Forensic-level analysis.

**Visualizations:**
- **Trade Outcome Scatter** — Scatter plot where point size = P&L, color = win/loss

**Tasks:**
- [ ] Design Trade Explorer tab layout
- [ ] Create `public/js/backtest/charts/TradeScatterChart.js`
- [ ] Implement scatter plot (size = P&L, color = win/loss)
- [ ] Create trade list table
- [ ] Display entry/exit bars
- [ ] Show regime context
- [ ] Show fill quality
- [ ] Show TSN filters triggered
- [ ] Add filtering and sorting
- [ ] Inherit from BaseChart for consistent styling

**Deliverables:**
- ✅ Trade Explorer tab complete
- ✅ Trade Scatter Chart working
- ✅ Trade list working
- ✅ All details displayed

---

#### Tab 6: Monte Carlo Lab

**What It Shows:**
- 10,000 simulations
- VaR (Value at Risk)
- Ruin probability
- Stress tests

**Why It's Elite:** Know your blowup risk.

**Tasks:**
- [ ] Design Monte Carlo Lab tab layout
- [ ] Run 10,000 simulations
- [ ] Calculate VaR
- [ ] Calculate ruin probability
- [ ] Create stress test scenarios
- [ ] Visualize results

**Deliverables:**
- ✅ Monte Carlo Lab tab complete
- ✅ All simulations running
- ✅ Risk metrics displayed

---

#### Tab 7: Trust Meter (formerly "Live Shadow")

**What It Shows:**
- **Live vs Backtest Equity Overlay** (dual line chart)
- Real-time comparison: Backtest P&L vs Live P&L (same strategy)
- Deviation tracking
- Alert if deviation >3%
- **Permanent Non-Dismissible Banner** (shown on every backtest page):
  - "Live vs Backtest: -1.4% (63 days)"
  - "Last Revalidated: 2024-11-28"
  - "Expires: 2025-02-26"

**Why It's Elite:** Ultimate trust metric. More pro-sounding name.

**Visualizations:**
- **Live vs Backtest Equity Overlay** — Dual line chart showing both equity curves

**Tasks:**
- [ ] Design Trust Meter tab layout
- [ ] Create `public/js/backtest/charts/TrustMeterChart.js`
- [ ] Implement dual line chart (live vs backtest equity)
- [ ] Real-time P&L comparison
- [ ] Deviation tracking
- [ ] Alert if deviation >3%
- [ ] Visualize comparison
- [ ] **Add permanent non-dismissible banner component (shown on ALL tabs)**
- [ ] Banner must show: Live vs Backtest deviation, Last Revalidated date, Expires date
- [ ] Inherit from BaseChart for consistent styling

**Deliverables:**
- ✅ Trust Meter tab complete
- ✅ Trust Meter Chart working (dual line)
- ✅ Real-time comparison working
- ✅ Alerting working
- ✅ Permanent non-dismissible banner component added (with all required info)

---

#### Tab 8: Decay Radar

**What It Shows:**
- **90-Day Rolling Metrics vs Original** (dual line chart)
- Real-time calculation of rolling 90-day Sharpe vs original backtest
- Visual "decay curve" showing when and why the strategy started dying
- Auto-alert if drops exceed 25%

**Why It's Elite:** Shows exactly when and why the strategy started dying.

**Visualizations:**
- **90-Day Rolling Metrics vs Original** — Dual line chart comparing rolling metrics

**Tasks:**
- [ ] Design Decay Radar tab layout
- [ ] Create `public/js/backtest/charts/DecayRadarChart.js`
- [ ] Implement dual line chart (rolling vs original)
- [ ] Implement rolling 90-day Sharpe calculation
- [ ] Compare with original backtest Sharpe
- [ ] Create decay curve visualization
- [ ] Add auto-alert if decay >25%
- [ ] Identify decay triggers (regime changes, market structure shifts)
- [ ] Inherit from BaseChart for consistent styling

**Deliverables:**
- ✅ Decay Radar tab complete
- ✅ Decay Radar Chart working (dual line)
- ✅ Decay curve visualization working
- ✅ Auto-alert working

---

#### Tab 9: What-If Lab

**What It Shows:**
- **Equity Curve Comparison** (multiple lines chart)
- Instant re-run backtest with modified parameters
- Modify TSN filters, slippage, and costs
- Results in under 800ms using pre-cached bar data

**Why It's Elite:** Lets you instantly re-run backtest with modified TSN filters, slippage, and costs.

**Visualizations:**
- **Equity Curve Comparison** — Multiple lines showing original vs modified scenarios

**Tasks:**
- [ ] Design What-If Lab tab layout
- [ ] Create `public/js/backtest/charts/WhatIfComparisonChart.js`
- [ ] Implement multiple lines chart (original vs modified)
- [ ] Create parameter modification UI
- [ ] Implement instant re-calculation (<800ms)
- [ ] Use pre-cached bar data for speed
- [ ] Allow modification of:
  - TSN filter settings
  - Slippage model
  - Trade costs
  - Position sizing
- [ ] Display side-by-side comparison (original vs modified)
- [ ] Inherit from BaseChart for consistent styling

**Deliverables:**
- ✅ What-If Lab tab complete
- ✅ What-If Comparison Chart working (multiple lines)
- ✅ Instant re-calculation working (<800ms)
- ✅ Parameter modification working
- ✅ Side-by-side comparison working

---

#### Tab 10: R-Multiple Analysis

**What It Shows:**
- **R-Multiple Distribution Histogram** (bar chart: R<1, R1–2, R2–3, R3+)
- Average R-Multiple metric (big bold number with color coding)
- R-Multiple performance metrics table
- R-Multiple targets vs actual performance comparison
- Trade-level R-Multiple breakdown

**Why It's Elite:** R-Multiple is the single most important predictor of long-term survival after Sharpe. This dedicated tab provides comprehensive R-Multiple analysis and visualization.

**Visualizations:**
- **R-Multiple Distribution Histogram** — Bar chart showing distribution of trades across R-categories (R<1, R1–2, R2–3, R3+)
- **Average R-Multiple Display** — Large, color-coded metric (green ≥2.0, yellow 1.5–2.0, red <1.5)
- **R-Multiple Targets Table** — Elite-tier targets vs actual performance with achievement indicators

**Features:**
- ✅ R-Multiple Distribution Histogram (D3 bar chart)
- ✅ Average R-Multiple metric (big bold number)
- ✅ Color coding: green ≥2.0, yellow 1.5–2.0, red <1.5
- ✅ R-Multiple targets table with achievement indicators
- ✅ % of trades R ≥ 2.0, % of trades R ≥ 3.0
- ✅ Max consecutive R < 1 tracking
- ✅ Trade-level R-Multiple breakdown (filterable table)
- ✅ Hover tooltips with detailed R-Multiple information

**Tasks:**
- [ ] Design R-Multiple Analysis tab layout
- [ ] Create `public/js/backtest/charts/RMultipleHistogram.js`
- [ ] Implement R-Multiple Distribution Histogram (D3 bar chart)
- [ ] Add Average R-Multiple metric display (big bold number)
- [ ] Implement color coding (green/yellow/red based on value)
- [ ] Create R-Multiple targets table with achievement indicators
- [ ] Add trade-level R-Multiple breakdown table
- [ ] Add filtering and sorting to trade table
- [ ] Add hover tooltips with detailed information
- [ ] **Accept strategy-specific R-Multiple data as input**
- [ ] **Subscribe to strategy selection changes**
- [ ] **Update chart when strategy changes**
- [ ] Inherit from BaseChart for consistent styling
- [ ] Unit tests: Verify chart renders correctly

**Deliverables:**
- ✅ R-Multiple Analysis tab complete
- ✅ R-Multiple Distribution Histogram working
- ✅ Average R-Multiple metric displayed
- ✅ Color coding working
- ✅ R-Multiple targets table working
- ✅ Trade-level breakdown working
- ✅ Strategy-specific data display working
- ✅ Chart updates on strategy change
- ✅ All features implemented

**Phase 4 Success Criteria:**
- ✅ All 10 tabs complete
- ✅ UI/UX world-class
- ✅ Strategy selector component working
- ✅ Strategy-specific data loading working
- ✅ All 10 visualizations implemented (Top 3 priority charts complete)
- ✅ All charts display strategy-specific data
- ✅ Charts update automatically on strategy change
- ✅ BaseChart component created and all charts inherit from it
- ✅ Equity Curve + Underwater chart working (THE KING)
- ✅ Rolling Sharpe + Monthly Heatmap working
- ✅ Real-time updates working
- ✅ Permanent banner component added
- ✅ Regime shading and live overlay working on all charts

---

### Phase 5 — Bonus Elite Features (Add After MVP)

**Goal:** Add advanced features after core system is proven.

#### Feature 5.1: Strategy Blending

**Description:** Combine 3–5 uncorrelated strategies with Kelly/vol-weighted sizing.

**Tasks:**
- [ ] Design strategy blending architecture
- [ ] Implement correlation analysis
- [ ] Implement Kelly sizing
- [ ] Implement vol-weighted sizing
- [ ] Create blending UI

**Deliverables:**
- ✅ Strategy blending working
- ✅ Kelly/vol-weighted sizing
- ✅ UI complete

---

#### Feature 5.14: Multi-Strategy Comparison (Advanced)

**Why It's Elite:** Compare 2-3 strategies side-by-side to identify which performs best in different regimes or time periods.

**Description:** Optional feature to display multiple strategies on the same chart for comparison. Useful for analyzing which strategy performs best in different market conditions.

**Implementation:**
- Toggle "Compare Strategies" mode in UI
- Select 2-3 strategies to compare
- Overlay multiple equity curves on same chart
- Color-code each strategy
- Show side-by-side metrics comparison table
- Highlight periods where one strategy outperforms others

**Tasks:**
- [ ] Design multi-strategy comparison architecture
- [ ] Add "Compare Strategies" toggle to UI
- [ ] Add multi-select strategy picker (2-3 strategies max)
- [ ] Modify charts to accept multiple strategy datasets
- [ ] Overlay multiple equity curves on same chart
- [ ] Color-code each strategy
- [ ] Create side-by-side metrics comparison table
- [ ] Highlight outperformance periods
- [ ] Add legend showing which color = which strategy
- [ ] Unit tests: Verify comparison mode works

**Deliverables:**
- ✅ Multi-strategy comparison working
- ✅ Overlay charts working
- ✅ Metrics comparison table working
- ✅ UI complete

**Note:** This is an advanced feature. Primary use case is single-strategy analysis. Comparison mode is optional enhancement.

---

#### Feature 5.2: Regime-Adaptive Position Sizing

**Description:** 2x size in STRONG_TREND, 0.5x in RANGING.

**Tasks:**
- [ ] Design regime-adaptive sizing architecture
- [ ] Implement regime detection
- [ ] Implement adaptive sizing logic
- [ ] Create sizing UI

**Deliverables:**
- ✅ Regime-adaptive sizing working
- ✅ UI complete

---

#### Feature 5.3: Out-of-Sample Decay Detector

**Description:** Auto-flag if OOS performance drops >20%.

**Tasks:**
- [ ] Design OOS decay detector architecture
- [ ] Implement OOS tracking
- [ ] Implement decay detection
- [ ] Add alerting

**Deliverables:**
- ✅ OOS decay detector working
- ✅ Alerting working

---

#### Feature 5.4: Backtest Export → Live Deployment

**Description:** One-click: "This passed all tests → activate in live"

**Tasks:**
- [ ] Design export → deployment workflow
- [ ] Create one-click deployment button
- [ ] Validate all tests passed
- [ ] Integrate with Signal Gen deployment

**Deliverables:**
- ✅ Export → deployment working
- ✅ One-click deployment
- ✅ Integration complete

---

#### Feature 5.5: API Endpoint

**Description:** `/api/backtest/:strategyId` → full JSON result (for external tools)

**Tasks:**
- [ ] Design API endpoint
- [ ] Create `/api/backtest/:strategyId` route
- [ ] Return full JSON result
- [ ] Add authentication
- [ ] Add rate limiting

**Deliverables:**
- ✅ API endpoint working
- ✅ Full JSON result
- ✅ Authentication and rate limiting

---

#### Feature 5.6: 63-Day Warm-up Rule (MANDATORY)

**Why It's Mandatory:** If you activate a strategy that has never traded the current regime, you will experience instant drawdown.

**Description:** Mandatory 63-trading-day warm-up rule: after deployment, the strategy runs in shadow mode with 10% allocation for the first 63 days (3 months) before full Kelly sizing. This rule must be hard-coded with no exceptions.

**Implementation:**
- Hard-coded rule (no configuration override)
- Shadow mode with 10% allocation for first 63 trading days
- Automatic transition to full Kelly sizing after warm-up period
- Alert if warm-up period not completed
- **Enforcement Mechanism:**
  - New column `deployment.warmup_until` in database
  - Trade Manager rejects >10% Kelly until date passes
  - Cannot be overridden, even by root user

**Tasks:**
- [ ] Design warm-up rule architecture
- [ ] Add database column `deployment.warmup_until` (DATE type)
- [ ] Implement hard-coded 63-day rule (no exceptions)
- [ ] Create shadow mode with 10% allocation
- [ ] Implement automatic transition to full Kelly sizing
- [ ] **Integrate with Trade Manager: reject >10% Kelly until `warmup_until` date passes**
- [ ] **Enforce no-override policy (even root user cannot bypass)**
- [ ] Add warm-up period tracking
- [ ] Add alerting if warm-up period not completed
- [ ] Integrate with deployment workflow

**Deliverables:**
- ✅ 63-day warm-up rule hard-coded
- ✅ Database column `deployment.warmup_until` added
- ✅ Trade Manager enforcement working (rejects >10% Kelly)
- ✅ No-override policy enforced
- ✅ Shadow mode with 10% allocation working
- ✅ Automatic transition working
- ✅ Integration complete

---

#### Feature 5.7: Strategy Fingerprint

**Why It's Elite:** A 32-byte hash of every parameter, filter version, and bar-construction method. If anything changes, a new fingerprint is generated, forcing a full re-backtest, which prevents "silent drift".

**Description:** 32-byte hash of every parameter, filter version, and bar-construction method.

**Implementation:**
- Generate 32-byte hash from:
  - All strategy parameters
  - TSN filter versions
  - Bar construction method
  - Trade Manager settings
- Store in `backtest_runs.fingerprint`
- Auto-detect changes and force re-backtest
- Prevent silent drift

**Tasks:**
- [ ] Design fingerprint generation algorithm
- [ ] Implement hash generation (32-byte)
- [ ] Include all parameters, filters, bar construction method
- [ ] Store fingerprint in `backtest_runs.fingerprint`
- [ ] Add change detection logic
- [ ] Force re-backtest if fingerprint changes
- [ ] Add fingerprint comparison UI

**Deliverables:**
- ✅ Strategy fingerprint generation working
- ✅ Change detection working
- ✅ Auto re-backtest on change
- ✅ UI integration complete

---

#### Feature 5.8: Automatic Shadow-Mode for Every New Strategy

**Why It's Elite:** Provides zero-click validation.

**Description:** When "Deploy" is clicked, the system automatically creates a shadow backtest that runs forever in the background and emails a weekly divergence report.

**Implementation:**
- Automatic shadow mode creation on deployment
- Runs forever in background
- Weekly divergence report email
- Zero-click validation

**Tasks:**
- [ ] Design automatic shadow mode architecture
- [ ] Create shadow mode on deployment (automatic)
- [ ] Implement background runner (runs forever)
- [ ] Create weekly divergence report
- [ ] Add email notification system
- [ ] Integrate with deployment workflow

**Deliverables:**
- ✅ Automatic shadow mode working
- ✅ Background runner working
- ✅ Weekly email reports working
- ✅ Integration complete

---

#### Feature 5.9: Export to TradingView

**Description:** Export backtest results to TradingView Pine Script v5 format.

**Tasks:**
- [ ] Design TradingView export format
- [ ] Create Pine Script v5 export function
- [ ] Add "Export to TradingView" button
- [ ] Include strategy logic, signals, and performance metrics

**Deliverables:**
- ✅ TradingView export working
- ✅ Pine Script v5 format correct
- ✅ Export button added

---

#### Feature 5.10: One-Click Paper Deploy

**Description:** Add "One-Click Paper Deploy" button next to "Deploy Live" as a safety net.

**Tasks:**
- [ ] Design paper deploy workflow
- [ ] Create "One-Click Paper Deploy" button
- [ ] Integrate with paper trading account
- [ ] Add safety confirmation dialog

**Deliverables:**
- ✅ Paper deploy button added
- ✅ Paper trading integration working
- ✅ Safety confirmation working

---

#### Feature 5.11: Backtest Auto-Expiry (90-Day Rule)

**Why It's Mandatory:** Market participants and liquidity change → 90-day old backtest is stale. Cannot trust old data for new deployments.

**Description:** Any backtest older than 90 days → status = EXPIRED. Cannot be used for new deployments until re-run.

**Implementation:**
- Auto-expire backtests after 90 days
- Status field: ACTIVE → EXPIRED
- UI shows red badge + countdown
- Cannot deploy from expired backtest
- Must re-run backtest to reactivate

**Tasks:**
- [ ] Design auto-expiry architecture
- [ ] Add `expires_at` column to `backtest_runs` table
- [ ] Implement 90-day expiry calculation
- [ ] Add status field: ACTIVE / EXPIRED
- [ ] Create daily job to check and expire old backtests
- [ ] Add UI red badge + countdown timer
- [ ] Block deployment from expired backtests
- [ ] Add re-run button for expired backtests
- [ ] Unit tests: Verify expiry logic

**Deliverables:**
- ✅ Auto-expiry working (90-day rule)
- ✅ Status tracking (ACTIVE/EXPIRED)
- ✅ UI red badge + countdown
- ✅ Deployment blocking from expired backtests
- ✅ Unit tests passing

---

#### Feature 5.12: One-Click Revert to Last Validated Version

**Why It's Elite:** Instantly roll back to last known-good configuration when strategy starts underperforming.

**Description:** Button on every live strategy page that instantly rolls back parameters, filters, slippage model to last green backtest and restarts 63-day warm-up.

**Implementation:**
- Button on every live strategy page: "Revert to last green backtest"
- One-click rolls back:
  - Parameters
  - Filters
  - Slippage model
- Restarts 63-day warm-up period
- Creates audit log entry

**Tasks:**
- [ ] Design revert architecture
- [ ] Add "Revert to last green backtest" button to live strategy pages
- [ ] Identify last validated (green) backtest
- [ ] Implement parameter rollback
- [ ] Implement filter rollback
- [ ] Implement slippage model rollback
- [ ] Restart 63-day warm-up period
- [ ] Create audit log entry
- [ ] Add confirmation dialog
- [ ] Unit tests: Verify rollback logic

**Deliverables:**
- ✅ Revert button added to live strategy pages
- ✅ One-click rollback working
- ✅ 63-day warm-up restarted
- ✅ Audit log entry created
- ✅ Unit tests passing

---

#### Feature 5.13: Liquidity & Regime Position Caps (Already in Phase 2.7)

**Note:** This feature is already implemented as Feature 2.7: Liquidity & Regime Position Caps. See Phase 2 for details.

**Phase 5 Success Criteria:**
- ✅ All bonus features implemented (optional except 5.6, 5.11)
- ✅ 63-day warm-up rule mandatory and hard-coded with enforcement
- ✅ Backtest auto-expiry (90-day rule) working
- ✅ One-click revert working
- ✅ Weekly decay reporter job working
- ✅ Advanced features working
- ✅ Integration complete

---

## Technical Architecture

### High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    Ultimate Backtester System                    │
├─────────────────────────────────────────────────────────────────┤
│                                                                   │
│  ┌──────────────────────────────────────────────────────────┐   │
│  │              Single Source of Truth                       │   │
│  │         Run Engine Bar Cache (Redis)                     │   │
│  └───────────────────┬──────────────────────────────────────┘   │
│                      │                                           │
│         ┌────────────▼────────────┐                              │
│         │   Data Integrity Layer  │                              │
│         │  - Deterministic Resample│                              │
│         │  - Session Handling     │                              │
│         │  - Contract Rollover    │                              │
│         │  - Cost Modeling        │                              │
│         └────────────┬────────────┘                              │
│                      │                                           │
│         ┌────────────▼────────────┐                              │
│         │   Core Backtest Engine  │                              │
│         │  - Vectorized (<1h)     │                              │
│         │  - Event-Driven (>4h)   │                              │
│         │  - Signal Gen Replay    │                              │
│         │  - TSN Filter Chain     │                              │
│         │  - Trade Manager Logic  │                              │
│         │  - Execution Simulation │                              │
│         └────────────┬────────────┘                              │
│                      │                                           │
│         ┌────────────▼────────────┐                              │
│         │    Validation Suite      │                              │
│         │  - Shadow Mode           │                              │
│         │  - Monte Carlo           │                              │
│         │  - Walk-Forward          │                              │
│         │  - Parameter Stability   │                              │
│         │  - Dark Forest           │                              │
│         │  - Regime Analysis       │                              │
│         └────────────┬────────────┘                              │
│                      │                                           │
│         ┌────────────▼────────────┐                              │
│         │   10-Tab Dashboard UI    │                              │
│         │  - Overview             │                              │
│         │  - Strategy DNA          │                              │
│         │  - Regime Report        │                              │
│         │  - Dark Forest          │                              │
│         │  - Trade Explorer       │                              │
│         │  - Monte Carlo Lab      │                              │
│         │  - Trust Meter          │                              │
│         │  - Decay Radar          │                              │
│         │  - What-If Lab          │                              │
│         │  - R-Multiple Analysis  │                              │
│         └─────────────────────────┘                              │
│                                                                   │
└─────────────────────────────────────────────────────────────────┘
```

### Data Flow

```
1. User selects strategy from Strategy Selector dropdown
   ↓
2. UI loads latest backtest data for selected strategy via API
   ↓
3. Data loaded: equity curve, trades, metrics, regime breakdown, etc.
   ↓
4. All 10 tabs receive strategy-specific data
   ↓
5. All charts update to display data for selected strategy
   ↓
6. User can analyze and study individual strategy performance
   ↓
7. User can switch strategies → all charts update automatically
```

### Strategy-Specific Analysis Flow

```
User selects Strategy A from dropdown
   ↓
API: GET /api/backtest/strategyA/latest
   ↓
Load backtest data for Strategy A:
   - Equity curve data
   - Trade list
   - Metrics (CAGR, Sharpe, Max DD, etc.)
   - Regime breakdown
   - Dark Forest metrics
   - Shadow mode comparison
   ↓
All charts display Strategy A data:
   - Overview tab: Strategy A equity curve, monthly returns, rolling Sharpe
   - Strategy DNA tab: Strategy A parameter stability
   - Regime Report tab: Strategy A performance by regime
   - Trade Explorer tab: Strategy A trade list
   - Trust Meter tab: Strategy A live vs backtest comparison
   - etc.
   ↓
User switches to Strategy B
   ↓
All charts automatically update to show Strategy B data
```

### Integration Points

#### With Signal Gen
- **Import:** Signal Gen strategy classes
- **Replay:** Run strategies bar-by-bar
- **Filters:** Import TSN filters
- **Data:** Use same bar cache

#### With Trade Manager
- **Import:** Risk logic (portfolio heat, drawdown, correlation, sector limits)
- **Replay:** Apply same risk checks

#### With Alpha Miner
- **Import:** Dark Forest metrics
- **Compare:** Backtest toxicity/half-life vs Alpha Miner results

#### With Forecast Engine
- **Import:** Regime detection
- **Breakdown:** P&L by regime

#### With Run Engine
- **Read:** Bar cache (single source of truth)
- **Reuse:** PreResampler.js logic

---

## File Structure

```
backtester/
├── engine/
│   ├── dataLoader.js              # Loads bars from Run Engine cache
│   ├── resampler.js               # Reuses PreResampler.js from Signal Gen
│   ├── sessionHandler.js          # Session boundary handling
│   ├── rolloverSimulator.js       # Contract rollover simulation
│   ├── costModel.js               # Trade cost modeling
│   ├── vectorizedEngine.js        # Vectorized engine for <1h
│   ├── eventDrivenEngine.js       # Event-driven engine for >4h
│   ├── hybridEngine.js            # Hybrid engine coordinator
│   ├── signalReplay.js            # Signal Gen strategy replay
│   ├── filterChain.js             # TSN filter chain
│   ├── tradeManagerReplay.js      # Trade Manager logic replay
│   ├── executionSimulator.js      # Execution simulation
│   └── rMultipleCalculator.js     # R-Multiple calculation (Phase 2.5)
│
├── validation/
│   ├── shadowMode.js              # Live vs backtest shadow mode
│   ├── monteCarlo.js              # Monte Carlo simulations
│   ├── walkForward.js             # Walk-forward analysis
│   ├── parameterStability.js     # Parameter stability heatmap
│   ├── darkForestValidation.js   # Dark Forest validation
│   └── regimeAnalysis.js          # Regime-specific performance
│
├── ui/
│   ├── components/
│   │   └── StrategySelector.js    # Strategy selection dropdown component
│   ├── tabs/
│   │   ├── Overview.jsx           # Tab 1: Overview
│   │   ├── StrategyDNA.jsx         # Tab 2: Strategy DNA
│   │   ├── RegimeReport.jsx        # Tab 3: Regime Report
│   │   ├── DarkForest.jsx          # Tab 4: Dark Forest
│   │   ├── TradeExplorer.jsx       # Tab 5: Trade Explorer
│   │   ├── MonteCarloLab.jsx       # Tab 6: Monte Carlo Lab
│   │   ├── TrustMeter.jsx          # Tab 7: Trust Meter (formerly Live Shadow)
│   │   ├── DecayRadar.jsx          # Tab 8: Decay Radar
│   │   ├── WhatIfLab.jsx           # Tab 9: What-If Lab
│   │   └── RMultipleAnalysis.jsx   # Tab 10: R-Multiple Analysis
│   ├── charts/
│   │   ├── BaseChart.js            # Master component (regime shading, live overlay, tooltip, watermark)
│   │   ├── EquityCurveChart.js     # Visualization 1: Equity Curve + Underwater (THE KING)
│   │   ├── RollingMetricsChart.js  # Visualization 2: Rolling Sharpe / CAGR
│   │   ├── MonthlyHeatmap.js       # Visualization 3: Monthly Returns Heatmap
│   │   ├── ParameterStabilityChart.js  # Parameter Stability Heatmap
│   │   ├── RegimeBarChart.js       # Returns by Regime (grouped bar)
│   │   ├── TradeScatterChart.js    # Trade Outcome Scatter
│   │   ├── DecayRadarChart.js      # 90-Day Rolling Metrics vs Original
│   │   ├── WhatIfComparisonChart.js # Equity Curve Comparison (multi)
│   │   ├── TrustMeterChart.js     # Live vs Backtest Equity Overlay
│   │   └── RMultipleHistogram.js  # R-Multiple Distribution Histogram (Phase 2.5)
│   └── BacktesterDashboard.jsx     # Main dashboard component
│
├── routes/
│   └── backtest.js                 # API routes for backtesting
│
├── jobs/
│   ├── backtestRunner.js           # BullMQ job for long runs
│   ├── backtestExpiryChecker.js    # Daily job to expire old backtests (90-day rule)
│   └── weeklyDecayReporter.js      # Weekly job (Friday 18:00 EST) to report strategy decay
│
└── utils/
    ├── metrics.js                  # Performance metrics calculation
    ├── visualizations.js           # Chart generation utilities
    └── export.js                   # Export functionality
```

**Note:** This structure integrates with existing MIDAS codebase:
- Routes go in `routes/backtest.js` (or add to existing route file)
- Jobs go in `jobs/backtestRunner.js` (or add to existing jobs structure)
- UI components can be added to `public/js/` and `views/pages/` (matching existing Signal Gen structure)

---

## Success Metrics

### What "Best in the World" Means

| Metric | Target |
|--------|--------|
| Live vs Backtest P&L Deviation | < 3% over 12 months |
| Backtest → Live Deployment Success Rate | > 85% profitable after 6 months |
| Average Backtest Time (10y daily data) | < 8 seconds |
| Strategy Overfitting Detection Accuracy | > 95% |
| User Trust Score | 10/10 |

### Phase-by-Phase Success Criteria

**Phase 1:**
- ✅ Data integrity verified (backtest bars = live bars)
- ✅ No data divergence
- ✅ All unit tests passing

**Phase 2:**
- ✅ Core engine working
- ✅ Signal Gen replay exact
- ✅ Performance targets met (<8 seconds for 10y daily)

**Phase 3:**
- ✅ All validations implemented
- ✅ Pass criteria met
- ✅ Trust layer proven

**Phase 4:**
- ✅ All 9 tabs complete
- ✅ UI/UX world-class
- ✅ Strategy selector working
- ✅ Strategy-specific data loading working
- ✅ All charts display per-strategy data
- ✅ Charts update on strategy change
- ✅ Real-time updates working
- ✅ Permanent banner component added

**Phase 5:**
- ✅ Bonus features implemented (optional)
- ✅ Advanced features working

---

## Integration Points

### Database Tables

**New Tables Needed:**
- `backtest_runs` - Store backtest run metadata (includes `fingerprint`, `expires_at`, `status` columns)
- `backtest_trades` - Store individual trades from backtest
- `backtest_metrics` - Store calculated metrics
- `backtest_validations` - Store validation results
- `backtest_shadow_mode` - Store shadow mode comparisons
- `backtest_warmup_periods` - Track 63-day warm-up periods for deployments
- `deployment_audit_log` - Track parameter changes and reverts (for Feature 5.12)

**Existing Tables Modified:**
- `strategy_deployments` - Add `warmup_until` column (DATE) for Feature 5.6 enforcement
- `trades` - Add `initial_risk`, `r_multiple`, `r_category` columns (Phase 2.5)
- `strategies` - Add `avg_r_multiple`, `r_multiple_distribution` columns (Phase 2.5)

**Existing Tables Used:**
- `strategies` - Strategy definitions
- `strategy_deployments` - Deployment configurations
- `futures_contracts` - Contract rollover data
- `forecast_regimes` - Regime data (if exists)

### Redis Channels

**New Channels:**
- `backtest:progress` - Backtest progress updates
- `backtest:results` - Backtest results
- `backtest:shadow` - Shadow mode comparisons

**Existing Channels Used:**
- Run Engine bar cache (existing)

### API Endpoints

**New Endpoints:**
- `POST /api/backtest/run` - Start a backtest
- `GET /api/backtest/:runId` - Get backtest results
- `GET /api/backtest/:strategyId` - Get all backtests for strategy
- `GET /api/backtest/:strategyId/latest` - Get latest backtest for strategy (for strategy selector)
- `GET /api/backtest/:strategyId/:runId` - Get specific backtest run for strategy
- `GET /api/backtest/:strategyId/:runId/data` - Get complete backtest data (equity curve, trades, metrics, etc.)
- `GET /api/backtest/shadow/:strategyId` - Get shadow mode data
- `GET /api/backtest/strategies` - Get list of all strategies with available backtests (for selector dropdown)

### Jobs

**New Jobs:**
- `backtestRunner` - BullMQ job for running backtests
- `shadowModeMonitor` - Monitor shadow mode comparisons
- `backtestExpiryChecker` - Daily job to check and expire old backtests (90-day rule)
- `weeklyDecayReporter` - Weekly job (Friday 18:00 EST) to report strategy decay

#### Job: weeklyDecayReporter.js

**Purpose:** Automatic weekly decay detection and alerting for all live strategies.

**Schedule:** Every Friday 18:00 EST

**Implementation:**
- Scans all live strategies
- Calculates rolling 90-day Sharpe for each
- Compares with original backtest Sharpe
- If rolling Sharpe < 75% of original → sends alert
- Includes Decay Radar chart screenshot
- Email subject: "URGENT: Strategy X decaying – action required"
- Also sends to Slack channel

**Tasks:**
- [ ] Create `jobs/weeklyDecayReporter.js`
- [ ] Schedule job for Friday 18:00 EST
- [ ] Scan all live strategies
- [ ] Calculate rolling 90-day Sharpe
- [ ] Compare with original backtest Sharpe
- [ ] Generate Decay Radar chart screenshot
- [ ] Send email alert if decay detected (<75% threshold)
- [ ] Send Slack notification
- [ ] Include chart screenshot in email
- [ ] Unit tests: Verify decay detection logic

**Deliverables:**
- ✅ Weekly decay reporter job working
- ✅ Email alerts working
- ✅ Slack notifications working
- ✅ Chart screenshots included
- ✅ Unit tests passing

---

## Implementation Notes

### Critical Implementation Details

1. **Single Source of Truth:** Never create a separate data pipeline. Always read from Run Engine bar cache.

2. **Exact Code Replay:** Import Signal Gen strategies directly. Don't reimplement logic.

3. **Performance:** Vectorized engine for <1h, event-driven for >4h. Target <8 seconds for 10y daily.

4. **Validation:** All 5 validations must pass before considering a strategy "validated."

5. **UI/UX:** 10-tab dashboard replaces current stub. Each tab must be world-class.
6. **Bar Construction Parity:** Must use exact same bar builder as live (Feature 1.6).
7. **Regime-Aware Slippage:** Must use regime-aware slippage multipliers (Feature 1.7).
8. **63-Day Warm-up:** Mandatory hard-coded rule for all deployments (Feature 5.6).
9. **Strategy Fingerprint:** Prevent silent drift with fingerprint tracking (Feature 5.7).

### Dependencies

**External:**
- Run Engine bar cache (existing)
- Signal Gen strategies (existing)
- Trade Manager risk logic (existing)
- Alpha Miner Dark Forest metrics (existing)
- Forecast Engine regimes (existing)

**Internal:**
- Redis (existing)
- PostgreSQL (existing)
- BullMQ (existing)
- Express routes (existing)

### Testing Strategy

1. **Unit Tests:** Each component tested independently
2. **Integration Tests:** End-to-end backtest flow
3. **Validation Tests:** All 5 validations must pass
4. **Performance Tests:** <8 seconds for 10y daily
5. **Shadow Mode Tests:** Run parallel with live trading

---

## Timeline Summary

| Phase | Duration | Status |
|-------|----------|--------|
| Phase 1: Foundation & Data Integrity | 2.5 weeks | 📋 PLANNING |
| Phase 2: Core Backtesting Engine | 3 weeks | 📋 PLANNING |
| Phase 2.5: R-Multiple Calculation & Reporting | 3–4 days | 📋 PLANNING |
| Phase 3: Validation Suite | 2 weeks | 📋 PLANNING |
| Phase 4: UI/UX Dashboard | 4 weeks | 📋 PLANNING |
| Phase 5: Bonus Features | TBD | 📋 PLANNING |

**Total MVP Timeline:** ~12 weeks (Phases 1-4, including Phase 2.5)

---

## Conclusion

This Ultimate Backtester will not just show pretty charts.

**It will prove — with mathematical certainty — whether a strategy is real or fake.**

The system combines everything that works at the institutional level:
- Zero lookahead bias
- Perfect live/backtest alignment
- Dark Forest integration
- Regime-aware filtering
- Bulletproof validation

**Success means:** Live trading performance matches backtest performance within ±3% net P&L over any 12-month period.

---

---

## Critical Fixes Summary (Grok AI Review - December 2024)

**Verdict:** 96% world-class → with 4 critical fixes it becomes 100% the best backtesting system on Earth in 2025–2030

### CRITICAL FIXES (MUST-DO before you ship anything):

1. **Feature 1.6: Bar Construction Parity** ✅ ADDED
   - Live Signal Gen uses volume-weighted bars from Run Engine
   - Backtester must use exact same bar builder (bit-identical test)

2. **Feature 1.7: Regime-Aware Slippage + Fill Calibration** ✅ ADDED
   - Statistical fill model calibrated to real IBKR fill data
   - Regime-aware slippage multipliers (STRONG_TREND: 0.1-0.2 tick, CRASH: 1-8 ticks)

3. **Feature 2.5: Enhanced Execution Simulation** ✅ UPDATED
   - Statistical fill model with fill probability curves
   - Regime-aware slippage integration

4. **Feature 5.6: 63-Day Warm-up Rule** ✅ ADDED
   - Mandatory hard-coded rule (no exceptions)
   - Shadow mode with 10% allocation for first 63 trading days

### STRONG RECOMMENDATIONS (Add within 2 weeks of MVP):

1. **Tab 8: Decay Radar** ✅ ADDED
   - Shows exactly when and why strategy started dying
   - Rolling 90-day Sharpe vs original backtest

2. **Tab 9: What-If Lab** ✅ ADDED
   - Instant re-run with modified parameters (<800ms)
   - Modify TSN filters, slippage, costs

3. **Feature 5.7: Strategy Fingerprint** ✅ ADDED
   - 32-byte hash prevents silent drift
   - Auto re-backtest on change

4. **Feature 5.8: Automatic Shadow-Mode** ✅ ADDED
   - Zero-click validation
   - Weekly divergence report emails

### MINOR POLISH:

1. ✅ Renamed "Live Shadow" → "Trust Meter" (more pro-sounding)
2. ✅ Added permanent banner: "Live vs Backtest Deviation: -1.4% (63 days)"
3. ✅ Added "Export to TradingView" button (Feature 5.9)
4. ✅ Added "One-Click Paper Deploy" button (Feature 5.10)

**Final Verdict:** With these fixes implemented, this document becomes the definitive 2025–2030 gold standard for backtesting.

---

## Final Additions Summary (Grok AI Review - December 2024)

**Current Score:** 98.5/100 → **100/100** with final additions

### Final Elite Staple Features Added:

1. **Feature 5.11: Backtest Auto-Expiry (90-Day Rule)** ✅ ADDED
   - Any backtest >90 days → status = EXPIRED
   - Cannot deploy from expired backtest
   - UI shows red badge + countdown

2. **Feature 5.12: One-Click Revert to Last Validated Version** ✅ ADDED
   - Button on every live strategy page
   - Instantly rolls back parameters, filters, slippage model
   - Restarts 63-day warm-up
   - Creates audit log entry

3. **Feature 2.6: Execution Algo Simulation (Large Size)** ✅ ADDED
   - Optional TWAP/VWAP/POV modes
   - Uses historical volume curves per symbol & time-of-day
   - Required when position >50 contracts or >$5M notional

4. **Feature 2.7: Liquidity & Regime Position Caps** ✅ ADDED (moved from Phase 5)
   - Hard cap: min(Kelly, 0.5% of 20-day avg volume)
   - CRASH_MODE → 0.1%, HIGH_VOL → 0.3%
   - Cannot be disabled

5. **Job: weeklyDecayReporter.js** ✅ ADDED
   - Runs every Friday 18:00 EST
   - Sends email + Slack if rolling 90-day Sharpe < 75% of original
   - Includes Decay Radar chart screenshot

### Additional Clarifications:

- **Feature 5.6 Enforcement:** Added database column `deployment.warmup_until` and Trade Manager rejection logic
- **Monthly Heatmap Position:** Moved to top-left of Overview tab (FIRST chart)
- **Permanent Banner:** Clarified as non-dismissible with all required info (deviation, last revalidated, expires)

**Final Score:** 100/100 — Elite Staple Coverage: 15/15 ✅

---

**Last Updated:** December 2024  
**Status:** Planning Phase - Ready for Implementation  
**Next Steps:** Begin Phase 1 — Foundation & Data Integrity (now includes 7 features: 1.1-1.7)

