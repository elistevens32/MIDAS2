# Signal Gen Strategy Development Guide

**Last Updated:** December 2024  
**Version:** 1.0

## Table of Contents

1. [Overview](#overview)
2. [Creating a New Strategy](#creating-a-new-strategy)
3. [Base Strategy Interface](#base-strategy-interface)
4. [Required Methods](#required-methods)
5. [Optional Methods](#optional-methods)
6. [Signal Structure](#signal-structure)
7. [Using Indicators](#using-indicators)
8. [Position State Handling](#position-state-handling)
9. [Regime Filtering](#regime-filtering)
10. [Best Practices](#best-practices)
11. [Example Strategies](#example-strategies)

## Overview

Strategies in Signal Gen are classes that extend `BaseStrategy` and implement signal generation logic. They are stateless, deterministic, and must produce identical signals given the same inputs.

### Key Principles

1. **Stateless:** No instance variables that change between calls
2. **Deterministic:** Same bars + same params = same signal
3. **Reproducible:** Results identical to backtests
4. **Limit Orders Only:** Never use market orders
5. **Risk Management:** Always include stop and target prices

## Creating a New Strategy

### Step 1: Create Strategy File

Create a new file in `signal-gen/strategies/`:

```javascript
// signal-gen/strategies/myStrategy.js

const BaseStrategy = require('./baseStrategy');
const { sma, rsi, atr } = require('../indicators');

class MyStrategy extends BaseStrategy {
  // EXPECTED_PARAMS: Required for Strategy Passport ingestion validation
  // This defines the parameter schema that Python Alpha Miner must match
  static EXPECTED_PARAMS = {
    fast: { type: 'number', min: 5, max: 50, required: true },
    slow: { type: 'number', min: 20, max: 200, required: true },
    rsiPeriod: { type: 'number', min: 9, max: 21, required: true },
    rsiOversold: { type: 'number', min: 20, max: 40, required: false, default: 30 },
    rsiOverbought: { type: 'number', min: 60, max: 80, required: false, default: 70 }
  };

  constructor(params = {}) {
    super(params);
    
    // Set default parameters
    this.params = {
      fast: params.fast || 20,
      slow: params.slow || 50,
      rsiPeriod: params.rsiPeriod || 14,
      rsiOversold: params.rsiOversold || 30,
      rsiOverbought: params.rsiOverbought || 70,
      // ... other params
    };
  }

  generateSignal(bars, positionState) {
    // Implementation here
  }
}

module.exports = MyStrategy;
```

### EXPECTED_PARAMS Format

**Required for Strategy Passport Ingestion:** All strategies must export `EXPECTED_PARAMS` static property to enable Strategy Passport validation.

```javascript
static EXPECTED_PARAMS = {
  paramName: {
    type: 'number' | 'string' | 'boolean',  // Parameter type
    min: number,                             // Minimum value (for numbers)
    max: number,                             // Maximum value (for numbers)
    required: boolean,                       // Whether parameter is required
    default: any                             // Default value (if not required)
  }
};
```

**Example:**
```javascript
static EXPECTED_PARAMS = {
  fast_ma: { type: 'number', min: 5, max: 50, required: true },
  slow_ma: { type: 'number', min: 50, max: 200, required: true },
  rsi_period: { type: 'number', min: 9, max: 21, required: true },
  rsi_oversold: { type: 'number', min: 20, max: 40, required: false, default: 30 }
};
```

**Note:** Parameter names should use `snake_case` to match Python Alpha Miner naming conventions. The Strategy Passport ingestion system will validate that all required parameters are present and within specified ranges.

### Step 2: Register Strategy

Add strategy to `signal-gen/strategies/strategyFactory.js`:

```javascript
const strategyMap = {
  'triple-ma-rsi': require('./tripleMaRsi'),
  'opening-range-breakout': require('./openingRangeBreakout'),
  'mean-reversion-volume': require('./meanReversionVolume'),
  'my-strategy': require('./myStrategy'), // Add your strategy
};
```

### Step 3: Test Strategy

Create unit tests in `tests/unit/signal-gen/strategies/`:

```javascript
const MyStrategy = require('../../../signal-gen/strategies/myStrategy');

test('MyStrategy: Generates signal correctly', () => {
  const strategy = new MyStrategy({ fast: 20, slow: 50 });
  const bars = createTestBars(300);
  const signal = strategy.generateSignal(bars, { currentPosition: 'flat', barsSinceEntry: 0 });
  
  // Assertions
});
```

## Base Strategy Interface

### Constructor

```javascript
constructor(params = {})
```

- `params` - Strategy parameters object
- Should call `super(params)` first
- Set default parameters in `this.params`

### Required Methods

#### `generateSignal(bars, positionState)`

**Parameters:**
- `bars` - Array of bar objects `[{open, high, low, close, volume, timestamp}, ...]`
- `positionState` - Object `{currentPosition, barsSinceEntry}`

**Returns:**
- Signal object or `null` if no signal

**Example:**
```javascript
generateSignal(bars, positionState) {
  // Check minimum bars
  if (bars.length < 300) {
    return null;
  }
  
  // Extract price arrays
  const close = bars.map(b => b.close);
  
  // Calculate indicators
  const sma20 = sma.calculate(close, 20);
  const sma50 = sma.calculate(close, 50);
  
  // Get latest values
  const latestSma20 = sma20[sma20.length - 1];
  const latestSma50 = sma50[sma50.length - 1];
  
  // Generate signal
  if (latestSma20 > latestSma50) {
    const latestBar = bars[bars.length - 1];
    return {
      direction: 'long',
      entryPrice: latestBar.close * 1.0005,
      entryType: 'limit',
      stopPrice: latestBar.close - 10,
      targetPrice: latestBar.close + 20,
      confidence: 75,
      timestamp: latestBar.timestamp,
      barTime: new Date(latestBar.timestamp).toISOString(),
      reason: 'SMA crossover'
    };
  }
  
  return null;
}
```

### Optional Methods

#### `isRegimeValid(bars)`

**Purpose:** Strategy-specific regime filter (optional)

**Parameters:**
- `bars` - Array of bar objects

**Returns:**
- `boolean` - True if regime is valid for this strategy

**Example:**
```javascript
isRegimeValid(bars) {
  // Only trade in trending markets
  const { isTrendingMarket } = require('../filters/regimeFilter');
  return isTrendingMarket(bars, 25); // ADX > 25
}
```

#### `getMaxHoldingBars()`

**Purpose:** Override default max holding bars

**Returns:**
- `number` - Maximum bars to hold position

**Example:**
```javascript
getMaxHoldingBars() {
  return this.params.maxBars || 50;
}
```

## Signal Structure

### Required Fields

```javascript
{
  direction: 'long' | 'short' | 'flat',  // Required
  entryPrice: number,                    // Required (limit price)
  entryType: 'limit',                    // Required (must be 'limit')
  stopPrice: number,                     // Required (or stopTicks)
  targetPrice: number,                   // Optional but recommended
  confidence: number,                    // Required (0-100)
  timestamp: number,                     // Required (Unix ms)
  barTime: string,                      // Required (ISO string)
  reason: string                        // Required (human-readable)
}
```

### Automatically Added Fields

These fields are added by the Signal Engine:
- `deploymentId` - Deployment ID
- `strategyId` - Strategy ID
- `symbol` - Trading symbol
- `barsUsed` - Number of bars used

### Optional Fields

```javascript
{
  signalType: 'ENTRY_LONG' | 'ENTRY_SHORT' | 'EXIT_PROFIT' | 'EXIT_STOP' | 'EXIT_TIME' | 'EXIT_REVERSAL',
  regime: 'trending' | 'choppy' | 'uncertain',
  quantity: number,  // Optional (null = let Risk Engine size)
  // ... other optional fields
}
```

### Signal Validation

Signals are automatically validated by `validateSignal()`. Common validation errors:

- Missing `deploymentId` - Added automatically
- Missing `strategyId` - Added automatically
- Missing `symbol` - Added automatically
- Missing `direction` - Must be 'long', 'short', or 'flat'
- Missing `entryPrice` - Must be positive number
- Missing `stopPrice` or `stopTicks` - Must have stop loss
- Missing `entryType` - Must be 'limit' (never 'market')
- Missing `confidence` - Must be 0-100
- Missing `timestamp` - Must be Unix milliseconds
- Missing `barTime` - Must be ISO string
- Missing `reason` - Must be human-readable string

## Using Indicators

### Available Indicators

```javascript
const { sma, ema, rsi, atr, adx } = require('../indicators');
```

### SMA (Simple Moving Average)

```javascript
const close = bars.map(b => b.close);
const sma20 = sma.calculate(close, 20);
const latestSma = sma.getLatest(close, 20);
```

### EMA (Exponential Moving Average)

```javascript
const close = bars.map(b => b.close);
const ema20 = ema.calculate(close, 20);
const latestEma = ema.getLatest(close, 20);
```

### RSI (Relative Strength Index)

```javascript
const close = bars.map(b => b.close);
const rsi14 = rsi.calculate(close, 14);
const latestRsi = rsi.getLatest(close, 14);
const isOversold = rsi.isOversold(close, 14, 30);
const isOverbought = rsi.isOverbought(close, 14, 70);
```

### ATR (Average True Range)

```javascript
const high = bars.map(b => b.high);
const low = bars.map(b => b.low);
const close = bars.map(b => b.close);

const atr14 = atr.calculate(high, low, close, 14);
const latestAtr = atr.getLatest(high, low, close, 14);

// Or from bars directly
const atrFromBars = atr.calculateFromBars(bars, 14);
const latestAtrFromBars = atr.getLatestFromBars(bars, 14);
```

### ADX (Average Directional Index)

```javascript
const high = bars.map(b => b.high);
const low = bars.map(b => b.low);
const close = bars.map(b => b.close);

const adx14 = adx.calculate(high, low, close, 14);
const latestAdx = adx.getLatest(high, low, close, 14);
```

### Indicator Notes

- **Null Handling:** Indicators return `null` for insufficient data
- **Array Padding:** Results are padded with `null` to match input length
- **Deterministic:** Same input always produces same output
- **Latest Value:** Use `getLatest()` for most recent value

## Position State Handling

### Position State Object

```javascript
{
  currentPosition: 'long' | 'short' | 'flat',
  barsSinceEntry: number  // Number of bars since position entry
}
```

### Checking Position State

```javascript
generateSignal(bars, positionState) {
  // Already in position - no new entries
  if (positionState.currentPosition !== 'flat') {
    return null;
  }
  
  // Check max holding time
  const maxHoldingCheck = this.checkMaxHoldingTime(positionState.barsSinceEntry);
  if (maxHoldingCheck) {
    return maxHoldingCheck; // Returns EXIT_TIME signal
  }
  
  // Generate entry signal
  // ...
}
```

### Max Holding Time

BaseStrategy provides `checkMaxHoldingTime()`:

```javascript
const exitSignal = this.checkMaxHoldingTime(barsSinceEntry);
if (exitSignal) {
  return exitSignal; // Returns EXIT_TIME signal
}
```

## Regime Filtering

### Strategy-Specific Regime Filter

Override `isRegimeValid()` for strategy-specific regime requirements:

```javascript
isRegimeValid(bars) {
  const { isTrendingMarket, getMarketRegime } = require('../filters/regimeFilter');
  
  // Only trade in trending markets
  return isTrendingMarket(bars, 25); // ADX > 25
  
  // Or check specific regime
  const regime = getMarketRegime(bars);
  return regime === 'TRENDING';
}
```

### Regime Filter Helpers

```javascript
const { isTrendingMarket, getMarketRegime } = require('../filters/regimeFilter');

// Check if market is trending
const isTrending = isTrendingMarket(bars, minAdx);

// Get regime classification
const regime = getMarketRegime(bars);
// Returns: 'TRENDING', 'CHOP', or 'UNCERTAIN'
```

**Note:** This is STRATEGY-SPECIFIC filtering. Global TSN filters run BEFORE strategy logic.

## Best Practices

### 1. Always Check Minimum Bars

```javascript
generateSignal(bars, positionState) {
  const config = require('../config/configLoader').loadConfig();
  const minBars = config.strategy.minBarsRequired || 300;
  
  if (bars.length < minBars) {
    return null;
  }
  // ...
}
```

### 2. Use Limit Orders Only

```javascript
// ✅ Good
entryPrice: latestBar.close * 1.0005,  // Small buffer above close
entryType: 'limit'

// ❌ Bad
entryPrice: latestBar.close,
entryType: 'market'  // Never use market orders!
```

### 3. Always Include Stop Loss

```javascript
// ✅ Good
stopPrice: latestBar.close - latestAtr * 2

// ❌ Bad
stopPrice: 0  // No stop loss!
```

### 4. Calculate Risk-Reward Ratio

```javascript
const risk = Math.abs(entryPrice - stopPrice);
const reward = Math.abs(targetPrice - entryPrice);
const rr = reward / risk;

// Ensure at least 1:1 risk-reward
assert(rr >= 1, 'Risk-reward ratio must be at least 1:1');
```

### 5. Handle Null Indicators

```javascript
const rsi = rsi.calculate(close, 14);
const latestRsi = rsi[rsi.length - 1];

if (latestRsi === null) {
  return null; // Insufficient data
}
```

### 6. Use Deterministic Calculations

```javascript
// ✅ Good - Deterministic
const entryPrice = latestBar.close * 1.0005;

// ❌ Bad - Non-deterministic
const entryPrice = latestBar.close + Math.random() * 0.001;
```

### 7. Provide Clear Reasons

```javascript
reason: `SMA crossover: SMA20 ${latestSma20.toFixed(2)} > SMA50 ${latestSma50.toFixed(2)}`
```

### 8. Set Appropriate Confidence

```javascript
// Base confidence
let confidence = 50;

// Increase confidence based on conditions
if (strongTrend) confidence += 20;
if (volumeConfirmation) confidence += 10;
if (multipleIndicators) confidence += 10;

// Cap at 100
confidence = Math.min(100, confidence);
```

## Example Strategies

### Example 1: Simple Moving Average Crossover

```javascript
const BaseStrategy = require('./baseStrategy');
const { sma } = require('../indicators');

class SimpleMaCrossover extends BaseStrategy {
  constructor(params = {}) {
    super(params);
    this.params = {
      fast: params.fast || 20,
      slow: params.slow || 50
    };
  }

  generateSignal(bars, positionState) {
    if (bars.length < 300) return null;
    if (positionState.currentPosition !== 'flat') return null;

    const close = bars.map(b => b.close);
    const fastSma = sma.calculate(close, this.params.fast);
    const slowSma = sma.calculate(close, this.params.slow);

    const latestFast = fastSma[fastSma.length - 1];
    const latestSlow = slowSma[slowSma.length - 1];
    const prevFast = fastSma[fastSma.length - 2];
    const prevSlow = slowSma[slowSma.length - 2];

    if (!latestFast || !latestSlow || !prevFast || !prevSlow) {
      return null;
    }

    const latestBar = bars[bars.length - 1];

    // Bullish crossover
    if (prevFast <= prevSlow && latestFast > latestSlow) {
      return {
        direction: 'long',
        entryPrice: latestBar.close * 1.0005,
        entryType: 'limit',
        stopPrice: latestBar.close - (latestBar.close * 0.01), // 1% stop
        targetPrice: latestBar.close + (latestBar.close * 0.02), // 2% target
        confidence: 60,
        timestamp: latestBar.timestamp,
        barTime: new Date(latestBar.timestamp).toISOString(),
        reason: `Bullish SMA crossover: ${this.params.fast} > ${this.params.slow}`
      };
    }

    // Bearish crossover
    if (prevFast >= prevSlow && latestFast < latestSlow) {
      return {
        direction: 'short',
        entryPrice: latestBar.close * 0.9995,
        entryType: 'limit',
        stopPrice: latestBar.close + (latestBar.close * 0.01), // 1% stop
        targetPrice: latestBar.close - (latestBar.close * 0.02), // 2% target
        confidence: 60,
        timestamp: latestBar.timestamp,
        barTime: new Date(latestBar.timestamp).toISOString(),
        reason: `Bearish SMA crossover: ${this.params.fast} < ${this.params.slow}`
      };
    }

    return null;
  }
}

module.exports = SimpleMaCrossover;
```

### Example 2: RSI Mean Reversion

```javascript
const BaseStrategy = require('./baseStrategy');
const { rsi, atr } = require('../indicators');

class RsiMeanReversion extends BaseStrategy {
  constructor(params = {}) {
    super(params);
    this.params = {
      rsiPeriod: params.rsiPeriod || 14,
      rsiOversold: params.rsiOversold || 30,
      rsiOverbought: params.rsiOverbought || 70,
      atrMult: params.atrMult || 2,
      rr: params.rr || 2
    };
  }

  generateSignal(bars, positionState) {
    if (bars.length < 300) return null;
    if (positionState.currentPosition !== 'flat') return null;

    const close = bars.map(b => b.close);
    const high = bars.map(b => b.high);
    const low = bars.map(b => b.low);

    const rsiValues = rsi.calculate(close, this.params.rsiPeriod);
    const atrValues = atr.calculate(high, low, close, 14);

    const latestRsi = rsiValues[rsiValues.length - 1];
    const latestAtr = atrValues[atrValues.length - 1];

    if (latestRsi === null || latestAtr === null) {
      return null;
    }

    const latestBar = bars[bars.length - 1];

    // Oversold - buy signal
    if (latestRsi < this.params.rsiOversold) {
      return {
        direction: 'long',
        entryPrice: latestBar.close * 1.0005,
        entryType: 'limit',
        stopPrice: latestBar.close - latestAtr * this.params.atrMult,
        targetPrice: latestBar.close + latestAtr * this.params.atrMult * this.params.rr,
        confidence: Math.max(50, 100 - latestRsi),
        timestamp: latestBar.timestamp,
        barTime: new Date(latestBar.timestamp).toISOString(),
        reason: `RSI oversold: ${latestRsi.toFixed(2)} < ${this.params.rsiOversold}`
      };
    }

    // Overbought - sell signal
    if (latestRsi > this.params.rsiOverbought) {
      return {
        direction: 'short',
        entryPrice: latestBar.close * 0.9995,
        entryType: 'limit',
        stopPrice: latestBar.close + latestAtr * this.params.atrMult,
        targetPrice: latestBar.close - latestAtr * this.params.atrMult * this.params.rr,
        confidence: Math.max(50, latestRsi - 30),
        timestamp: latestBar.timestamp,
        barTime: new Date(latestBar.timestamp).toISOString(),
        reason: `RSI overbought: ${latestRsi.toFixed(2)} > ${this.params.rsiOverbought}`
      };
    }

    return null;
  }
}

module.exports = RsiMeanReversion;
```

## Testing Your Strategy

### Unit Tests

```javascript
const MyStrategy = require('../../../signal-gen/strategies/myStrategy');

test('MyStrategy: Generates long signal', () => {
  const strategy = new MyStrategy({ fast: 20, slow: 50 });
  const bars = createUptrendBars(300);
  const signal = strategy.generateSignal(bars, { currentPosition: 'flat', barsSinceEntry: 0 });
  
  assert(signal !== null, 'Should generate signal');
  assert(signal.direction === 'long', 'Should be long signal');
  assert(signal.entryPrice > 0, 'Entry price should be positive');
  assert(signal.stopPrice > 0, 'Stop price should be positive');
});
```

### Reproducibility Tests

```javascript
test('MyStrategy: Reproducible results', () => {
  const bars = createTestBars(300, 1);
  const strategy1 = new MyStrategy({ fast: 20, slow: 50 });
  const strategy2 = new MyStrategy({ fast: 20, slow: 50 });
  
  const signal1 = strategy1.generateSignal(bars, { currentPosition: 'flat', barsSinceEntry: 0 });
  const signal2 = strategy2.generateSignal(bars, { currentPosition: 'flat', barsSinceEntry: 0 });
  
  assertEqual(signal1.direction, signal2.direction, 'Signals should match');
  assertEqual(signal1.entryPrice, signal2.entryPrice, 0.01, 'Entry prices should match');
});
```

## Common Pitfalls

### 1. Using Market Orders

```javascript
// ❌ Bad
entryType: 'market'

// ✅ Good
entryType: 'limit'
entryPrice: latestBar.close * 1.0005  // Small buffer
```

### 2. Missing Stop Loss

```javascript
// ❌ Bad
stopPrice: 0

// ✅ Good
stopPrice: latestBar.close - latestAtr * 2
```

### 3. Non-Deterministic Calculations

```javascript
// ❌ Bad
entryPrice: latestBar.close + Math.random() * 0.001

// ✅ Good
entryPrice: latestBar.close * 1.0005
```

### 4. State Leakage

```javascript
// ❌ Bad
class BadStrategy extends BaseStrategy {
  constructor(params) {
    super(params);
    this.lastSignal = null;  // State leakage!
  }
}

// ✅ Good
class GoodStrategy extends BaseStrategy {
  constructor(params) {
    super(params);
    // No instance state
  }
}
```

### 5. Not Handling Null Indicators

```javascript
// ❌ Bad
const rsi = rsi.calculate(close, 14);
const latestRsi = rsi[rsi.length - 1];
if (latestRsi < 30) {  // May be null!

// ✅ Good
const rsi = rsi.calculate(close, 14);
const latestRsi = rsi[rsi.length - 1];
if (latestRsi === null) return null;
if (latestRsi < 30) {
```

## Next Steps

- Review [Architecture Overview](./SIGNAL_GEN_ARCHITECTURE.md)
- Check [API Documentation](./SIGNAL_GEN_API.md)
- See [Troubleshooting Guide](./SIGNAL_GEN_TROUBLESHOOTING.md)

