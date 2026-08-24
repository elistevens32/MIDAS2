# PHASE_2_INTEGRATION.md — Final Lock-In of MIDAS as One Organism

**Status:** FINAL VERIFICATION PHASE  
**Version:** 2.0 (Consolidated with First Rate Data Ingestion)  
**Last Updated:** January 2025  
**Purpose:** Guarantee 100% deterministic, zero-divergence behavior across all modules

**⚠️ CRITICAL PREREQUISITES:**
1. SIG_GEN_BACKTEST, FORECAST_ENGINE, ALPHA_MINER_RESEARCH are 100% complete
2. **Phase 2.1: First Rate Data Ingestion** must be completed first (see below)

**Goal:** Make Signal Gen + Forecast Engine + Alpha Miner + Ultimate Backtester behave as one single, unbreakable, 100% deterministic organism — exactly like a top-tier systematic prop desk in 2025.

---

## PHASE 2.1: First Rate Data Ingestion Pipeline (PREREQUISITE)

**⚠️ MUST COMPLETE BEFORE PHASE 2.2 INTEGRATION VERIFICATION**

This phase establishes the foundational data infrastructure using institutional-grade three-table design.

### Phase 2.1.1: Database Schema Migration

**CRITICAL:** Migrate from existing `data_snapshots` table to new three-table design for optimal performance and storage efficiency.

#### Step 1: Create New Tables

```sql
-- Table 1: data_bars (Lean Bar Data - Fast Queries)
CREATE TABLE data_bars (
  symbol VARCHAR(20) NOT NULL,
  timeframe VARCHAR(20) NOT NULL,
  ts TIMESTAMPTZ NOT NULL,
  o NUMERIC(20,8) NOT NULL,
  h NUMERIC(20,8) NOT NULL,
  l NUMERIC(20,8) NOT NULL,
  c NUMERIC(20,8) NOT NULL,
  volume BIGINT NOT NULL,
  future_id BIGINT REFERENCES futures(id),
  PRIMARY KEY (symbol, timeframe, ts)
);

CREATE INDEX idx_data_bars_lookup ON data_bars(symbol, timeframe, ts DESC);
CREATE INDEX idx_data_bars_future_id ON data_bars(future_id);

-- Table 2: data_snapshots (Metadata - One Row Per Ingestion Run)
CREATE TABLE data_snapshots (
  id BIGSERIAL PRIMARY KEY,
  future_id BIGINT REFERENCES futures(id),
  symbol VARCHAR(20) NOT NULL,
  timeframe VARCHAR(20) NOT NULL,
  source_file VARCHAR(500) NOT NULL,
  from_date TIMESTAMPTZ NOT NULL,
  to_date TIMESTAMPTZ NOT NULL,
  bar_count INTEGER NOT NULL,
  data_hash CHAR(64),
  redis_key VARCHAR(255),
  parquet_file_path VARCHAR(500),
  is_native BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(symbol, timeframe, source_file, from_date, to_date)
);

CREATE INDEX idx_data_snapshots_future ON data_snapshots(future_id, timeframe);
CREATE INDEX idx_data_snapshots_symbol_timeframe ON data_snapshots(symbol, timeframe);

-- Table 3: ingestion_runs (Audit Trail & Retry Tracking)
CREATE TABLE ingestion_runs (
  id BIGSERIAL PRIMARY KEY,
  job_id VARCHAR(100) UNIQUE,
  future_id BIGINT REFERENCES futures(id),
  symbol VARCHAR(20) NOT NULL,
  timeframe VARCHAR(20) NOT NULL,
  file_path TEXT NOT NULL,
  status VARCHAR(20) DEFAULT 'running',
  rows_processed BIGINT DEFAULT 0,
  rows_skipped BIGINT DEFAULT 0,
  started_at TIMESTAMPTZ DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  error_text TEXT,
  snapshot_id BIGINT REFERENCES data_snapshots(id)
);

CREATE INDEX idx_ingestion_runs_status ON ingestion_runs(status, started_at);
CREATE INDEX idx_ingestion_runs_job_id ON ingestion_runs(job_id);
CREATE INDEX idx_ingestion_runs_future ON ingestion_runs(future_id, timeframe);
```

#### Step 2: Update `futures` Table Schema

