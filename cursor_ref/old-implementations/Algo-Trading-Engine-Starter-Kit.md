# Algo-Trading Engine Starter Kit - Phased Implementation Plan
## Integration with MIDAS Application

**Status:** 📋 PLANNING  
**Version:** 1.0 - Initial Planning  
**Last Updated:** November 2025  
**Based on:** Grok AI Agent Algo-Trading "Run" Engine Plan

---

## Table of Contents

1. [Overview](#overview)
2. [MIDAS Architecture Assessment](#midas-architecture-assessment)
3. [Grok Plan Comparison](#grok-plan-comparison)
4. [Integration Points](#integration-points)
5. [Phased Implementation Plan](#phased-implementation-plan)
6. [Technical Requirements](#technical-requirements)
7. [Database Schema](#database-schema)
8. [API Endpoints](#api-endpoints)
9. [Dashboard Integration](#dashboard-integration)

---

## Overview

This document outlines the phased implementation plan for integrating an Algo-Trading "Run" Engine into the MIDAS application. The plan is based on Grok AI Agent's detailed architecture proposal, adapted to work within the existing MIDAS architecture.

### Key Terminology
- **"Run"** = One optimization job with N parameter combinations (walks)
- **"Knobs"** = Parameters (10-20 different parameters to tinker with)
- **"Runs Dashboard"** = User interface for managing and viewing runs (replaces "Strats Dashboard")
- **"Strategy"** = Trading logic file (e.g., `triple-ma-rsi.js`)

### Core Philosophy (Battle-Tested Principles)

1. **One Source of Truth for Data**
   - Pre-resample ALL data once to exact bar sizes
   - Store pre-resampled data (eliminates 90% of "off-by-one" resampling bugs)
   - Never resample inside the strategy loop

2. **Immutable Backtest Results**
   - Every run is hashed and stored forever
   - Can diff what changed between runs
   - Full audit trail for reproducibility

3. **Deterministic + Reproducible**
   - Seedable RNG for any random operations
   - Exact same bars for same parameters
   - No look-ahead leaks baked into framework
   - Parameter hash + git commit + data snapshot hash with every result

4. **Bug-Resistant by Design**
   - Parameter stability scoring (re-test with ±5-10% jitter)
   - Bug-detect mode (randomly shift indicators by 1 bar)
   - Walk-forward analysis by default
   - Out-of-sample holdout (sacred rule - never touch until final validation)

### Goals
- Define 10-20 parameters ("knobs") per trading strategy
- Launch 50-50,000 parameter combinations in parallel
- Turn knobs up/down, watch which combinations are profitable
- Store every result forever for analysis
- Live dashboard of top performers ("Runs Dashboard")
- 100% reproducible + bug-resistant by design
- Catch bugs before money is deployed, not 7 months later

---

## MIDAS Architecture Assessment

### Existing Infrastructure (✅ Already Available)

#### 1. Job Queue System
- **Technology:** BullMQ with Redis
- **Location:** `jobs/queues.js`, `jobs/workers.js`
- **Queues Available:**
  - `data-ingestion-queue`
  - `calculation-queue`
  - `trade-queue` ⭐ (Can be leveraged for runs)
  - `email-queue`
  - `health-check-queue`
  - `data-validation-queue`
- **Workers:** Multiple workers with configurable concurrency
- **Flow System:** Complex job workflows via `jobs/flows.js`

#### 2. Database
- **Technology:** PostgreSQL
- **Connection:** `config/dbConfig.js`
- **Tables:** Extensive schema for stock data, flows, job execution history
- **Location:** `seed-app/1-create-db-tables.js`

#### 3. Dashboard System
- **Framework:** Bootstrap 5 with EJS templates
- **Location:** `routes/pages.js`, `views/pages/`
- **Existing Dashboards:**
  - Jobs Monitor: `/jobs-monitor`
  - Home Dashboard: `/home`
  - Trade Hub: `/trade-hub` (currently stubbed - placeholder for "Strats Dashboard")
- **API:** RESTful routes in `routes/dashboard.js`

#### 4. Redis Configuration
- **Technology:** Redis with ioredis
- **Location:** `config/redisConfig.js`
- **Configuration:** Already optimized for BullMQ

#### 5. Worker Infrastructure
- **Location:** `jobs/workers.js`
- **Features:**
  - Performance monitoring
  - Error handling
  - Graceful shutdown
  - Retry mechanisms
  - Job progress tracking

---

## Grok Plan Comparison

### Grok's Proposed Stack vs MIDAS Current Stack

| Component | Grok Proposal | MIDAS Current | Status |
|-----------|--------------|---------------|--------|
| **Language** | TypeScript / Node.js | JavaScript | ⚠️ Start with JS, add TS gradually |
| **Queue System** | BullMQ + Redis | BullMQ + Redis | ✅ Compatible |
| **Parallel Execution** | Node.js Worker Threads + BullMQ | BullMQ (can add Worker Threads) | ⚠️ Can enhance |
| **Database** | PostgreSQL / ClickHouse | PostgreSQL | ✅ Compatible (ClickHouse optional) |
| **Backtester** | vectorbt.pro (Python) or pure JS: Tulipy + custom loop | ❌ Not present | 🔨 Need to add |
| **TA Library** | Tulipy or ta-lib-wrapper | ❌ Not present | 🔨 Need to add |
| **Strategy Storage** | `src/strategies/` | ❌ Not present | 🔨 Need to add |
| **Dashboard** | Next.js + Recharts | Bootstrap + EJS | ⚠️ Use existing + Chart.js |
| **Data Format** | Parquet/SQLite (pre-resampled) | PostgreSQL tables | ⚠️ Need pre-resampling layer |
| **Optimization** | Sobol / Bayesian (TPE) / Genetic | ❌ Not present | 🔨 Need to add |

### Key Differences to Address

1. **TypeScript vs JavaScript**
   - Grok proposes TypeScript
   - MIDAS is JavaScript
   - **Decision:** Start with JavaScript, add TypeScript gradually if needed

2. **Data Pre-Resampling**
   - Grok emphasizes: Pre-resample ALL data once to exact bar sizes
   - MIDAS stores raw data in PostgreSQL (`daily_massive_stock_history`)
   - **Decision:** Create pre-resampling layer that processes data once and caches results

3. **Parallel Execution**
   - Grok recommends: PM2 with multiple processes + BullMQ (100% identical to Docker performance)
   - MIDAS uses BullMQ with PM2 process management
   - **Decision:** Use PM2 with multiple worker processes (native installation, no Docker)
   - **Future Enhancement:** Add Node.js Worker Threads within processes for Phase 5 optimization

4. **Optimization Methods**
   - Grok recommends: Sobol (Quasi-Monte Carlo) or Latin Hypercube for >6 params
   - Current plan: Simple grid search
   - **Decision:** Implement grid first, add Sobol/Bayesian in Phase 5

5. **Dashboard Framework**
   - Grok proposes Next.js + Recharts
   - MIDAS uses Bootstrap + EJS
   - **Decision:** Use existing Bootstrap + EJS + Chart.js for consistency

6. **Strategy Definition**
   - Grok proposes `.ts` files in `src/strategies/`
   - MIDAS uses provider-based architecture
   - **Decision:** Create new `jobs/providers/run-engine/strategies/` directory

---

## Integration Points

### 1. High-Level Architecture Flow

```
[User defines Strategy + Knobs via Dashboard]
         ↓
   Express API → creates a new "Run" definition
         ↓
   Parameter Generator → Creates N parameter combinations
         ↓
   BullMQ Queue → 10-500+ workers (PM2 managed Node.js processes, optionally Worker Threads)
         ↓
   Each worker:
      • Loads pre-resampled OHLCV data (from PostgreSQL cache)
      • Instantiates strategy with exact param combo
      • Runs vectorized or bar-by-bar backtest (deterministic)
      • Returns { params, metrics, equity_curve, trades[], hash }
         ↓
   Results → PostgreSQL (immutable, forever stored)
         ↓
   Real-time dashboard updates via WebSocket / Server-Sent Events
```

### 2. Queue Integration
**Recommended:** Create new `backtest-queue` or `run-queue` for better separation

**Location:** `jobs/queues.js`

```javascript
// New queue for backtest runs
const backtestQueue = createQueue('backtest-queue', {
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000
    },
    timeout: 300000, // 5 minutes per run
    priority: 3
  },
  limiter: { max: 50, duration: 60 * 1000 }, // 50 runs per minute
}, redis);
```

**Important Notes:**
- **No new processes needed** - Uses existing PM2 worker processes
- **No new Redis instances** - Uses existing Redis connection
- **On-demand execution** - Only runs when you create a Run (not 24/7)
- **Historical data only** - Uses data already in `daily_massive_stock_history` table
- **Concurrency:** Start with 10-50 workers, scale to 500+ for large runs

### 3. Worker Integration
**Location:** `jobs/workers.js`

Add new worker for processing backtest runs:

```javascript
const backtestWorker = new Worker('backtest-queue', async (job) => {
  const { runId, params, strategy, symbol, timeframe, from, to, dataHash } = job.data;
  
  // 1. Load pre-resampled data (from cache or generate once)
  const data = await loadPreResampledData(symbol, timeframe, from, to, dataHash);
  
  // 2. Load strategy
  const strategyModule = require(`./providers/run-engine/strategies/${strategy}.js`);
  
  // 3. Execute backtest (deterministic)
  const result = await executeBacktest(data, strategyModule, params);
  
  // 4. Calculate metrics
  const metrics = calculateMetrics(result);
  
  // 5. Store results (immutable)
  await storeResult(runId, params, metrics, result, dataHash);
  
  return { success: true, metrics };
}, {
  connection: redis,
  concurrency: 10, // Start with 10, scale up
  // ... existing worker config
});
```

**PM2 Process Management:**
- Use PM2 to spawn multiple worker processes: `pm2 start workers.js -i max`
- Each process runs BullMQ workers with configurable concurrency
- Full process isolation without Docker overhead
- Scale horizontally by adjusting PM2 instance count

**Future Enhancement:** Add Node.js Worker Threads within each PM2 process for additional parallelism (Phase 5)

### 4. Database Integration
**New Tables Needed:**
- `runs` - Store run definitions (matches Grok's naming)
- `run_parameters` - Store parameter definitions for each run
- `backtest_results` - Store immutable backtest results (matches Grok's naming)
- `data_snapshots` - Store data snapshot hashes for reproducibility

**Location:** `seed-app/1-create-db-tables.js`

**Key Fields for Reproducibility:**
- Parameter hash (SHA-256 of sorted params)
- Git commit hash (strategy version)
- Data snapshot hash (data version)
- All stored with every result

### 4. Dashboard Integration
**Page:** `/runs` (replace `/trade-hub` stubbed page)

**Location:** 
- Route: `routes/pages.js`
- View: `views/pages/runs.ejs`
- API: `routes/dashboard.js` (new endpoints)
- Client JS: `public/js/runs-monitor.js`

### 5. Strategy Storage
**New Directory:** `jobs/providers/run-engine/strategies/`

**Structure:**
```
jobs/providers/run-engine/
├── strategies/
│   ├── triple-ma-rsi.js
│   ├── example-strategy-2.js
│   └── types.js
├── backtester/
│   ├── vectorizedEngine.js
│   └── barByBarEngine.js
├── optimization/
│   ├── gridSearch.js
│   ├── sobol.js (Phase 5)
│   └── bayesian.js (Phase 5)
├── utils/
│   ├── hasher.js
│   ├── paramGenerator.js
│   └── dataPreResampler.js
└── create-run.js
```

### 6. Data Pre-Resampling Layer
**Critical for Bug Prevention:** Pre-resample ALL data once to exact bar sizes

**Location:** `jobs/providers/run-engine/utils/dataPreResampler.js`

**What is Resampling?**
- **Resampling = Converting data from one time interval to another**
- Example: Converting daily data → 5-minute bars
- Example: Converting daily data → 15-minute bars, 1-hour bars, etc.
- **NOT about fetching live data** - uses historical data already in database

**Functionality:**
- Load raw data from `daily_massive_stock_history` (historical data, not live)
- Resample to target timeframe (5m, 15m, 1h, etc.) **ONCE per Run**
- Cache resampled data with hash
- Store in Redis (preferred) or Parquet file (not PostgreSQL JSONB)
- **Never resample inside strategy loop** - every job uses exact same pre-resampled array

**Data Flow:**
1. Historical daily data (already in `daily_massive_stock_history`)
2. Resample once: daily → 5m/15m/1h/etc. (happens when Run is created)
3. Store resampled data in Redis/Parquet
4. Every backtest job uses the exact same resampled data

---

## Grok's Top 10 Practical Suggestions

These suggestions are critical for making "Runs" actually useful (not just curve-fitting):

| # | Suggestion | Why It Saves Your Soul Later | Phase |
|---|-----------|------------------------------|-------|
| 1 | **Pre-resample ALL data once** to exact bar sizes, store as cached data | Eliminates 90% of "off-by-one" resampling bugs | Phase 1 |
| 2 | **Use Quasi-Monte Carlo (Sobol)** or Latin Hypercube instead of grid for >6 params | 10× fewer combinations, much better coverage | Phase 5 |
| 3 | **Always run Walk-Forward Anchored + Rolling** by default | Kills strategies that only work in one regime | Phase 5 |
| 4 | **Store parameter hash + git commit + data snapshot hash** with every result | Reproducibility heaven | Phase 1 |
| 5 | **Add "parameter stability" score:** re-test top 100 with ±5-10% jitter | If Sharpe drops >30%, throw it away (curve-fit detector) | Phase 5 |
| 6 | **Monte-Carlo trade shuffling / bootstrap** on every top performer | Checks if it's luck or edge | Phase 5 |
| 7 | **Out-of-sample holdout** that you NEVER touch until final validation | Sacred rule | Phase 1 |
| 8 | **Use Bayesian optimization** (Optuna-style) after first Sobol pass | Finds sweet spots in 200-500 runs instead of 50,000 | Phase 5 |
| 9 | **Auto-generate "robustness report" PDF** with heatmaps, stability charts | One-click proof it's not overfitted | Phase 5 |
| 10 | **Add "bug-detect" mode:** randomly shift indicators by 1 bar for 10% of runs | If performance stays similar → possible look-ahead or stale data bug | Phase 5 |

---

## Phased Implementation Plan

### Phase 0: Multi-Timeframe Data Ingestion Infrastructure
**Goal:** Build data ingestion for 1m, 5m, 15m, and 1h bars to support accurate Run backtesting

**Why This Phase is Critical:**
- ✅ **More granular data = more accurate backtests**
- ✅ Testing strategies that need intraday data (day trading, scalping)
- ✅ Better simulation of actual trading conditions
- ✅ Reduces need for resampling (use native timeframe data when available)
- ✅ Native 5m data is more accurate than resampling daily → 5m

**Current State:**
- ✅ `daily_massive_stock_history` table exists (daily bars)
- ✅ `min20_massive_stock_history` table exists (20-minute bars)
- ❌ Missing: 1m, 5m, 15m, 1h tables

**Note:** You're correct - the more granular data we have, the more accurate our Runs become!

#### 0.1 Database Tables for Multi-Timeframe Data
- [ ] Create `min1_massive_stock_history` table (1-minute bars)
  - Similar structure to existing `min20_massive_stock_history` table
  - Fields: id, stock_id, trade_date, timestamp, open, high, low, close, volume, vw, num_trades, formatted_timestamp, trading_hours
- [ ] Create `min5_massive_stock_history` table (5-minute bars) ⭐ **HIGHEST PRIORITY**
- [ ] Create `min15_massive_stock_history` table (15-minute bars) ⭐ **HIGH PRIORITY**
- [ ] Create `hour1_massive_stock_history` table (1-hour bars)
- [ ] Add indexes for performance:
  - Index on `stock_id` for fast lookups
  - Index on `trade_date` for date range queries
  - Index on `timestamp` for time-based queries
  - Composite index on `(stock_id, trade_date)` for common queries
- [ ] **Update `stock_data` table to track processing status:**
  - Add processing flags: `min1_processed`, `min5_processed`, `min15_processed`, `hour1_processed` (BOOLEAN DEFAULT false)
  - Add date tracking: `min1_last_date`, `min5_last_date`, `min15_last_date`, `hour1_last_date` (DATE)
  - **Add `top_50` field:** `top_50` (BOOLEAN DEFAULT false) - Indicates if stock is in top 50 by volume
  - **Pattern:** Follows existing `daily_processed` / `daily_last_date` pattern
  - **Implementation:** Use ALTER TABLE statements (table already exists)

**Database Schema (matches existing `min20_massive_stock_history` pattern):**
```sql
-- 5-minute bars table (HIGHEST PRIORITY)
CREATE TABLE min5_massive_stock_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  stock_id UUID NOT NULL,
  trade_date DATE NOT NULL,
  timestamp BIGINT NOT NULL,
  formatted_timestamp VARCHAR(25),
  open NUMERIC(10, 4) NOT NULL,
  high NUMERIC(10, 4) NOT NULL,
  low NUMERIC(10, 4) NOT NULL,
  close NUMERIC(10, 4) NOT NULL,
  volume INTEGER NOT NULL,
  vw NUMERIC(10, 4), -- Volume weighted average price
  num_trades INTEGER,
  trading_hours VARCHAR(20),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Indexes for performance
CREATE INDEX idx_min5_stock_id ON min5_massive_stock_history(stock_id);
CREATE INDEX idx_min5_trade_date ON min5_massive_stock_history(trade_date);
CREATE INDEX idx_min5_timestamp ON min5_massive_stock_history(timestamp);
CREATE INDEX idx_min5_stock_date ON min5_massive_stock_history(stock_id, trade_date);

-- Similar tables for min1, min15, hour1 (same structure, different table names)
```

**Files to Modify:**
- `seed-app/1-create-db-tables.js`

#### 0.2 Provider Scripts for Multi-Timeframe Data Ingestion
- [ ] Create `jobs/providers/data-ingestion/massive-fetch-min5-historical-data.js` ⭐ **START HERE**
  - Fetches 5-minute bars from Massive API: `/range/5/minute/{start}/{end}`
  - Similar pattern to existing `massive-fetch-daily-historical-data.js`
  - **Only processes stocks where `top_50 = true`** (Top 50 volume stocks)
  - Handles rate limiting, batch inserts, duplicate detection
  - Splits large date ranges into chunks (similar to daily provider)
  - Updates `stock_data.min5_processed` and `stock_data.min5_last_date`
- [ ] Create `jobs/providers/data-ingestion/massive-fetch-min15-historical-data.js` ⭐ **HIGH PRIORITY**
  - Fetches 15-minute bars: `/range/15/minute/{start}/{end}`
- [ ] Create `jobs/providers/data-ingestion/massive-fetch-hour1-historical-data.js`
  - Fetches 1-hour bars: `/range/1/hour/{start}/{end}`
- [ ] Create `jobs/providers/data-ingestion/massive-fetch-min1-historical-data.js` (Lower priority - high volume)
  - Fetches 1-minute bars: `/range/1/minute/{start}/{end}`
  - **Note:** Very high data volume - use selectively for specific stocks

**Provider Pattern (follows existing daily provider):**
```javascript
module.exports = {
  jobConfig: {
    name: 'massive-fetch-min5-historical-data',
    description: 'Fetch 5-minute historical data from Massive API',
    queue: 'data-ingestion-queue',
    cron: '0 6 * * 1-5', // 6 AM EST, weekdays (optional - can be manual)
    data: {
      type: 'min5', // Job type for routing
      script: 'massive-fetch-min5-historical-data.js'
    },
    options: {
      priority: 2, // High priority for data ingestion
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 2000
      }
    }
  },
  createJobs: async function(parameters = {}, flowId = null) {
    // Get top 50 stocks from stock_data table (WHERE top_50 = true)
    // Create one job per stock for parallel processing
    // Each job fetches data from last_date to yesterday
    // Similar to massive-fetch-daily-historical-data.js pattern
    // Query: SELECT id, ticker, min5_last_date FROM stock_data WHERE top_50 = true
  }
};
```

**Massive API Endpoint Pattern:**
- 1-minute: `https://api.polygon.io/v2/aggs/ticker/{ticker}/range/1/minute/{start}/{end}?adjusted=true&sort=asc&limit=50000&apiKey={key}`
- 5-minute: `https://api.polygon.io/v2/aggs/ticker/{ticker}/range/5/minute/{start}/{end}?adjusted=true&sort=asc&limit=50000&apiKey={key}`
- 15-minute: `https://api.polygon.io/v2/aggs/ticker/{ticker}/range/15/minute/{start}/{end}?adjusted=true&sort=asc&limit=50000&apiKey={key}`
- 1-hour: `https://api.polygon.io/v2/aggs/ticker/{ticker}/range/1/hour/{start}/{end}?adjusted=true&sort=asc&limit=50000&apiKey={key}`

**Files to Create:**
- `jobs/providers/data-ingestion/massive-fetch-min5-historical-data.js` ⭐ **Priority 1**
- `jobs/providers/data-ingestion/massive-fetch-min15-historical-data.js` ⭐ **Priority 2**
- `jobs/providers/data-ingestion/massive-fetch-hour1-historical-data.js` **Priority 3**
- `jobs/providers/data-ingestion/massive-fetch-min1-historical-data.js` **Priority 4** (high volume)

#### 0.2.1 Top 50 Volume Stocks Configuration
- [ ] Create script to set `high_priority = true` for top 50 stocks by volume
- [ ] **Option 1 (Quick Start):** Static list of top 50 stocks
  - Manually set high_priority for known high-volume stocks
  - See `PHASE-0-STOCK-FLAGS-AND-TOP-50.md` for initial list
- [ ] **Option 2 (Better Long-Term):** Dynamic volume-based ranking
  - Query `daily_massive_stock_history` table
  - Calculate average daily volume over last 30 days
  - Rank stocks by volume, set `high_priority = true` for top 50
  - Run daily to update rankings
- [ ] **Recommended:** Start with Option 1, build Option 2 in Phase 1

**Files to Create:**
- `scripts/set-top-50-volume-stocks.js` (static list initially)
- `scripts/update-top-50-by-volume.js` (dynamic ranking - Phase 1)

#### 0.3 Worker Processing for Multi-Timeframe Data
- [ ] Update `jobs/workers.js` to handle new job types
  - Add cases for: `min1`, `min5`, `min15`, `hour1` in `processDataIngestion` function
  - Route to appropriate processing function based on `data.type`
  - Reuse existing `processMassiveJob` pattern with timeframe-specific table names
- [ ] Create unified processing function: `processMassiveTimeframeJob(data, timeframe)`
  - Handles all timeframes (1m, 5m, 15m, 1h) with table name parameter
  - Reuses existing batch insert and duplicate detection logic
  - Updates appropriate `stock_data` fields (e.g., `min5_processed`, `min5_last_date`)
- [ ] Implement batch insert logic (similar to daily, optimized for higher volume)
  - Use same batch size (100 records) for consistency
  - Handle larger result sets efficiently
- [ ] Add duplicate detection (check existing records before insert)
  - Batch query existing records by date range
  - Filter in-memory using Set for fast duplicate detection
- [ ] Handle API rate limits (similar to daily provider)
  - Split large date ranges into chunks
  - Add delays between API calls
  - Handle 403 errors gracefully (plan limits)

**Files to Modify:**
- `jobs/workers.js`

#### 0.4 Flow Integration
- [ ] Create flows for multi-timeframe data ingestion
  - **Daily incremental flow:** Fetch latest 5m, 15m, 1h data for high-priority stocks
    - Runs daily after market close (similar to daily data flow)
    - Fetches data from `last_date` to yesterday
  - **Backfill flow:** Historical data fetch for all timeframes
    - One-time or periodic backfill for historical data
    - Can be run manually or scheduled
- [ ] Add to scheduler (optional - can be manual or scheduled)
  - Daily incremental: Schedule for 6 AM EST (after daily data completes)
  - Backfill: Manual execution or weekly/monthly schedule
- [ ] Configure execution times (consider API rate limits)
  - Stagger execution times to avoid rate limit conflicts
  - Consider Massive API plan limits (1m data may require higher tier plan)

**Flow Priority:**
1. **5-minute bars flow** (highest priority - most useful for Runs)
2. **15-minute bars flow** (high priority)
3. **1-hour bars flow** (medium priority)
4. **1-minute bars flow** (lower priority - high volume, use selectively)

**Files to Create/Modify:**
- `seed-app/seed-flows.js` (add new flows)

#### 0.5 Data Volume Considerations & Storage Strategy
- [ ] Estimate data volume per stock per year:
  - **1-minute bars:** ~390 bars/day × 252 trading days = **~98,280 bars/year** ⚠️ Very high volume
  - **5-minute bars:** ~78 bars/day × 252 = **~19,656 bars/year** ✅ Manageable
  - **15-minute bars:** ~26 bars/day × 252 = **~6,552 bars/year** ✅ Low volume
  - **1-hour bars:** ~6.5 bars/day × 252 = **~1,638 bars/year** ✅ Very low volume
- [ ] Calculate storage requirements:
  - Each bar: ~100 bytes (UUID, dates, OHLCV, volume, etc.)
  - 5m bars: ~19,656 bars × 100 bytes = ~2 MB per stock per year
  - For 3,000 stocks: ~6 GB per year for 5m bars
  - For 1m bars: ~30 GB per year for 3,000 stocks ⚠️
- [ ] Plan storage strategy:
  - **5m, 15m, 1h:** Standard tables with indexes (manageable volume)
  - **1m bars:** Consider partitioning by year or selective storage (high-priority stocks only)
  - Index optimization for fast queries (already planned in 0.1)
  - Archive old data (optional, Phase 5)

**Priority Timeframes (Implementation Order):**
1. **5-minute bars** ⭐ **START HERE** (highest priority - most common for day trading, manageable volume)
2. **15-minute bars** ⭐ **NEXT** (high priority - swing trading, low volume)
3. **1-hour bars** (medium priority - very low volume, easy to add)
4. **1-minute bars** (lower priority - very high volume, use selectively for specific stocks)

**Massive API Plan Considerations:**
- Check your Massive API plan limits for intraday data access
- 1-minute data may require higher tier plan
- 5-minute, 15-minute, 1-hour typically available on standard plans

**Files to Create:**
- `scripts/estimate-data-volume.js` (utility script to calculate storage needs)

---

### Phase 1: Foundation & Database Schema
**Goal:** Set up database schema, data pre-resampling, and basic infrastructure

#### 1.1 Database Tables
- [ ] Create `runs` table (matches Grok's naming)
  - Fields: id, name, strategy_file, status, created_at, optimization_method, max_combinations
- [ ] Create `run_parameters` table
  - Fields: run_id, param_name, values (JSONB) or min/max/step, param_type
- [ ] Create `backtest_results` table (matches Grok's naming)
  - Fields: run_id, job_id, params (JSONB), sharpe, max_dd, pnl, equity_curve (JSONB), hash, **git_commit_hash**, **data_snapshot_hash**
- [ ] Create `data_snapshots` table
  - Fields: id, symbol, timeframe, from_date, to_date, data_hash, resampled_data (JSONB or reference), created_at
- [ ] Add indexes for performance

**Files to Modify:**
- `seed-app/1-create-db-tables.js`
  - Add table creation functions for min1, min5, min15, hour1
  - Add ALTER TABLE statements to update `stock_data` with new flags

**SQL for stock_data Updates:**
```sql
-- Add new processing flags and date tracking to stock_data table
ALTER TABLE stock_data 
  ADD COLUMN IF NOT EXISTS min1_processed BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS min5_processed BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS min15_processed BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS hour1_processed BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS min1_last_date DATE,
  ADD COLUMN IF NOT EXISTS min5_last_date DATE,
  ADD COLUMN IF NOT EXISTS min15_last_date DATE,
  ADD COLUMN IF NOT EXISTS hour1_last_date DATE,
  ADD COLUMN IF NOT EXISTS top_50 BOOLEAN DEFAULT false;

-- Add index for top_50 field for fast filtering
CREATE INDEX IF NOT EXISTS idx_stock_data_top_50 ON stock_data(top_50) WHERE top_50 = true;
```

#### 0.1.1 Top 50 Volume Stocks Configuration
- [ ] Create script to populate `top_50` field for top 50 stocks by volume
- [ ] **Script Functionality:**
  - Define static list of top 50 stock tickers (see `PHASE-0-STOCK-FLAGS-AND-TOP-50.md`)
  - Query `stock_data` table for each ticker
  - Set `top_50 = true` for matching records
  - Set `top_50 = false` for all other records (or leave as default false)
  - Log results: how many stocks found, how many updated
- [ ] **Script Structure:**
  ```javascript
  // Array of top 50 tickers
  const top50Tickers = ['TSLA', 'AAPL', 'NVDA', ...];
  
  // Step 1: Set all stocks to top_50 = false
  // Step 2: For each ticker in top50Tickers:
  //   - Lookup ticker in stock_data table
  //   - If found, set top_50 = true
  //   - Log result
  ```
- [ ] **Future Enhancement (Phase 1):** Dynamic volume-based ranking
  - Query `daily_massive_stock_history` table
  - Calculate average daily volume over last 30 days
  - Rank stocks by volume, set `top_50 = true` for top 50
  - Run daily to update rankings

**Files to Create:**
- `scripts/set-top-50-volume-stocks.js` (populates `top_50` field from static list)
- `scripts/update-top-50-by-volume.js` (dynamic ranking - Phase 1, optional)

---

#### 1.2 Data Pre-Resampling Layer (CRITICAL - Tier-1 Fix!)
**MUST-FIX:** Pre-resample data ONCE per Run (not per job), store exact array, pass same array to every worker.

- [ ] Create `jobs/providers/run-engine/utils/dataPreResampler.js`
  - **Priority 1:** Load native timeframe data if available (e.g., use `min5_massive_stock_history` for 5m runs)
  - **Priority 2:** If native data not available, load from next best source and resample
    - Example: For 5m run, use `min5_massive_stock_history` if available, else resample from `min15_massive_stock_history` or `daily_massive_stock_history`
  - Resample to target timeframe (5m, 15m, 1h, daily, etc.) **ONCE per Run** (only if needed)
  - Calculate hash of data snapshot
  - **Store pre-resampled data in Redis (with TTL) OR write Parquet file, store file path + hash in Postgres**
  - **Never resample inside worker/job - every job receives the exact same pre-resampled array**
  - Store reference (hash + Redis key or file path) in `data_snapshots` table
  - **Critical:** If data already exists (same hash), reuse it - never resample again

**Data Source Priority (Best to Worst):**
1. Native timeframe table (e.g., `min5_massive_stock_history` for 5m runs) ✅ **Best - no resampling needed!**
2. Higher granularity table (e.g., `min1_massive_stock_history` → resample to 5m)
3. Lower granularity table (e.g., `min15_massive_stock_history` → resample to 5m) ⚠️ Less accurate
4. Daily table (e.g., `daily_massive_stock_history` → resample to 5m) ⚠️ Least accurate

**Storage Strategy:**
- **Preferred:** Redis with TTL (fast access, auto-cleanup)
- **Alternative:** Parquet file per snapshot, store file path + hash in PostgreSQL
- **Never:** Store full OHLCV arrays in PostgreSQL JSONB (performance killer)

**Files to Create:**
- `jobs/providers/run-engine/utils/dataPreResampler.js`

#### 1.3 Backtester Core
- [ ] Install dependencies:
  - `technicalindicators` - **Pure JS, 100% deterministic** (Tier-1 Fix: use instead of tulipy/ta-lib for Phase 1-3)
  - `seedrandom` - For deterministic random number generation
  - `zod` - Parameter validation
  - **DO NOT use:** `tulipy`, `ta-lib-wrapper`, or `danfojs-node` in Phase 1-3 (Tier-1 Fix)
    - `tulipy`/`ta-lib` are not deterministic across Node versions/CPU architectures
    - `danfojs-node` has huge memory footprint and Series indexing bugs
    - Use pure JS arrays + `technicalindicators` (3-5× faster, more predictable)
- [ ] Create `jobs/providers/run-engine/backtester/vectorizedEngine.js`
  - Load **pre-resampled** data from Redis/Parquet (exact same array for all jobs in Run)
  - Use pure JavaScript arrays (not DataFrame)
  - Pre-compute indicators using `technicalindicators` (deterministic)
  - **Grok Fix #9:** Use technicalindicators correctly (100% deterministic)
    - **Implementation:**
      ```javascript
      // Example for SMA using technicalindicators
      const { SMA } = require('technicalindicators');
      
      // Input: Array of close prices
      const close = data.map(bar => bar.close);
      
      // Calculate SMA - 100% deterministic across all Node versions/CPUs
      const fastMA = SMA.calculate({ 
        period: params.fast, 
        values: close 
      });
      
      // No floating-point surprises ever
      // Returns array of SMA values (same length as input, with leading nulls)
      ```
  - Execute strategy (deterministic)
  - Calculate metrics (Sharpe, max DD, PnL, win rate, etc.)
  - Return equity curve array (will be compressed before storage)
- [ ] Create `jobs/providers/run-engine/backtester/barByBarEngine.js`
  - Fallback for complex strategies that need bar-by-bar execution
  - Still uses pre-resampled data (same array from Redis/Parquet)
  - Pure JS arrays + `technicalindicators`

**Files to Create:**
- `jobs/providers/run-engine/backtester/vectorizedEngine.js`
- `jobs/providers/run-engine/backtester/barByBarEngine.js`

#### 1.4 Strategy System
- [ ] Create strategy interface/types
- [ ] Create first example strategy: `triple-ma-rsi.js`
- [ ] Strategy should export:
  - `getParameters()` - Return parameter definitions (range/choice types)
  - `getSignals(data, params)` or `execute(data, params)` - Execute strategy logic
  - Strategy must be deterministic (no random operations without seed)

**Example Strategy Structure:**
```javascript
module.exports = {
  getParameters: () => ({
    fast_ma: { type: "range", min: 5, max: 30, step: 1 },
    slow_ma: { type: "range", min: 50, max: 200, step: 5 },
    rsi_period: { type: "choice", values: [9, 14, 21] },
    // ... more parameters
  }),
  execute: async (data, params) => {
    // Deterministic strategy logic
    // Returns: { signals, trades, equity_curve }
  }
};
```

**Files to Create:**
- `jobs/providers/run-engine/strategies/types.js`
- `jobs/providers/run-engine/strategies/triple-ma-rsi.js`

#### 1.5 Utilities
- [ ] Create parameter hashing utility for reproducibility
  - SHA-256 hash of sorted parameter key-value pairs
  - **Tier-1 Fix:** Check hash uniqueness before enqueueing (prevent duplicate jobs)
- [ ] Create parameter combination generator
  - Grid search (Phase 1)
  - **Tier-1 Fix:** Enforce `max_combinations` from day 1
    - **Grok Fix #3:** If grid search would create >max_combinations, automatically fall back to random sampling
    - Create dummy random sampler in Phase 1 (even if Sobol is Phase 5)
    - **Never let user accidentally queue 50 billion jobs**
    - **Implementation:**
      ```javascript
      // In paramGenerator.js
      function generateCombinations(paramsDef, run) {
        const totalPossible = calculateTotalCombinations(paramsDef);
        
        if (totalPossible > run.max_combinations && run.optimization === 'grid') {
          console.log(`Grid too big (${totalPossible} > ${run.max_combinations}), falling back to random sampling`);
          return generateRandomCombinations(paramsDef, run.max_combinations || 10000);
        }
        
        // ... continue with grid search
      }
      ```
  - Sobol sequence generator (Phase 5)
- [ ] Create git commit hash utility
  - Get current git commit hash for strategy version tracking
- [ ] Create strategy file content hash utility (Tier-2 Fix)
  - **Grok Fix #8:** Compute strategy file hash once when run is created
  - **SHA-256 of strategy file content** (not just git commit)
  - Handles case where file is edited but not committed
  - Store in `backtest_results.strategy_file_hash`
  - **Implementation:**
    ```javascript
    // In create-run.js
    const fs = require('fs');
    const crypto = require('crypto');
    
    function computeStrategyFileHash(strategyFileName) {
      const strategyContent = fs.readFileSync(`./strategies/${strategyFileName}.js`);
      const fileHash = crypto.createHash('sha256').update(strategyContent).digest('hex');
      return fileHash;
    }
    
    // Use when creating run
    const strategyFileHash = computeStrategyFileHash(runDefinition.strategy);
    // Store in run record and pass to all jobs
    ```
- [ ] Create data snapshot hash utility
  - Hash of data used for backtest

**Files to Create:**
- `jobs/providers/run-engine/utils/hasher.js`
- `jobs/providers/run-engine/utils/paramGenerator.js`
- `jobs/providers/run-engine/utils/gitHash.js`
- `jobs/providers/run-engine/utils/strategyFileHash.js`

---

### Phase 2: Queue & Worker Integration
**Goal:** Integrate backtest execution into MIDAS job system

#### 2.1 Queue Setup
- [ ] Add `backtest-queue` to `jobs/queues.js`
- [ ] Configure queue options (concurrency, rate limiting)

**Files to Modify:**
- `jobs/queues.js`

#### 2.2 Worker Implementation
- [ ] Create `backtestWorker` in `jobs/workers.js`
- [ ] Implement job processing:
  - Load run definition from database
  - **Tier-1 Fix:** Load pre-resampled data from Redis/Parquet (exact same array for all jobs)
    - **Grok Fix #5:** Always load data from Redis key, never resample again
    - **Never resample inside worker** - use exact array from data snapshot
    - **Implementation:**
      ```javascript
      // In backtestWorker
      async function processBacktestJob(job) {
        const { runId, params, dataSnapshotId } = job.data;
        
        // Load data snapshot
        const snapshot = await db.query('SELECT redis_key, parquet_file_path FROM data_snapshots WHERE id = $1', [dataSnapshotId]);
        
        // Load pre-resampled data from Redis or Parquet
        const redisKey = snapshot.redis_key || snapshot.parquet_file_path;
        const data = await redis.get(redisKey); // or read Parquet file
        
        if (!data) {
          throw new Error('Data snapshot missing - bug!');
        }
        
        const bars = JSON.parse(data); // exact same array for every job
        
        // ... continue with backtest execution ...
      }
      ```
  - Load strategy from file system
  - **Tier-2 Fix:** Apply bug-detect mode if job is in the bug_detect_percentage
    - **Grok Fix #6:** One-line change in worker - randomly shift indicators by +1 bar
    - Flag result if Sharpe doesn't drop >40%
    - **Implementation:**
      ```javascript
      // In backtestWorker
      const bugDetectMode = Math.random() < (run.bug_detect_percentage / 100);
      
      if (bugDetectMode) {
        // Shift every indicator calculation +1 bar
        const shiftedClose = close.slice(1); // Remove first bar
        // Pass shiftedClose to all indicators instead of close
        // This detects look-ahead or stale data bugs
      }
      ```
  - Execute backtest (deterministic, using `technicalindicators`)
  - Compress equity curve (msgpack) before storage
  - Store results in database
    - **Grok Fix #2:** Store full equity curve only for top 500 results per run
    - Store summary stats (final, peak, trough) for all results
    - **Implementation:**
      ```javascript
      // In storeResult() function
      async function storeResult(runId, params, metrics, result, ranking) {
        const resultData = {
          run_id: runId,
          params: params,
          sharpe: metrics.sharpe,
          max_dd: metrics.maxDD,
          pnl: metrics.pnl,
          // ... other metrics ...
        };
        
        // Only store full equity curve for top 500
        if (ranking <= 500) {
          resultData.equity_curve = msgpack.encode(result.equityArray); // BYTEA
        } else {
          resultData.equity_curve = null;
          resultData.equity_curve_summary = {
            final: result.equityArray[result.equityArray.length - 1],
            peak: Math.max(...result.equityArray),
            trough: Math.min(...result.equityArray)
          };
        }
        
        await db.query('INSERT INTO backtest_results ...', [resultData]);
      }
      ```
- [ ] Add error handling and retry logic
- [ ] Add progress tracking
    - **Grok Fix #10:** Every 100 jobs completed, update run table
    - **Implementation:**
      ```javascript
      // In backtestWorker completion handler
      let completed = 0;
      
      worker.on('completed', async (job) => {
        completed++;
        
        if (completed % 100 === 0) {
          await db.query(
            'UPDATE runs SET completed_combinations = $1 WHERE id = $2',
            [completed, runId]
          );
        }
      });
      ```
- [ ] **Tier-1 Fix:** Check parameter hash uniqueness before storing (prevent duplicates)

**Files to Modify:**
- `jobs/workers.js`

#### 2.3 Provider Integration
- [ ] Create provider for run creation: `jobs/providers/run-engine/create-run.js`
- [ ] Implement job creation logic:
  - Validate run definition
  - **Tier-1 Fix:** Pre-resample data ONCE per Run (not per job)
    - **Grok Fix #4:** Pre-resample ONCE and store Redis key immediately when creating Run
    - Store exact array in Redis or Parquet file
    - Store hash + reference in `data_snapshots` table
    - Pass same array reference to every job
    - **Implementation:**
      ```javascript
      // In create-run.js
      async function createRun(runDefinition) {
        // ... validate run definition ...
        
        // Pre-resample data ONCE per Run
        const preResampled = await preResampleOnce(
          runDefinition.symbol, 
          runDefinition.timeframe, 
          runDefinition.from, 
          runDefinition.to
        );
        
        // Store in Redis immediately
        const redisKey = `run:${runId}:data`;
        await redis.set(redisKey, JSON.stringify(preResampled), 'EX', 86400); // 24h TTL
        
        // Store snapshot reference in database
        await db.query(
          'INSERT INTO data_snapshots (symbol, timeframe, from_date, to_date, data_hash, redis_key) VALUES ($1, $2, $3, $4, $5, $6)',
          [symbol, timeframe, from, to, dataHash, redisKey]
        );
        
        // ... continue with parameter generation and job creation ...
      }
      ```
  - Generate parameter combinations (grid search initially)
  - **Tier-1 Fix:** Enforce `max_combinations` limit
    - If grid would exceed limit, fall back to random sampling
    - Check parameter hash uniqueness before enqueueing
  - Create jobs for each combination
  - Track run status in database
- [ ] Add out-of-sample holdout logic
  - Reserve portion of data (e.g., last 20%) for final validation
  - Never use holdout data during optimization
- [ ] **Tier-2 Fix:** Add `run_mode` field
  - Values: `"optimization"`, `"holdout"`, `"full"`
  - **Grok Fix #7:** Automatically launch holdout validation on top 10 params when optimization finishes
    - **Implementation:**
      ```javascript
      // In run completion handler
      async function onRunCompleted(runId) {
        const run = await db.query('SELECT * FROM runs WHERE id = $1', [runId]);
        
        if (run.run_mode === 'optimization') {
          // Get top 10 parameter combinations
          const top10 = await db.query(
            'SELECT params FROM backtest_results WHERE run_id = $1 ORDER BY sharpe DESC LIMIT 10',
            [runId]
          );
          
          // Create holdout run with top 10 params (uses last 20% data only)
          await createHoldoutRun(runId, top10);
        }
      }
      ```
- [ ] **Tier-2 Fix:** Add `bug_detect_percentage` config (default: 10)
  - Randomly shift every indicator by +1 bar on 10% of jobs
  - If Sharpe doesn't drop >40%, auto-flag run as "possible look-ahead leak"

**Files to Create:**
- `jobs/providers/run-engine/create-run.js`

---

### Phase 3: API Endpoints
**Goal:** Create REST API for managing runs

#### 3.1 Run Management Endpoints
- [ ] `POST /api/runs/create` - Create new run definition
- [ ] `GET /api/runs` - List all runs
- [ ] `GET /api/runs/:runId` - Get run details
- [ ] `POST /api/runs/:runId/start` - Start run execution
- [ ] `GET /api/runs/:runId/status` - Get run status
- [ ] `GET /api/runs/:runId/results` - Get run results

**Files to Create:**
- `routes/runs.js` (or add to `routes/dashboard.js`)

#### 3.2 Results Endpoints
- [ ] `GET /api/runs/:runId/results/top` - Get top N results
- [ ] `GET /api/runs/:runId/results/filter` - Filter results by criteria
- [ ] `GET /api/runs/:runId/results/:resultId` - Get specific result
- [ ] **Tier-3:** `GET /api/runs/:runId/export` - Export top 500 results as CSV
- [ ] **Tier-3:** `GET /api/runs/:runId/heatmap?param1=X&param2=Y` - Return 2D array for parameter sensitivity visualization
- [ ] `POST /api/runs/:runId/kill` - Gracefully abort runaway run (Tier-3)

**Files to Modify:**
- `routes/runs.js` or `routes/dashboard.js`

---

### Phase 4: Dashboard UI - "Runs Dashboard"
**Goal:** Create user interface for managing and viewing runs

**Status:** ✅ **UI Stub Created** - Structure is in place, functionality will be implemented in phases

#### 4.1 Page Route & Navigation
- [x] Create route handler in `routes/pages.js` for `/runs`
- [x] Update sidebar navigation: Replace "Strats Dashboard" with "Runs" link
- [x] Route renders `views/pages/runs.ejs` template

**Files Modified:**
- `routes/pages.js` - Added `/runs` route handler
- `views/partials/sidebar.ejs` - Updated navigation link

**Implementation:**
```javascript
// routes/pages.js
router.get('/runs', async (req, res) => {
  try {
    res.render('pages/runs', {
      title: 'Runs Engine',
      user: req.user
    });
  } catch (err) {
    console.error('Error rendering runs page:', err);
    res.status(500).send('Error rendering runs page');
  }
});
```

#### 4.2 View Template (UI Stub Created)
- [x] Create `views/pages/runs.ejs` with structure
- [ ] **Phase 2:** Implement Run creation form with parameter definitions
- [ ] **Phase 3:** Implement Run list/table with live data
- [ ] **Phase 3:** Implement Results display
- [ ] **Phase 3:** Implement Top performers section
- [ ] **Phase 3:** Implement Parameter filtering

**Current Status:**
- ✅ Page structure created with Bootstrap 5 styling
- ✅ Overview cards (Active Runs, Completed Runs, Total Backtests, Best Sharpe)
- ✅ Runs list table (stubbed, shows placeholder message)
- ✅ Top performers table (stubbed, shows placeholder message)
- ✅ Create Run modal (stubbed, shows implementation status)
- ✅ View Results modal (stubbed, shows implementation status)
- ✅ Implementation status alerts showing current phase

**Files Created:**
- `views/pages/runs.ejs` - Complete UI stub with placeholders

**What Will Be Built in Each Phase:**

**Phase 2 (Provider Integration):**
- [ ] Create Run form with:
  - Basic configuration fields (name, strategy, symbol, timeframe, date range)
  - Parameter definitions based on Grok's top 10 parameters:
    1. Moving Average Lookback Periods (fast, mid, slow)
    2. RSI Period & Overbought/Oversold Levels
    3. ATR Period & Multiplier
    4. Bollinger Band Period & Std-Dev Multiplier
    5. MACD Fast/Slow/Signal Lengths
    6. Stop-Loss Distance (fixed % or ATR-based)
    7. Take-Profit / Reward:Risk Ratio
    8. ADX Period & Threshold
    9. Session Start/End Times (intraday only)
    10. Maximum Holding Period
  - Optimization settings (method, max combinations, holdout percentage)
  - Bug detection settings
  - Form validation and submission to API

**Phase 3 (API Integration):**
- [ ] Connect UI to API endpoints:
  - `GET /api/runs` - Load runs list
  - `GET /api/runs/:runId/status` - Get run status
  - `GET /api/runs/:runId/results` - Get run results
  - `POST /api/runs/create` - Create new run
  - `GET /api/runs/:runId/results/top` - Get top performers
- [ ] Real-time status updates (polling or WebSocket)
- [ ] Progress bars and status indicators
- [ ] Results table with sorting/filtering
- [ ] Top performers table with live data
- [ ] Overview cards with live statistics

**Phase 4 (Visualization):**
- [ ] Equity curve charts using Chart.js
- [ ] Parameter heatmaps
- [ ] Performance distribution graphs
- [ ] Trade analysis visualizations

#### 4.3 Client-Side JavaScript
- [ ] **Phase 2:** Create `public/js/runs-monitor.js` stub
- [ ] **Phase 2:** Implement Run creation form handler
- [ ] **Phase 3:** Implement API integration functions
- [ ] **Phase 3:** Implement real-time status updates (WebSocket or polling)
- [ ] **Phase 3:** Implement results table with sorting/filtering
- [ ] **Phase 4:** Implement charts for equity curves (Chart.js)
- [ ] **Phase 4:** Implement parameter comparison tools

**Files to Create:**
- `public/js/runs-monitor.js` - Client-side JavaScript (Phase 2)

**Current Status:**
- ✅ Stub JavaScript functions in `runs.ejs` (placeholder functions)

#### 4.4 Styling
- [x] Style runs dashboard using Bootstrap 5 (matches existing MIDAS UI)
- [x] Ensure consistency with existing MIDAS UI patterns
- [x] Add responsive design
- [ ] **Phase 3:** Add loading states and animations
- [ ] **Phase 4:** Add chart styling and custom CSS if needed

**Files Modified:**
- `views/pages/runs.ejs` - Complete Bootstrap 5 styling applied
- `public/css/` - May need custom CSS in Phase 4 for charts

#### 4.5 UI Components Breakdown

**Overview Cards (Phase 3):**
- Active Runs Count
- Completed Runs Count
- Total Backtests Count
- Best Sharpe Ratio

**Runs List Table (Phase 3):**
- Run Name
- Strategy
- Symbol
- Timeframe
- Date Range
- Status (with badges)
- Progress (progress bar)
- Combinations (total/completed)
- Best Sharpe
- Actions (View, Delete, Duplicate)

**Top Performers Table (Phase 3):**
- Rank
- Run Name
- Sharpe Ratio
- Max Drawdown
- PnL
- Trades
- Win Rate
- Parameters (collapsible)
- Actions (View Details, Export)

**Create Run Modal (Phase 2):**
- Basic Configuration Section
- Parameter Definitions Section (Grok's Top 10)
- Optimization Settings Section
- Form Validation
- Submit Handler

**View Results Modal (Phase 3):**
- Results Table
- Equity Curve Chart
- Parameter Details
- Performance Metrics
- Export Options

---

### Phase 5: Advanced Features
**Goal:** Add advanced functionality for production use

#### 5.1 Strategy Management
- [ ] Strategy library/registry
- [ ] Strategy validation
- [ ] Strategy versioning
- [ ] Strategy sharing/import

#### 5.2 Result Analysis
- [ ] Statistical analysis tools
- [ ] Comparison tools (compare multiple runs)
- [ ] Export functionality (CSV, JSON)
- [ ] Visualization improvements

#### 5.3 Performance Optimization
- [ ] Data caching layer
- [ ] Incremental backtesting
- [ ] Parallel execution optimization
  - Scale PM2 worker instances based on CPU cores
  - Add Worker Threads within processes for CPU-bound tasks
  - Optimize Redis connection pooling
- [ ] Memory management for large runs
- [ ] PM2 cluster mode optimization

#### 5.4 Reproducibility & Validation
- [ ] Parameter hashing for reproducibility (already in Phase 1)
- [ ] Git commit hash tracking (already in Phase 1)
- [ ] Data snapshot hash tracking (already in Phase 1)
- [ ] Seed management for random operations
- [ ] Result versioning and diff tools

#### 5.5 Advanced Optimization Methods
- [ ] Implement Sobol sequence generator (Quasi-Monte Carlo)
  - 10× fewer combinations than grid for >6 params
  - Much better coverage of parameter space
- [ ] Implement Bayesian optimization (TPE-style)
  - Finds sweet spots in 200-500 runs instead of 50,000
  - Use after initial Sobol pass
- [ ] Implement Latin Hypercube sampling
  - Alternative to Sobol for high-dimensional spaces

#### 5.6 Walk-Forward Analysis
- [ ] Implement Walk-Forward Anchored analysis
  - Train on expanding window, test on next period
- [ ] Implement Walk-Forward Rolling analysis
  - Train on fixed window, test on next period, slide window
- [ ] Default to walk-forward for all runs (kills single-regime strategies)

#### 5.7 Parameter Stability & Robustness
- [ ] Parameter stability scoring
  - Re-test top 100 results with ±5-10% parameter jitter
  - If Sharpe drops >30%, flag as curve-fit
- [ ] Monte-Carlo trade shuffling / bootstrap
  - Shuffle trade order randomly
  - Check if performance is luck or edge
- [ ] Bug-detect mode
  - Randomly shift indicators by 1 bar for 10% of runs
  - If performance stays similar → possible look-ahead bug

#### 5.8 Reporting & Visualization
- [ ] Auto-generate "robustness report" PDF
  - Heatmaps of parameter sensitivity
  - Stability charts
  - Walk-forward performance
  - One-click proof it's not overfitted
- [ ] Enhanced visualization
  - Parameter heatmaps
  - Performance distribution graphs
  - Equity curve overlays
  - Trade distribution analysis

---

## Technical Requirements

### Dependencies to Install

```json
{
  "dependencies": {
    "technicalindicators": "^3.1.0",
    "seedrandom": "^3.0.5",
    "zod": "^3.23.8",
    "msgpack-lite": "^0.1.26",
    "sobol": "^1.0.0",
    "parquetjs": "^0.11.3"
  }
}
```

**Tier-1 Fix: Changed Dependencies**
- **USE:** `technicalindicators` - Pure JS, 100% deterministic (replaces tulipy/ta-lib)
- **DO NOT USE in Phase 1-3:** `tulipy`, `ta-lib-wrapper`, `danfojs-node`
  - `tulipy`/`ta-lib` are not deterministic across Node versions/CPU architectures
  - `danfojs-node` has huge memory footprint and Series indexing bugs
- **USE:** `msgpack-lite` - For compressing equity curves before storing in BYTEA

**Priority:**
- Phase 1: `technicalindicators`, `seedrandom`, `zod`, `msgpack-lite`
- Phase 5: `sobol` (for Quasi-Monte Carlo optimization)
- **Future:** Can switch to `tulipy` after reproducibility pipeline is proven (Phase 4+)

### Environment Variables

Add to `.env`:
```env
# Backtest/Run Engine Configuration
BACKTEST_MAX_CONCURRENCY=10
BACKTEST_DATA_CACHE_TTL=3600
BACKTEST_RESULT_RETENTION_DAYS=90
BACKTEST_HOLDOUT_PERCENTAGE=20
BACKTEST_USE_WORKER_THREADS=false
BACKTEST_OPTIMIZATION_METHOD=grid
BACKTEST_BUG_DETECT_PERCENTAGE=10
BACKTEST_MAX_COMBINATIONS_DEFAULT=10000
BACKTEST_EQUITY_CURVE_TOP_N=500
```

### Production Deployment Setup (PM2 + Native Services)

**No Docker Required** - Use PM2 with native Redis and PostgreSQL installation for 100% identical performance and isolation.

#### System Requirements
- Ubuntu/Debian VPS (AWS Lightsail compatible)
- Node.js 18+ installed
- PM2 installed globally: `npm install -g pm2`

#### Native Service Installation

**Redis Installation:**
```bash
# Ubuntu/Debian
sudo apt update
sudo apt install redis-server -y
sudo systemctl enable redis-server
sudo systemctl start redis-server
```

**PostgreSQL Installation:**
```bash
# Ubuntu/Debian
sudo apt install postgresql postgresql-contrib -y
sudo systemctl enable postgresql
sudo systemctl start postgresql
```

#### PM2 Process Management

**Production Setup (Recommended by Grok AI Agent):**

```bash
# Start API server (main app)
pm2 start app.js --name midas-api --exp-backoff-restart-delay=100

# Start backtest workers (scale to available CPU cores)
# Option 1: Use all available cores
pm2 start "node jobs/start-workers.js" --name backtest-workers --exp-backoff-restart-delay=100 -i max

# Option 2: Specify number of workers (e.g., 8 cores)
pm2 start "node jobs/start-workers.js" --name backtest-workers --exp-backoff-restart-delay=100 -i 8

# Start heartbeat service (if separate)
pm2 start "node services/heartbeat/heartbeatService.js" --name midas-heartbeat --exp-backoff-restart-delay=100

# Save PM2 configuration
pm2 startup systemd
pm2 save
```

**Benefits of PM2 Approach:**
- ✅ Full process isolation (each worker is separate Node.js process)
- ✅ Automatic restarts with exponential backoff
- ✅ Zero container overhead (better performance than Docker)
- ✅ Native Redis/PostgreSQL (no container networking overhead)
- ✅ Easy scaling (adjust `-i` flag for worker count)
- ✅ Built-in monitoring: `pm2 monit`
- ✅ Log management: `pm2 logs`
- ✅ No additional costs (uses existing server resources)

**Worker Threads (Optional Enhancement):**
- BullMQ workers get full process isolation via separate PM2 processes
- Can add Node.js `worker_threads` within each process for additional parallelism (Phase 5)
- Best practice: Use PM2 processes for isolation, Worker Threads for CPU-bound tasks within process

#### Monitoring & Management

```bash
# View all processes
pm2 list

# Monitor resources
pm2 monit

# View logs
pm2 logs backtest-workers

# Restart workers
pm2 restart backtest-workers

# Scale workers
pm2 scale backtest-workers 16  # Scale to 16 workers

# Stop all
pm2 stop all
```

#### Configuration Notes

- **Concurrency per Worker:** Set in `jobs/workers.js` (e.g., `concurrency: 10`)
- **Total Parallel Jobs:** `PM2 instances × worker concurrency`
  - Example: 8 PM2 instances × 10 concurrency = 80 parallel backtests
- **Resource Usage:** Monitor with `pm2 monit` and adjust based on CPU/memory
- **Redis Connection:** Shared connection pool across all PM2 instances (configured in `config/redisConfig.js`)
- **Database Connection:** Shared connection pool (configured in `config/dbConfig.js`)

### File Structure

```
MIDAS/
├── jobs/
│   ├── queues.js (modified - add backtest-queue)
│   ├── workers.js (modified - add backtestWorker)
│   └── providers/
│       └── run-engine/ (new)
│           ├── strategies/
│           │   ├── triple-ma-rsi.js
│           │   ├── example-strategy-2.js
│           │   └── types.js
│           ├── backtester/
│           │   ├── vectorizedEngine.js
│           │   └── barByBarEngine.js
│           ├── utils/
│           │   ├── hasher.js
│           │   └── paramGenerator.js
│           └── create-run.js
├── routes/
│   ├── runs.js (new)
│   └── pages.js (modified - add /runs route)
├── views/
│   └── pages/
│       └── runs.ejs (new)
├── public/
│   └── js/
│       └── runs-monitor.js (new)
└── seed-app/
    └── 1-create-db-tables.js (modified - add run tables)
```

---

## Database Schema

### runs Table (matches Grok's naming)

```sql
CREATE TABLE runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(255) NOT NULL,
  strategy_file VARCHAR(255) NOT NULL,
  symbol VARCHAR(10) NOT NULL,
  timeframe VARCHAR(20) NOT NULL DEFAULT 'daily',
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  optimization VARCHAR(50) DEFAULT 'grid', -- grid, sobol, bayesian, genetic, random
  max_combinations INTEGER DEFAULT NULL,
  run_mode VARCHAR(20) DEFAULT 'optimization', -- optimization, holdout, full (Tier-2 Fix)
  bug_detect_percentage NUMERIC(5, 2) DEFAULT 10.0, -- Tier-2 Fix: % of jobs with +1 bar shift
  status VARCHAR(50) DEFAULT 'created', -- created, running, completed, failed, killed
  total_combinations INTEGER DEFAULT 0,
  completed_combinations INTEGER DEFAULT 0,
  failed_combinations INTEGER DEFAULT 0,
  holdout_percentage NUMERIC(5, 2) DEFAULT 20.0,
  started_at TIMESTAMP,
  completed_at TIMESTAMP,
  killed_at TIMESTAMP, -- Tier-3: For graceful abort
  kill_reason TEXT, -- Tier-3: Reason for abort
  created_by VARCHAR(100),
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_runs_status ON runs(status);
CREATE INDEX idx_runs_strategy_file ON runs(strategy_file);
CREATE INDEX idx_runs_symbol ON runs(symbol);
CREATE INDEX idx_runs_created_at ON runs(created_at);
CREATE INDEX idx_runs_run_mode ON runs(run_mode);
```

### run_parameters Table

```sql
CREATE TABLE run_parameters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  param_name VARCHAR(100) NOT NULL,
  param_type VARCHAR(20) NOT NULL, -- range, choice
  values JSONB, -- For choice: [val1, val2, ...], For range: {min, max, step}
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(run_id, param_name)
);

CREATE INDEX idx_run_parameters_run_id ON run_parameters(run_id);
```

### backtest_results Table (matches Grok's naming, with reproducibility fields)

```sql
CREATE TABLE backtest_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  job_id VARCHAR(100), -- BullMQ job ID
  parameter_hash VARCHAR(64) NOT NULL, -- SHA-256 hash of sorted params
  params JSONB NOT NULL, -- Actual parameter values used
  sharpe NUMERIC(10, 4),
  max_dd NUMERIC(10, 4), -- Maximum drawdown
  pnl NUMERIC(15, 2), -- Profit and Loss
  trades INTEGER,
  win_rate NUMERIC(5, 2), -- Percentage
  -- Tier-1 Fix: Store equity curve compressed (BYTEA) or only for top results
  -- Grok Fix #2: Only store full curve for top 500 per run (prevents DB from exploding to 200GB)
  equity_curve BYTEA NULL, -- Compressed equity curve (msgpack) - NULL for results outside top 500
  equity_curve_summary JSONB, -- Summary stats (final, peak, trough) for all results
  stability_score NUMERIC(5, 2), -- Tier-2 Fix: Populated in Phase 5 with jitter testing
  git_commit_hash VARCHAR(40), -- Git commit hash of strategy file
  strategy_file_hash VARCHAR(64), -- Tier-2 Fix: SHA-256 of strategy file content
  data_snapshot_hash VARCHAR(64), -- Hash of data used for backtest
  bug_detect_flag BOOLEAN DEFAULT FALSE, -- Tier-2 Fix: Flag if +1 bar shift didn't affect performance
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(run_id, parameter_hash) -- Tier-1 Fix: Enforce uniqueness at DB level
);

CREATE INDEX idx_backtest_results_run_id ON backtest_results(run_id);
CREATE INDEX idx_backtest_results_sharpe ON backtest_results(sharpe DESC);
CREATE INDEX idx_backtest_results_pnl ON backtest_results(pnl DESC);
CREATE INDEX idx_backtest_results_param_hash ON backtest_results(parameter_hash);
CREATE INDEX idx_backtest_results_git_hash ON backtest_results(git_commit_hash);
CREATE INDEX idx_backtest_results_strategy_file_hash ON backtest_results(strategy_file_hash);
CREATE INDEX idx_backtest_results_data_hash ON backtest_results(data_snapshot_hash);
CREATE INDEX idx_backtest_results_stability_score ON backtest_results(stability_score DESC);
CREATE INDEX idx_backtest_results_bug_detect_flag ON backtest_results(bug_detect_flag);
```

**Tier-1 Fix Notes:**
- `equity_curve` stored as compressed BYTEA (not JSONB) to prevent 100GB+ database bloat
- Store full equity curves only for top 100-500 results
- Store summary stats (min, max, final value) for all results in `equity_curve_summary`

### data_snapshots Table (for pre-resampled data caching)

```sql
CREATE TABLE data_snapshots (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  symbol VARCHAR(10) NOT NULL,
  timeframe VARCHAR(20) NOT NULL, -- Target timeframe: 1m, 5m, 15m, 1h, daily
  source_timeframe VARCHAR(20), -- Source timeframe used (e.g., '5m' if native, 'daily' if resampled)
  from_date DATE NOT NULL,
  to_date DATE NOT NULL,
  data_hash VARCHAR(64) NOT NULL UNIQUE, -- Hash of raw data
  -- Tier-1 Fix: Store reference, not full data in JSONB
  -- Grok Fix #1: Make both nullable (some runs use native data, no cache needed)
  redis_key VARCHAR(255) NULL, -- Redis key where pre-resampled data is stored (preferred)
  parquet_file_path VARCHAR(500) NULL, -- Alternative: Path to Parquet file
  bar_count INTEGER,
  is_native BOOLEAN DEFAULT FALSE, -- TRUE if using native timeframe table (no resampling)
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(symbol, timeframe, from_date, to_date, data_hash)
);

CREATE INDEX idx_data_snapshots_hash ON data_snapshots(data_hash);
CREATE INDEX idx_data_snapshots_symbol_timeframe ON data_snapshots(symbol, timeframe);
CREATE INDEX idx_data_snapshots_source_timeframe ON data_snapshots(source_timeframe);
```

**Grok Fix #1:** Both `redis_key` and `parquet_file_path` are nullable because some runs will use native data (no cache needed).

**Tier-1 Fix Notes:**
- **DO NOT store full OHLCV arrays in PostgreSQL JSONB** (performance killer)
- **Preferred:** Store pre-resampled data in Redis with TTL, store Redis key reference
- **Alternative:** Write Parquet file per snapshot, store file path reference
- Every job in a Run receives the exact same pre-resampled array from Redis/Parquet
- **New:** Track `source_timeframe` to know if data is native (best) or resampled (less accurate)

---

## API Endpoints

### Run Management

#### Create Run
```http
POST /api/runs/create
Content-Type: application/json

{
  "name": "Triple MA + RSI Monster v3",
  "symbol": "AAPL",
  "timeframe": "5m",
  "from": "2018-01-01",
  "to": "2025-11-01",
  "strategy": "triple_ma_rsi.js",
  "parameters": {
    "fast_ma": { "type": "range", "min": 5, "max": 30, "step": 1 },
    "slow_ma": { "type": "range", "min": 50, "max": 200, "step": 5 },
    "signal_ma": { "type": "range", "min": 5, "max": 50, "step": 2 },
    "rsi_period": { "type": "choice", "values": [9, 14, 21] },
    "rsi_ob": { "type": "range", "min": 60, "max": 80, "step": 2 },
    "rsi_os": { "type": "range", "min": 20, "max": 40, "step": 2 },
    "atr_mult": { "type": "choice", "values": [1.5, 2, 2.5, 3, 4] },
    "rr_ratio": { "type": "choice", "values": [1.5, 2, 3] }
  },
  "optimization": "grid",
  "maxCombinations": 50000,
  "holdoutPercentage": 20,
  "runMode": "optimization",
  "bugDetectPercentage": 10
}
```

#### List Runs
```http
GET /api/runs?status=completed&limit=50&offset=0
```

#### Get Run Status
```http
GET /api/runs/:runId/status
```

#### Get Run Results
```http
GET /api/runs/:runId/results?top=10&sort=sharpe
GET /api/runs/:runId/results?filter={"sharpe":{"gt":1.5},"trades":{"gte":100}}
```

---

## Dashboard Integration

### Runs Dashboard Features

1. **Run Creation Form**
   - Strategy selector
   - Symbol input
   - Date range picker
   - Parameter definition UI
   - Max combinations limit

2. **Run List**
   - Table of all runs
   - Status indicators
   - Progress bars
   - Quick actions (view, delete, duplicate)
   - **Tier-3:** "Duplicate run with new date range" button

3. **Results Display**
   - Top performers table
   - Sortable columns (Sharpe, PnL, Win Rate, etc.)
   - Filters
   - Parameter comparison view

4. **Visualization**
   - Equity curve charts
   - Parameter heatmaps
   - Performance distribution graphs

5. **Real-time Updates**
   - WebSocket or polling for status updates
   - Live progress indicators
   - Completion notifications

---

## Next Steps

1. **Review & Feedback:** Gather feedback on this plan
2. **Prioritize Phases:** Determine which phases to implement first
3. **Technical Spike:** Validate backtester approach with PostgreSQL data
4. **Start Phase 1:** Begin database schema and core backtester implementation

---

## Notes

- This plan integrates Grok's battle-tested architecture with existing MIDAS infrastructure
- **Core Philosophy:** Pre-resample data once, immutable results, deterministic execution
- **Deployment:** PM2 + native Redis/PostgreSQL (no Docker required, 100% identical performance)
- Focus on leveraging existing infrastructure (BullMQ, PostgreSQL, Redis, PM2)
- Maintain consistency with MIDAS coding patterns and conventions
- "Runs Dashboard" replaces "Strats Dashboard" terminology
- Strategy files use JavaScript (not TypeScript) to match MIDAS codebase

### Multi-Timeframe Data Strategy
- **Phase 0:** Build ingestion for 1m, 5m, 15m, 1h bars (native data = more accurate backtests)
- **Priority:** 5m bars first (most common for day trading), then 15m, 1h, 1m
- **Data Source Priority:** Use native timeframe tables when available (no resampling needed)
- **Fallback:** Resample from higher/lower granularity tables if native data unavailable
- **More granular data = more accurate Runs** ✅

### Tier-1 Critical Fixes (MUST DO Before Real Money)
1. **Pre-resample data ONCE per Run** (not per job) - store in Redis/Parquet, pass exact same array to every worker
2. **Do NOT store full equity curves in JSONB** - use compressed BYTEA or file references, store only top 100-500 full curves
3. **Use `technicalindicators` (pure JS)** instead of tulipy/ta-lib for Phase 1-3 (100% deterministic)
4. **Enforce `max_combinations` from day 1** - fall back to random sampling if grid would explode
5. **Check parameter hash uniqueness** before enqueueing (prevent duplicate jobs)

### Tier-2 Strong Recommendations (Phase 2-3)
6. Add `run_mode` (optimization/holdout/full) - auto-launch holdout validation on top 10 params
7. Store strategy file content hash (SHA-256) in addition to git commit hash
8. Add `stability_score` column (populated in Phase 5)
9. Use pure JS arrays + `technicalindicators` (not danfojs-node)
10. Add `bug_detect_percentage: 10` from day 1 (random +1 bar shift on 10% of jobs)

### Critical Implementation Notes
- **Data Pre-Resampling:** Must happen ONCE per Run, store exact array in Redis (with TTL) or Parquet file
- **Never resample inside worker** - every job receives the exact same pre-resampled array
- **Equity Curve Storage:** Compress with msgpack, store as BYTEA. Store full curves only for top 500 results.
- **Deterministic Indicators:** Use `technicalindicators` (pure JS) for Phase 1-3 to avoid "Sharpe 2.6 on laptop, 1.1 on server" surprises
- **Parameter Explosion Prevention:** Enforce max_combinations, fall back to random sampling if grid exceeds limit
- **Reproducibility:** Store git commit hash + strategy file content hash + data snapshot hash with every result
- **Out-of-Sample Holdout:** Sacred rule - never touch until final validation
- **Production Setup:** Use PM2 with `-i max` for worker processes (native installation, zero container overhead)
- This architecture is what turned many retail traders into consistent 2.0-3.5 Sharpe live traders

---

## References

- **Grok AI Agent Architecture:** Provided by user (November 2025)
- **MIDAS BullMQ Documentation:** `cursor_ref/working/BULLMQ_REDIS_SCHEDULER.md`
- **MIDAS Flow System:** `cursor_ref/reference/FLOW_REFERENCE_GUIDE.md`
- **Tulipy (TA Library):** https://github.com/TulipCharts/tulipnode
- **TA-Lib Wrapper:** https://github.com/bauman/node-talib
- **Sobol Sequence:** https://github.com/jasonwebb/sobol-sequence-generator
- **Danfo.js Documentation:** https://danfo.jsdata.org/
- **Backtrader (Python reference):** https://www.backtrader.com/
- **VectorBT (Python reference):** https://vectorbt.dev/

---

## Minimal Viable Product (MVP - Build in One Weekend)

Based on Grok's recommendation, here's the absolute minimum to get started:

1. **Node.js + Express + BullMQ + Redis** ✅ (Already have)
2. **PM2 for process management** ✅ (Already have)
3. **Simple bar-by-bar backtester** (500 lines max)
4. **One strategy file** with `getSignals(params)` function
5. **Queue up N combinations** → PM2 workers run → results in Postgres
6. **Bootstrap page** with live table + equity curve modal

**Deployment:**
```bash
# Start workers with PM2 (scale to available cores)
pm2 start "node jobs/start-workers.js" --name backtest-workers -i max
pm2 startup systemd && pm2 save
```

From there, scale horizontally forever by adjusting PM2 instance count.

---

---

## Grok AI Agent Review & Feedback

**Overall Verdict:** 98% perfect - you nailed the hard parts. Below are 10 simple code-level tweaks that will save months of pain later.

### Grok's 10 Simple Code-Level Fixes (All Incorporated)

| # | Location / Code | Simple Fix | Why It Matters |
|---|----------------|------------|----------------|
| 1 | `data_snapshots` table | Make `redis_key` and `parquet_file_path` nullable | Some runs use native data (no cache needed) |
| 2 | `backtest_results.equity_curve` | Only store full curve for top 500 per run | Prevents DB from exploding to 200GB |
| 3 | Parameter generator | Enforce `max_combinations` with random sampling fallback | Never let user accidentally queue 50 billion jobs |
| 4 | When creating a Run | Pre-resample ONCE and store Redis key immediately | Ensures exact same data array for every job |
| 5 | Every backtest job | Always load data from Redis key, never resample again | Eliminates 90% of resampling bugs |
| 6 | Bug-detect mode | One-line change: randomly shift indicators +1 bar on 10% of jobs | Detects look-ahead or stale data bugs |
| 7 | Holdout auto-launch | After optimization finishes, fire second mini-run with top 10 params | Automatic validation on holdout data |
| 8 | Strategy file hash | Compute once when run is created (SHA-256 of file content) | Handles uncommitted file edits |
| 9 | Use technicalindicators | Example: `SMA.calculate({ period, values })` - 100% deterministic | No floating-point surprises across Node versions/CPUs |
| 10 | Progress update | Every 100 jobs completed, update run table | Nice UX for long-running optimizations |

**All 10 fixes have been incorporated into the plan above with code examples.**

### Tier-1 MUST-FIX Items (Before Real Money)
All Tier-1 fixes have been incorporated into the plan above.

### Tier-2 Strong Recommendations (Phase 2-3)
All Tier-2 recommendations have been incorporated into the plan above.

### Tier-3 Nice-to-Have Polish (Phase 4-5)
- Add `killed_at` + `kill_reason` columns on runs (graceful abort)
- Add `/api/runs/:runId/export` endpoint (CSV export)
- Add heatmap endpoint for parameter sensitivity visualization
- Add "duplicate run with new date range" button on dashboard

**Final Verdict:** Do these 10 tiny things → your Run Engine will be bulletproof, fast, and truly reproducible. Everything else in your plan is already gold.

---

**Document Status:** ✅ Updated with Grok's critical feedback - All Tier-1 and Tier-2 fixes incorporated - Ready for Phase 1 implementation

