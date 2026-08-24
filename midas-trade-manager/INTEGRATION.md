# Trade Manager Integration Status

## Overview

This document describes the integration status of all Trade Manager components and how they connect together.

## Component Integration

### ✅ Phase 1: Foundation & Signal Subscription

#### 1.1 Configuration (`config/config.json`)
- **Status:** ✅ Complete
- **Location:** `midas-trade-manager/config/config.json`
- **Integration:** Loaded by `configLoader.js`, used by all components

#### 1.2 Signal Subscriber (`signal/signalSubscriber.js`)
- **Status:** ✅ Complete
- **Location:** `midas-trade-manager/signal/signalSubscriber.js`
- **Integration:** 
  - Subscribes to Redis Stream `signal-stream`
  - Calls `processSignalWrapper` from `index.js` for each signal
  - Connected in: `index.js` → `startTradeManager()` → `subscribeToSignalStream(processSignalWrapper)`

#### 1.3 Signal Processor (`signal/signalProcessor.js`)
- **Status:** ✅ Complete (with Phase 2 risk checks integrated)
- **Location:** `midas-trade-manager/signal/signalProcessor.js`
- **Integration:**
  - Called by: `index.js` → `processSignalWrapper()` → `processSignal()`
  - Calls Phase 2 risk checks: `checkPortfolioHeat()`, `checkMaxDrawdown()`, `checkCorrelation()`
  - Returns processing result to `handleProcessedSignal()` in `index.js`

### ✅ Phase 2: Global Risk Rules

#### 2.1 Portfolio Heat Check (`risk/portfolioHeat.js`)
- **Status:** ✅ Complete
- **Integration:** Called by `signalProcessor.js` → `checkPortfolioHeat(signal, quantity)`
- **Note:** Uses default quantity=1 until Phase 3 (position sizing) is complete

#### 2.2 Max Drawdown Check (`risk/drawdownHalt.js`)
- **Status:** ✅ Complete
- **Integration:** Called by `signalProcessor.js` → `checkMaxDrawdown()`
- **Note:** Doesn't require quantity, checks portfolio-wide drawdown

#### 2.3 Correlation Kill-Switch (`risk/correlationKill.js`)
- **Status:** ✅ Complete
- **Integration:** Called by `signalProcessor.js` → `checkCorrelation(signal, quantity)`
- **Note:** Uses default quantity=1 until Phase 3 (position sizing) is complete

### ⏳ Phase 3: Position Sizing & Pyramiding

#### 3.1 Position Sizer (`sizing/positionSizer.js`)
- **Status:** ⏳ Not yet implemented
- **Integration Point:** Will be called before risk checks in `signalProcessor.js`
- **Note:** Once implemented, will calculate quantity before Phase 2 risk checks

#### 3.2 Pyramiding Rules (`sizing/pyramiding.js`)
- **Status:** ⏳ Not yet implemented
- **Integration Point:** Will be called after position sizing

#### 3.3 Daily Loss Limit (`sizing/dailyLossLimit.js`)
- **Status:** ⏳ Not yet implemented
- **Integration Point:** Will be called as part of risk checks

### ⏳ Phase 4: Portfolio State Management

#### 4.1 Portfolio State Manager (`portfolio/stateManager.js`)
- **Status:** ⏳ Not yet implemented
- **Integration Point:** Will be used by risk checks to get current portfolio state
- **Note:** Risk checks currently use IBKR monitoring functions directly

#### 4.2 Position Tracker (`portfolio/positionTracker.js`)
- **Status:** ⏳ Not yet implemented
- **Integration Point:** Will update portfolio state when positions change

#### 4.3 Equity Tracker (`portfolio/equityTracker.js`)
- **Status:** ⏳ Not yet implemented
- **Integration Point:** Will track equity curve for drawdown calculations

### ⏳ Phase 5: OrderIntent Emission

#### 5.1 OrderIntent Builder (`signal/orderIntentEmitter.js`)
- **Status:** ⏳ Not yet implemented
- **Integration Point:** Will be called in `handleProcessedSignal()` in `index.js`
- **Current:** Placeholder in `index.js` that logs OrderIntent structure

## Signal Flow

```
Signal Generator (Redis Stream: signal-stream)
    ↓
Signal Subscriber (signalSubscriber.js)
    ↓
processSignalWrapper() (index.js)
    ↓
Signal Processor (signalProcessor.js)
    ├─ Step 1: Strategy Health Check (TIER-1 FIX #2)
    ├─ Step 2: Trading Halt Check (TIER-1 FIX #4)
    ├─ Step 3: Signal Validation
    ├─ Step 4: OCA Check (TIER-2 FIX #5)
    ├─ Step 5: Global Risk Rules (Phase 2)
    │   ├─ Max Drawdown Check
    │   ├─ Portfolio Heat Check
    │   └─ Correlation Check
    └─ Step 6: Signal Enrichment
    ↓
handleProcessedSignal() (index.js)
    ↓
OrderIntent Emitter (Phase 5 - placeholder)
    ↓
Execution Service (order-intent-queue)
```

## Current Integration Status

### ✅ Fully Integrated Components

1. **Signal Subscriber → Signal Processor**
   - ✅ Connected via `processSignalWrapper()` in `index.js`
   - ✅ Signals flow from Redis Stream to processor

2. **Signal Processor → Risk Engine**
   - ✅ Risk checks called in correct order
   - ✅ Results included in processing result
   - ⚠️ Uses default quantity=1 until Phase 3 complete

3. **Signal Processor → Configuration**
   - ✅ Loads config via `configLoader.js`
   - ✅ Uses OCA settings, risk thresholds, etc.

### ⏳ Pending Integration

1. **Signal Processor → Position Sizer (Phase 3)**
   - ⏳ Position sizing will calculate quantity before risk checks
   - ⏳ Risk checks will use calculated quantity instead of default=1

2. **Signal Processor → Portfolio State Manager (Phase 4)**
   - ⏳ Portfolio state will be cached and used by risk checks
   - ⏳ Currently uses IBKR monitoring functions directly

3. **Signal Processor → OrderIntent Emitter (Phase 5)**
   - ⏳ OrderIntent will be created and emitted to queue
   - ⏳ Currently just logs OrderIntent structure

## Usage

### Starting Trade Manager

```javascript
const tradeManager = require('./midas-trade-manager');

// Start Trade Manager
await tradeManager.startTradeManager();

// Get status
const status = tradeManager.getStatus();
console.log(status);

// Stop Trade Manager
await tradeManager.stopTradeManager();
```

### Running Standalone

```bash
node midas-trade-manager/index.js
```

## Testing Integration

To test the integration:

1. **Start Trade Manager:**
   ```bash
   node midas-trade-manager/index.js
   ```

2. **Emit a test signal to Redis Stream:**
   ```javascript
   const redis = require('./config/redisConfig');
   await redis.xadd('signal-stream', '*', 'signal', JSON.stringify({
     strategyId: '123',
     symbol: 'ES',
     direction: 'long',
     confidence: 85,
     stopPrice: 4500,
     entryPrice: 4505,
     targetPrice: 4510,
     timestamp: Date.now(),
     barTime: new Date().toISOString()
   }));
   ```

3. **Check logs** for signal processing results

## Next Steps

1. **Phase 3:** Implement position sizing to calculate proper quantity before risk checks
2. **Phase 4:** Implement portfolio state management for better risk check performance
3. **Phase 5:** Implement OrderIntent emission to Execution Service queue