```sql
-- Add missing columns if they don't exist
ALTER TABLE futures ADD COLUMN IF NOT EXISTS uuid UUID DEFAULT gen_random_uuid() UNIQUE;
ALTER TABLE futures ADD COLUMN IF NOT EXISTS root_symbol VARCHAR(10);
ALTER TABLE futures ADD COLUMN IF NOT EXISTS min30_processed BOOLEAN DEFAULT FALSE;
ALTER TABLE futures ADD COLUMN IF NOT EXISTS min30_last_date TIMESTAMPTZ;
ALTER TABLE futures ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE futures ADD COLUMN IF NOT EXISTS first_rate_symbol VARCHAR(50);

-- Update root_symbol from ticker if null
UPDATE futures SET root_symbol = ticker WHERE root_symbol IS NULL;
```

**Note:** After schema updates, populate the `futures` table using `seed-futures-table.js` which reads from `raw-data/first-rate-data/frd-futures-list.csv`. The CSV contains 131 futures contracts with their symbols, full names, exchanges, and contract date ranges.

#### Step 3: Migrate Existing Data (if applicable)

If migrating from existing `data_snapshots` table:

1. Extract bar data to `data_bars`:
   ```sql
   INSERT INTO data_bars (symbol, timeframe, ts, o, h, l, c, volume, future_id)
   SELECT symbol, timeframe, timestamp, open, high, low, close, volume, 
          (SELECT id FROM futures WHERE ticker = data_snapshots.symbol LIMIT 1)
   FROM data_snapshots
   ON CONFLICT (symbol, timeframe, ts) DO NOTHING;
   ```

2. Create snapshot metadata records:
   ```sql
   INSERT INTO data_snapshots (future_id, symbol, timeframe, source_file, from_date, to_date, bar_count, data_hash, is_native)
   SELECT 
     (SELECT id FROM futures WHERE ticker = ds.symbol LIMIT 1),
     ds.symbol,
     ds.timeframe,
     'migrated_from_legacy',
     MIN(ds.timestamp),
     MAX(ds.timestamp),
     COUNT(*),
     NULL,
     ds.is_native
   FROM data_snapshots ds
   GROUP BY ds.symbol, ds.timeframe, ds.is_native
   ON CONFLICT DO NOTHING;
   ```

### Phase 2.1.2: First Rate Data Ingestion Implementation

**Folder Structure:**
```
/Volumes/SSD_Data/first-rate-data/
├── ES/
│   ├── ES_1min.csv
│   ├── ES_5min.csv
│   ├── ES_30min.csv
│   ├── ES_daily.csv
├── NQ/
└── ...

Project Root:
raw-data/first-rate-data/
└── frd-futures-list.csv  (131 futures contracts with Symbol, Full Name, Exchange, dates)
```

**Environment Variable:**
```env
FIRST_RATE_DATA_PATH=/Volumes/SSD_Data/first-rate-data
```

#### Required Scripts

1. **`seed-futures-table.js`** – Bootstrap futures list from CSV file
   - **CSV Source:** `raw-data/first-rate-data/frd-futures-list.csv`
   - **CSV Structure:**
     - `Symbol` (e.g., "ES", "NQ", "CL") → maps to `futures.symbol` and `futures.ticker`
     - `Full Name / Description` (e.g., "E-Mini S&P 500 Futures") → maps to `futures.name` and `futures.contract_type`
     - `Exchange / Venue` (e.g., "CME", "ICE", "NYMEX") → maps to `futures.exchange`
     - `Continuous Futures Start Date` → can be stored for reference/validation
     - `First Individual Contract` and `Last Individual Contract` → can be stored for reference
   - **Mapping Logic:**
     ```javascript
     {
       ticker: csvRow.Symbol,           // e.g., "ES"
       symbol: csvRow.Symbol,            // e.g., "ES"
       name: csvRow['Full Name / Description'],  // e.g., "E-Mini S&P 500 Futures"
       contract_type: csvRow['Full Name / Description'],  // Same as name
       exchange: csvRow['Exchange / Venue'],     // e.g., "CME"
       active: true,
       currency_name: 'USD',  // Default, can be enhanced later
       high_priority: true    // All futures are high priority by default
     }
     ```
   - **Script should:**
     - Read CSV file from `raw-data/first-rate-data/frd-futures-list.csv`
     - Parse CSV with proper header handling
     - For each row, insert or update futures table (UPSERT pattern)
     - Handle duplicate symbols gracefully (UPDATE if exists, INSERT if new)
     - Log progress and any errors
     - Validate CSV structure before processing
