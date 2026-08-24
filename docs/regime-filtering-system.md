# Regime Filtering System Documentation

**Last Updated:** December 2024  
**Version:** 1.0

---

## Overview

The Regime Filtering System (also known as TSN - Trade Signal Network) is a comprehensive multi-layer filtering system that blocks trade signals in unfavorable market conditions. It integrates with the Forecast Engine to ensure signals are only generated when market regimes are suitable for trading.

---

## Architecture

```
Signal Generation → TSN Filters → Forecast Filter → Strategy-Specific Regime Check → Signal Output
```

### Filter Layers

1. **TSN Filters** - Technical filters (ADX, Session, VIX, Consecutive Loss, ATR Spike)
2. **Forecast Filter** - Market regime-based filtering (multi-timeframe alignment)
3. **Strategy-Specific Regime Check** - Strategy's own `isRegimeValid()` method
4. **Safety Net Checks** - Final gatekeeper checks before signal generation

---

## TSN Filters

### 1. ADX Filter (Choppy Market Detection)

**Purpose:** Blocks signals in choppy, non-trending markets.

**How it works:**
- Calculates ADX (Average Directional Index) from recent bars
- Blocks signals if ADX is below threshold (default: 23)
- Lower ADX = choppy market = no clear trend = block signals

**Configuration:**
```json
{
  "adx": {
    "defaultThreshold": 23,
    "minAdxGlobal": 20
  }
}
```

**Location:** `signal-gen/tsn/adxFilter.js`

---

### 2. Session Filter (Opening/Closing Noise)

**Purpose:** Blocks signals during low-liquidity periods (market open/close).

**How it works:**
- Checks if signal timestamp is within session start/end times
- Skips first N minutes after session start (opening noise)
- Skips last N minutes before session end (closing noise)
- Configurable per deployment

**Configuration:**
```json
{
  "session": {
    "sessionStart": "09:30",
    "sessionEnd": "16:00",
    "skipFirstMins": 15,
    "skipLastMins": 10
  }
}
```

**Location:** `signal-gen/tsn/sessionFilter.js`

---

### 3. VIX Filter (Volatility Spikes)

**Purpose:** Blocks signals during high volatility periods.

**How it works:**
- Checks current VIX level against threshold (default: 30)
- Blocks signals if VIX exceeds threshold
- Also checks for VIX gap spikes (sudden volatility increases)

**Configuration:**
```json
{
  "vix": {
    "maxVix": 30,
    "gapThreshold": 5
  }
}
```

**Location:** `signal-gen/tsn/vixFilter.js`

---

### 4. Consecutive Loss Filter (Death Spiral Prevention)

**Purpose:** Pauses deployment after consecutive losses to prevent death spiral.

**How it works:**
- Tracks consecutive losses for each deployment
- Pauses deployment if losses exceed threshold (default: 3)
- Pause duration configurable (default: 24 hours)

**Configuration:**
```json
{
  "consecutiveLoss": {
    "maxLosses": 3,
    "pauseHours": 24
  }
}
```

**Location:** `signal-gen/tsn/consecutiveLossFilter.js`

---

### 5. ATR Spike Filter (Volatility Explosion)

**Purpose:** Blocks signals during sudden volatility spikes.

**How it works:**
- Calculates ATR (Average True Range) from recent bars
- Compares current ATR to historical average
- Blocks signals if ATR spike exceeds threshold (default: 2.0x)

**Configuration:**
```json
{
  "atrSpike": {
    "threshold": 2.0
  }
}
```

**Location:** `signal-gen/tsn/atrSpikeFilter.js`

---

## Forecast Filter

### Overview

The Forecast Filter is the most sophisticated filter, integrating with the Forecast Engine to check market regimes across multiple timeframes.

**🎯 CRITICAL PRINCIPLE: Multi-Timeframe Regime Alignment**

Only take a trade if:
1. Current timeframe regime supports the strategy
2. Higher timeframe regime is aligned or neutral (never fight the higher timeframe)

### How It Works

