# MIDAS Integration - End-to-End System Integration Guide

**Status:** 📋 PLANNING  
**Version:** 1.0  
**Last Updated:** November 2025  
**Purpose:** Integration of all MIDAS modules and end-to-end system validation

---

## Executive Summary

This document outlines the integration strategy for connecting all five MIDAS modules into a cohesive trading system:

- **Alpha Miner** - Strategy research and discovery
- **Signal Generator** - Real-time signal generation
- **Trade Manager** - Portfolio risk management
- **MIDAS Execution** - Order execution via IBKR
- **Forecast Engine** - Market regime detection

**⚠️ CRITICAL:** Integration testing must validate the complete data flow from research → signals → risk checks → execution → feedback loop.

---

## Table of Contents

1. [Overview](#overview)
2. [System Architecture](#system-architecture)
3. [Data Flow Diagrams](#data-flow-diagrams)
4. [Integration Points](#integration-points)
5. [End-to-End Integration Testing](#end-to-end-integration-testing)
6. [Production Deployment](#production-deployment)
7. [Monitoring and Observability](#monitoring-and-observability)

---

## Overview

The Integration phase connects all MIDAS modules into a unified trading system. This includes:

1. **Module Integration** - Connecting data flows between modules
2. **End-to-End Testing** - Validating complete trading pipeline
3. **Production Deployment** - Deploying integrated system
4. **Monitoring Setup** - Observability and alerting

**Timeline:** Week 6-7 in IMPLEMENTATION_ORDER.md

---

## System Architecture

### High-Level Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                         MIDAS Trading System                      │
├─────────────────────────────────────────────────────────────────┤
│                                                                   │
│  ┌──────────────┐         ┌──────────────┐                      │
│  │ Alpha Miner  │────────▶│  Strategy    │                      │
│  │ (Research)   │         │  Registry    │                      │
│  └──────────────┘         └──────┬───────┘                      │
│                                   │                               │
│  ┌──────────────┐                │                               │
│  │   Forecast    │                │                               │
│  │    Engine     │                │                               │
│  └──────┬───────┘                │                               │
│         │                         │                               │
│         │         ┌───────────────▼───────┐                      │
│         │         │  Signal Generator     │                      │
│         │         │  (Real-time Signals)  │                      │
│         │         └───────────┬───────────┘                      │
│         │                     │                                   │
│         │         ┌───────────▼───────────┐                      │
│         │         │   Trade Manager       │                      │
│         │         │  (Risk Management)    │                      │
│         │         └───────────┬───────────┘                      │
│         │                     │                                   │
│         │         ┌───────────▼───────────┐                      │
│         │         │  Execution Service    │                      │
│         │         │  (IBKR Orders)        │                      │
│         │         └───────────┬───────────┘                      │
│         │                     │                                   │
│         │         ┌───────────▼───────────┐                      │
│         │         │  Position Tracker      │                      │
│         │         │  (P&L Feedback)       │                      │
│         │         └───────────┬───────────┘                      │
│         │                     │                                   │
│         └─────────────────────┼─────────────────────┐           │
│                               │                       │           │
│                    ┌──────────▼───────────┐  ┌───────▼────────┐  │
│                    │  Dark Forest Monitor │  │  Alpha Miner   │  │
│                    │  (Strategy Health)   │──▶│  (Feedback)    │  │
│                    └──────────────────────┘  └─────────────────┘  │
│                                                                   │
└─────────────────────────────────────────────────────────────────┘
```

### Module Dependencies

```
Foundation (shared/, database, Redis)
    │
    ├──▶ Alpha Miner (independent)
    │        │
    │        └──▶ Strategy Registry
    │                 │
    │                 ├──▶ Signal Generator
    │                 │        │
    │                 │        └──▶ Trade Manager
    │                 │                 │
    │                 │                 └──▶ Execution Service
    │                 │                          │
    │                 │                          └──▶ Position Tracker
    │                 │                                   │
    │                 │                                   └──▶ Alpha Miner (feedback)
    │                 │
    │                 └──▶ Dark Forest Monitor
    │                          │
    │                          └──▶ Trade Manager (strategy pause)
    │
    └──▶ Forecast Engine (independent)
             │
             └──▶ Signal Generator (optional regime filtering)
```

---

## Data Flow Diagrams

### Flow 1: Strategy Discovery → Signal Generation

```
Alpha Miner (Research)
    │
    │ Backtests historical data
    │ Computes Dark Forest metrics
    │
    ▼
Strategy Registry (PostgreSQL)
    │
    │ Writes: { id, name, parameters, sharpe, darkforest_score, ... }
    │
    ▼
Redis Cache (strategy:{id}:active)
    │
    │ Caches active strategies
    │
    ▼
Signal Generator
    │
    │ Reads active strategies from Redis
    │ Generates signals based on strategy logic
    │
    ▼
Signal Stream (Redis Stream)
    │
    │ Emits: { strategyId, symbol, direction, entry, stopPrice, target, ... }
```

### Flow 2: Signal → Risk Check → Execution

```
Signal Generator
    │
    │ Emits signal: { strategyId, symbol, direction, entry, stopPrice, ... }
    │
    ▼
Signal Stream (Redis Stream)
    │
    │ Trade Manager subscribes
    │
    ▼
Trade Manager
    │
    │ 1. Check Dark Forest strategy health (FIRST)
    │ 2. Check global trading halt flag
    │ 3. Check portfolio heat (dollar risk at stop)
    │ 4. Check max drawdown
    │ 5. Check correlation/factor exposure
    │ 6. Check sector exposure
    │ 7. Check session kill-switch
    │ 8. Calculate position size (Kelly-based)
    │ 9. Check OCA fingerprint (deduplication)
    │
    ▼
OrderIntent Queue (BullMQ)
    │
    │ Emits: { strategyId, symbol, direction, quantity, entry, stop, target, ... }
    │
    ▼
Execution Service
    │
    │ 1. Validates OrderIntent
    │ 2. Places parent LIMIT order (entry)
    │ 3. Waits for fill
    │ 4. Places children (STP + LMT) with Redis lock
    │ 5. Tracks fills
    │
    ▼
IBKR Gateway
    │
    │ Executes orders
    │ Sends fill confirmations
    │
    ▼
Position Tracker
    │
    │ Updates position state
    │ Calculates realized P&L on close
    │
    ▼
Realized P&L Stream (Redis Stream)
    │
    │ Emits: { strategyId, symbol, realizedPnL, entryPrice, exitPrice, ... }
    │
    ▼
Alpha Miner (Feedback Loop)
    │
    │ Updates strategy performance metrics
    │ Feeds into Dark Forest Monitor
```

### Flow 3: Dark Forest Monitor → Strategy Pause

```
Dark Forest Monitor (Daily Job)
    │
    │ Re-calculates half-life & toxicity for live strategies
    │ Uses realized P&L data from Position Tracker
    │
    ▼
Strategy Health Check
    │
    │ If half_life_months < 6 OR toxicity > 0.7:
    │   Status = 'DECAYING'
    │
    ▼
Redis: strategy:health:{strategyId}
    │
    │ Sets: { status: 'DECAYING', halfLifeMonths: 4.2, toxicity: 0.75 }
    │
    ▼
Pub/Sub: strategy-health channel
    │
    │ Publishes: { id, half_life_months, toxicity, status, timestamp }
    │
    ▼
Trade Manager (Subscriber)
    │
    │ Receives strategy health update
    │ Blocks new signals from decaying strategy
    │ Pauses strategy in Strategy Registry
    │
    ▼
Signal Generator
    │
    │ Checks strategy health before generating signals
    │ Skips decaying strategies
```

### Flow 4: Forecast Engine → Signal Generator (Optional)

```
Forecast Engine (Staggered Jobs)
    │
    │ Calculates regime per timeframe (5min → Yearly)
    │ Uses ADX, Hurst, ADF, VIX
    │
    ▼
Redis Cache: forecast:{symbol}:{timeframe}
    │
    │ Stores: { symbol, timeframe, regime, adx, timestamp }
    │
    ▼
Signal Generator (Optional)
    │
    │ Reads forecast from Redis
    │ Filters signals by regime (e.g., only trade in STRONG_BULL)
    │
    ▼
Signal Stream
```

---

## Integration Points

### Integration Point 1: Alpha Miner → Strategy Registry

**Interface:** Database writes + Redis cache updates

**Alpha Miner writes:**
```javascript
await db('strategies').insert({
  name: 'triple-ma-rsi-v3-es-5m',
  strategy_file: 'tripleMaRsi.js',
  bar_type: '5m',
  parameters: { fast: 20, mid: 50, slow: 200 },
  sharpe: 2.45,
  darkforest_score: 72.3,
  // ... all metrics
});
```

**Redis cache update:**
```javascript
await redis.set(`strategy:${strategyId}:active`, JSON.stringify(strategy), 'EX', 86400);
await redis.sadd('strategies:active', strategyId);
```

**Validation:**
- ✅ Strategy written to database
- ✅ Redis cache updated
- ✅ Active strategies list updated

### Integration Point 2: Strategy Registry → Signal Generator

**Interface:** Redis cache reads

**Signal Generator reads:**
```javascript
const activeStrategyIds = await redis.smembers('strategies:active');
for (const strategyId of activeStrategyIds) {
  const strategyJson = await redis.get(`strategy:${strategyId}:active`);
  const strategy = JSON.parse(strategyJson);
  
  // Generate signals based on strategy
  const signals = await generateSignals(strategy);
}
```

**Validation:**
- ✅ Signal Generator can read active strategies
- ✅ Signals include strategyId
- ✅ Signals include stopPrice (mandatory)

### Integration Point 3: Signal Generator → Trade Manager

**Interface:** Redis Stream

**Signal Generator emits:**
```javascript
await redis.xadd('signal-stream', '*', 
  'strategyId', signal.strategyId,
  'symbol', signal.symbol,
  'direction', signal.direction,
  'entry', signal.entry.toString(),
  'stopPrice', signal.stopPrice.toString(), // ⚠️ MANDATORY
  'target', signal.target.toString(),
  'timestamp', signal.timestamp.toString()
);
```

**Trade Manager consumes:**
```javascript
const signals = await redis.xread('BLOCK', 1000, 'STREAMS', 'signal-stream', lastId);
for (const signal of signals) {
  const result = await processSignal(signal);
  if (result.allowed) {
    await emitOrderIntent(result.orderIntent);
  }
}
```

**Validation:**
- ✅ Signals flow from Signal Generator to Trade Manager
- ✅ Trade Manager processes signals correctly
- ✅ stopPrice present in all signals

### Integration Point 4: Trade Manager → Execution Service

**Interface:** BullMQ queue

**Trade Manager emits:**
```javascript
await orderIntentQueue.add('order-intent', {
  strategyId: orderIntent.strategyId,
  symbol: orderIntent.symbol,
  direction: orderIntent.direction,
  quantity: orderIntent.quantity,
  entry: orderIntent.entry,
  stop: orderIntent.stop,
  target: orderIntent.target,
  riskMetrics: orderIntent.riskMetrics,
  timestamp: Date.now()
});
```

**Execution Service consumes:**
```javascript
orderIntentQueue.process('order-intent', async (job) => {
  const orderIntent = job.data;
  await placeBracketOrder(orderIntent);
});
```

**Validation:**
- ✅ OrderIntent flows from Trade Manager to Execution Service
- ✅ Execution Service places orders correctly
- ✅ Bracket order pattern followed (parent first, then children)

### Integration Point 5: Execution Service → Position Tracker

**Interface:** Fill events + Position updates

**Execution Service tracks fills:**
```javascript
ibkrEvents.on(IBKREVENTS.IBKR_SAVE_TRADE, async (trade) => {
  if (trade.status === 'Filled') {
    await positionTracker.updatePosition({
      strategyId: trade.strategyId,
      symbol: trade.symbol,
      direction: trade.direction,
      quantity: trade.filledQuantity,
      entryPrice: trade.filledPrice,
      // ...
    });
  }
});
```

**Position Tracker calculates P&L:**
```javascript
async function closePosition(positionId, exitPrice, exitReason) {
  const position = await getPosition(positionId);
  const realizedPnL = calculateRealizedPnL(position, exitPrice);
  
  await db('strategy_live_pnl').insert({
    strategyId: position.strategyId,
    symbol: position.symbol,
    realized_pnl: realizedPnL,
    entry_price: position.entryPrice,
    exit_price: exitPrice,
    // ...
  });
  
  // Emit to feedback stream
  await redis.xadd('realized-pnl-stream', '*',
    'strategyId', position.strategyId,
    'symbol', position.symbol,
    'realizedPnL', realizedPnL.toString(),
    // ...
  );
}
```

**Validation:**
- ✅ Positions tracked correctly
- ✅ Realized P&L calculated correctly
- ✅ P&L stream emits correctly

### Integration Point 6: Position Tracker → Alpha Miner (Feedback Loop)

**Interface:** Redis Stream

**Position Tracker emits:**
```javascript
await redis.xadd('realized-pnl-stream', '*',
  'strategyId', strategyId,
  'symbol', symbol,
  'realizedPnL', realizedPnL.toString(),
  'entryPrice', entryPrice.toString(),
  'exitPrice', exitPrice.toString(),
  'entryTime', entryTime.toString(),
  'exitTime', exitTime.toString(),
  'holdingPeriod', holdingPeriod.toString()
);
```

**Alpha Miner consumes:**
```javascript
const pnlStream = await redis.xread('BLOCK', 1000, 'STREAMS', 'realized-pnl-stream', lastId);
for (const trade of pnlStream) {
  await updateStrategyPerformance(trade.strategyId, trade);
  await darkForestMonitor.recalculateMetrics(trade.strategyId);
}
```

**Validation:**
- ✅ P&L data flows to Alpha Miner
- ✅ Strategy performance updated
- ✅ Dark Forest metrics recalculated

### Integration Point 7: Dark Forest Monitor → Trade Manager

**Interface:** Redis pub/sub + Redis keys

**Dark Forest Monitor publishes:**
```javascript
if (halfLifeMonths < 6 || toxicity > 0.7) {
  await redis.set(`strategy:health:${strategyId}`, JSON.stringify({
    status: 'DECAYING',
    halfLifeMonths,
    toxicity,
    timestamp: Date.now()
  }), 'EX', 86400);
  
  await redis.publish('strategy-health', JSON.stringify({
    id: strategyId,
    half_life_months: halfLifeMonths,
    toxicity: toxicity,
    status: 'DECAYING',
    timestamp: Date.now()
  }));
}
```

**Trade Manager subscribes:**
```javascript
redis.subscribe('strategy-health', (message) => {
  const strategy = JSON.parse(message);
  if (strategy.status === 'DECAYING') {
    blockStrategy(strategy.id);
    pauseStrategy(strategy.id);
  }
});

// Also checks on every signal
async function processSignal(signal) {
  // ⚠️ TIER-1 FIX #2: Check strategy health FIRST
  const health = await redis.get(`strategy:health:${signal.strategyId}`);
  if (health && JSON.parse(health).status === 'DECAYING') {
    return { allowed: false, reason: 'DARKFOREST_KILL' };
  }
  // ... rest of risk checks
}
```

**Validation:**
- ✅ Dark Forest Monitor publishes health updates
- ✅ Trade Manager blocks decaying strategies
- ✅ Strategy health checked FIRST before risk checks

---

## End-to-End Integration Testing

### Test Scenario 1: Complete Trading Pipeline

**Goal:** Validate signal → risk check → execution → P&L tracking

**Steps:**
1. Alpha Miner discovers strategy → writes to Strategy Registry
2. Signal Generator reads strategy → generates signal
3. Trade Manager receives signal → applies risk checks → emits OrderIntent
4. Execution Service receives OrderIntent → places bracket order
5. IBKR fills order → Position Tracker updates position
6. Position closes → Position Tracker calculates P&L → emits to stream
7. Alpha Miner receives P&L → updates strategy metrics

**Validation:**
- ✅ All steps execute without errors
- ✅ Data flows correctly between modules
- ✅ P&L calculated correctly
- ✅ Feedback loop closes

### Test Scenario 2: Emergency Flatten

**Goal:** Validate global halt flag stops Signal Generator

**Steps:**
1. Trade Manager sets `midas:trading:halted = 'EMERGENCY_FLATTEN'`
2. Signal Generator checks flag on next bar → stops emitting
3. Trade Manager flattens all positions
4. Manual resume clears flag

**Validation:**
- ✅ Signal Generator stops immediately
- ✅ No new signals emitted during flatten
- ✅ All positions flattened
- ✅ System resumes correctly after manual clear

### Test Scenario 3: Strategy Decay Detection

**Goal:** Validate Dark Forest Monitor → Trade Manager integration

**Steps:**
1. Dark Forest Monitor detects strategy decay (half-life < 6 months)
2. Sets `strategy:health:{id} = 'DECAYING'`
3. Publishes to `strategy-health` channel
4. Trade Manager receives update → blocks strategy
5. Signal Generator checks health → skips strategy
6. No new signals from decaying strategy

**Validation:**
- ✅ Decay detected correctly
- ✅ Strategy health updated in Redis
- ✅ Trade Manager blocks strategy
- ✅ Signal Generator skips strategy

### Test Scenario 4: OCA Deduplication

**Goal:** Validate duplicate signal prevention

**Steps:**
1. Multiple strategies generate signals for same symbol/direction
2. Signals have same fingerprint (YYYY-MM-DD:HHMM)
3. Trade Manager checks OCA fingerprint
4. Only highest confidence signal passes
5. Other signals blocked

**Validation:**
- ✅ Fingerprint calculated correctly
- ✅ Duplicate signals blocked
- ✅ Highest confidence signal kept

### Test Scenario 5: Bracket Order Race Condition

**Goal:** Validate Redis lock prevents duplicate children

**Steps:**
1. Execution Service places parent LIMIT order
2. Parent fills → two fill events received simultaneously
3. Both try to place children → Redis lock acquired by first
4. Second attempt fails → no duplicate children

**Validation:**
- ✅ Redis lock prevents race condition
- ✅ Only one set of children placed
- ✅ No duplicate orders

---

## Production Deployment

### Deployment Checklist

#### Pre-Deployment
- [ ] All Foundation components complete
- [ ] All modules implemented and tested
- [ ] End-to-end integration tests passing
- [ ] Database migrations run
- [ ] Redis structure configured
- [ ] Environment variables set
- [ ] IBKR Gateway configured and tested

#### Deployment Steps
1. **Deploy Foundation**
   - Deploy shared module
   - Run database migrations
   - Configure Redis

2. **Deploy Alpha Miner**
   - Deploy research jobs
   - Configure Strategy Registry
   - Start research scheduler

3. **Deploy Forecast Engine**
   - Deploy calculation jobs
   - Configure Redis cache
   - Start staggered jobs

4. **Deploy Signal Generator**
   - Deploy signal generation jobs
   - Configure Strategy Registry connection
   - Start signal stream

5. **Deploy Trade Manager**
   - Deploy risk engine
   - Configure signal subscription
   - Start OrderIntent queue

6. **Deploy Execution Service**
   - Deploy order execution
   - Configure IBKR connection
   - Start OrderIntent consumer

7. **Deploy Position Tracker**
   - Deploy P&L tracking
   - Configure fill event subscription
   - Start P&L stream

8. **Deploy Dark Forest Monitor**
   - Deploy health check jobs
   - Configure Strategy Registry connection
   - Start daily health checks

#### Post-Deployment
- [ ] Verify all services running
- [ ] Verify Redis connections
- [ ] Verify database connections
- [ ] Verify IBKR connection
- [ ] Monitor logs for errors
- [ ] Run smoke tests
- [ ] Enable monitoring and alerting

---

## Monitoring and Observability

### Metrics to Monitor

#### System Health
- Service uptime
- Redis connection status
- Database connection status
- IBKR connection status

#### Trading Metrics
- Signals generated per hour
- Signals blocked by risk checks
- Orders placed per hour
- Fill rate
- Realized P&L

#### Risk Metrics
- Portfolio heat
- Current drawdown
- Factor exposure
- Sector exposure
- Daily P&L

#### Strategy Metrics
- Active strategies count
- Strategy health scores
- Decaying strategies count
- Strategy P&L per strategy

### Alerting Rules

#### Critical Alerts
- IBKR disconnection → Emergency flatten
- Portfolio heat > 4% → Hard halt
- Drawdown > 4% → Hard halt
- Strategy decay detected → Auto-pause

#### Warning Alerts
- Portfolio heat > 2% → Soft halt
- Drawdown > 2% → Alert
- Strategy health score < 50 → Monitor closely
- Fill rate < 80% → Investigate

### Logging

#### Log Levels
- **ERROR:** System errors, order failures, connection issues
- **WARN:** Risk limit warnings, strategy decay, fill delays
- **INFO:** Signal generation, order placement, position updates
- **DEBUG:** Detailed flow tracing (disable in production)

#### Log Aggregation
- Centralized logging (e.g., ELK stack, CloudWatch)
- Structured logging (JSON format)
- Log retention: 30 days

---

## Critical Integration Notes

### ⚠️ MANDATORY: Integration Order

1. **Foundation** → Must be complete first
2. **Alpha Miner** → Can start after Foundation
3. **Forecast Engine** → Can start after Foundation (parallel with Alpha Miner)
4. **Signal Generator** → Requires Alpha Miner + Strategy Registry
5. **Trade Manager** → Requires Signal Generator
6. **Execution Service** → Requires Trade Manager
7. **Position Tracker** → Requires Execution Service
8. **Dark Forest Monitor** → Requires Position Tracker + Alpha Miner

### ⚠️ TIER-1 INTEGRATION FIXES

1. **Signal.stopPrice Mandatory:**
   - Signal Generator MUST include stopPrice in all signals
   - Trade Manager validates stopPrice before risk checks
   - Enforced at integration point

2. **Dark Forest Check FIRST:**
   - Trade Manager checks strategy health BEFORE any risk checks
   - Integration point: First check in processSignal()

3. **Global Halt Flag:**
   - Signal Generator checks flag on every bar
   - Trade Manager sets flag on emergency flatten
   - Integration point: Redis key `midas:trading:halted`

4. **OCA Fingerprint:**
   - Trade Manager calculates fingerprint correctly
   - Uses session day + rounded 5-minute time
   - Integration point: Before position sizing

---

**Last Updated:** November 2025  
**Status:** Planning Phase - Ready for Implementation