2. **`seed-first-rate-data.js`** – CLI entrypoint for ingestion
3. **`workers/data-ingestion-worker.js`** – BullMQ worker for CSV processing

**Key Features:**
- CSV validation (pre-flight check)
- Use `COPY` for files >100K rows (10-50x faster)
- Progress reporting via BullMQ
- Job deduplication
- Structured logging (pino/winston)
- Health check endpoint
- `--dry-run` and `--force` flags

**Usage:**
```bash
# Dry run
node seed-first-rate-data.js --symbol ES --dry-run

# Ingest specific symbol/timeframe
node seed-first-rate-data.js --symbol ES --timeframe 5min

# Bulk ingestion
node seed-first-rate-data.js --all --priority
```

**Verification Checklist:**
- [ ] All three tables created (`data_bars`, `data_snapshots`, `ingestion_runs`)
- [ ] `futures` table updated with required columns
- [ ] **Futures table populated from CSV:** `seed-futures-table.js` successfully reads `raw-data/first-rate-data/frd-futures-list.csv` and populates all futures records
- [ ] **CSV validation:** Verify all 131 futures from CSV are inserted/updated in `futures` table
- [ ] **CSV mapping verified:** Check that Symbol → ticker/symbol, Full Name → name/contract_type, Exchange → exchange are correctly mapped
- [ ] Ingestion scripts implemented and tested
- [ ] Sample data ingested successfully
- [ ] Query performance verified (5-10x improvement expected)
- [ ] Storage savings verified (90% reduction expected)
- [ ] **Quick sanity check:** Run `SELECT COUNT(*) FROM data_bars WHERE ts >= '2025-01-01'` to confirm >10M rows ingested (if applicable)
- [ ] **Futures table check:** Run `SELECT COUNT(*) FROM futures WHERE active = true` to verify all CSV futures are active (should match CSV row count minus header)

**See full implementation details in:** `ALPHA_MINER_PHASE_3.md` (sections 1-7)

---

## PHASE 2.2: Integration Verification (After Data Ingestion Complete)

**⚠️ DO NOT START until Phase 2.1 is 100% complete**

### [ ] 0. Module Version Lockdown (MUST BE FIRST — NON-NEGOTIABLE)

**Requirement:** Every shared module is version-pinned. A single character change invalidates the entire system.

**Verification Steps:**
- [ ] `dataPreResampler.js` locked to exact Git SHA
- [ ] All TSN filters locked to `TSN_VERSION` constant
- [ ] Forecast Engine locked to `FORECAST_VERSION = '1.2'`
- [ ] Backtester engine locked to `BACKTESTER_VERSION = '1.0'`
- [ ] Data ingestion pipeline locked to `INGESTION_VERSION = '1.0'`
- [ ] **All version constants must be committed to Git and tagged with a release (e.g., `v2.0.0-integration-lock`)** — prevents accidental drift in monorepo
- [ ] Any deviation → CI fails + integration test blocked
- [ ] Version checks enforced in CI/CD pipeline
- [ ] Version mismatch → deployment blocked

**Pass Criteria:** ✅ All versions match exactly. ✅ No silent updates allowed. ✅ CI enforces version checks. ✅ All versions committed and tagged in Git.

**Failure Action:** Revert change. Run full re-validation. Fix version pinning. Block deployment until versions match.

---

### [ ] 1. Single Source of Truth — `data_bars` Table (Updated Schema)

**CRITICAL UPDATE:** All modules must read from the new `data_bars` table (not old `data_snapshots`).

**Requirement:** All modules read from the **exact same `data_bars` table** using identical query patterns.

**Verification Steps:**
- [ ] Backtester reads from `data_bars` table (NOT old `data_snapshots`)
- [ ] Signal Gen live reads from `data_bars` table
- [ ] Alpha Miner reads from `data_bars` table
- [ ] Forecast Engine reads from `data_bars` table
- [ ] All four modules use identical query pattern:
  ```sql
  SELECT symbol, timeframe, ts, o, h, l, c, volume, future_id
  FROM data_bars
  WHERE symbol = $1 AND timeframe = $2 AND ts BETWEEN $3 AND $4
  ORDER BY ts ASC
  ```