1. **Session/Liquidity Check** - Blocks signals during Globex or low-liquidity windows
2. **Rollover Gap Protection** - Blocks signals during futures rollover gaps (volume < 10% of 20-bar avg)
3. **VIX Term Structure Overlay** - Checks VIX contango collapse (forces CRASH_MODE if spread > 8 points)
4. **Current Timeframe Regime Check** - Blocks signals in CRASH_MODE or HIGH_VOL regimes
5. **Multi-Timeframe Alignment** - Ensures higher timeframes don't conflict with signal direction

### Regime Types

| Regime | Description | Blocks Signals? |
|--------|-------------|-----------------|
| `CRASH_MODE` | Market crash detected | ✅ Yes (always) |
| `HIGH_VOL` | High volatility period | ✅ Yes (always) |
| `STRONG_BULL` | Strong bullish trend | ❌ No (allows LONG) |
| `BULL_TREND` | Bullish trend | ❌ No (allows LONG) |
| `WEAK_BULL` | Weak bullish trend | ❌ No (allows LONG) |
| `RANGING` | Range-bound market | ❌ No (allows both) |
| `WEAK_BEAR` | Weak bearish trend | ❌ No (allows SHORT) |
| `BEAR_TREND` | Bearish trend | ❌ No (allows SHORT) |
| `STRONG_BEAR` | Strong bearish trend | ❌ No (allows SHORT) |
| `UNCLEAR` | Regime unclear (cold start) | ⚠️ Depends on filter config |

### Multi-Timeframe Alignment

**Example:** Signal on 5min timeframe wants to go LONG

1. **5min timeframe:** `BULL_TREND` ✅ (supports LONG)
2. **15min timeframe:** `BULL_TREND` ✅ (aligned)
3. **1hour timeframe:** `BEAR_TREND` ❌ (conflicts - blocks signal)

**Result:** Signal blocked because higher timeframe (1hour) conflicts with signal direction.

### Configuration

**Global Configuration** (`signal-gen/config/config.json`):
```json
{
  "tsn": {
    "forecast": {
      "enabled": true,
      "session": {
        "avoidGlobex": true,
        "avoidOpenClose": 15
      },
      "rollover": {
        "volumeThreshold": 0.1
      }
    }
  }
}
```

**Per-Deployment Override** (in `strategy_deployments.tsn_overrides`):
```json
{
  "forecast": {
    "enabled": false  // Disable forecast filter for this deployment
  }
}
```

**Location:** `signal-gen/tsn/forecastFilter.js`

---

## Strategy-Specific Regime Check

After passing all TSN and Forecast filters, each strategy can implement its own regime validation:

```javascript
class MyStrategy extends BaseStrategy {
  isRegimeValid(bars) {
    // Custom regime logic
    // Return true if regime is valid for this strategy
    // Return false to block signal
  }
}
```

**Location:** Individual strategy files in `signal-gen/strategies/`

---

## Safety Net Checks

**Phase 2.2: Explicit Safety Net Checks**

Final gatekeeper checks before signal generation (non-negotiable):

1. **Deployment Active Check** - Ensures deployment is active
2. **Forecast Availability** - CRITICAL: no regime = no trade
3. **Dangerous Regime Block** - Blocks signals in CRASH_MODE or HIGH_VOL

**Location:** `signal-gen/engine.js` (lines 513-559)

---

## Filter Execution Order

1. **TSN Filters** (ADX, Session, VIX, Consecutive Loss, ATR Spike)
2. **Forecast Filter** (Regime check, Multi-timeframe alignment)
3. **Strategy-Specific Regime Check** (`isRegimeValid()`)
4. **Safety Net Checks** (Final gatekeeper)

If any filter blocks the signal, execution stops and signal is not generated.

---

## Configuration

### Global Configuration

**File:** `signal-gen/config/config.json`

