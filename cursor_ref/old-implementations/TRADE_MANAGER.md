# Trade Manager - Implementation Plan
## Portfolio & Risk Engine for MIDAS

**Status:** 📋 PLANNING  
**Version:** 1.0  
**Last Updated:** November 2025  
**Based on:** Grok AI Architecture Feedback + MIDAS Trade Hub Integration

**⚠️ CRITICAL:** This is the global risk brain that receives raw signals from Signal Generator and applies ALL "Thou Shalt Not" rules before any order reaches Execution Service. It replaces the "execution half" of the old Run Engine and is the single source of truth for all risk management.

**🚨 CRITICAL FIXES (Grok AI Review - November 2025):**

The following fixes are **MANDATORY** and address fundamental flaws that would cause risk management failures:

1. **Portfolio Heat:** Fixed to use dollar risk at stop (not notional value) - critical for futures
2. **Correlation:** Replaced Pearson correlation with dynamic factor exposure or realized beta
3. **Daily Loss Limit:** Made volatility-scaled using ATR of equity curve (not static %)
4. **One-Cancels-All:** Added logic to prevent duplicate signals on same symbol/direction
5. **Emergency Flatten:** Added `/api/v1/flatten-all` endpoint with hotkey binding

**See "Critical Implementation Notes" section for full details.**

---

## Table of Contents