- [ ] Run `EXPLAIN ANALYZE` on all four modules → must show identical index usage (`idx_data_bars_lookup`)
- [ ] Test: Query same symbol/timeframe/date range from all four → must return identical rows
- [ ] Verify all modules use `future_id` for joins (not symbol string matching)
- [ ] Performance test: Query 1 year of 1min data → must complete in <2 seconds

**Pass Criteria:** ✅ All modules use `data_bars` table. ✅ Identical query pattern and index usage. ✅ Same query returns identical rows. ✅ Performance meets targets.

**Failure Action:** Update all modules to use `data_bars`. Fix data access layer. Ensure all modules use same table, same query pattern, same indexes.

---

### [ ] 2. Bar Construction & Resampling Parity

**Requirement:** Signal Gen live, Backtester, Alpha Miner, Forecast Engine all import the same bar construction logic.

**Verification Steps:**
- [ ] All four modules import `run-engine/utils/dataPreResampler.js` (or equivalent bar builder)
- [ ] No duplicated bar construction logic anywhere
- [ ] Create unit test: `test-bar-construction-parity.js`
- [ ] Feed same raw ticks to all four modules
- [ ] All four outputs must be bit-identical (byte-for-byte match)
- [ ] Verify bar construction works with `data_bars` table structure

**Pass Criteria:** ✅ All modules import same bar builder. ✅ Unit test passes (bit-identical output).

**Failure Action:** Remove duplicate bar construction logic. Force all modules to import from single source.

---

### [ ] 3. Forecast Engine Consumption (Real-time + Backtest)

**Requirement:** Signal Gen live, Backtester, Alpha Miner all consume Forecast Engine regimes using identical Redis key pattern.

**Verification Steps:**
- [ ] Signal Gen live imports regime via:
  ```javascript
  const regime = await redis.get(`forecast:${symbol}:${timeframe}:current`);
  ```
- [ ] Backtester uses exact same Redis key pattern during replay
- [ ] Backtester replays exact Redis state (including cold-start UNCLEAR keys)
- [ ] Keys `forecast:*:current` match live system at identical timestamps
- [ ] TTL behavior identical (stale keys expire same way)
- [ ] Alpha Miner uses same regime cache when scoring strategies
- [ ] Create test: `test-forecast-parity.js`
- [ ] Test: Same timestamp → live vs backtest vs miner return identical regime
- [ ] Verify Forecast Engine writes to Redis with consistent key pattern

**Pass Criteria:** ✅ All modules use identical Redis key pattern. ✅ Test passes (identical regime for same timestamp).

**Failure Action:** Standardize Redis key pattern. Ensure Forecast Engine writes consistently.

---

### [ ] 4. TSN ("Thou Shalt Not") Filter Chain — 100% Shared Code + Brutal OOS Enforcement

**Requirement:** All TSN filters live in `signal-gen/filters/` and are imported by Live Signal Generator, Ultimate Backtester, and Alpha Miner (during strategy validation). No duplicated logic anywhere. Alpha Miner enforces brutal OOS before writing to `strategy_metrics`.

**Verification Steps:**
- [ ] All TSN filters exist in `signal-gen/filters/` directory
- [ ] Signal Gen live imports filters from `signal-gen/filters/`
- [ ] Backtester imports filters from `signal-gen/filters/`
- [ ] Alpha Miner imports filters from `signal-gen/filters/` (for validation)
- [ ] No filter logic duplicated in any module
- [ ] Add fingerprint check: changing any filter → auto-increments global `TSN_VERSION` → forces re-backtest
- [ ] Verify: Single change to filter → all three modules see change immediately
- [ ] **Brutal OOS Enforcement:** Alpha Miner runs brutal OOS validation before writing to `strategy_metrics`
- [ ] **Brutal OOS Enforcement:** Verify `brutalOOS.js` module exists in `midas-alpha-miner/darkforest/`
- [ ] **Brutal OOS Enforcement:** Verify IS period hard-coded: 2013-01-01 to 2020-12-31
- [ ] **Brutal OOS Enforcement:** Verify OOS period hard-coded: 2021-01-01 to present
- [ ] **Brutal OOS Enforcement:** Verify rejection criteria enforced:
  - OOS Sharpe <1.65 → reject
  - OOS trades <140 → reject
  - OOS:IS Sharpe ratio <0.75 → reject
  - Parameter optimization after 2021-01-01 → instant reject
