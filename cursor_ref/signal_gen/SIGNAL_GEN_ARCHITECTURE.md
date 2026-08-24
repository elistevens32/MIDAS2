# Signal Generator Architecture Overview

**Last Updated:** December 2024  
**Version:** 1.0

## Table of Contents

1. [Overview](#overview)
2. [Core Components](#core-components)
3. [Data Flow](#data-flow)
4. [Signal Generation Process](#signal-generation-process)
5. [TSN Filters](#tsn-filters)
6. [Strategy System](#strategy-system)
7. [Deployment System](#deployment-system)
8. [Bar Caching](#bar-caching)
9. [Reproducibility](#reproducibility)

## Overview

The Signal Generator (Signal Gen) is a real-time module that watches live bars and fires when deployed strategies trigger, emitting lightweight signals to Trade Manager. It ensures **100% reproducible signals** identical to backtests.

**Strategy Sources:**
- Strategies are imported via **Strategy Passport ingestion** from external Python Alpha Miner applications
- Strategies are stored in the `strategies` table and deployed via `strategy_deployments` table
- See `docs/strategy-passport-ingestion.md` for ingestion workflow

### Key Principles

1. **Reproducibility:** Same bars + same params = same signal (always)
2. **Deterministic Indicators:** Uses `technicalindicators` library for consistent results
3. **Snapshot-Based Data:** Never uses IBKR raw bars - always uses pre-resampled data from `data_snapshots` table
4. **TSN Filters First:** Global market condition filters run BEFORE strategy logic
5. **No State Leakage:** Stateless design ensures worker restart safety

## Core Components

### 1. Signal Engine (`signal-gen/engine.js`)

The core signal generation engine that processes deployments and generates signals.

**Key Functions:**
- `processDeployment(deployment)` - Process a single deployment
- `processAllDeployments()` - Process all active deployments
- `validateSignal(signal)` - Validate signal structure
- `logSignalToDatabase(signalData)` - Log signals to database

**Process Flow:**
1. Load bars from snapshot (TIER-1 FIX #2)
2. Check position state (prevent double entries)
3. Check global trading halted flag
4. Run TSN filters (BEFORE strategy logic)
5. Run strategy logic (if TSN filters pass)
6. Validate and enrich signal
7. Log to database and enqueue to Trade Manager

### 2. Indicator Wrappers (`signal-gen/indicators/`)

Deterministic wrappers around `technicalindicators` library ensuring consistent results.

**Available Indicators:**
- `sma.js` - Simple Moving Average
- `ema.js` - Exponential Moving Average
- `rsi.js` - Relative Strength Index
- `atr.js` - Average True Range
- `adx.js` - Average Directional Index

**Key Features:**
- Consistent results across Node versions and CPU architectures
- Proper null handling for insufficient data
- Array padding to match input length

### 3. Strategy System (`signal-gen/strategies/`)

Strategy classes that extend `BaseStrategy` to generate trading signals.

**Base Strategy (`baseStrategy.js`):**
- Abstract class providing common interface
- Enforces required methods (`generateSignal()`)
- Provides max holding time enforcement
- Optional regime validation support

**Example Strategies:**
- `tripleMaRsi.js` - Triple MA + RSI strategy
- `openingRangeBreakout.js` - Opening range breakout strategy
- `meanReversionVolume.js` - Mean reversion volume strategy

**Strategy Factory (`strategyFactory.js`):**
- Dynamically loads and instantiates strategy classes
- Maps strategy names to class files
- Handles parameter passing

### 4. TSN Filters (`signal-gen/tsn/`)

Global market condition filters that block signals in dangerous conditions.

**TSN Filter Manager (`tsnManager.js`):**
- Orchestrates all TSN filters
- Runs filters in defined sequence
- Applies global and deployment-specific overrides
- Logs filter results to database

**Available Filters:**
- `adxFilter.js` - Blocks choppy markets (ADX < threshold)
- `sessionFilter.js` - Blocks opening/closing session noise
- `vixFilter.js` - Blocks extreme volatility (VIX > threshold)
- `consecutiveLossFilter.js` - Pauses after N consecutive losses
- `atrSpikeFilter.js` - Blocks/halves/pauses during ATR spikes

### 5. Bar Cache (`signal-gen/cache.js`)

Efficient bar caching system using pre-resampled data from `data_snapshots` table.

**Key Features:**
- Uses Redis for fast access
- Falls back to `data_snapshots` table if not cached
- Ensures 100% identical bars between backtest and live
- TTL-based cache expiration
- Single source of truth: `data_bars` table → `data_snapshots` table

### 6. Data Loader (`signal-gen/utils/dataLoader.js`)

Loads bars from data snapshots ensuring reproducibility.

**Key Functions:**
- `loadBarsForDeployment(deployment)` - Load bars for a deployment
- `loadBarsFromSnapshot(snapshotId)` - Load bars from specific snapshot
- `getLatestSnapshot(symbol, timeframe)` - Get latest snapshot

**Critical Enforcement:**
- ⚠️ NEVER uses IBKR raw bars directly
- Always uses pre-resampled data from `data_snapshots` table
- Validates snapshot exists before loading

### 7. Strategy Passport Ingestion (`signal-gen/strategy-passport/`)

System for importing strategies from external Python Alpha Miner applications.

**Key Components:**
- `schema.js` - JSON Schema validation
- `transformer.js` - Maps passport to MIDAS database schema
- `strategyMapper.js` - Maps passport strategy names to Signal Gen files
- `paramValidator.js` - Validates parameters against `EXPECTED_PARAMS`
- `ingester.js` - Core ingestion logic with idempotency
- `deploymentCreator.js` - Optional deployment creation

**Workflow:**
1. Validate Strategy Passport JSON schema
2. Map strategy to Signal Gen implementation file
3. Validate parameters against strategy's `EXPECTED_PARAMS`
4. Check for duplicates (by `passport_id` or DNA fingerprint)
5. Write to `strategies` table
6. Optionally create `strategy_deployments` entry

**See:** `docs/strategy-passport-ingestion.md` for complete documentation

### 8. BullMQ Jobs (`signal-gen/jobs/`)

Job processors for signal generation and monitoring.

**Signal Generation Job (`signalGenerationJob.js`):**
- BullMQ worker for processing signal generation jobs
- Handles both single deployment and batch processing
- Repeating job scheduler

**Max Holding Time Watchdog (`maxHoldingTimeWatchdog.js`):**
- Independent BullMQ job for emergency exits
- Automatically flattens positions exceeding max holding time
- Prevents "lottery ticket" trades

**Monitoring Job (`monitoringJob.js`):**
- Quality metrics calculation
- Anomaly detection
- Performance monitoring

## Data Flow

```
┌─────────────────┐
│  Data Snapshots │
│   (PostgreSQL)  │
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│   Bar Cache     │
│     (Redis)     │
└────────┬────────┘
         │
         ▼
┌─────────────────┐
│  Signal Engine  │
└────────┬────────┘
         │
         ├──► TSN Filters ──► [Blocked?] ──► Log to DB
         │
         ├──► Strategy Logic ──► Generate Signal
         │
         ▼
┌─────────────────┐
│ Signal Validation│
└────────┬────────┘
         │
         ├──► Log to Database (trade_signals table)
         │
         ▼
┌─────────────────┐
│ Trade Signal    │
│    Queue        │
│   (BullMQ)      │
└─────────────────┘
```

## Signal Generation Process

### Step-by-Step Process

1. **Load Bars**
   - Get bars from `data_snapshots` table (via Redis cache)
   - Validate bar timestamps (detect stale feeds)
   - Ensure sufficient bars for strategy

2. **Check Position State**
   - Read `current_position` from database (Trade Hub is source of truth)
   - Prevent double entries (unless pyramiding allowed)
   - Check max holding time

3. **Check Global Trading Halted**
   - Check Redis flag `midas:trading:halted`
   - Block all signals if trading halted globally

4. **Run TSN Filters** (BEFORE Strategy Logic)
   - ADX Filter (choppy market)
   - Session Filter (opening/closing noise)
   - VIX Filter (extreme volatility)
   - Consecutive Loss Filter (death spiral)
   - ATR Spike Filter (volatility explosion)
   - If ANY filter blocks → return null, log to database

5. **Run Strategy Logic** (Only if TSN filters pass)
   - Load strategy class via Strategy Factory
   - Call `generateSignal(bars, positionState)`
   - Strategy-specific regime filter (optional)
   - Generate signal with entry/stop/target prices

6. **Validate and Enrich Signal**
   - Validate signal structure (required fields)
   - Add deployment metadata
   - Calculate/enhance confidence score
   - Add bars used count

7. **Process Signal**
   - Log to `trade_signals` table
   - Enqueue to `trade-signal-queue` (BullMQ)
   - Update Prometheus metrics

## TSN Filters

TSN (Thou Shalt Not) Filters are global market condition filters that run BEFORE strategy logic.

### Filter Order

1. **ADX Filter** - Blocks choppy markets (ADX < 23)
2. **Session Filter** - Blocks first/last 15 minutes of session
3. **VIX Filter** - Blocks extreme volatility (VIX > 35)
4. **Consecutive Loss Filter** - Pauses after 3 consecutive losses
5. **ATR Spike Filter** - Blocks/halves/pauses during ATR spikes

### Configuration

TSN filters are configured in `signal-gen/config/config.json`:

```json
{
  "tsnFilters": {
    "adx": {
      "minAdxGlobal": 20,
      "defaultThreshold": 23
    },
    "session": {
      "skipFirstMins": 15,
      "skipLastMins": 15,
      "sessionStart": "09:45",
      "sessionEnd": "15:30",
      "timezone": "America/New_York"
    },
    "vix": {
      "maxVix": 35,
      "gapThreshold": 0.02
    },
    "consecutiveLoss": {
      "maxLosses": 3,
      "pauseHours": 24
    },
    "atrSpike": {
      "maxAtrRatio": 2.0,
      "lookbackDays": 20,
      "action": "BLOCK"
    }
  }
}
```

### Per-Deployment Overrides

Deployments can override global TSN config via `strategy_deployments.tsn_overrides` JSONB column:

```json
{
  "adx": { "defaultThreshold": 25 },
  "session": { "skipFirstMins": 20 }
}
```

## Strategy System

### Base Strategy Interface

All strategies must extend `BaseStrategy` and implement:

```javascript
class MyStrategy extends BaseStrategy {
  generateSignal(bars, positionState) {
    // bars: Array of bar objects
    // positionState: { currentPosition, barsSinceEntry }
    // Returns: Signal object or null
  }
  
  // Optional: Strategy-specific regime filter
  isRegimeValid(bars) {
    // Return true if market regime is valid for this strategy
    return true; // Default: all regimes valid
  }
}
```

### Signal Object Structure

```javascript
{
  direction: 'long' | 'short' | 'flat',
  entryPrice: number,        // Limit price (never market!)
  entryType: 'limit',
  stopPrice: number,
  targetPrice: number,
  confidence: number,         // 0-100
  timestamp: number,         // Unix ms
  barTime: string,          // ISO string
  reason: string,           // Human-readable reason
  regime?: string,          // Optional: market regime
  signalType?: string       // Optional: ENTRY_LONG, ENTRY_SHORT, etc.
}
```

### Required Signal Fields

- `deploymentId` - Added automatically
- `strategyId` - Added automatically
- `symbol` - Added automatically
- `direction` - Required
- `entryPrice` - Required
- `stopPrice` or `stopTicks` - Required
- `entryType` - Required (must be 'limit')
- `confidence` - Required (0-100)
- `timestamp` - Required
- `barTime` - Required
- `reason` - Required

## Deployment System

### Deployment Lifecycle

1. **Create Deployment**
   - Insert into `strategy_deployments` table
   - Assign `snapshot_id` from `data_snapshots` table
   - Set `active = true`

2. **Initialize Deployment**
   - Warm up bar cache
   - Assign snapshot
   - Schedule BullMQ repeating job

3. **Process Deployment**
   - Load bars from snapshot
   - Run TSN filters
   - Run strategy logic
   - Generate and log signal

4. **Pause/Resume Deployment**
   - Set `paused_until` timestamp
   - Update Redis pause flag
   - Skip processing while paused

### Deployment Fields

**Required Fields:**
- `name` - Deployment name
- `strategy_name` - Strategy class name
- `symbol` - Trading symbol (e.g., 'ES', 'NQ')
- `timeframe` - Timeframe (e.g., '5m', '15m', '1h')
- `parameters` - JSON parameters for strategy
- `active` - Boolean flag

**Signal Gen Specific Fields:**
- `snapshot_id` - Reference to `data_snapshots` table
- `current_position` - Current position ('long', 'short', 'flat')
- `consecutive_losses` - Count of consecutive losses
- `last_loss_time` - Timestamp of last loss
- `paused_until` - Timestamp when pause expires
- `tsn_overrides` - JSONB column for TSN filter overrides

## Bar Caching

### Cache Strategy

1. **Primary:** Redis cache (`signal-gen:bars:{symbol}:{timeframe}`)
2. **Fallback:** Load from `data_snapshots` table
3. **TTL:** Configurable (default: 60 minutes)

### Cache Key Format

```
signal-gen:bars:{symbol}:{timeframe}
```

Example: `signal-gen:bars:ES:5m`

### Cache Update

When new bar arrives:
1. Load existing bars from cache
2. Append new bar
3. Update cache with TTL
4. Update `data_snapshots` table

## Reproducibility

### Guarantees

1. **Same Bars:** Always uses `data_snapshots` table (pre-resampled)
2. **Same Indicators:** Uses `technicalindicators` library (deterministic)
3. **Same Strategy:** Stateless strategy classes
4. **Same Params:** Parameters stored in database

### Testing

Reproducibility is verified by:
- Same bars + same params = same signal (always)
- Results consistent across multiple runs
- No state leakage between instances
- Works with different bar counts
- No floating-point surprises

## Database Tables

### `strategy_deployments`

Stores deployment configurations and state.

**Key Columns:**
- `id` - Primary key
- `name` - Deployment name
- `strategy_name` - Strategy class name
- `symbol` - Trading symbol
- `timeframe` - Timeframe
- `parameters` - JSON parameters
- `active` - Active flag
- `snapshot_id` - Reference to data_snapshots
- `current_position` - Current position state
- `consecutive_losses` - Consecutive loss count
- `paused_until` - Pause expiration timestamp
- `tsn_overrides` - JSONB TSN filter overrides

### `trade_signals`

Stores all generated signals (both filled and blocked).

**Key Columns:**
- `signal_id` - Unique signal ID (UUID)
- `deployment_id` - Deployment ID
- `strategy_id` - Strategy ID
- `symbol` - Trading symbol
- `signal_type` - Signal type (ENTRY_LONG, ENTRY_SHORT, etc.)
- `direction` - Direction (long, short, flat)
- `entry_price` - Entry price
- `stop_price` - Stop price
- `target_price` - Target price
- `confidence` - Confidence score (0-100)
- `reason` - Human-readable reason
- `blocked_by_tsn` - Boolean flag
- `tsn_filter_name` - Which TSN filter blocked (if blocked)
- `position_state` - Position state at signal time
- `bars_since_entry` - Bars since entry
- `created_at` - Timestamp
- `status` - Signal status

### `tsn_filter_results`

Stores TSN filter check results for auditing.

**Key Columns:**
- `id` - Primary key
- `deployment_id` - Deployment ID
- `signal_id` - Signal ID (if available)
- `filter_name` - Filter name (ADX, SESSION, VIX, etc.)
- `blocked` - Boolean flag
- `reason` - Reason for blocking/passing
- `filter_value` - Filter value (ADX, VIX, ATR ratio, etc.)
- `threshold_value` - Threshold that triggered block
- `action_taken` - Action taken (BLOCKED, PAUSED, HALVED_SIZE)
- `created_at` - Timestamp

### `tsn_filter_state`

Stores persistent state for TSN filters (e.g., consecutive losses).

**Key Columns:**
- `id` - Primary key
- `deployment_id` - Deployment ID
- `filter_name` - Filter name
- `state_data` - JSONB state data
- `updated_at` - Last update timestamp

### `data_snapshots`

Stores pre-resampled bar data snapshots.

**Key Columns:**
- `id` - Primary key
- `symbol` - Trading symbol
- `timeframe` - Timeframe
- `redis_key` - Redis key where bars are stored
- `bar_count` - Number of bars
- `from_date` - Start date
- `to_date` - End date
- `data_hash` - Hash of data for validation
- `created_at` - Creation timestamp

## Configuration

### Configuration File

`signal-gen/config/config.json`

**Key Sections:**
- `tsnFilters` - TSN filter configuration
- `cache` - Cache configuration (TTL, default lookback)
- `strategy` - Strategy configuration (min bars required)
- `position` - Position configuration (default max bars)

### Configuration Loader

`signal-gen/config/configLoader.js`

- Loads configuration from `config.json`
- Supports hot-reloading in development
- Validates configuration structure
- Provides helper functions for accessing config

## Monitoring

### Prometheus Metrics

**Available Metrics:**
- `midas_signals_emitted_total` - Total signals emitted
- `midas_signals_blocked_total` - Total signals blocked by TSN filters
- `midas_active_deployments` - Current active deployments
- `midas_trading_halted` - Trading halted flag

### Quality Metrics

**Calculated Metrics:**
- Signal fill rate
- Average confidence score
- Win rate
- TSN filter block rate
- Anomaly detection

## Error Handling

### Error Types

1. **Data Errors:** Missing snapshot, empty bars, stale bars
2. **Validation Errors:** Invalid signal structure, missing fields
3. **Strategy Errors:** Strategy logic errors (caught and logged)
4. **TSN Filter Errors:** Filter errors (fail open - don't block)

### Error Handling Strategy

- **Non-blocking:** Logging failures don't stop signal generation
- **Graceful degradation:** Missing data returns null (no signal)
- **Error logging:** All errors logged to database and logger
- **Continue processing:** One deployment failure doesn't stop others

## Best Practices

1. **Always use snapshots:** Never use IBKR raw bars
2. **TSN filters first:** Run filters before strategy logic
3. **Validate signals:** Always validate signal structure
4. **Log everything:** Log all signals (filled and blocked)
5. **Stateless strategies:** Don't store state in strategy classes
6. **Use deterministic indicators:** Always use indicator wrappers
7. **Handle edge cases:** Empty bars, insufficient data, etc.

## Troubleshooting

### Common Issues

1. **No signals generated:**
   - Check TSN filters (may be blocking)
   - Check position state (may already be in position)
   - Check bar count (may be insufficient)
   - Check deployment active flag

2. **Signals inconsistent:**
   - Verify using same snapshot
   - Check for state leakage
   - Verify indicator calculations

3. **Performance issues:**
   - Check Redis cache hit rate
   - Check bar count (reduce if too high)
   - Check number of concurrent deployments

4. **Database errors:**
   - Check database connection
   - Verify table structure
   - Check for missing columns

## Next Steps

For more information, see:
- [Strategy Development Guide](./SIGNAL_GEN_STRATEGY_DEVELOPMENT.md)
- [API Documentation](./SIGNAL_GEN_API.md)
- [Troubleshooting Guide](./SIGNAL_GEN_TROUBLESHOOTING.md)

