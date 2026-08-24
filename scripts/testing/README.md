# Signal Fidelity Test

## Overview

The Signal Fidelity Test (Phase 6.3) verifies that Signal Gen produces signals that match Python Alpha Miner backtest results within acceptable tolerances. This is **critical for live trading** as it ensures strategies discovered by Python Alpha Miner will execute correctly in production.

## Success Criteria

- **>98% trade match** (entry/exit times, direction)
- Entry/exit times within **1 bar tolerance** (e.g., 5min bar = ±5 minutes)
- Entry/exit prices within **tick tolerance** (e.g., ES = ±0.25 points)
- Same number of trades (**±5% tolerance**)

## Usage

### Basic Usage (with Strategy Passport)

```bash
node scripts/testing/signal-fidelity-test.js \
  --passport path/to/strategy-passport.json \
  --deployment-id 123 \
  --output-dir ./fidelity-results
```

The test will automatically extract the date range from the Strategy Passport's `data_range.oos_period` field.

### With Explicit Date Range

```bash
node scripts/testing/signal-fidelity-test.js \
  --passport path/to/strategy-passport.json \
  --deployment-id 123 \
  --start-date 2021-01-01 \
  --end-date 2025-12-15 \
  --output-dir ./fidelity-results
```

### With Separate Python Trades File

If the Strategy Passport doesn't include trades, provide a separate Python trades JSON file:

```bash
node scripts/testing/signal-fidelity-test.js \
  --python-trades path/to/python-trades.json \
  --deployment-id 123 \
  --start-date 2021-01-01 \
  --end-date 2025-12-15 \
  --output-dir ./fidelity-results
```

### Combined (Passport + Separate Trades)

```bash
node scripts/testing/signal-fidelity-test.js \
  --passport path/to/strategy-passport.json \
  --python-trades path/to/python-trades.json \
  --deployment-id 123 \
  --output-dir ./fidelity-results
```

## Python Trades File Format

The Python trades file should be a JSON array of trade objects. Each trade should have:

```json
[
  {
    "entry_time": "2021-01-15T09:30:00Z",
    "entry_price": 3850.25,
    "exit_time": "2021-01-15T14:00:00Z",
    "exit_price": 3860.50,
    "direction": "long",
    "pnl": 1025.00,
    "holding_period_bars": 57
  },
  ...
]
```

**Field Names:** The script accepts multiple field name formats:
- `entry_time` or `entryTime` or `entry_date` or `entryDate`
- `entry_price` or `entryPrice`
- `exit_time` or `exitTime` or `exit_date` or `exitDate`
- `exit_price` or `exitPrice`
- `direction` (must be "long" or "short")

## Output Files

The test generates the following files in the output directory:

1. **`signal-gen-trades.csv`** - Signal Gen trades in CSV format
2. **`signal-gen-trades.json`** - Signal Gen trades in JSON format
3. **`python-trades.csv`** - Python Alpha Miner trades in CSV format
4. **`python-trades.json`** - Python Alpha Miner trades in JSON format
5. **`reconciliation-report.json`** - Detailed comparison results in JSON
6. **`reconciliation-report.txt`** - Human-readable reconciliation report

## Reconciliation Report

The reconciliation report includes:

### Summary Section
- Total Signal Gen trades
- Total Python trades
- Matched trades count
- Unmatched trades count
- Match percentage
- Trade count difference
- **Pass/Fail status**

### Detailed Matches
- Each trade match with comparison results
- Discrepancies (if any) with field-level details
- Unmatched trades from both sides

## Tolerances

The test uses the following tolerances (configurable in the script):

### Time Tolerance
- **1 bar tolerance** (e.g., 5min bar = ±5 minutes)
- Automatically calculated based on timeframe

### Price Tolerance
- **ES**: ±0.25 points
- **NQ**: ±0.25 points
- **CL**: ±0.01 points
- **GC**: ±0.10 points
- **ZB**: ±0.03125 (1/32)
- **ZN**: ±0.015625 (1/64)

### Trade Count Tolerance
- **±5%** difference allowed

### Minimum Match Percentage
- **>98%** of trades must match

## How It Works

1. **Load Strategy Passport or Python Trades**
   - Extracts trade list from Strategy Passport (if available)
   - Or loads from separate Python trades JSON file

2. **Run Signal Gen on Historical Data**
   - Uses backtester's Signal Gen replay functionality
   - Processes historical bars exactly as Signal Gen would in live trading
   - Applies TSN filters (same as live)
   - Uses same bar construction as live system

3. **Export Trades**
   - Exports both Signal Gen and Python trades to CSV/JSON
   - Normalizes field names for comparison

4. **Match and Compare**
   - Matches trades using greedy algorithm (closest match first)
   - Compares entry/exit times, prices, and direction
   - Checks against tolerances

5. **Generate Report**
   - Creates detailed reconciliation report
   - Identifies discrepancies and root causes
   - Provides pass/fail status

## Example Output

```
================================================================================
SIGNAL FIDELITY TEST - RECONCILIATION REPORT
================================================================================

SUMMARY
--------------------------------------------------------------------------------
Total Signal Gen Trades: 1842
Total Python Trades: 1842
Matched Trades: 1805
Unmatched Trades: 37
Matched with Discrepancies: 12
Match Percentage: 97.99%
Trade Count Difference: 0 (0.00%)
Status: ✅ PASSED

✅ Test PASSED - Signal Gen matches Python Alpha Miner within tolerances
```

## Troubleshooting

### "No bars available" Error
- Verify that data exists in `data_bars` or `data_snapshots` table for the symbol/timeframe/date range
- Check that the deployment's symbol and timeframe match available data

### Low Match Percentage
- Check for indicator precision differences (Python vs JavaScript)
- Verify bar construction matches (timestamps, OHLC values)
- Check for slippage model differences
- Review unmatched trades for patterns

### Trade Count Mismatch
- May indicate missing signals in Signal Gen
- Check TSN filter blocking (may block more in live than Python backtest)
- Verify strategy parameters match exactly

## Integration with CI/CD

The test returns exit code 0 on pass, 1 on fail, making it suitable for CI/CD:

```bash
#!/bin/bash
node scripts/testing/signal-fidelity-test.js \
  --passport $PASSPORT_PATH \
  --deployment-id $DEPLOYMENT_ID \
  --output-dir ./fidelity-results

if [ $? -eq 0 ]; then
  echo "✅ Signal Fidelity Test PASSED"
else
  echo "❌ Signal Fidelity Test FAILED"
  exit 1
fi
```

## Related Documentation

- **Phase 6.3 Implementation Plan:** `cursor_ref/ALPHA_MINER_REMOVAL_REFACTOR.md` (lines 1284-1306)
- **Strategy Passport Format:** `cursor_ref/MIDAS_UPDATES_DEC.md` Phase 1
- **Backtester Documentation:** `backtester/engine/README.md` (if exists)