- [ ] **Brutal OOS Enforcement:** Verify only strategies with `wfo_passes = true` written to `strategy_metrics`
- [ ] **Brutal OOS Enforcement:** Verify `strategies` table has columns: `oos_sharpe`, `oos_trades`, `oos_start_date`, `wfo_passes`
- [ ] **Brutal OOS Enforcement:** Test: Run Alpha Miner research → verify rejected strategies not written to `strategy_metrics`
- [ ] **Brutal OOS Enforcement:** Test: Verify OOS metrics logged: "Rejected X/Y candidates for OOS failure — Z survivors"

**Pass Criteria:** ✅ All modules import from single source. ✅ No duplicate filter logic. ✅ Fingerprint system forces re-backtest on change. ✅ Brutal OOS enforced before writing to `strategy_metrics`. ✅ Only strategies passing OOS validation written to database.

**Failure Action:** Remove duplicate filter code. Consolidate all filters to single directory. Implement brutal OOS enforcement in Alpha Miner. Ensure OOS validation runs before database writes.

---

### [ ] 5. Dark Forest Health Metrics

**Requirement:** Alpha Miner writes toxicity, half-life, predator score to `strategy_metrics` table. Signal Gen live reads these daily and disables strategies below thresholds. Backtester reads same table during validation.

**Verification Steps:**
- [ ] Alpha Miner writes Dark Forest metrics to `strategy_metrics` table
- [ ] Signal Gen live reads `strategy_metrics` daily
- [ ] Signal Gen live disables strategies when `half_life_months < 6` OR `toxicity > 0.7`
- [ ] Backtester reads `strategy_metrics` during validation
- [ ] Create integration test: `test-darkforest-integration.js`
- [ ] Simulate decaying strategy (half-life < 6 months)
- [ ] Verify: All three modules disable strategy within 24h

**Pass Criteria:** ✅ Alpha Miner writes metrics. ✅ Signal Gen reads and disables. ✅ Backtester reads for validation. ✅ Integration test passes.

**Failure Action:** Fix database schema. Ensure all modules read/write same table. Fix disable logic.

---

### [ ] 6. Strategy Fingerprint & Silent Drift Protection

**Requirement:** Every strategy (live + backtest) has 32-byte fingerprint including: Parameters, TSN filter versions, Regime engine version, Bar construction version. Any change → fingerprint mismatch → auto-reject deployment + force re-backtest.

**Verification Steps:**
- [ ] Fingerprint includes all strategy parameters
- [ ] Fingerprint includes TSN filter versions (from `TSN_VERSION` global)
- [ ] Fingerprint includes regime engine version
- [ ] Fingerprint includes bar construction version
- [ ] Fingerprint includes data ingestion version (from Phase 2.1)
- [ ] Fingerprint stored in `strategies.fingerprint` column (32 bytes)
- [ ] Deployment checks fingerprint match before allowing activation
- [ ] Fingerprint mismatch → auto-reject deployment
- [ ] Fingerprint mismatch → force re-backtest
- [ ] Test: Change single parameter → fingerprint changes → deployment blocked

**Pass Criteria:** ✅ Fingerprint includes all required components. ✅ Deployment checks fingerprint. ✅ Mismatch blocks deployment and forces re-backtest.

**Failure Action:** Implement fingerprint generation. Add deployment checks. Add re-backtest trigger.

---

### [ ] 7. 63-Day Warm-up + Auto-Shadow Mode

**Requirement:** Trade Manager enforces `deployment.warmup_until` date. Backtester auto-creates shadow run on every new deployment. `weeklyDecayReporter.js` compares live vs shadow vs original backtest.

**Verification Steps:**
- [ ] `strategy_deployments` table has `warmup_until` column (DATE type)
- [ ] Trade Manager checks `warmup_until` before allowing full Kelly sizing
- [ ] Trade Manager enforces 10% allocation during warm-up (first 63 trading days)
- [ ] Backtester respects `deployment.warmup_until` date
- [ ] Backtester enforces 10% allocation for first 63 trading days
- [ ] Equity curve shows visible ramp-up (not instant full size)
- [ ] Trade Manager rejection logic active in simulation
- [ ] Backtester auto-creates shadow run on deployment (background job)
- [ ] Shadow run runs forever in background
- [ ] `weeklyDecayReporter.js` job exists and runs every Friday 18:00 EST
- [ ] Weekly reporter compares: live P&L vs shadow P&L vs original backtest P&L
- [ ] Weekly reporter sends email if divergence >3%
- [ ] Test: Deploy strategy → verify shadow run created → verify warm-up enforced
- [ ] Test: Run backtest → verify equity curve shows stepped ramp-up (not instant full size)

