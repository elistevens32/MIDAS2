# Python to MIDAS Strategy Porting Guide

**Status:** ✅ Complete  
**Last Updated:** December 2024  
**Version:** 1.0  
**Purpose:** Complete guide for porting strategies from Python Alpha Miner to MIDAS Signal Gen

---

## Table of Contents

1. [Overview](#overview)
2. [Strategy Passport Format](#strategy-passport-format)
3. [Strategy Naming Conventions](#strategy-naming-conventions)
4. [Parameter Mapping](#parameter-mapping)
5. [Required vs Optional Fields](#required-vs-optional-fields)
6. [Slippage Model Expectations](#slippage-model-expectations)
7. [Example: Complete Passport + Strategy Pair](#example-complete-passport--strategy-pair)
8. [Common Porting Pitfalls](#common-porting-pitfalls)
9. [Ingestion Workflow](#ingestion-workflow)
10. [Troubleshooting](#troubleshooting)

---

## Overview

The Python Alpha Miner discovers profitable trading strategies and exports them as **Strategy Passport** JSON files. MIDAS ingests these passports and recreates the strategies in Signal Gen for live trading via IBKR.

**Key Principle:** The Strategy Passport must exactly match what Signal Gen expects. Any mismatch will cause ingestion to fail with clear error messages.

**Architecture Flow:**
```
Python Alpha Miner → Strategy Passport JSON → MIDAS Ingestion → Strategy Registry → Signal Gen → Live Trading
```

---

## Strategy Passport Format

### JSON Schema

The Strategy Passport uses JSON Schema v1.0. See `docs/strategy-passport-schema.json` for the complete schema definition.

### Complete Example

```json
{
  "json_schema_version": "1.0",
  "strategy_id": "triple-ma-rsi-es-5min-20251216-v42",
  "strategy_name": "triple-ma-rsi",
  "symbol": "ES",
  "timeframe": "5min",
  "parameters": {
    "fast_ma": 12,
    "mid_ma": 50,
    "slow_ma": 150,
    "rsi_period": 14,
    "rsi_oversold": 30,
    "rsi_overbought": 70
  },
  "rules_description": "Long on triple MA alignment (fast > mid > slow) + RSI crosses above oversold threshold. Exit on RSI crosses below overbought OR reverse crossover (fast < mid or mid < slow).",
  "data_range": {
    "full": "2007-01-01 to 2025-12-15",
    "is_period": "2007-01-01 to 2020-12-31",
    "oos_period": "2021-01-01 to 2025-12-15"
  },
  "validation_summary": {
    "two_stage_enforced": true,
    "dark_forest_computed_on_oos_only": true,
    "brutal_oos_windows": 6,
    "brutal_oos_passed": true,
    "regime_filter_applied": true,
    "regime_performance_breakdown": {
      "trending": {
        "sharpe": 2.1,
        "half_life_months": 18
      },
      "ranging": {
        "sharpe": 1.4,
        "half_life_months": 8
      },
      "high_vol": {
        "sharpe": 0.9,
        "half_life_months": 4
      }
    },
    "slippage_model": "bar_vwap_microprice",
    "slippage_degradation_pct": 12.4
  },
  "key_metrics": {
    "sharpe": 2.45,
    "darkforest_score": 78.3,
    "half_life_months": 14,
    "total_trades_oos": 1842,
    "win_rate_oos": 58.2,
    "profit_factor_oos": 1.82
  },
  "research_notes": "Strong trending performance; filtered high-vol periods. Manual Node.js verification recommended."
}
```

### Key Fields Explained

- **`json_schema_version`**: Schema version (must be "1.0" or higher)
- **`strategy_id`**: Unique identifier (format: `{strategy_name}-{symbol}-{timeframe}-{date}-v{version}`)
- **`strategy_name`**: Strategy name used for file mapping (e.g., "triple-ma-rsi")
- **`symbol`**: Trading symbol (e.g., "ES", "NQ", "CL", "GC")
- **`timeframe`**: Bar timeframe (e.g., "1min", "5min", "30min", "1hour", "daily")
- **`parameters`**: Strategy parameters (must match Signal Gen strategy class)
- **`validation_summary`**: Complete validation audit trail
- **`key_metrics`**: Performance metrics (OOS period only)
- **`data_range`**: IS/OOS period definitions

---

## Strategy Naming Conventions

### Strategy File Mapping

MIDAS uses a **strategy file mapping** to connect passport strategy names to JavaScript strategy files.

**Mapping Format:**
- Python strategy name: `triple-ma-rsi` (from `strategy_name` field)
- JavaScript file: `tripleMaRsi.js` (camelCase, in `signal-gen/strategies/`)

**Mapping Configuration:**
The mapping is defined in `config/strategy-mapping.yaml` (or database table `strategy_file_mappings`):

```yaml
strategy_mappings:
  triple-ma-rsi:
    strategy_file: "tripleMaRsi.js"
    parameter_mapping: "snake_case"  # or "camelCase"
  mean-reversion-bollinger:
    strategy_file: "bollingerMeanReversion.js"
```

**Naming Rules:**
1. Python uses **snake_case**: `triple-ma-rsi`, `mean-reversion-bollinger`
2. JavaScript uses **camelCase**: `tripleMaRsi.js`, `bollingerMeanReversion.js`
3. Strategy file must exist in `signal-gen/strategies/` directory
4. Strategy file must export a class that extends `BaseStrategy`

**Validation:**
- Ingestion validates that the strategy file exists
- Ingestion validates that the class extends `BaseStrategy`
- Ingestion validates that the class is instantiable

---

## Parameter Mapping

### Parameter Name Conventions

**Preferred Approach:** Maintain Python naming (snake_case) in JavaScript strategies for consistency.

**Example:**
- Python Passport: `"fast_ma": 12`
- JavaScript Strategy: `params.fast_ma` (not `params.fastMa`)

**Alternative:** If transformation is needed, use camelCase:
- Python Passport: `"fast_ma": 12`
- JavaScript Strategy: `params.fastMa` (requires mapping config)

### Parameter Schema Validation

Each JavaScript strategy file can export `EXPECTED_PARAMS` to validate parameters:

```javascript
// signal-gen/strategies/tripleMaRsi.js
class TripleMaRsi extends BaseStrategy {
  static EXPECTED_PARAMS = {
    fast_ma: { type: 'number', min: 5, max: 50 },
    mid_ma: { type: 'number', min: 20, max: 100 },
    slow_ma: { type: 'number', min: 100, max: 300 },
    rsi_period: { type: 'number', min: 9, max: 21 },
    rsi_oversold: { type: 'number', min: 20, max: 40 },
    rsi_overbought: { type: 'number', min: 60, max: 80 }
  };
  
  constructor(params = {}) {
    super(params);
    this.params = {
      fast_ma: params.fast_ma || 20,
      mid_ma: params.mid_ma || 50,
      slow_ma: params.slow_ma || 200,
      // ...
    };
  }
}
```

**Validation Rules:**
- All required parameters must be present
- Parameter types must match (number, string, boolean)
- Parameter values must be within min/max ranges
- Unknown parameters generate warnings (not errors) for forward compatibility

---

## Required vs Optional Fields

### Required Fields (MUST be present)

These fields will cause ingestion to **fail** if missing:

1. **`json_schema_version`** - Must be "1.0" or higher
2. **`strategy_id`** - Unique identifier
3. **`strategy_name`** - Strategy name for file mapping
4. **`symbol`** - Trading symbol (must exist in `data_snapshots`)
5. **`timeframe`** - Bar timeframe (must exist in `data_snapshots` for symbol)
6. **`parameters`** - Strategy parameters object (must have at least one key)
7. **`validation_summary`** - Validation metadata
   - `two_stage_enforced` - Must be `true`
   - `slippage_model` - Must be "bar_vwap_microprice" or "microprice"
8. **`key_metrics`** - Performance metrics
   - `sharpe` - Must be a number
   - `darkforest_score` - Must be a number (0-100)
   - `half_life_months` - Must be a number
   - `total_trades_oos` - Must be a number
   - `win_rate_oos` - Must be a number
   - `profit_factor_oos` - Must be a number

### Optional Fields (with defaults)

These fields are optional but recommended:

1. **`rules_description`** - Human-readable entry/exit logic (recommended)
2. **`regime_performance_breakdown`** - Regime-specific performance metrics
3. **`research_notes`** - Additional notes from Python Alpha Miner
4. **`data_range`** - IS/OOS period definitions (optional, but recommended)

---

## Slippage Model Expectations

### Required Slippage Model

The `validation_summary.slippage_model` field **MUST** be one of:
- `"bar_vwap_microprice"` (preferred)
- `"microprice"` (alternative)

**Why This Matters:**
- MIDAS validates slippage model during ingestion
- Ensures consistency between Python backtest and live trading
- Prevents strategies with unrealistic slippage assumptions

**Validation:**
- Ingestion will **reject** passports with missing or invalid `slippage_model`
- Error message: `"Field 'slippage_model' is required and must be 'bar_vwap_microprice' or 'microprice'"`

### Slippage Degradation

The `validation_summary.slippage_degradation_pct` field stores the Sharpe ratio degradation due to slippage:
- Example: `12.4` means Sharpe degraded by 12.4% with slippage
- Stored in `strategies.slippage_sharpe_degradation` column
- Used for strategy ranking and selection

---

## Example: Complete Passport + Strategy Pair

### Strategy Passport JSON

**File:** `docs/templates/example-passport-and-strategy/example-strategy-passport.json`

```json
{
  "json_schema_version": "1.0",
  "strategy_id": "triple-ma-rsi-es-5min-20251216-v42",
  "strategy_name": "triple-ma-rsi",
  "symbol": "ES",
  "timeframe": "5min",
  "parameters": {
    "fast_ma": 12,
    "mid_ma": 50,
    "slow_ma": 150,
    "rsi_period": 14,
    "rsi_oversold": 30,
    "rsi_overbought": 70
  },
  "rules_description": "Long on triple MA alignment (fast > mid > slow) + RSI crosses above oversold threshold. Exit on RSI crosses below overbought OR reverse crossover (fast < mid or mid < slow).",
  "data_range": {
    "full": "2007-01-01 to 2025-12-15",
    "is_period": "2007-01-01 to 2020-12-31",
    "oos_period": "2021-01-01 to 2025-12-15"
  },
  "validation_summary": {
    "two_stage_enforced": true,
    "dark_forest_computed_on_oos_only": true,
    "brutal_oos_windows": 6,
    "brutal_oos_passed": true,
    "regime_filter_applied": true,
    "slippage_model": "bar_vwap_microprice",
    "slippage_degradation_pct": 12.4
  },
  "key_metrics": {
    "sharpe": 2.45,
    "darkforest_score": 78.3,
    "half_life_months": 14,
    "total_trades_oos": 1842,
    "win_rate_oos": 58.2,
    "profit_factor_oos": 1.82
  },
  "research_notes": "Strong trending performance; filtered high-vol periods."
}
```

### Matching JavaScript Strategy File

**File:** `docs/templates/example-passport-and-strategy/exampleTripleMaRsi.js`

```javascript
/**
 * Triple MA + RSI Strategy
 * 
 * This strategy matches the Strategy Passport: triple-ma-rsi-es-5min-20251216-v42
 * 
 * Parameters (from passport):
 * - fast_ma: 12
 * - mid_ma: 50
 * - slow_ma: 150
 * - rsi_period: 14
 * - rsi_oversold: 30
 * - rsi_overbought: 70
 */

const BaseStrategy = require('../../signal-gen/strategies/baseStrategy');
const { sma, rsi, atr } = require('../../signal-gen/indicators');

class TripleMaRsi extends BaseStrategy {
  static EXPECTED_PARAMS = {
    fast_ma: { type: 'number', min: 5, max: 50 },
    mid_ma: { type: 'number', min: 20, max: 100 },
    slow_ma: { type: 'number', min: 100, max: 300 },
    rsi_period: { type: 'number', min: 9, max: 21 },
    rsi_oversold: { type: 'number', min: 20, max: 40 },
    rsi_overbought: { type: 'number', min: 60, max: 80 }
  };

  constructor(params = {}) {
    super(params);
    
    // Parameters match passport exactly (snake_case)
    this.params = {
      fast_ma: params.fast_ma || 20,
      mid_ma: params.mid_ma || 50,
      slow_ma: params.slow_ma || 200,
      rsi_period: params.rsi_period || 14,
      rsi_oversold: params.rsi_oversold || 30,
      rsi_overbought: params.rsi_overbought || 70,
      atrMult: params.atrMult || 2,
      rr: params.rr || 2
    };
  }

  generateSignal(bars, positionState) {
    // Implementation matches passport rules_description:
    // "Long on triple MA alignment (fast > mid > slow) + RSI crosses above oversold threshold"
    
    if (bars.length < 300) return null;

    const close = bars.map(b => b.close);
    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);

    const fastSma = sma.calculate(close, this.params.fast_ma);
    const midSma = sma.calculate(close, this.params.mid_ma);
    const slowSma = sma.calculate(close, this.params.slow_ma);
    const rsiValues = rsi.calculate(close, this.params.rsi_period);
    const atrValues = atr.calculate(high, low, close, 14);

    if (!fastSma || !rsiValues || !atrValues) return null;

    const i = bars.length - 1;
    const latestBar = bars[i];
    const latestFast = fastSma[fastSma.length - 1];
    const latestMid = midSma[midSma.length - 1];
    const latestSlow = slowSma[slowSma.length - 1];
    const latestRsi = rsiValues[rsiValues.length - 1];
    const latestAtr = atrValues[atrValues.length - 1];

    // Triple MA alignment: fast > mid > slow
    const inUptrend = latestFast > latestMid && latestMid > latestSlow;
    
    // RSI crosses above oversold
    const prevRsi = rsiValues[rsiValues.length - 2];
    const rsiCrossedAboveOversold = prevRsi <= this.params.rsi_oversold && latestRsi > this.params.rsi_oversold;

    // ENTRY_LONG: Triple MA alignment + RSI crossed above oversold
    if (inUptrend && rsiCrossedAboveOversold) {
      const entryPrice = latestBar.close * 1.0005;
      const stopPrice = latestBar.close - latestAtr * this.params.atrMult;
      const targetPrice = latestBar.close + latestAtr * this.params.atrMult * this.params.rr;

      return {
        direction: 'long',
        entryPrice,
        entryType: 'limit',
        stopPrice,
        targetPrice,
        confidence: Math.max(50, 100 - latestRsi),
        timestamp: latestBar.timestamp || Date.now(),
        barTime: new Date(latestBar.timestamp || Date.now()).toISOString(),
        reason: `Triple MA alignment + RSI ${latestRsi.toFixed(2)} crossed above ${this.params.rsi_oversold}`,
        regime: 'trending'
      };
    }

    // EXIT: RSI crosses below overbought OR reverse crossover
    if (positionState.currentPosition === 'long') {
      const rsiCrossedBelowOverbought = prevRsi >= this.params.rsi_overbought && latestRsi < this.params.rsi_overbought;
      const reverseCrossover = latestFast < latestMid || latestMid < latestSlow;
      
      if (rsiCrossedBelowOverbought || reverseCrossover) {
        return {
          direction: 'flat',
          entryType: 'market',
          reason: rsiCrossedBelowOverbought 
            ? `RSI ${latestRsi.toFixed(2)} crossed below ${this.params.rsi_overbought}`
            : 'Reverse MA crossover',
          timestamp: latestBar.timestamp || Date.now(),
          barTime: new Date(latestBar.timestamp || Date.now()).toISOString()
        };
      }
    }

    return null;
  }
}

module.exports = TripleMaRsi;
```

**Key Matching Points:**
1. ✅ Strategy name: `triple-ma-rsi` → `TripleMaRsi.js`
2. ✅ Parameters match exactly: `fast_ma`, `mid_ma`, `slow_ma`, `rsi_period`, `rsi_oversold`, `rsi_overbought`
3. ✅ Logic matches `rules_description`: Triple MA alignment + RSI crossover
4. ✅ `EXPECTED_PARAMS` validates parameter ranges
5. ✅ Extends `BaseStrategy` correctly

---

## Common Porting Pitfalls

### 1. Indicator Precision Differences

**Problem:** Python and JavaScript may calculate indicators differently due to floating-point precision.

**Solution:**
- Use the same indicator library (e.g., `technicalindicators` npm package)
- Document any known differences
- Test signal fidelity (>98% trade match required)

**Example:**
```javascript
// Use technicalindicators package for consistency
const { sma, rsi } = require('technicalindicators');
// NOT: Custom implementations that may differ from Python
```

### 2. Slippage Modeling Mismatch

**Problem:** Python uses `bar_vwap_microprice`, but Signal Gen might use different slippage model.

**Solution:**
- Ensure `validation_summary.slippage_model` is "bar_vwap_microprice" or "microprice"
- Validate during ingestion
- Document slippage model expectations

**Error Example:**
```
Field 'slippage_model' is required and must be 'bar_vwap_microprice' or 'microprice'
```

### 3. Bar Construction Differences

**Problem:** Python vs MIDAS bar timestamps may differ, causing signal timing mismatches.

**Solution:**
- Ensure consistent bar timestamps
- Validate during signal fidelity test
- Use same bar construction logic (from `data_bars` table)

**Validation:**
- Signal fidelity test requires >98% trade match
- Entry/exit times within 1 bar tolerance
- Entry/exit prices within tick tolerance

### 4. Parameter Name Mismatches

**Problem:** Python uses `snake_case` (e.g., `fast_ma`), JavaScript might expect `camelCase` (e.g., `fastMa`).

**Solution:**
- **Preferred:** Maintain Python naming (snake_case) in JavaScript
- Use strategy mapping config if transformation needed
- Validate parameters against `EXPECTED_PARAMS` during ingestion

**Error Example:**
```
Strategy 'triple-ma-rsi' expects parameter 'fastMa' but passport has 'fast_ma'
```

### 5. Strategy File Not Found

**Problem:** Passport references strategy file that doesn't exist in `signal-gen/strategies/`.

**Solution:**
- Validate strategy file exists during ingestion
- Use strategy mapping config to map passport names to files
- Provide clear error messages

**Error Example:**
```
No matching strategy implementation found for 'triple-ma-rsi'. 
Expected file: signal-gen/strategies/tripleMaRsi.js
```

### 6. Symbol/Timeframe Not Available

**Problem:** Passport references symbol/timeframe combination not in `data_snapshots`.

**Solution:**
- Validate against `data_snapshots` table during ingestion
- Query: `SELECT COUNT(*) FROM data_snapshots WHERE symbol = $1 AND timeframe = $2`
- Provide helpful error with available combinations

**Error Example:**
```
Symbol 'XYZ' with timeframe '1hour' not found in data_snapshots. 
Available combinations: ES (5min, 15min, 1hour), NQ (5min, 15min), ...
```

### 7. Parameter Drift (Future Risk)

**Problem:** Python Alpha Miner adds new parameters not supported in JavaScript strategies.

**Solution:**
- Use `EXPECTED_PARAMS` to validate parameters
- Unknown parameters generate warnings (not errors) for forward compatibility
- Missing required parameters cause errors

**Warning Example:**
```
Warning: Passport has parameter 'new_param' not in EXPECTED_PARAMS. 
This parameter will be ignored.
```

---

## Ingestion Workflow

### Step 1: Export Strategy Passport from Python Alpha Miner

The Python Alpha Miner exports Strategy Passport JSON files to:
- Location: `outputs/{run_date}/strategies/`
- Format: `{strategy_id}.json`
- Example: `triple-ma-rsi-es-5min-20251216-v42.json`

### Step 2: Validate Strategy File Exists

Before ingestion, ensure the matching JavaScript strategy file exists:
- Check `signal-gen/strategies/` directory
- Verify file name matches strategy mapping config
- Verify class extends `BaseStrategy`

### Step 3: Ingest Strategy Passport

**Via API:**
```bash
POST /api/signal-gen/strategy-passport/ingest
Content-Type: application/json

{
  "passport": { ... } // Strategy Passport JSON
}
```

**Via CLI:**
```bash
node scripts/ingest-passport.js triple-ma-rsi-es-5min-20251216-v42.json
```

**Via UI:**
- Navigate to `/signal-gen/strategy-passport` (or `/strategies/import-passport`)
- Upload passport JSON file or paste JSON directly
- Review validation results
- Click "Ingest" to complete

### Step 4: Verify Ingestion

Check that strategy was written to `strategies` table:
- `passport_id` matches `strategy_id` from passport
- `raw_passport_json` contains full passport
- `status` is 'draft' (default)
- All metrics populated correctly

### Step 5: Create Deployment (Optional)

After ingestion, optionally create a deployment:
- Via API: `POST /api/signal-gen/strategy-passport/:strategyId/create-deployment`
- Via UI: Click "Create Deployment" button
- Deployment links to strategy and can be activated for live trading

---

## Troubleshooting

### Ingestion Fails: "Missing required field"

**Problem:** Passport is missing a required field.

**Solution:**
- Check `docs/strategy-passport-schema.json` for required fields
- Use validation endpoint: `POST /api/signal-gen/strategy-passport/validate`
- Review error message for specific missing field

### Ingestion Fails: "Strategy file not found"

**Problem:** JavaScript strategy file doesn't exist or name doesn't match.

**Solution:**
1. Check strategy mapping config: `config/strategy-mapping.yaml`
2. Verify file exists: `signal-gen/strategies/{strategyFile}.js`
3. Verify file name matches mapping (camelCase vs snake_case)

### Ingestion Fails: "Parameter mismatch"

**Problem:** Passport parameters don't match `EXPECTED_PARAMS`.

**Solution:**
1. Check `EXPECTED_PARAMS` in JavaScript strategy file
2. Verify parameter names match (snake_case vs camelCase)
3. Verify parameter values are within min/max ranges
4. Update strategy file or passport to match

### Ingestion Fails: "Symbol/timeframe not found"

**Problem:** Symbol/timeframe combination not in `data_snapshots`.

**Solution:**
1. Query `data_snapshots` table for available combinations
2. Ensure data ingestion has run for this symbol/timeframe
3. Update passport to use available symbol/timeframe

### Signals Don't Match Python Backtest

**Problem:** MIDAS signals differ from Python backtest results.

**Solution:**
1. **Check indicator precision:** Use same indicator library
2. **Check bar timestamps:** Ensure consistent bar construction
3. **Check parameter values:** Verify exact match
4. **Check logic implementation:** Compare JavaScript to Python logic
5. **Run signal fidelity test:** Should achieve >98% trade match

### Strategy Not Generating Signals

**Problem:** Strategy ingested successfully but not generating signals.

**Solution:**
1. Check deployment is active: `strategy_deployments.active = true`
2. Check data availability: Ensure bars are being ingested
3. Check regime filter: Verify `isRegimeValid()` returns true
4. Check minimum bars: Ensure enough historical bars available
5. Review logs: Check Signal Gen logs for errors

---

## Additional Resources

- **Strategy Passport Schema:** `docs/strategy-passport-schema.json`
- **Example Passport + Strategy:** `docs/templates/example-passport-and-strategy/`
- **Strategy Passport Ingestion API:** See `routes/signal-gen.js` for API endpoints
- **Signal Gen Architecture:** See `cursor_ref/signal_gen/SIGNAL_GEN_ARCHITECTURE.md`
- **Base Strategy Class:** `signal-gen/strategies/baseStrategy.js`

---

## Quick Reference Checklist

Before ingesting a Strategy Passport, verify:

- [ ] `json_schema_version` is "1.0" or higher
- [ ] `strategy_id` follows format: `{strategy_name}-{symbol}-{timeframe}-{date}-v{version}`
- [ ] `strategy_name` matches entry in strategy mapping config
- [ ] `symbol` exists in `data_snapshots` table
- [ ] `timeframe` exists in `data_snapshots` for this symbol
- [ ] `parameters` object has all required parameters
- [ ] `validation_summary.slippage_model` is "bar_vwap_microprice" or "microprice"
- [ ] `validation_summary.two_stage_enforced` is `true`
- [ ] `key_metrics` has all required numeric fields
- [ ] JavaScript strategy file exists in `signal-gen/strategies/`
- [ ] JavaScript strategy class extends `BaseStrategy`
- [ ] Parameters match `EXPECTED_PARAMS` (if defined)
- [ ] Parameter names match (snake_case preferred)

---

**Document Status:** Complete  
**Last Updated:** December 2024  
**Related Documents:**
- `cursor_ref/ALPHA_MINER_REMOVAL_REFACTOR.md` - Removal plan
- `cursor_ref/MIDAS_UPDATES_DEC.md` - Ingestion implementation plan
- `docs/strategy-passport-schema.json` - JSON Schema definition
