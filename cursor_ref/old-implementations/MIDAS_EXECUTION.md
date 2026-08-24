# MIDAS Execution - Implementation Plan
## Execution Service for IBKR Order Execution

**Status:** 📋 PLANNING  
**Version:** 1.0  
**Last Updated:** November 2025  
**Based on:** Grok AI Architecture Feedback + MIDAS Trade Hub Integration

**⚠️ CRITICAL:** This is the execution layer that talks directly to IBKR. It receives OrderIntent from Trade Manager and handles order placement, partial fills, throttling, and reconciliation. It's the final step in the trading pipeline.

**🚨 CRITICAL FIXES (Grok AI Review - November 2025):**

**TIER-1 SHOWSTOPPERS (Will Kill You - Fix Before Trading $1M+):**

1. **Race Condition in Bracket Orders:** Add Redis lock to prevent duplicate child orders
2. **Flatten on Disconnect:** Emergency flatten all positions when IBKR connection lost
3. **Move Stop to Breakeven:** Order modification function for trailing stops

**See "Critical Implementation Notes" section for full details.**

---

## Table of Contents

1. [Overview](#overview)
2. [Core Responsibilities](#core-responsibilities)
3. [Architecture Integration](#architecture-integration)
4. [Phased Implementation Plan](#phased-implementation-plan)
5. [Order Execution Flow](#order-execution-flow)
6. [Technical Specifications](#technical-specifications)
7. [Integration Points](#integration-points)

---

## Overview

The MIDAS Execution Service (midas-execution) is the final layer in the trading pipeline that communicates directly with Interactive Brokers (IBKR) to execute orders. It receives enriched OrderIntent objects from Trade Manager and handles the complexities of order placement, fill tracking, partial fills, order reconciliation, and error handling.

### Key Features

- **Order Execution:** Places orders via IBKR API (@stoqey/ibkr)
- **Fill Tracking:** Monitors order fills and partial fills
- **Order Reconciliation:** Reconciles orders with IBKR account state
- **Throttling:** Rate limits order placement (max 5 orders/second)
- **Error Handling:** Handles IBKR API errors and connection issues
- **Native vs Simulated:** Supports both native IBKR orders and simulated stops

### Integration with Existing MIDAS Stack

- **Trade Manager:** Receives OrderIntent via `order-intent-queue`
- **IBKR Connection:** Uses existing `jobs/ibkr/connection.js`
- **Database:** Stores order history and fill tracking
- **Redis:** Caches order state for fast lookups
- **Trade Hub:** Displays order status and execution metrics

---

## Core Responsibilities

### What Execution Service Does

1. **Receives OrderIntent:** Subscribes to `order-intent-queue` from Trade Manager
2. **Places Orders:** Executes orders via IBKR API
3. **Tracks Fills:** Monitors order fills and partial fills
4. **Handles Partial Fills:** Manages orders with partial fills
5. **Reconciles Orders:** Verifies order state with IBKR account
6. **Throttles Orders:** Rate limits order placement
7. **Handles Errors:** Manages IBKR API errors and connection issues

### What Execution Service Does NOT Do

- ❌ **Does NOT generate signals** (that's Signal Generator's job)
- ❌ **Does NOT manage risk** (that's Trade Manager's job)
- ❌ **Does NOT research strategies** (that's Alpha Miner's job)
- ❌ **Does NOT decide order quantities** (that's Trade Manager's job)

---

## Architecture Integration

### High-Level Flow

```
Trade Manager (midas-trade-manager)
  → Emits OrderIntent: { strategyId, symbol, direction, quantity, entry, stop, target, riskAdjusted }
        ↓
Execution Service (midas-execution)
  → Subscribes to order-intent-queue
  → Validates OrderIntent format
  → Places order via IBKR API
  → Tracks fill status
  → Handles partial fills
  → Reconciles with IBKR account
        ↓
IBKR Gateway
  → Executes order
  → Sends fill confirmations
        ↓
Position Tracker
  → Updates position state
  → Feeds back to Trade Manager
```

### Component Structure

```
midas-execution/
├── execution/                 # Order execution logic
│   ├── orderPlacer.js         # Places orders via IBKR API
│   ├── fillTracker.js          # Tracks order fills
│   ├── partialFillHandler.js   # Handles partial fills
│   └── orderReconciler.js      # Reconciles orders with IBKR
├── tracking/                  # Position tracking & P&L feedback
│   ├── positionTracker.js      # Tracks open positions
│   ├── realizedPnL.js          # Calculates realized P&L
│   └── pnlStreamEmitter.js     # Emits to realized-pnl-stream
├── throttling/                # Order throttling
│   ├── rateLimiter.js          # Rate limits order placement
│   └── queueManager.js         # Manages order queue
├── error/                      # Error handling
│   ├── errorHandler.js         # Handles IBKR API errors
│   ├── retryLogic.js           # Retry logic for failed orders
│   └── connectionMonitor.js    # Monitors IBKR connection
├── native/                     # Native IBKR orders
│   ├── bracketOrder.js         # Bracket order placement
│   ├── limitOrder.js           # Limit order placement
│   └── stopOrder.js            # Stop order placement
├── simulated/                  # Simulated orders (for testing)
│   ├── simulatedOrder.js       # Simulated order execution
│   └── simulatedFill.js        # Simulated fill tracking
├── jobs/                       # Execution jobs
│   ├── orderProcessor.js        # Processes OrderIntent
│   └── reconciliationJob.js    # Periodic order reconciliation
└── config/
    └── config.json             # Execution configuration
```

---

## Phased Implementation Plan

### PHASE 0: IBKR Account & TWS/Gateway Setup (1 day)
**Goal:** Set up IBKR account access and TWS/Gateway configuration

#### 0.1 IBKR Account Setup
- [ ] Enable API access in IBKR Account Management:
  - Go to Account Management → Settings → API
  - Enable "Enable ActiveX and Socket Clients"
  - Note API credentials (if required)

#### 0.2 TWS/IB Gateway Configuration
- [ ] **Recommendation:** Use IB Gateway (lighter than TWS) for reduced CPU/memory usage
- [ ] Download/install IB Gateway (or TWS)
- [ ] Configure API settings in TWS/Global Settings → API → Settings:
  - ✅ Check "Enable ActiveX and Socket Clients"
  - ✅ Set Port: **7497** (paper) or **7496** (live)
  - ✅ Allow connections from localhost (127.0.0.1)
  - ✅ **Uncheck "Read-Only API"** (required for trading)
- [ ] Keep IB Gateway running 23/5 (during market hours)
- [ ] Test connection manually using IB's provided sample scripts

#### 0.3 Subdomain Infrastructure
- [ ] Paper subdomain: `paper.localhost` / `paper.midasapp.xyz` (port 3001)
- [ ] Live subdomain: `live.localhost` / `live.midasapp.xyz` (port 3002)
- [ ] Separate IBKR Gateway instances (port 7497 for paper, 7496 for live)
- [ ] PM2 ecosystem configuration for multiple instances

**Deliverables:**
- ✅ IBKR API access enabled
- ✅ IB Gateway configured and running
- ✅ Subdomain infrastructure configured
- ✅ Environment file (`.env`) created and configured
- ✅ PM2 processes running for both instances

---

### PHASE 1: IBKR Connection & Core Infrastructure (1 weekend)
**Goal:** Connect to IBKR and set up core execution infrastructure

#### 1.1 Install Dependencies
- [ ] Install `@stoqey/ibkr` package: `npm install @stoqey/ibkr`
- [ ] Install `technicalindicators` package: `npm install technicalindicators`
- [ ] Verify installation in `package.json`

#### 1.2 Environment Configuration
- [ ] Add to `.env`:
  ```bash
  IBKR_HOST=127.0.0.1
  IBKR_PORT=7497        # 7497 paper, 7496 live
  IBKR_CLIENT_ID=100    # Any number >0, unique per connection
  DEBUG=ibkr*           # For verbose logs during setup
  ```
- [ ] For production, refine to `DEBUG=ibkr:info` for less verbose logs
- [ ] Ensure `.env` files are in `.gitignore`

#### 1.3 Create IBKR Connection Module
- [ ] Create `midas-execution/connection/ibkrConnection.js`:
  - Initialize IBKR connection using `await ibkr()`
  - Set up global event bus (`IBKREvents.Instance`)
  - **MUST-DO #2:** Handle disconnection events:
    - On disconnect: Emergency flatten all positions
    - Pause all strategies
    - Disable trading until manual resume
    - Send SMS alert
  - Monitor for reconnection
  - Add connection status tracking
  - Add auto-reconnect logic with exponential backoff

#### 1.4 Create Futures Contract Helper
- [ ] Create `midas-execution/contracts/futuresContract.js`:
  - Function: `getFuturesContract(symbol, expiry)`
  - Resolves futures contracts via MarketDataManager
  - Handles front month calculation
  - Caches common contracts
  - Returns contract object for order placement

#### 1.5 Create Account & Position Monitoring Module
- [ ] Create `midas-execution/monitoring/accountMonitor.js`:
  - Function: `getLiveEquity()` - Gets account equity from AccountSummary.Instance
  - Function: `getPositions()` - Gets positions from Portfolios.Instance
  - Function: `getTodayPnL()` - **MUST-DO #3:** Uses IBKR's official DailyPnL field
  - Function: `getAccountSummary()` - Gets cached account summary
  - Caches account data in Redis (TTL: 10 seconds)

**Deliverables:**
- ✅ IBKR connection working via `await ibkr()`
- ✅ Global event bus (`IBKREvents.Instance`) accessible
- ✅ Account data retrieval working via `AccountSummary.Instance`
- ✅ Position tracking working via `Portfolios.Instance`
- ✅ Futures contract resolution tested and working
- ✅ Connection management stable

---

### PHASE 2: Foundation & OrderIntent Subscription (1 week)
**Goal:** Set up core infrastructure and OrderIntent subscription

#### 2.1 Create Execution Service Configuration
- [ ] Create `midas-execution/config/config.json`:
  - Order throttling limits (max 5 orders/second)
  - Retry configuration
  - Fill timeout settings
  - Reconciliation intervals
  - Native vs simulated order settings

#### 2.2 Create OrderIntent Subscriber
- [ ] Create `midas-execution/jobs/orderProcessor.js`:
  - Function: `subscribeToOrderIntentQueue()`
  - Subscribes to `order-intent-queue` from Trade Manager
  - Validates OrderIntent format
  - Routes to order placer

#### 2.3 Create Order Placer
- [ ] Create `midas-execution/execution/orderPlacer.js`:
  - Function: `placeOrder(orderIntent)`
  - Validates OrderIntent
  - Checks IBKR connection
  - Routes to native or simulated execution
  - Returns order ID

**Deliverables:**
- ✅ OrderIntent subscription working
- ✅ Order placer ready
- ✅ Configuration system in place

---

### PHASE 3: Native IBKR Order Execution (2 weeks)
**Goal:** Implement native IBKR order placement

#### 3.1 Bracket Order Placement
- [ ] Create `midas-execution/native/bracketOrder.js`:
  - Function: `placeBracketOrder(orderIntent)`
  - **CRITICAL:** Follows MUST-DO #1 pattern:
    - Place parent LIMIT order FIRST (no children)
    - Wait for ORDER_FILLED event
    - Place STP + LMT children immediately after fill
  - **MUST-DO #1:** NEVER place bracket as parent+children at the same time
  - This is the #1 killer - parent never fills, children never attach (IBKR bug 2023-2025)
  - Solution: Place parent LMT only → on ORDER_FILLED event → immediately place STP + LMT children
  - Uses @stoqey/ibkr API:
    ```javascript
    // Parent order (entry limit)
    const parentOrder = {
      orderType: OrderType.LIMIT,
      action: orderIntent.direction === 'long' ? 'BUY' : 'SELL',
      totalQuantity: orderIntent.quantity,
      lmtPrice: orderIntent.entry,
      transmit: true, // Parent transmits immediately
      outsideRth: false,
      tif: 'DAY'
    };
    
    // Place parent first
    const placedParent = await Orders.Instance.placeOrder(contract, parentOrder);
    
    // Wait for fill, then place children
    ibkrEvents.on(IBKREVENTS.IBKR_SAVE_TRADE, async (trade) => {
      if (trade.orderId === placedParent.orderId && trade.status === 'Filled') {
        // ⚠️ TIER-1 SHOWSTOPPER FIX #1: Redis lock for bracket children (EXACT CODE)
        // **Why:** Without it you will place child orders 2–5x on fast fills
        // **Exact Fix Required:** In `bracketOrder.js` after parent fill:
        const lockKey = `order:${placedParent.orderId}:children`;
        const lock = await redis.set(lockKey, '1', 'NX', 'EX', 10);
        
        if (!lock) {
          console.log(`Children already placed for ${placedParent.orderId}`);
          return; // already placed
        }
        
        // PLACE CHILDREN SAFELY (only if lock acquired)
        try {
          // Place stop loss order
          await ib.placeOrder({
            action: orderIntent.direction === 'long' ? 'SELL' : 'BUY',
            orderType: 'STP',
            totalQuantity: orderIntent.quantity,
            auxPrice: orderIntent.stopPrice,
            parentId: placedParent.orderId,
            transmit: false
          });
          
          // Place take profit order
          await ib.placeOrder({
            action: orderIntent.direction === 'long' ? 'SELL' : 'BUY',
            orderType: 'LMT',
            totalQuantity: orderIntent.quantity,
            lmtPrice: orderIntent.targetPrice,
            parentId: placedParent.orderId,
            transmit: true // Last child transmits
          });
        } catch (error) {
          // Release lock on error
          await redis.del(lockKey);
          throw error;
        }
      }
    });
    ```

#### 3.2 Limit Order Placement
- [ ] Create `midas-execution/native/limitOrder.js`:
  - Function: `placeLimitOrder(orderIntent)`
  - Places simple limit orders
  - Handles order modifications
  - Returns order ID

#### 3.3 Stop Order Placement
- [ ] Create `midas-execution/native/stopOrder.js`:
  - Function: `placeStopOrder(orderIntent)`
  - Places stop loss orders
  - Handles stop order modifications
  - **CRITICAL FIX #3:** Move stop to breakeven function
  - **Why:** Without this, profitable trades remain exposed to initial stop-loss level, giving back all profits on reversals
  - **Implementation:**
    ```javascript
    // Function: moveStopToBreakeven(orderId, triggerPrice)
    async function moveStopToBreakeven(orderId, triggerPrice) {
      // Get order details from database
      const order = await getOrder(orderId);
      if (!order) {
        throw new Error(`Order ${orderId} not found`);
      }
      
      // Calculate breakeven price (entry price for long, entry price for short)
      const breakevenPrice = order.direction === 'long' 
        ? order.entryPrice 
        : order.entryPrice;
      
      // Modify existing Stop (STP) order to new trigger price
      const contract = await getContract(order.symbol);
      const modifiedOrder = {
        orderId: orderId,
        orderType: OrderType.STOP,
        action: order.direction === 'long' ? 'SELL' : 'BUY',
        totalQuantity: order.quantity,
        auxPrice: breakevenPrice, // Stop price = breakeven
        triggerPrice: triggerPrice, // Trigger price (current market price)
        transmit: true
      };
      
      // Place modified order via IBKR API
      const result = await Orders.Instance.modifyOrder(contract, modifiedOrder);
      
      // Update order in database
      await updateOrder(orderId, {
        stopPrice: breakevenPrice,
        modifiedAt: Date.now(),
        modificationReason: 'BREAKEVEN'
      });
      
      logger.info('Stop moved to breakeven', {
        orderId,
        oldStopPrice: order.stopPrice,
        newStopPrice: breakevenPrice,
        triggerPrice
      });
      
      return result;
    }
    ```
  - Returns order ID

**Deliverables:**
- ✅ Bracket order placement working
- ✅ Limit order placement working
- ✅ Stop order placement working
- ✅ MUST-DO #1 pattern implemented

---

### PHASE 4: Fill Tracking & Partial Fills (1 week)
**Goal:** Track order fills and handle partial fills

#### 4.1 Fill Tracker
- [ ] Create `midas-execution/execution/fillTracker.js`:
  - Function: `trackFill(orderId)`
  - Subscribes to IBKR fill events
  - Updates order status in database
  - Handles fill confirmations
  - Returns fill details

#### 4.2 Partial Fill Handler
- [ ] Create `midas-execution/execution/partialFillHandler.js`:
  - Function: `handlePartialFill(orderId, filledQuantity)`
  - Tracks partial fills
  - Updates remaining quantity
  - Handles multiple partial fills
  - Completes order when fully filled

#### 4.3 Fill Timeout Handler
- [ ] Create `midas-execution/execution/fillTimeout.js`:
  - Function: `checkFillTimeout(orderId)`
  - Monitors orders for fill timeout
  - Cancels unfilled orders after timeout
  - Logs timeout events

**Deliverables:**
- ✅ Fill tracking working
- ✅ Partial fill handling working
- ✅ Fill timeout handling working

---

### PHASE 5: Order Reconciliation (1 week)
**Goal:** Reconcile orders with IBKR account state

#### 5.1 Order Reconciler
- [ ] Create `midas-execution/execution/orderReconciler.js`:
  - Function: `reconcileOrders()`
  - Compares local order state with IBKR account
  - Identifies discrepancies
  - Updates local state to match IBKR
  - Logs reconciliation events

#### 5.2 Reconciliation Job
- [ ] Create `midas-execution/jobs/reconciliationJob.js`:
  - Function: `runReconciliation()`
  - Runs every 5 minutes
  - Reconciles all open orders
  - Handles reconciliation errors

**Deliverables:**
- ✅ Order reconciliation working
- ✅ Reconciliation job scheduled

---

### PHASE 6: Order Throttling (1 week)
**Goal:** Implement order throttling and queue management

#### 6.1 Rate Limiter
- [ ] Create `midas-execution/throttling/rateLimiter.js`:
  - Function: `checkRateLimit()`
  - Limits order placement to 5 orders/second
  - Uses Redis for rate limiting
  - Returns: `{ allowed: boolean, waitTime: number }`

#### 6.2 Queue Manager
- [ ] Create `midas-execution/throttling/queueManager.js`:
  - Function: `queueOrder(orderIntent)`
  - Manages order queue
  - Processes orders at rate limit
  - Handles queue overflow

**Deliverables:**
- ✅ Rate limiting working
- ✅ Queue management working

---

### PHASE 7: Error Handling & Retry Logic (1 week)
**Goal:** Handle IBKR API errors and retry logic

#### 7.1 Error Handler
- [ ] Create `midas-execution/error/errorHandler.js`:
  - Function: `handleError(error, orderIntent)`
  - Categorizes IBKR errors
  - Handles connection errors
  - Handles order rejection errors
  - Logs errors to database

#### 7.2 Retry Logic
- [x] Create `midas-execution/error/retryLogic.js`:
  - Function: `retryOrder(orderIntent, error)`
  - Retries failed orders with exponential backoff
  - Max retries: 3
  - Skips retry for certain error types
  - Integrated into `orderPlacer.js` to automatically retry retryable errors

#### 7.3 Connection Monitor (TIER-1 FIX #2 - EXACT CODE)
- [x] Create `midas-execution/error/connectionMonitor.js`:
  - **TIER-1 SHOWSTOPPER FIX #2:** Flatten-on-disconnect is listed but no actual event listener
  - **Why:** IBKR disconnect → you are naked with no stops for hours
  - **Exact Fix Required:** In `connectionMonitor.js`:
  - **EXACT Implementation:**
    ```typescript
    // midas-execution/error/connectionMonitor.ts
    import { ib } from '../ibkr/connection';
    import { redis } from '../../config/redisConfig';
    
    ib.on('disconnected', async () => {
      console.error('IBKR DISCONNECTED → EMERGENCY FLATTEN');
      
      // Call emergency flatten endpoint
      await fetch('http://localhost:3000/api/v1/flatten-all', {
        method: 'POST',
        headers: { 'X-Emergency': 'true' }
      });
      
      // Set global halt flag
      await redis.set('midas:trading:halted', 'IBKR_DISCONNECTED', 'EX', 3600);
      
      // Optional: send Discord/Slack alert
      await fetch('https://discord.com/api/webhooks/...', {
        method: 'POST',
        body: JSON.stringify({ content: 'IBKR DISCONNECTED → SYSTEM HALTED' })
      });
    });
    ```
  - **CRITICAL:** Event listener MUST be registered immediately after IBKR connection established
  - **CRITICAL:** Flatten endpoint called BEFORE setting halt flag
  - **CRITICAL:** Halt flag set with 1-hour TTL (prevents trading until manual resume)
  - Handles disconnections
  - Triggers alerts on connection loss
  - Monitors for reconnection

**Deliverables:**
- ✅ Error handling working
- ✅ Retry logic working
- ✅ Connection monitoring working
- ✅ Integrated into app startup after IBKR connection
- ✅ Comprehensive test suite (44 tests, 100% pass rate)

---

### PHASE 8: Simulated Orders (1 week)
**Goal:** Implement simulated orders for testing

#### 8.1 Simulated Order Execution
- [ ] Create `midas-execution/simulated/simulatedOrder.js`:
  - Function: `placeSimulatedOrder(orderIntent)`
  - Simulates order execution
  - Simulates fills based on market conditions
  - Returns simulated order ID

#### 8.2 Simulated Fill Tracking
- [ ] Create `midas-execution/simulated/simulatedFill.js`:
  - Function: `simulateFill(orderId)`
  - Simulates fill events
  - Simulates partial fills
  - Updates order status

#### 8.3 Simulated Stops for Targets (STRONGLY RECOMMENDED)
- [ ] **STRONGLY RECOMMENDED:** Add simulated stops for targets (not just native)
- [ ] **Why:** Native take-profit orders leak your target to the exchange
- [ ] **Implementation:**
  ```javascript
  // Instead of placing native LMT target order, use simulated stop
  async function placeSimulatedTarget(orderIntent, filledEntryPrice) {
    // Monitor price and execute market order when target hit
    const targetPrice = orderIntent.target;
    const direction = orderIntent.direction;
    
    // Set up price monitor
    const priceMonitor = setInterval(async () => {
      const currentPrice = await getCurrentPrice(orderIntent.symbol);
      
      if (direction === 'long' && currentPrice >= targetPrice) {
        // Target hit - place market order to close
        await placeMarketOrder({
          symbol: orderIntent.symbol,
          action: 'SELL',
          quantity: orderIntent.quantity
        });
        clearInterval(priceMonitor);
      } else if (direction === 'short' && currentPrice <= targetPrice) {
        // Target hit - place market order to close
        await placeMarketOrder({
          symbol: orderIntent.symbol,
          action: 'BUY',
          quantity: orderIntent.quantity
        });
        clearInterval(priceMonitor);
      }
    }, 100); // Check every 100ms
    
    // Store monitor reference for cleanup
    await redis.set(`simulated-target:${orderIntent.orderId}`, JSON.stringify({
      monitorInterval: priceMonitor,
      targetPrice,
      direction
    }));
  }
  ```
- [ ] Store simulated target monitors in Redis
- [ ] Clean up monitors on position close
- [ ] Prevents exchange from seeing target prices

#### 8.4 VWAP Execution Mode (STRONGLY RECOMMENDED)
- [ ] **STRONGLY RECOMMENDED:** Add VWAP execution mode for entries > 10 contracts
- [ ] **Why:** Large orders need to be split to avoid market impact
- [ ] **Implementation:**
  ```javascript
  async function placeVWAPOrder(orderIntent) {
    if (orderIntent.quantity <= 10) {
      // Use normal limit order for small orders
      return await placeLimitOrder(orderIntent);
    }
    
    // Calculate VWAP for symbol
    const vwap = await calculateVWAP(orderIntent.symbol, '5m'); // 5-minute VWAP
    
    // Split order into 5-10 child limit orders around VWAP
    const numChildOrders = Math.min(10, Math.max(5, Math.floor(orderIntent.quantity / 2)));
    const quantityPerOrder = Math.floor(orderIntent.quantity / numChildOrders);
    const remainingQuantity = orderIntent.quantity % numChildOrders;
    
    // Place child orders at prices around VWAP
    const priceSpread = orderIntent.direction === 'long' ? 0.25 : -0.25; // $0.25 spread
    const childOrders = [];
    
    for (let i = 0; i < numChildOrders; i++) {
      const offset = (i - numChildOrders / 2) * priceSpread;
      const childPrice = vwap + offset;
      const childQuantity = i === numChildOrders - 1 
        ? quantityPerOrder + remainingQuantity 
        : quantityPerOrder;
      
      const childOrder = await placeLimitOrder({
        ...orderIntent,
        entry: childPrice,
        quantity: childQuantity
      });
      
      childOrders.push(childOrder);
    }
    
    // Track parent order group
    await redis.set(`vwap-order-group:${orderIntent.orderId}`, JSON.stringify({
      parentOrderId: orderIntent.orderId,
      childOrderIds: childOrders.map(o => o.orderId),
      totalQuantity: orderIntent.quantity,
      vwap: vwap
    }));
    
    return {
      parentOrderId: orderIntent.orderId,
      childOrders,
      executionMode: 'VWAP'
    };
  }
  ```
- [ ] Calculate VWAP for symbol/timeframe
- [ ] Split large orders into 5-10 child limit orders
- [ ] Place orders around VWAP price
- [ ] Track order group for monitoring

**Deliverables:**
- ✅ Simulated orders working
- ✅ Simulated fill tracking working
- ✅ Simulated stops for targets working
- ✅ VWAP execution mode working

---

## Order Execution Flow

### Bracket Order Flow (MUST-DO #1 Pattern)

```
1. Receive OrderIntent from Trade Manager
        ↓
2. Validate OrderIntent format
        ↓
3. Check IBKR connection
        ↓
4. Place parent LIMIT order (entry)
   - NO children attached
   - transmit: true
        ↓
5. Wait for ORDER_FILLED event
        ↓
6. On fill, immediately place children:
   - Stop loss order (STP)
   - Take profit order (LMT)
   - Both with parentId set to filled parent
   - transmit: true on last child
        ↓
7. Track fill status
        ↓
8. Update position state
```

### Error Handling Flow

```
1. Order placement fails
        ↓
2. Categorize error:
   - Connection error → Retry with backoff
   - Order rejection → Log and alert
   - Rate limit → Queue and retry
        ↓
3. Retry logic:
   - Max 3 retries
   - Exponential backoff
   - Skip retry for fatal errors
        ↓
4. If all retries fail:
   - Log error
   - Send alert
   - Update order status to FAILED
```

---

## Technical Specifications

### OrderIntent Input Format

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

### Order Output Format

```javascript
{
  orderId: string,
  strategyId: string,
  symbol: string,
  direction: 'long' | 'short',
  quantity: number,
  entry: number,
  stop: number,
  target: number,
  status: 'PENDING' | 'FILLED' | 'PARTIALLY_FILLED' | 'CANCELLED' | 'REJECTED' | 'FAILED',
  filledQuantity: number,
  filledPrice: number,
  createdAt: number,
  filledAt: number
}
```

### Fill Event Format

```javascript
{
  orderId: string,
  filledQuantity: number,
  filledPrice: number,
  fillTime: number,
  isPartial: boolean,
  remainingQuantity: number
}
```

---

## Integration Points

### With Trade Manager

- **Receives:** OrderIntent via `order-intent-queue`
- **Format:** Full OrderIntent with risk-adjusted quantities
- **Guarantee:** Only receives orders that passed all risk checks

### With IBKR API

- **Uses:** @stoqey/ibkr package
- **Connection:** Uses existing `jobs/ibkr/connection.js`
- **Events:** Subscribes to IBKR fill events

### With Database

- **Stores:** Order history, fill tracking, error logs
- **Tables:**
  - `execution_orders` - Order execution history
  - `execution_fills` - Fill tracking
  - `execution_errors` - Error logs

### With Redis

- **Caches:** Order state (TTL: 5 minutes)
- **Queues:** Order queue for throttling
- **Rate Limiting:** Redis-based rate limiting

### With Trade Hub UI

- **Displays:** Order status, fill tracking, execution metrics
- **Updates:** WebSocket updates for order status

### With Position Tracker (Feedback Loop)

- **Emits:** Realized P&L data to `realized-pnl-stream` (Redis Stream) after position closes
- **Format:** `{ strategyId, symbol, realizedPnL, entryPrice, exitPrice, entryTime, exitTime, holdingPeriod, fillQuantity }`
- **Purpose:** Feeds back to Alpha Miner for half-life monitoring and strategy health assessment
- **Latency:** Near real-time (within 1 second of position close)

### With Alpha Miner (Feedback Loop)

- **Feeds:** Realized P&L data via Position Tracker → `realized-pnl-stream` → Alpha Miner
- **Purpose:** Enables live half-life monitoring and strategy health assessment
- **Closes Loop:** Complete end-to-end flow from research → execution → feedback → research

---

## Timeline Estimate

- **Phase 0:** 1 day (IBKR Account & TWS/Gateway Setup)
- **Phase 1:** 1 weekend (IBKR Connection & Core Infrastructure)
- **Phase 2:** 1 week (Foundation & OrderIntent Subscription)
- **Phase 3:** 2 weeks (Native IBKR Order Execution)
- **Phase 4:** 1 week (Fill Tracking & Partial Fills)
- **Phase 5:** 1 week (Order Reconciliation)
- **Phase 6:** 1 week (Order Throttling)
- **Phase 7:** 1 week (Error Handling & Retry Logic)
- **Phase 8:** 1 week (Simulated Orders)
- **Phase 9:** 1 week (Position Tracker & Realized P&L Feedback Loop) ⚠️ NEW

**Total Estimated Time:** 10-11 weeks

**⚠️ NOTE:** This timeline aligns with the 6-Week Rollout plan:
- **Week 4-5:** Execution Service (midas-execution) - Phases 0-8
- **Week 5-6:** Position Tracker & Feedback Loop - Phase 9 (overlaps with Dark Forest Monitor)

---

## Critical Implementation Notes

### ⚠️ MANDATORY: Bracket Order Pattern (MUST-DO #1)

- **NEVER** place bracket as parent+children simultaneously
- **ALWAYS** place parent LIMIT order first (no children)
- **WAIT** for ORDER_FILLED event
- **THEN** place children orders immediately after fill
- **CRITICAL:** Prevents orphaned stops (12-28% loss prevention)
- **CRITICAL FIX #1:** Use Redis lock to prevent race condition
  - Lock key: `order:{parentId}:children_placed`
  - TTL: 10 seconds
  - Prevents duplicate child orders if two fills received in same millisecond

### ⚠️ MANDATORY: Order Throttling

- **MAX** 5 orders/second
- **USE** Redis-based rate limiting
- **QUEUE** orders if rate limit exceeded
- **PREVENTS** Knight-Capital-style loops

### ⚠️ TIER-1 SHOWSTOPPERS (Must Implement Before Production)

1. **Race Condition in Bracket Orders (Fix #1 - EXACT CODE):**
   - **TIER-1 SHOWSTOPPER FIX #1:** Redis lock for bracket children is mentioned but not shown in code flow
   - **Why:** Without it you will place child orders 2–5x on fast fills
   - **Exact Fix Required:** In `bracketOrder.js` after parent fill:
     ```typescript
     const lock = await redis.set(`order:${parentId}:children`, '1', 'NX', 'EX', 10);
     if (!lock) return; // already placed
     // then place children
     ```
   - **MUST** use Redis lock before placing child orders
   - Lock key: `order:{parentId}:children` with 10-second TTL
   - Prevents duplicate child orders if two fills received simultaneously
   - Check lock acquisition before placing children

2. **Flatten on Disconnect (Fix #2 - EXACT CODE):**
   - **MUST** implement event listener for `IBKREVENTS.DISCONNECTED`
   - Immediately call emergency flatten route
   - Prevents "naked" positions without stop-loss protection
   - Disable trading until manual resume

3. **Move Stop to Breakeven:**
   - **MUST** implement `moveStopToBreakeven(orderId, triggerPrice)` function
   - Modifies existing Stop (STP) order to breakeven price
   - Prevents giving back profits on reversals
   - Updates order in database with modification reason

### ⚠️ TIER-2 STRONGLY RECOMMENDED (Implement Within 2 Weeks)

1. **Simulated Stops for Targets (Not Native):**
   - **Why:** Native take-profit leaks your target to exchange
   - Use simulated stops for targets (monitor price, execute market order when target hit)
   - Store monitors in Redis for cleanup

2. **VWAP Execution for >10 Contracts:**
   - **Why:** Reduces slippage on size
   - Split large orders into smaller limit orders around VWAP
   - Track order group for monitoring

3. **Move-Stop-to-Breakeven Function:**
   - **Why:** Prevents giving back winners
   - Automatically move stop to breakeven when position is profitable

### ⚠️ MANDATORY: Order Reconciliation

- **RECONCILE** orders every 5 minutes
- **VERIFY** order state matches IBKR account
- **UPDATE** local state if discrepancies found
- **LOG** all reconciliation events

### ⚠️ MANDATORY: Error Handling

- **HANDLE** all IBKR API errors gracefully
- **RETRY** with exponential backoff (max 3 retries)
- **ALERT** on fatal errors
- **LOG** all errors to database

---

**Last Updated:** November 2025  
**Status:** Planning Phase - Ready for Implementation