**Pass Criteria:** ✅ Warm-up enforced (63 days, 10% allocation). ✅ Shadow run auto-created. ✅ Weekly reporter compares all three.

**Failure Action:** Add `warmup_until` column. Implement Trade Manager enforcement. Create shadow run job. Create weekly reporter.

---

### [ ] 8. Regime-Aware Execution & Position Sizing

**Requirement:** Trade Manager and Backtester use identical logic: `maxSize = min(kellySize, liquidityCap(symbol), regimeCap(currentRegime))`. Slippage model uses same regime → same multiplier table.

**Verification Steps:**
- [ ] Trade Manager calculates position size using:
  ```javascript
  maxSize = min(kellySize, liquidityCap(symbol), regimeCap(currentRegime))
  ```
- [ ] Backtester uses exact same calculation
- [ ] Both use same liquidity cap logic (0.5% of 20-day avg volume)
- [ ] Both use same regime caps:
  - CRASH_MODE → 0.1% cap
  - HIGH_VOL → 0.3% cap
  - STRONG_TREND → normal cap
- [ ] Slippage model uses regime multipliers (same table in both):
  - STRONG_TREND → 0.1-0.2 tick
  - RANGING → 0.25-0.5 tick
  - HIGH_VOL / CRASH → 1-8 ticks
- [ ] Test: Same signal → Trade Manager and Backtester calculate identical position size
- [ ] Test: Same regime → both apply identical slippage multiplier

**Pass Criteria:** ✅ Both use identical position sizing logic. ✅ Both use identical slippage multipliers. ✅ Tests pass (identical calculations).

**Failure Action:** Consolidate position sizing logic. Standardize slippage multipliers. Ensure both modules use same code.

---

### [ ] 9. One-Click Research → Deploy Workflow

**Requirement:** Button in Signal Gen dashboard: "Run Full Alpha Research" → triggers Alpha Miner → discovers strategies → auto-runs Ultimate Backtester → if passes all validations → one-click "Deploy to Paper" → "Go Live".

**Verification Steps:**
- [ ] Signal Gen dashboard has "Run Full Alpha Research" button
- [ ] Button triggers Alpha Miner research job
- [ ] Alpha Miner discovers strategies → writes to `strategies` table
- [ ] System auto-runs Ultimate Backtester for each discovered strategy
- [ ] Backtester validates: Monte Carlo, walk-forward, parameter stability, Dark Forest
- [ ] If all validations pass → "Deploy to Paper" button appears
- [ ] Paper deployment works (10% allocation, 63-day warm-up)
- [ ] After warm-up → "Go Live" button appears
- [ ] Test: Click "Run Full Alpha Research" → verify full workflow completes
- [ ] Verify workflow uses `data_bars` table for all data queries

**Pass Criteria:** ✅ Button exists. ✅ Workflow completes end-to-end. ✅ Validations enforced. ✅ Deployment buttons appear correctly.

**Failure Action:** Create UI button. Implement workflow orchestration. Connect all modules. Add validation checks.

---

### [ ] 10. Final Parity Smoke Test (Run this last)

**Requirement:** Create `integration-test-full-parity.js`. Pick random date range (e.g., 2024-06-01 to 2024-06-30). Run live Signal Gen (paper mode) for that period. Run Ultimate Backtester for same period, same strategies. Compare: Every signal timestamp, Every regime call, Every trade entry/exit price, Final P&L. Must be 100.000% identical (bit-level).

**Verification Steps:**
- [ ] Create `integration-test-full-parity.js` test file
- [ ] Test picks random date range (e.g., 2024-06-01 to 2024-06-30)
- [ ] Run live Signal Gen (paper mode) for that period
- [ ] Run Ultimate Backtester for same period, same strategies
- [ ] Both systems query from `data_bars` table
- [ ] Compare every signal timestamp → must match exactly
- [ ] Compare every regime call → must match exactly
- [ ] Compare every trade entry/exit price → must match exactly
- [ ] Compare final P&L → **Tolerance = 0.0000000000 (exact floating-point bit match required – no rounding allowed)**
- [ ] Test passes with zero divergence

