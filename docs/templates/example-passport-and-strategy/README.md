# Example Strategy Passport and Strategy File

**Status:** ✅ Complete  
**Purpose:** Template directory for Strategy Passport examples

---

## Purpose

This directory contains example Strategy Passport JSON files and their matching JavaScript strategy files to demonstrate how to port strategies from Python Alpha Miner to MIDAS Signal Gen.

---

## Contents

1. **`example-strategy-passport.json`** - Complete example Strategy Passport JSON file
2. **`exampleTripleMaRsi.js`** - Matching JavaScript strategy file for Signal Gen
3. **`README.md`** - This file with explanation and porting guide

---

## How They Match

### Strategy Passport (`example-strategy-passport.json`)

**Key Fields:**
- `strategy_id`: `"triple-ma-rsi-es-5min-20251216-v42"`
- `strategy_name`: `"triple-ma-rsi"` → Maps to JavaScript file `tripleMaRsi.js`
- `symbol`: `"ES"` (E-mini S&P 500)
- `timeframe`: `"5min"` (5-minute bars)
- `parameters`: Strategy parameters in snake_case

### JavaScript Strategy (`exampleTripleMaRsi.js`)

**Key Matching Points:**
1. ✅ **File Name:** `triple-ma-rsi` → `tripleMaRsi.js` (camelCase conversion)
2. ✅ **Class Name:** `TripleMaRsi` (matches file name)
3. ✅ **Parameters:** Exact match with passport (snake_case: `fast_ma`, `mid_ma`, etc.)
4. ✅ **Logic:** Matches `rules_description` from passport
5. ✅ **EXPECTED_PARAMS:** Validates parameter ranges

**Location:** This file should be placed in `signal-gen/strategies/tripleMaRsi.js` for actual use.

---

## Step-by-Step Ingestion Process

### 1. Verify Strategy File Exists

Before ingestion, ensure the JavaScript strategy file exists:
```bash
ls signal-gen/strategies/tripleMaRsi.js
```

### 2. Verify Strategy Mapping

Check that strategy mapping config includes:
```yaml
strategy_mappings:
  triple-ma-rsi:
    strategy_file: "tripleMaRsi.js"
    parameter_mapping: "snake_case"
```

### 3. Validate Passport

Use validation endpoint to check passport before ingestion:
```bash
curl -X POST http://localhost:3000/api/signal-gen/strategy-passport/validate \
  -H "Content-Type: application/json" \
  -d @example-strategy-passport.json
```

### 4. Ingest Passport

**Via API:**
```bash
curl -X POST http://localhost:3000/api/signal-gen/strategy-passport/ingest \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -d @example-strategy-passport.json
```

**Via CLI:**
```bash
node scripts/ingest-passport.js example-strategy-passport.json
```

**Via UI:**
- Navigate to `/strategies/import-passport`
- Upload `example-strategy-passport.json`
- Review validation results
- Click "Ingest"

### 5. Verify Ingestion

Check database:
```sql
SELECT id, name, passport_id, status, sharpe, darkforest_score 
FROM strategies 
WHERE passport_id = 'triple-ma-rsi-es-5min-20251216-v42';
```

### 6. Create Deployment (Optional)

After ingestion, create deployment:
```bash
curl -X POST http://localhost:3000/api/signal-gen/strategy-passport/{strategyId}/create-deployment \
  -H "Authorization: Bearer YOUR_TOKEN"
```

---

## What to Check When Porting Strategies

### ✅ Parameter Matching

**Check:**
- [ ] Parameter names match exactly (snake_case preferred)
- [ ] Parameter values are within `EXPECTED_PARAMS` ranges
- [ ] All required parameters are present
- [ ] No extra parameters (will generate warnings)

**Example:**
```javascript
// Passport has: "fast_ma": 12
// Strategy expects: fast_ma (snake_case) ✅
// NOT: fastMa (camelCase) ❌
```

### ✅ Logic Matching

**Check:**
- [ ] Entry logic matches `rules_description`
- [ ] Exit logic matches `rules_description`
- [ ] Indicator calculations match Python implementation
- [ ] Signal structure matches Signal Gen format

**Example:**
```javascript
// Passport rules_description: "Long on triple MA alignment (fast > mid > slow) + RSI crosses above oversold"
// Strategy implements: ✅
const inUptrend = latestFast > latestMid && latestMid > latestSlow;
const rsiCrossedAboveOversold = prevRsi <= this.params.rsi_oversold && latestRsi > this.params.rsi_oversold;
if (inUptrend && rsiCrossedAboveOversold) { /* entry signal */ }
```

### ✅ File Structure

**Check:**
- [ ] File name matches strategy mapping (camelCase)
- [ ] Class name matches file name
- [ ] Class extends `BaseStrategy`
- [ ] `generateSignal()` method implemented
- [ ] `EXPECTED_PARAMS` defined (optional but recommended)

---

## Common Pitfalls and Solutions

### Pitfall 1: Parameter Name Mismatch

**Problem:** Passport has `fast_ma` but strategy expects `fastMa`.

**Solution:** Use snake_case in both passport and strategy for consistency.

### Pitfall 2: Logic Doesn't Match Rules Description

**Problem:** Strategy logic differs from passport `rules_description`.

**Solution:** Carefully implement logic to match description exactly. Test with signal fidelity test.

### Pitfall 3: Missing EXPECTED_PARAMS

**Problem:** Strategy doesn't define `EXPECTED_PARAMS`, so parameter validation is skipped.

**Solution:** Add `EXPECTED_PARAMS` static property to strategy class.

### Pitfall 4: Indicator Calculation Differences

**Problem:** JavaScript indicators calculate differently than Python.

**Solution:** Use same indicator library (e.g., `technicalindicators` npm package).

---

## Related Documentation

- **Porting Guide:** `../python-to-midas-porting.md` - Complete porting guide
- **JSON Schema:** `../strategy-passport-schema.json` - Official schema definition
- **Ingestion Guide:** `../strategy-passport-ingestion.md` - Ingestion workflow
- **Implementation Plan:** `../../cursor_ref/MIDAS_UPDATES_DEC.md` Phase 1