1. [Overview](#overview)
2. [Core Responsibilities](#core-responsibilities)
3. [Architecture Integration](#architecture-integration)
4. [Phased Implementation Plan](#phased-implementation-plan)
5. [Global Risk Rules](#global-risk-rules)
6. [Technical Specifications](#technical-specifications)
7. [Integration Points](#integration-points)

---

## Overview

The Trade Manager (formerly "Run Engine" execution component) is the Portfolio & Risk Engine that sits between Signal Generator and Execution Service. It receives lightweight signals and applies comprehensive global risk checks, position sizing, correlation analysis, and drawdown halts before emitting enriched OrderIntent objects.

### Key Features

- **Global Risk Checks:** Portfolio heat, max drawdown, correlation halts, sector exposure limits
- **Position Sizing:** Volatility-adjusted position sizing, pyramiding rules, daily loss limits
- **Signal Enrichment:** Transforms raw signals into OrderIntent with risk-adjusted quantities
- **Single Source of Truth:** All risk rules enforced here - nothing leaks past to Execution Service
- **Critical Path:** Runs live, low-latency, but not as fast as Signal Generator (sub-100ms target)

### Integration with Existing MIDAS Stack

- **Signal Generator:** Subscribes to signal stream (Redis Stream / BullMQ)
- **Execution Service:** Emits OrderIntent to execution queue
- **Database:** Tracks portfolio state, risk metrics, position sizing history
- **Redis:** Caches portfolio state for fast lookups
- **Trade Hub:** Displays risk metrics and portfolio dashboard

---

## Core Responsibilities

### What Trade Manager Does

1. **Receives Raw Signals:** Subscribes to signal stream from Signal Generator
2. **Applies Global Risk Rules:**
   - Portfolio heat (max 2-4% daily loss → halt everything)
   - Max drawdown from peak equity
   - Max contracts per symbol/sector
   - Correlation kill-switch
   - Volatility scaling
   - Session kill (e.g., no new trades after FOMC)
3. **Position Sizing:** Calculates risk-adjusted position sizes
4. **Pyramiding Rules:** Manages position scaling and add-ons
5. **Emits OrderIntent:** Only if ALL checks pass, emits enriched order intent

### What Trade Manager Does NOT Do

- ❌ **Does NOT generate signals** (that's Signal Generator's job)
- ❌ **Does NOT execute orders** (that's Execution Service's job)
- ❌ **Does NOT research strategies** (that's Alpha Miner's job)
- ❌ **Does NOT manage individual strategy risk** (that's Signal Generator's TSN filters)

---

## Architecture Integration

### High-Level Flow

```
Signal Generator (midas-signalgens)
  → Emits lightweight signal: { strategyId, symbol, direction, confidence, timestamp }
        ↓
Trade Manager (midas-trade-manager)
  → Subscribes to signal stream
  → Applies ALL global risk checks:
     - Portfolio heat check
     - Max drawdown check
     - Correlation check
     - Sector exposure check
     - Volatility scaling
     - Session kill-switch
  → Calculates position sizing
  → Applies pyramiding rules
  → Emits OrderIntent: { strategyId, symbol, direction, quantity, entry, stop, target, riskAdjusted }
        ↓
Execution Service (midas-execution)
  → Receives OrderIntent
  → Executes via IBKR
```

### Component Structure

```
midas-trade-manager/
├── risk/                      # Global risk checks
│   ├── portfolioHeat.js      # Portfolio heat calculation & limits
│   ├── drawdownHalt.js        # Max drawdown from peak equity
│   ├── correlationKill.js     # Correlation kill-switch
│   ├── sectorExposure.js       # Max contracts per sector
│   ├── volatilityScaling.js   # Volatility-based position sizing
│   └── sessionKill.js         # Session kill-switch (FOMC, etc.)
├── sizing/                    # Position sizing logic
│   ├── positionSizer.js       # Risk-adjusted position sizing
│   ├── pyramiding.js          # Pyramiding rules
│   └── dailyLossLimit.js      # Daily loss limit enforcement
├── portfolio/                 # Portfolio state management
│   ├── stateManager.js         # Tracks portfolio state
│   ├── positionTracker.js      # Tracks all positions
│   └── equityTracker.js        # Tracks equity curve
├── signal/                    # Signal processing
│   ├── signalSubscriber.js    # Subscribes to signal stream
│   ├── signalProcessor.js     # Processes signals
│   └── orderIntentEmitter.js  # Emits OrderIntent
├── jobs/                      # Trade Manager jobs
│   ├── riskMonitor.js         # Continuous risk monitoring
│   └── portfolioUpdater.js    # Portfolio state updates
└── config/
    └── config.json            # Trade Manager configuration
```

---

## Phased Implementation Plan

### PHASE 1: Foundation & Signal Subscription (1 week)
**Goal:** Set up core infrastructure and signal stream subscription

#### 1.1 Create Trade Manager Configuration
- [ ] Create `midas-trade-manager/config/config.json`:
  - Portfolio heat limits (2-4% daily loss)
  - Max drawdown thresholds
  - Correlation thresholds
  - Sector exposure limits
  - Volatility scaling parameters
  - Session kill-switch rules
  - Position sizing rules

#### 1.2 Create Signal Subscriber
- [ ] Create `midas-trade-manager/signal/signalSubscriber.js`:
  - Function: `subscribeToSignalStream()`
  - Subscribes to Redis Stream or BullMQ queue
  - Listens for signals from Signal Generator
  - Handles signal format: `{ strategyId, symbol, direction, confidence, timestamp }`
  - Forwards signals to processor

#### 1.3 Create Signal Processor
- [ ] Create `midas-trade-manager/signal/signalProcessor.js`:
  - Function: `processSignal(signal)`
  - Validates signal format
  - **MUST-ADD:** One-Cancels-All (OCA) logic for duplicate signals
  - **Why:** You will get 5 signals for the exact same move (different strategies seeing the same breakdown). Without OCA you turn a 1-contract idea into 5 contracts.
  - **Implementation:**
    ```javascript
    // Compute signal fingerprint: symbol + direction + bar timestamp rounded to 5-min
    const fingerprint = `${signal.symbol}-${signal.direction}-${Math.floor(signal.timestamp / 300000) * 300000}`;
    
    // Check if another signal with same fingerprint in last 15 minutes
    const recentSignals = getRecentSignals(fingerprint, 15 * 60 * 1000);
    if (recentSignals.length > 0) {
      // Merge or take highest confidence one only
      const bestSignal = recentSignals.reduce((best, current) => 
        current.confidence > best.confidence ? current : best
      );
      if (bestSignal.id === signal.id) {
        // This is the best signal, proceed
      } else {
        // Another signal is better, block this one
        return { allowed: false, reason: 'OCA: Duplicate signal, higher confidence signal exists' };
      }
    }
    ```
  - Enriches signal with portfolio context
  - Routes to risk engine
  - Handles errors gracefully

**Deliverables:**
- ✅ Signal subscription working
- ✅ Signal processing pipeline ready
- ✅ Configuration system in place

---

### PHASE 2: Global Risk Rules Implementation (2 weeks)
**Goal:** Implement all global risk checks

#### 2.1 Portfolio Heat Check
- [ ] Create `midas-trade-manager/risk/portfolioHeat.js`:
  - Function: `checkPortfolioHeat(signal, portfolioState)`
  - **CRITICAL FIX:** Use dollar risk at stop (not notional value)
  - **Why:** For futures, notional value is meaningless (ES and 6J have wildly different notional). Dollar risk at stop is the only heat metric that actually matters.
  - **TIER-1 SHOWSTOPPER FIX #3:** Signal MUST include stopPrice or stopDistanceTicks
  - **Why:** Signal Generator emits only direction + confidence. Trade Manager has no idea what the stop distance is → cannot compute true dollar risk → heat check is fake.
  - **Exact Fix Required:** Signal Generator MUST emit stopPrice or stopDistanceTicks with every signal. No exceptions.
  - **Signal Format Update:**
    ```javascript
    {
      strategyId: string,
      symbol: string,
      direction: 'long' | 'short',
      confidence: number,
      entry: number,
      stopPrice: number,        // ⚠️ MANDATORY - TIER-1 FIX #3
      stopDistanceTicks: number, // Alternative to stopPrice
      atrDistance: number,      // ATR-based stop distance
      target: number,
      timestamp: number
    }
    ```
  - **Calculation:**
    ```javascript
    // For each position: dollar risk = position size × stop distance × $ per point
    // For new signal: dollar risk = quantity × Math.abs(entry - stopPrice) × dollarsPerPoint
    // Portfolio heat = total dollar risk / equity
    ```
  - Calculates current portfolio heat: `sum(positionDollarRisk) / equity`
  - Calculates new position dollar risk: `quantity × Math.abs(entry - signal.stopPrice) × dollarsPerPoint`
  - **Blocks if:** `(currentDollarRisk + newPositionDollarRisk) / equity > 0.04` (4% daily loss limit)
  - **Halt everything if:** Daily P&L < -2% of equity
  - Returns: `{ allowed: boolean, reason: string, action: 'BLOCK' | 'HALT_ALL', dollarRisk: number }`

#### 2.2 Max Drawdown Check
- [ ] Create `midas-trade-manager/risk/drawdownHalt.js`:
  - Function: `checkMaxDrawdown(portfolioState)`
  - Tracks peak equity (highest equity in last 30 days)
  - Calculates current drawdown: `(peak - current) / peak`
  - **Halt if:** Drawdown > 4% from peak
  - Returns: `{ allowed: boolean, reason: string, drawdown: number }`

#### 2.3 Correlation Kill-Switch
- [ ] Create `midas-trade-manager/risk/correlationKill.js`:
  - Function: `checkCorrelation(signal, portfolioState)`
  - **CRITICAL FIX:** Replace Pearson correlation with dynamic factor exposure or realized beta
  - **Why:** Pearson correlation on returns is laggy and useless intraday. Need real-time factor exposure.
  - **Implementation Options:**
    - **Option 1:** Realized beta to SPY or basket over last 20-60 minutes
    - **Option 2:** Dynamic factor model exposure (momentum vs mean-reversion vs carry)
  - **Blocks if:** New position increases any factor exposure >40% of portfolio risk
  - **Factor Exposure Calculation:**
    ```javascript
    // Calculate exposure to each factor (momentum, mean-reversion, carry)
    // Factor exposure = sum(positionDollarRisk × factorBeta) / totalPortfolioRisk
    // Block if: (currentFactorExposure + newPositionFactorExposure) > 0.40
    ```
  - Prevents over-concentration in correlated trades
  - Returns: `{ allowed: boolean, reason: string, factorExposure: number, factorType: string }`

#### 2.4 Sector Exposure Check
- [ ] Create `midas-trade-manager/risk/sectorExposure.js`:
  - Function: `checkSectorExposure(signal, portfolioState)`
  - Groups positions by sector (e.g., ES, NQ, RTY = equity indices)
  - **Blocks if:** Sector exposure > max contracts per sector
  - Prevents over-concentration in single sector
  - Returns: `{ allowed: boolean, reason: string, sectorExposure: number }`

#### 2.5 Volatility Scaling
- [ ] Create `midas-trade-manager/risk/volatilityScaling.js`:
  - Function: `scaleByVolatility(signal, portfolioState)`
  - Calculates ATR-based volatility adjustment
  - Reduces position size when volatility is high
  - Increases position size when volatility is low
  - Returns: `{ adjustedQuantity: number, volatilityMultiplier: number }`

#### 2.6 Session Kill-Switch
- [ ] Create `midas-trade-manager/risk/sessionKill.js`:
  - Function: `checkSessionKill(signal, portfolioState)`
  - **Blocks if:** FOMC announcement day (no new trades)
  - **Blocks if:** Major economic data release (configurable)
  - **Blocks if:** Market holiday
  - **TIER-2 CRITICAL FIX #8:** Blocks if last 15 minutes of trading session (MANDATORY)
    - **Why:** Classic overnight gap killer. Avoids getting stuck overnight on illiquid contracts.
    - **Implementation:** 
      ```javascript
      function checkSessionKill(signal) {
        const minutesUntilClose = getMinutesUntilMarketClose();
        if (minutesUntilClose < 15) {
          return { 
            allowed: false, 
            reason: 'SESSION_END',
            action: 'BLOCK'
          };
        }
        // ... other session checks
      }
      ```
  - Returns: `{ allowed: boolean, reason: string }`

**Deliverables:**
- ✅ All global risk checks implemented
- ✅ Portfolio heat calculation working
- ✅ Drawdown halt working
- ✅ Correlation kill-switch working
- ✅ Sector exposure limits working
- ✅ Volatility scaling working
- ✅ Session kill-switch working

---

### PHASE 3: Position Sizing & Pyramiding (1 week)
**Goal:** Implement position sizing and pyramiding rules

#### 3.1 Position Sizer
- [ ] Create `midas-trade-manager/sizing/positionSizer.js`:
  - Function: `calculatePositionSize(signal, portfolioState, riskRules)`
  - **MUST-ADD:** Dynamic fractional Kelly sizing
  - **Why:** Fixed % risk per trade is amateur hour. Pros use Kelly criterion with volatility scaling.
  - **Implementation:**
    ```javascript
    // Calculate rolling 60-day win rate & payoff ratio
    const winRate = calculateRollingWinRate(strategyId, 60);
    const avgWin = calculateAverageWin(strategyId, 60);
    const avgLoss = calculateAverageLoss(strategyId, 60);
    const payoffRatio = avgWin / avgLoss;
    
    // Fractional Kelly: f = (winRate * payoffRatio - (1 - winRate)) / payoffRatio
    const kellyFraction = (winRate * payoffRatio - (1 - winRate)) / payoffRatio;
    // Use fractional Kelly (usually 0.15-0.35 of full Kelly)
    const fractionalKelly = Math.max(0.15, Math.min(0.35, kellyFraction * 0.25));
    
    // Override with volatility scaling
    const volatilityMultiplier = calculateVolatilityMultiplier(signal.symbol);
    const adjustedKelly = fractionalKelly * volatilityMultiplier;
    
    // Position size = equity * adjustedKelly / (stopDistance * dollarsPerPoint)
    ```
  - Base sizing: `(equity * adjustedKelly) / (stopDistance * dollarsPerPoint)`
  - Applies volatility scaling
  - Applies sector exposure limits
  - Applies max contracts per symbol
  - Returns: `{ quantity: number, riskDollars: number, stopDistance: number, kellyFraction: number }`

#### 3.2 Pyramiding Rules
- [ ] Create `midas-trade-manager/sizing/pyramiding.js`:
  - Function: `checkPyramiding(signal, portfolioState)`
  - **Allows pyramiding if:**
    - Win rate > 70%
    - R:R > 3:1
    - Current position is profitable
    - Max pyramid size not exceeded
  - Returns: `{ allowed: boolean, maxPyramidSize: number }`

#### 3.3 Daily Loss Limit
- [ ] Create `midas-trade-manager/sizing/dailyLossLimit.js`:
  - Function: `checkDailyLossLimit(portfolioState)`
  - **CRITICAL FIX:** Make daily loss limit volatility-scaled (not static %)
  - **Why:** On a $10M account, -2% is fine. On a $500k account it's a rounding error. Need volatility-adjusted limits.
  - **Implementation:**
    ```javascript
    // Calculate 20-day ATR of equity curve
    const equityATR = calculateATR(equityCurve, 20);
    // Max daily loss = X × equityATR (e.g., X = 2.0 means 2x ATR)
    const maxDailyLoss = config.dailyLossMultiplier * equityATR;
    ```
  - Calculates daily P&L (realized + unrealized)
  - **Halt if:** Daily P&L < -maxDailyLoss (volatility-scaled soft halt)
  - **Emergency halt if:** Daily P&L < -maxDailyLoss * 2 (volatility-scaled hard halt)
  - Returns: `{ allowed: boolean, reason: string, dailyPnL: number, maxDailyLoss: number, equityATR: number }`

**Deliverables:**
- ✅ Position sizing working
- ✅ Pyramiding rules implemented
- ✅ Daily loss limit enforcement working

---

### PHASE 4: Portfolio State Management (1 week)
**Goal:** Track portfolio state and equity curve

#### 4.1 Portfolio State Manager
- [ ] Create `midas-trade-manager/portfolio/stateManager.js`:
  - Function: `getPortfolioState()`
  - Tracks all open positions
  - Tracks daily P&L
  - Tracks peak equity
  - Caches in Redis (TTL: 5 seconds)
  - Returns: `{ positions: [], equity: number, dailyPnL: number, peakEquity: number }`

#### 4.2 Position Tracker
- [ ] Create `midas-trade-manager/portfolio/positionTracker.js`:
  - Function: `updatePosition(symbol, quantity, price)`
  - Tracks position changes
  - Updates portfolio state
  - Stores in database for audit trail

#### 4.3 Equity Tracker
- [ ] Create `midas-trade-manager/portfolio/equityTracker.js`:
  - Function: `updateEquity(newEquity)`
  - Tracks equity curve
  - Calculates peak equity
  - Stores in database for analysis

**Deliverables:**
- ✅ Portfolio state tracking working
- ✅ Position tracking working
- ✅ Equity curve tracking working

---

### PHASE 5: OrderIntent Emission (1 week)
**Goal:** Emit enriched OrderIntent to Execution Service

#### 5.1 OrderIntent Builder
- [ ] Create `midas-trade-manager/signal/orderIntentEmitter.js`:
  - Function: `buildOrderIntent(signal, riskCheck, positionSize)`
  - Combines signal + risk checks + position sizing
  - Creates OrderIntent object:
    ```javascript
    {
      strategyId: string,
      symbol: string,
      direction: 'long' | 'short',
      quantity: number, // Risk-adjusted
      entry: number,
      stop: number,
      target: number,
      riskAdjusted: boolean,
      riskMetrics: {
        portfolioHeat: number,
        drawdown: number,
        correlation: number,
        sectorExposure: number
      },
      timestamp: number
    }
    ```

#### 5.2 OrderIntent Queue
- [ ] Add `order-intent-queue` to `jobs/queues.js`:
  - Queue for OrderIntent objects
  - High priority (critical path)
  - Execution Service subscribes to this queue

#### 5.3 Integration with Execution Service
- [ ] Update Execution Service to subscribe to `order-intent-queue`
- [ ] Verify OrderIntent format matches Execution Service expectations

**Deliverables:**
- ✅ OrderIntent emission working
- ✅ Queue integration complete
- ✅ Execution Service integration verified

---

### PHASE 6: Risk Monitoring & Alerts (1 week)
**Goal:** Continuous risk monitoring and alerting

#### 6.1 Risk Monitor Job
- [ ] Create `midas-trade-manager/jobs/riskMonitor.js`:
  - Function: `monitorRisk()`
  - Runs every 60 seconds
  - Checks all risk metrics
  - Triggers alerts if thresholds exceeded
  - Updates portfolio state

#### 6.2 Alert System
- [ ] Integrate with existing alerting system:
  - Portfolio heat alerts
  - Drawdown alerts
  - Correlation alerts
  - Daily loss limit alerts

#### 6.3 Real-Time Strategy Pause from Dark Forest Monitor
- [ ] **MUST-ADD:** Subscribe to `strategy-health` pub/sub channel from `midas-darkforest` module
- [ ] **Why:** Trade Manager should auto-pause strategies that the Dark Forest service just marked as decaying
- [ ] **Module:** Integrates with separate `midas-darkforest` module (see ALPHA_MINER.md for module details)
- [ ] **Implementation:**
  ```javascript
  // Subscribe to strategy-health channel (published by midas-darkforest)
  redis.subscribe('strategy-health', (message) => {
    const strategy = JSON.parse(message);
    
    // Check decay conditions (same thresholds as Alpha Miner)
    if (strategy.half_life_months < 6 || strategy.toxicity > 0.7) {
      logger.warn('Dark Forest Monitor detected strategy decay', {
        strategyId: strategy.id,
        halfLifeMonths: strategy.half_life_months,
        toxicity: strategy.toxicity,
        status: strategy.status
      });
      
      // Immediately block new signals from this strategyId
      blockStrategy(strategy.id);
      
      // Pause strategy in Strategy Registry
      pauseStrategy(strategy.id);
      
      // Log pause action
      logStrategyPause(strategy.id, 'DARK_FOREST_DECAY', {
        halfLifeMonths: strategy.half_life_months,
        toxicity: strategy.toxicity,
        timestamp: strategy.timestamp
      });
      
      // Send alert
      await sendAlert({
        type: 'strategy-decay-detected',
        severity: 'warning',
        title: 'Strategy Decay Detected',
        message: `Strategy ${strategy.id} marked as decaying by Dark Forest Monitor - auto-paused`,
        strategyId: strategy.id
      });
    }
  });
  ```
- [ ] Create `blockStrategy(strategyId)` function to prevent new signals
- [ ] Integrate with Strategy Registry to pause strategies
- [ ] Handle re-enablement when Dark Forest Monitor reports recovery

**Deliverables:**
- ✅ Risk monitoring working
- ✅ Alert system integrated
- ✅ Real-time strategy pause from Dark Forest Monitor working

---

### PHASE 7: Emergency Controls (1 week)
**Goal:** Implement emergency flatten and kill-switch functionality

#### 7.1 Emergency Flatten-All Endpoint (TIER-1 FIX #4 - EXACT CODE)
- [ ] **TIER-1 SHOWSTOPPER FIX #4:** Create `/api/v1/flatten-all` endpoint with global halt flag
- [ ] **Why:** When the Fed surprises or you get hacked, you need to be flat in <3 seconds. But Signal Generator keeps firing for minutes while you flatten. You die from new entries during the flatten.
- [ ] **Exact Fix Required:** Add global atomic flag in Redis: `midas:trading:halted`
- [ ] **EXACT Implementation (Production-Grade):**
  ```typescript
  // trade-manager/api/flattenAll.ts
  import { redis } from '../../config/redisConfig';
  import { db } from '../../config/db';
  import { executionQueue } from '../../jobs/queues';
  
  app.post('/api/v1/flatten-all', async (req, res) => {
    // ⚠️ TIER-1 FIX #4: Set global halt flag FIRST (before flattening)
    await redis.set('midas:trading:halted', 'EMERGENCY_FLATTEN', 'EX', 3600);
    
    // Get all open positions
    const positions = await db('positions').where('status', 'OPEN');
    
    // Queue flatten jobs for all positions
    for (const pos of positions) {
      await executionQueue.add('flatten', { 
        positionId: pos.id, 
        reason: 'EMERGENCY' 
      });
    }
    
    res.json({ 
      status: 'FLATTENING_ALL', 
      count: positions.length,
      tradingHalted: true
    });
  });
  ```
- [ ] **CRITICAL:** Sets `midas:trading:halted` flag FIRST (before flattening positions)
- [ ] **CRITICAL:** Signal Generator checks this flag on every bar → instantly stops emitting
- [ ] **CRITICAL:** Survives process restarts (stored in Redis with 1-hour TTL)
- [ ] Add authentication (admin only)
- [ ] Add audit logging

#### 7.2 Physical Hotkey Binding
- [ ] **STRONGLY RECOMMENDED:** Bind emergency flatten to physical red button
- [ ] **Implementation:**
  - Use keyboard shortcut (e.g., Ctrl+Shift+F)
  - Or physical button via GPIO (Raspberry Pi) or USB device
  - Calls `/api/v1/flatten-all` endpoint
- [ ] Add confirmation dialog (but allow bypass for true emergencies)

#### 7.3 Max Concurrent Positions Limit (Nice-to-Have)
- [ ] Add global limit: never more than N open trades (e.g., 12)
- [ ] **Why:** Prevents over-exposure even if all individual checks pass
- [ ] **Implementation:**
  ```javascript
  const currentPositions = getOpenPositions().length;
  if (currentPositions >= config.maxConcurrentPositions) {
    return { allowed: false, reason: `Max concurrent positions limit: ${config.maxConcurrentPositions}` };
  }
  ```

**Deliverables:**
- ✅ Emergency flatten-all endpoint working
- ✅ Physical hotkey binding (optional)
- ✅ Max concurrent positions limit (optional)

---

## Global Risk Rules

### Portfolio Heat (Max 2-4% Daily Loss)

**Rule:** Maximum portfolio heat = 4% of equity at risk

**CRITICAL FIX:** Use dollar risk at stop (not notional value)

**Calculation:**
```javascript
// For each position: dollar risk = position size × stop distance × $ per point
// Portfolio heat = total dollar risk / equity
function calculatePortfolioHeat(positions, equity) {
  let totalDollarRisk = 0;
  for (const position of positions) {
    const stopDistance = Math.abs(position.entry - position.stop);
    const dollarsPerPoint = getDollarsPerPoint(position.symbol);
    const dollarRisk = Math.abs(position.quantity) * stopDistance * dollarsPerPoint;
    totalDollarRisk += dollarRisk;
  }
  return totalDollarRisk / equity;
}
```

**Why:** For futures, notional value is meaningless (ES and 6J have wildly different notional). Dollar risk at stop is the only heat metric that actually matters.

**Actions:**
- **Soft halt (2%):** Reduce position sizes by 50%
- **Hard halt (4%):** Block all new trades, flatten existing positions

### Max Drawdown from Peak Equity

**Rule:** Maximum drawdown = 4% from peak equity

**Calculation:**
```javascript
drawdown = (peakEquity - currentEquity) / peakEquity
```

**Actions:**
- **Alert (2%):** Send alert, reduce position sizes
- **Halt (4%):** Block all new trades, flatten existing positions

### Correlation Kill-Switch

**Rule:** Maximum factor exposure = 40% of portfolio risk

**CRITICAL FIX:** Replace Pearson correlation with dynamic factor exposure or realized beta

**Calculation:**
```javascript
// Option 1: Realized beta to SPY or basket over last 20-60 minutes
function calculateRealizedBeta(signal, portfolioState) {
  const recentReturns = getRecentReturns(signal.symbol, 60); // 60 minutes
  const spyReturns = getRecentReturns('SPY', 60);
  const beta = calculateBeta(recentReturns, spyReturns);
  return beta;
}

// Option 2: Dynamic factor model exposure
function calculateFactorExposure(signal, portfolioState) {
  // Calculate exposure to each factor (momentum, mean-reversion, carry)
  const momentumExposure = calculateMomentumExposure(signal, portfolioState);
  const meanReversionExposure = calculateMeanReversionExposure(signal, portfolioState);
  const carryExposure = calculateCarryExposure(signal, portfolioState);
  
  // Factor exposure = sum(positionDollarRisk × factorBeta) / totalPortfolioRisk
  return { momentum: momentumExposure, meanReversion: meanReversionExposure, carry: carryExposure };
}
```

**Why:** Pearson correlation on returns is laggy and useless intraday. Need real-time factor exposure.

**Actions:**
- **Block if:** New position increases any factor exposure >40% of portfolio risk
- **Reason:** Prevents over-concentration in correlated trades

### Sector Exposure Limits

**Rule:** Maximum contracts per sector (configurable)

**Example Limits:**
- Equity indices (ES, NQ, RTY): 50 contracts total
- Energy (CL, NG): 30 contracts total
- Metals (GC, SI): 20 contracts total

**Actions:**
- **Block if:** Sector exposure > limit
- **Reason:** Prevents over-concentration in single sector

### Volatility Scaling

**Rule:** Scale position size by volatility (ATR-based)

**Calculation:**
```javascript
volatilityMultiplier = normalizedATR / 20 // Normalize to 20-point ATR for ES
adjustedQuantity = baseQuantity * volatilityMultiplier
```

**Actions:**
- **Reduce size if:** Volatility > 1.5x average
- **Increase size if:** Volatility < 0.75x average

### Session Kill-Switch

**Rule:** Block new trades during high-risk sessions

**Blocked Sessions:**
- FOMC announcement days (no new trades 1 hour before/after)
- Major economic data releases (configurable)
- Market holidays
- First 30 minutes of trading session
- **NEW (Nice-to-Have):** Last 15 minutes of trading session
  - **Why:** Avoids getting stuck overnight on illiquid contracts

**Actions:**
- **Block if:** Session is blocked
- **Reason:** Prevents trading during high-volatility events or illiquid periods

---

## Technical Specifications

### Signal Input Format

```javascript
{
  strategyId: string,
  symbol: string,
  direction: 'long' | 'short',
  confidence: number, // 0-100
  entry: number,
  stop: number,
  target: number,
  timestamp: number
}
```

### OrderIntent Output Format

```javascript
{
  strategyId: string,
  symbol: string,
  direction: 'long' | 'short',
  quantity: number, // Risk-adjusted (Kelly-based)
  entry: number,
  stop: number,
  target: number,
  riskAdjusted: boolean,
  riskMetrics: {
    portfolioHeat: number, // Dollar risk at stop / equity
    drawdown: number,
    factorExposure: { // NEW: Dynamic factor exposure
      momentum: number,
      meanReversion: number,
      carry: number
    },
    sectorExposure: number,
    volatilityMultiplier: number,
    kellyFraction: number, // NEW: Fractional Kelly used
    dollarRiskAtStop: number // NEW: Dollar risk for this position
  },
  ocaFingerprint: string, // NEW: Signal fingerprint for OCA logic
  timestamp: number
}
```

### Risk Check Result Format

```javascript
{
  allowed: boolean,
  reason: string,
  action: 'ALLOW' | 'BLOCK' | 'HALT_ALL' | 'REDUCE_SIZE' | 'OCA_MERGE',
  adjustedQuantity?: number,
  riskMetrics: {
    portfolioHeat: number, // Dollar risk at stop / equity
    drawdown: number,
    factorExposure: { // Dynamic factor exposure
      momentum: number,
      meanReversion: number,
      carry: number
    },
    sectorExposure: number,
    volatilityMultiplier: number,
    kellyFraction: number,
    dollarRiskAtStop: number,
    maxDailyLoss: number, // Volatility-scaled daily loss limit
    equityATR: number // 20-day ATR of equity curve
  },
  ocaInfo?: { // NEW: OCA merge information
    mergedWith: string, // Signal ID that was merged
    keptSignal: string // Signal ID that was kept
  }
}
```

---

## Integration Points

### With Signal Generator

- **Receives:** Lightweight signals via Redis Stream / BullMQ
- **Format:** `{ strategyId, symbol, direction, confidence, timestamp }`
- **Latency:** Sub-100ms processing target

### With Execution Service

- **Emits:** Enriched OrderIntent via `order-intent-queue`
- **Format:** Full OrderIntent with risk-adjusted quantities
- **Guarantee:** Only emits if ALL risk checks pass

### With Database

- **Stores:** Portfolio state, risk metrics, position sizing history
- **Tables:**
  - `portfolio_state` - Current portfolio state
  - `risk_metrics` - Historical risk metrics
  - `position_sizing_history` - Position sizing audit trail
  - `signal_fingerprints` - OCA signal fingerprint tracking (Redis with TTL: 15 minutes)
  - `strategy_blocks` - Blocked strategies from Dark Forest Monitor (Redis)
  - `emergency_flatten_logs` - Emergency flatten audit trail

### With Redis

- **Caches:** Portfolio state (TTL: 5 seconds)
- **Streams:** Signal stream subscription
- **Queues:** OrderIntent queue

### With Trade Hub UI

- **Displays:** Real-time risk metrics, portfolio heat, drawdown
- **Updates:** WebSocket updates for risk metrics

### With Shared Module

- **Uses:** OrderIntent type definition from `shared/types/OrderIntent.ts`
- **Uses:** Signal type definition from `shared/types/Signal.ts`
- **Uses:** Risk primitives (position sizing, correlation) from `shared/risk/`
- **Uses:** Risk limit constants from `shared/constants/riskLimits.ts`

### With Redis Stream / BullMQ

- **Subscribes:** To signal stream from Signal Generator via BullMQ `signal-queue`
- **Emits:** OrderIntent to Execution Service via BullMQ `order-intent-queue`
- **Format:** Lightweight signals: `{ strategyId, symbol, direction, confidence, timestamp }`
- **Latency:** Sub-100ms processing target

---

## Timeline Estimate

- **Phase 1:** 1 week (Foundation & Signal Subscription)
- **Phase 2:** 2 weeks (Global Risk Rules Implementation)
- **Phase 3:** 1 week (Position Sizing & Pyramiding)
- **Phase 4:** 1 week (Portfolio State Management)
- **Phase 5:** 1 week (OrderIntent Emission)
- **Phase 6:** 1 week (Risk Monitoring & Alerts)
- **Phase 7:** 1 week (Emergency Controls)

**Total Estimated Time:** 8 weeks

---

## Critical Implementation Notes

### ⚠️ MANDATORY: Single Source of Truth for Risk

- **ALL** risk rules enforced in Trade Manager
- **NO** risk checks in Signal Generator (that's TSN filters, different purpose)
- **NO** risk checks in Execution Service (just executes orders)
- **Nothing** leaks past Trade Manager without risk checks

### ⚠️ TIER-1 SHOWSTOPPER FIXES (Must Implement Before Production)

1. **Dark Forest Strategy Pause Check (Fix #2):**
   - **MUST** check `strategy:health:{strategyId}` Redis key BEFORE any risk checks
   - **MUST** be the very first check in `signalProcessor.js`
   - **MUST** bypass everything else if status === 'DECAYING'
   - **Code:** `const health = await redis.get(`strategy:health:${signal.strategyId}`); if (health && JSON.parse(health).status === 'DECAYING') return { allowed: false, reason: 'DARKFOREST_KILL' };`

2. **Global Trading Halt Check (Fix #4):**
   - **MUST** check `midas:trading:halted` Redis flag BEFORE any risk checks
   - **MUST** be checked immediately after Dark Forest check
   - **Code:** `const tradingHalted = await redis.get('midas:trading:halted'); if (tradingHalted === 'true') return { allowed: false, reason: 'TRADING_HALTED' };`

3. **Signal stopPrice Requirement (Fix #3):**
   - **MUST** validate that signal includes stopPrice or stopDistanceTicks
   - **MUST** reject signals without stopPrice (cannot compute dollar risk)
   - **Code:** `if (!signal.stopPrice && !signal.stopDistanceTicks) throw new Error('Signal missing stopPrice');`

### ⚠️ TIER-2 CRITICAL FIXES (Implement Within 2 Weeks)

4. **OCA Fingerprint (Fix #5):**
   - **MUST** use session-day + rounded 5-minute clock time (YYYY-MM-DD:HHMM)
   - **MUST NOT** use actual bar timestamp (different timeframes have different bar times)
   - **Code:** `const fingerprint = `${signal.symbol}-${signal.direction}-${sessionDay}:${roundedTime}`;`

5. **Equity Curve Tracker (Fix #6):**
   - **MUST** write equity every 60 seconds to Redis sorted set
   - **MUST** calculate 20-day ATR of equity curve
   - **MUST** use for volatility-scaled daily loss limit

6. **Max Concurrent Positions (Fix #7):**
   - **MUST** hard cap at 12-15 concurrent trades globally
   - **MUST** check BEFORE position sizing

7. **Session End Block (Fix #8):**
   - **MUST** block if minutesUntilClose() < 15
   - **MUST** enforce in both Signal Generator (TSN filter) and Trade Manager (session kill)

### ⚠️ MANDATORY: Global Risk Rules Apply to ALL Strategies

- Portfolio heat limit applies to **all** strategies combined
- Max drawdown applies to **entire** portfolio
- Correlation check applies to **all** positions
- Sector exposure applies to **all** positions in sector

### ⚠️ MANDATORY: OrderIntent Only Emitted if ALL Checks Pass

- If **ANY** risk check fails, signal is blocked
- If **ANY** risk check requires halt, all trading stops
- OrderIntent is **guaranteed** to have passed all risk checks

### ⚠️ CRITICAL FIXES (Must Implement Before Production)

1. **Portfolio Heat Calculation:**
   - **MUST** use dollar risk at stop (not notional value)
   - Formula: `dollar risk = position size × stop distance × $ per point`
   - For futures, notional value is meaningless (ES vs 6J have wildly different notional)

2. **Correlation Kill-Switch:**
   - **MUST** replace Pearson correlation with dynamic factor exposure or realized beta
   - Use realized beta to SPY/basket over last 20-60 minutes
   - Or use dynamic factor model (momentum vs mean-reversion vs carry)
   - Block if new position increases any factor exposure >40% of portfolio risk

3. **Daily Loss Limit:**
   - **MUST** make volatility-scaled using ATR of equity curve
   - Formula: `maxDailyLoss = multiplier × 20-day ATR of equity curve`
   - On $10M account, -2% is fine. On $500k account it's a rounding error.

4. **One-Cancels-All (OCA) Logic (TIER-2 FIX #5):**
   - **MANDATORY:** Prevent duplicate signals on same symbol/direction
   - **TIER-2 CRITICAL FIX #5:** OCA fingerprint uses bar timestamp — but different timeframes have different bar times
   - **Why:** Two strategies on 5-min and 15-min will have different timestamps → OCA fails → 2× exposure
   - **Exact Fix Required:** Use session-day + rounded 5-minute clock time (e.g., `2025-11-22:1430`) as fingerprint, not actual bar timestamp
   - **Implementation:** See Phase 1.3 for exact code
   - If duplicate signal in last 15 minutes, merge or take highest confidence only

5. **Emergency Flatten-All (TIER-1 FIX #4):**
   - **MANDATORY:** `/api/v1/flatten-all` endpoint
   - **TIER-1 SHOWSTOPPER FIX #4:** No emergency "kill switch" that actually stops Signal Generator
   - **Why:** You added `/flatten-all` — good. But Signal Generator keeps firing for minutes while you flatten. You die from new entries during the flatten.
   - **Exact Fix Required:** Add global atomic flag in Redis: `midas:trading:halted`
   - **Implementation:**
     - Trade Manager sets `midas:trading:halted = 'true'` on emergency flatten
     - Signal Generator checks it **on every bar** → instantly stops emitting
     - Survives process restarts (stored in Redis)
   - Sends market orders for every position + cancels all working orders
   - Must work in <3 seconds
   - Bind to physical red button (strongly recommended)

### ⚠️ FINAL PRE-LAUNCH CHECKLIST (Copy-Paste to Your Team)

Before going live with real size, verify ALL Tier-1 and Tier-2 fixes:

**TIER-1 SHOWSTOPPERS:**
- [ ] **Dark Forest metrics calculated ONLY on pure OOS walk-forward (3:1 ratio)** - Fix #1 (Alpha Miner)
- [ ] **Signal includes stopPrice / stopDistanceTicks (mandatory for dollar risk)** - Fix #3
- [ ] **Trade Manager checks `strategy:health:{strategyId}` Redis key BEFORE any other logic** - Fix #2
- [ ] **Global Redis flag `midas:trading:halted` stops Signal Generator instantly** - Fix #4
  - [ ] Emergency flatten endpoint sets flag BEFORE flattening positions
  - [ ] Signal Generator checks flag on every bar BEFORE signal generation

**TIER-2 CRITICAL:**
- [ ] **OCA fingerprint = `YYYY-MM-DD:HHMM` (5-min rounded session time)** - Fix #5
- [ ] **Equity curve tracker → 20-day ATR → volatility-scaled daily loss limit** - Fix #6
- [ ] **Hard max 15 concurrent positions** - Fix #7
- [ ] **No new trades in last 15 minutes of session** - Fix #8 (enforced in both Signal Gen and Trade Manager)

**VERIFICATION:**
- [ ] **All four Tier-1 fixes have automated tests + CI enforcement**

### ⚠️ MUST-ADD FEATURES (Implement for Production-Grade System)

1. **Dynamic Fractional Kelly Sizing:**
   - Use rolling 60-day win rate & payoff ratio
   - Compute fractional Kelly (usually 0.15-0.35 of full Kelly)
   - Override with volatility scaling
   - Fixed % risk per trade is amateur hour

2. **Real-Time Strategy Pause from Dark Forest Monitor (TIER-1 FIX #2):**
   - Integrates with separate `midas-darkforest` module
   - Subscribe to `strategy-health` pub/sub channel (published by midas-darkforest)
   - **CRITICAL:** Check `strategy:health:{strategyId}` Redis key BEFORE any risk checks
   - Auto-pause strategies when `half_life_months < 6` or `toxicity > 0.7`
   - Immediately block new signals from decaying strategies
   - See ALPHA_MINER.md for midas-darkforest module implementation details

3. **Max Concurrent Positions Limit (TIER-2 FIX #7 - MANDATORY):**
   - **TIER-2 CRITICAL FIX #7:** Hard cap at 12-15 concurrent trades globally
   - Prevents over-exposure even if all individual checks pass
   - Must check BEFORE position sizing

4. **No New Trades in Last 15 Min (TIER-2 FIX #8 - MANDATORY):**
   - **TIER-2 CRITICAL FIX #8:** No "no new trades in last 15 minutes" rule enforcement
   - Block new trades in last 15 minutes of session
   - Avoids getting stuck overnight on illiquid contracts
   - **MANDATORY:** Must be enforced in both Signal Generator (TSN filter) AND Trade Manager (session kill)

---

**Last Updated:** November 2025  
**Status:** Planning Phase - Ready for Implementation