**Pass Criteria:** ✅ Test file created. ✅ Test runs both systems. ✅ All comparisons pass (100% match). ✅ Zero divergence. ✅ Final P&L is bit-identical (no rounding tolerance).

**Failure Action:** Debug divergence source. Check data access, bar construction, filter logic, regime calls, execution simulation. Fix until 100% match.

---

## FINAL VERIFICATION

**Run these phases in order. Do not skip any.**

1. **Phase 2.1: First Rate Data Ingestion** (MUST BE FIRST)
   - Complete all database schema migrations
   - Implement and test ingestion pipeline
   - Verify data quality and performance

2. **Phase 2.2: Integration Verification** (After 2.1 complete)
   - Run Check 0 FIRST (Module version lockdown)
   - Run checks 1-9 individually (fix each before moving to next)
   - Run check 10 last (final smoke test)

**If any checkbox fails → DO NOT GO LIVE**

**If all pass → You now own the best systematic trading system in retail history**

---

## Implementation Notes

### Prerequisites

- ✅ SIG_GEN_BACKTEST.md implementation 100% complete
- ✅ FORECAST_ENGINE.md implementation 100% complete
- ✅ ALPHA_MINER_RESEARCH.md v1.2 (with Brutal OOS Phase 6) 100% complete
- ✅ **Phase 2.1: First Rate Data Ingestion** 100% complete
- ✅ All unit tests passing
- ✅ All integration tests passing

### Testing Strategy

1. **Complete Phase 2.1 FIRST** - Data ingestion and schema migration
2. **Run Check 0 FIRST** - Module version lockdown (MUST BE FIRST — NON-NEGOTIABLE)
3. **Run checks 1-9 individually** - Fix each before moving to next
4. **Run check 10 last** - This is the final smoke test
5. **If check 10 fails** - Go back to checks 0-9 to find divergence source
6. **Document all fixes** - Update this document with any changes made

### Common Failure Points

- **Data divergence:** Check 1 (`data_bars` table) and Check 2 (bar construction)
- **Schema mismatch:** Ensure all modules use `data_bars` (not old `data_snapshots`)
- **Logic divergence:** Check 4 (TSN filters) and Check 8 (position sizing)
- **Regime divergence:** Check 3 (Forecast Engine consumption)
- **Execution divergence:** Check 8 (slippage model)

### Success Criteria

**Phase 2.1 must be 100% complete before starting Phase 2.2.**

**All 11 checks (0-10) must pass with zero tolerance for failure. Check 0 is mandatory and must be verified first.**

**Final test (Check 10) must show 100.000% bit-level match between live and backtest.**

---

## Architecture Summary

```
Phase 2.1: Data Ingestion
├── Three-table schema (data_bars + data_snapshots + ingestion_runs)
├── First Rate Data CSV ingestion pipeline
├── BullMQ workers for scalable processing
└── Performance: 90% storage saving, 5-10x faster queries

Phase 2.2: Integration Verification
├── Module version locking
├── Single source of truth (data_bars table)
├── Bar construction parity
├── Forecast Engine consumption parity
├── TSN filter chain sharing
├── Dark Forest health metrics
├── Strategy fingerprint protection
├── Warm-up + shadow mode
├── Regime-aware execution
├── One-click research → deploy
└── Final parity smoke test
```

**Last Updated:** January 2025  
**Status:** Consolidated Implementation Plan - Ready for Phase 2.1 Execution

---

## PHASE 2.0 COMPLETION CERTIFICATE

**All Phase 2.1 and Phase 2.2 verification steps have been completed.**

- [ ] First Rate Data ingestion pipeline fully deployed and verified
- [ ] All 11 integration checks (0–10) passed with zero divergence
- [ ] Final parity smoke test achieved 100.0000000000% bit-level match
- [ ] System is now a single, unbreakable, fully deterministic organism

**Go Live Authorized:**

Name: _______________________________  
Signature: ___________________________  
Date: _______________________________  
Time: _______________________________ (EST)

**This system now operates with the same fidelity as a top-tier systematic proprietary trading desk in 2025.**