```json
{
  "tsn": {
    "adx": {
      "defaultThreshold": 23
    },
    "session": {
      "sessionStart": "09:30",
      "sessionEnd": "16:00",
      "skipFirstMins": 15,
      "skipLastMins": 10
    },
    "vix": {
      "maxVix": 30,
      "gapThreshold": 5
    },
    "consecutiveLoss": {
      "maxLosses": 3,
      "pauseHours": 24
    },
    "atrSpike": {
      "threshold": 2.0
    },
    "forecast": {
      "enabled": true,
      "session": {
        "avoidGlobex": true,
        "avoidOpenClose": 15
      },
      "rollover": {
        "volumeThreshold": 0.1
      }
    }
  }
}
```

### Per-Deployment Override

**Database Column:** `strategy_deployments.tsn_overrides` (JSONB)

```json
{
  "adx": {
    "defaultThreshold": 25  // Override global threshold
  },
  "forecast": {
    "enabled": false  // Disable forecast filter for this deployment
  }
}
```

**How to Set:**
```sql
UPDATE strategy_deployments
SET tsn_overrides = '{"forecast": {"enabled": false}}'::jsonb
WHERE id = 123;
```

---

## Monitoring

### Prometheus Metrics

**Location:** `signal-gen/monitoring/prometheusMetrics.js`

**Metrics:**
- `regimeBlocks` - Counter of signals blocked by regime (labels: `regime`, `filter_type`)
- `regimeDistribution` - Gauge of current regime distribution (labels: `symbol`, `timeframe`, `regime`)

**Example Query:**
```promql
# Count of signals blocked by CRASH_MODE
regime_blocks_total{regime="CRASH_MODE"}

# Current regime distribution
regime_distribution{symbol="ES", timeframe="5min"}
```

### Logging

All filter blocks are logged with structured context:

```javascript
logger.info('Signal blocked by forecast filter', {
  deploymentId: 123,
  symbol: 'ES',
  timeframe: '5min',
  regime: 'CRASH_MODE',
  reason: 'Non-negotiable safety net: CRASH_MODE blocks all signals',
  filterName: 'FORECAST'
});
```

---

## Error Handling

### Forecast Engine Unavailability

**Phase 4.4: Enhanced Error Handling**

If Forecast Engine is unavailable:

1. **Forecast Filter** - Fails open (allows signal) with graceful degradation
2. **Safety Net** - Fails closed (blocks signal) - CRITICAL: no regime = no trade

**Error Categories:**
- `redis_unavailable` - Redis connection error
- `forecast_error` - Forecast data parsing error
- `no_forecast` - Forecast key doesn't exist

**Retry Logic:**
- Automatic retry with 1 retry attempt
- 100ms delay between retries
- Logs error category for monitoring

---

## Best Practices

1. **Never disable Safety Net** - Safety net checks are non-negotiable
2. **Use per-deployment overrides sparingly** - Only when necessary
3. **Monitor regime distribution** - Track which regimes are most common
4. **Review filter blocks** - Check logs to understand why signals are blocked
5. **Test filter configurations** - Use dry-run mode to test filter changes

---

## Troubleshooting

### Signals Blocked Too Frequently

1. Check ADX threshold - may be too high
2. Review session filter settings - may be blocking too much
3. Check VIX threshold - may be too low
4. Review regime distribution - market may be in unfavorable regimes

### Signals Not Blocked When They Should Be

1. Verify Forecast Engine is running
2. Check forecast filter is enabled
3. Review safety net logs
4. Verify regime data is being updated

### Forecast Filter Not Working

1. Check Forecast Engine is running
2. Verify Redis connection
3. Check forecast keys exist: `forecast:{symbol}:{timeframe}:current`
4. Review Forecast Engine logs

---

## Related Documentation

- **Signal Gen Architecture:** `cursor_ref/signal_gen/SIGNAL_GEN_ARCHITECTURE.md`
- **Forecast Engine:** `cursor_ref/old-implementations/FORECAST_ENGINE.md`
- **TSN Manager:** `signal-gen/tsn/tsnManager.js`
- **Forecast Filter:** `signal-gen/tsn/forecastFilter.js`

---

**Last Updated:** December 2024  
**Version:** 1.0
