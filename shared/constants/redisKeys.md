# Redis Keys

**Purpose:** Redis key patterns, TTL values, pub/sub channels, streams, queues, OCA fingerprints, and helper functions for MIDAS Redis structure

**Status:** ✅ Phase 1.3.1 Complete (Strategy Cache Keys)  
**Status:** ✅ Phase 1.3.2 Complete (Trading State Keys)  
**Status:** ✅ Phase 1.3.3 Complete (Pub/Sub Channels)  
**Status:** ✅ Phase 1.3.4 Complete (Streams and Queues)  
**Status:** ✅ Phase 1.3.5 Complete (OCA Fingerprint Tracking)

## Strategy Cache Keys (Phase 1.3.1)

### Key Patterns

#### `strategy:{id}:active`
- **Purpose:** Cache active strategy definitions
- **TTL:** 24 hours (refreshed on updates)
- **Format:** JSON string of Strategy object
- **Helper Function:** `getStrategyCacheKey(strategyId)`

**Example:**
```typescript
import { getStrategyCacheKey } from './shared/constants/redisKeys';

const key = getStrategyCacheKey(123);
// Returns: "strategy:123:active"
```

#### `strategies:active`
- **Purpose:** List of active strategy IDs
- **TTL:** 24 hours
- **Format:** Redis SET of strategy IDs (as strings)
- **Constant:** `ACTIVE_STRATEGIES_KEY`

**Example:**
```typescript
import { ACTIVE_STRATEGIES_KEY } from './shared/constants/redisKeys';

// Use with Redis SET operations
await redis.sadd(ACTIVE_STRATEGIES_KEY, '123', '456', '789');
const activeIds = await redis.smembers(ACTIVE_STRATEGIES_KEY);
```

### TTL Constants

- `STRATEGY_CACHE_TTL_SECONDS`: 86400 (24 hours in seconds)
- `STRATEGY_CACHE_TTL_MS`: 86400000 (24 hours in milliseconds)

### Helper Functions

#### `parseStrategyCacheValue(jsonString: string): StrategyCacheValue`
Converts a JSON string from Redis into a StrategyCacheValue object.

**Example:**
```typescript
import { parseStrategyCacheValue } from './shared/constants/redisKeys';

const jsonString = await redis.get('strategy:123:active');
const strategy = parseStrategyCacheValue(jsonString);
```

#### `serializeStrategyCacheValue(strategy: StrategyCacheValue): string`
Converts a StrategyCacheValue object into a JSON string for Redis storage.

**Example:**
```typescript
import { serializeStrategyCacheValue } from './shared/constants/redisKeys';

const jsonString = serializeStrategyCacheValue(strategy);
await redis.setex('strategy:123:active', STRATEGY_CACHE_TTL_SECONDS, jsonString);
```

## Usage Example

```typescript
import {
  getStrategyCacheKey,
  ACTIVE_STRATEGIES_KEY,
  STRATEGY_CACHE_TTL_SECONDS,
  parseStrategyCacheValue,
  serializeStrategyCacheValue,
} from './shared/constants/redisKeys';
import { Strategy } from './shared/types/Strategy';
import Redis from 'ioredis';

const redis = new Redis();

// Cache a strategy
async function cacheStrategy(strategy: Strategy) {
  const key = getStrategyCacheKey(strategy.id);
  const value = serializeStrategyCacheValue(strategy);
  
  // Set strategy cache with TTL
  await redis.setex(key, STRATEGY_CACHE_TTL_SECONDS, value);
  
  // Add to active strategies set
  await redis.sadd(ACTIVE_STRATEGIES_KEY, strategy.id.toString());
  await redis.expire(ACTIVE_STRATEGIES_KEY, STRATEGY_CACHE_TTL_SECONDS);
}

// Retrieve a cached strategy
async function getCachedStrategy(strategyId: number): Promise<Strategy | null> {
  const key = getStrategyCacheKey(strategyId);
  const jsonString = await redis.get(key);
  
  if (!jsonString) {
    return null;
  }
  
  return parseStrategyCacheValue(jsonString);
}

// Get all active strategy IDs
async function getActiveStrategyIds(): Promise<number[]> {
  const ids = await redis.smembers(ACTIVE_STRATEGIES_KEY);
  return ids.map(id => parseInt(id, 10));
}
```

## Trading State Keys (Phase 1.3.2)

### Global Trading Halt Key

#### `midas:trading:halted`
- **Purpose:** Global trading halt flag (TIER-1 FIX #4)
- **TTL:** 1 hour (or until manually cleared)
- **Values:** `'EMERGENCY_FLATTEN'` | `'IBKR_DISCONNECTED'` | `'MANUAL_HALT'`
- **Checked by:** Signal Generator (on every bar), Trade Manager (before risk checks)
- **Constant:** `TRADING_HALT_KEY`

**Example:**
```typescript
import { TRADING_HALT_KEY, TRADING_HALT_REASONS, TRADING_HALT_TTL_SECONDS, isTradingHalted } from './shared/constants/redisKeys';

// Set trading halt
await redis.setex(
  TRADING_HALT_KEY,
  TRADING_HALT_TTL_SECONDS,
  TRADING_HALT_REASONS.EMERGENCY_FLATTEN
);

// Check if trading is halted
const haltValue = await redis.get(TRADING_HALT_KEY);
if (isTradingHalted(haltValue)) {
  // Trading is halted, skip signal generation
}

// Clear trading halt
await redis.del(TRADING_HALT_KEY);
```

### Strategy Health Key

#### `strategy:health:{strategyId}`
- **Purpose:** Strategy health status from Dark Forest Monitor (TIER-1 FIX #2)
- **TTL:** 24 hours
- **Format:** JSON string `{ status: 'HEALTHY' | 'DECAYING', halfLifeMonths: number, toxicity: number }`
- **Checked by:** Trade Manager (FIRST check before any risk checks)
- **Helper Function:** `getStrategyHealthKey(strategyId)`

**Example:**
```typescript
import {
  getStrategyHealthKey,
  STRATEGY_HEALTH_TTL_SECONDS,
  parseStrategyHealthValue,
  serializeStrategyHealthValue,
} from './shared/constants/redisKeys';

// Store strategy health
const healthKey = getStrategyHealthKey(123);
const healthValue = {
  status: 'HEALTHY',
  halfLifeMonths: 6.5,
  toxicity: 0.15,
  timestamp: Date.now(),
};
const jsonString = serializeStrategyHealthValue(healthValue);
await redis.setex(healthKey, STRATEGY_HEALTH_TTL_SECONDS, jsonString);

// Retrieve strategy health
const cachedHealth = await redis.get(healthKey);
if (cachedHealth) {
  const health = parseStrategyHealthValue(cachedHealth);
  if (health.status === 'DECAYING') {
    // Strategy is decaying, skip risk checks
  }
}
```

### Trading Halt Reasons

**Constants:** `TRADING_HALT_REASONS`
- `EMERGENCY_FLATTEN`: Emergency flatten triggered
- `IBKR_DISCONNECTED`: IBKR connection lost
- `MANUAL_HALT`: Manual halt by operator

**Type:** `TradingHaltReason`

### TTL Constants

**Trading Halt:**
- `TRADING_HALT_TTL_SECONDS`: 3600 (1 hour in seconds)
- `TRADING_HALT_TTL_MS`: 3600000 (1 hour in milliseconds)

**Strategy Health:**
- `STRATEGY_HEALTH_TTL_SECONDS`: 86400 (24 hours in seconds)
- `STRATEGY_HEALTH_TTL_MS`: 86400000 (24 hours in milliseconds)

### Helper Functions

#### `parseStrategyHealthValue(jsonString: string): StrategyHealthValue`
Converts a JSON string from Redis into a StrategyHealthValue object with validation.

#### `serializeStrategyHealthValue(health: StrategyHealthValue): string`
Converts a StrategyHealthValue object into a JSON string for Redis storage.

#### `isTradingHalted(haltValue: string | null | undefined): boolean`
Checks if a trading halt value indicates trading is halted. Returns true if the value is a valid halt reason.

## Complete Usage Example

```typescript
import {
  // Strategy Cache Keys
  getStrategyCacheKey,
  ACTIVE_STRATEGIES_KEY,
  STRATEGY_CACHE_TTL_SECONDS,
  parseStrategyCacheValue,
  serializeStrategyCacheValue,
  
  // Trading State Keys
  TRADING_HALT_KEY,
  TRADING_HALT_REASONS,
  TRADING_HALT_TTL_SECONDS,
  getStrategyHealthKey,
  STRATEGY_HEALTH_TTL_SECONDS,
  parseStrategyHealthValue,
  serializeStrategyHealthValue,
  isTradingHalted,
} from './shared/constants/redisKeys';
import Redis from 'ioredis';

const redis = new Redis();

// Check trading halt before processing signals
async function canProcessSignals(): Promise<boolean> {
  const haltValue = await redis.get(TRADING_HALT_KEY);
  return !isTradingHalted(haltValue);
}

// Check strategy health before risk checks (TIER-1 FIX #2)
async function checkStrategyHealth(strategyId: number): Promise<boolean> {
  const healthKey = getStrategyHealthKey(strategyId);
  const healthJson = await redis.get(healthKey);
  
  if (!healthJson) {
    // No health data, allow trading (default to healthy)
    return true;
  }
  
  const health = parseStrategyHealthValue(healthJson);
  return health.status === 'HEALTHY';
}

// Set trading halt
async function haltTrading(reason: TradingHaltReason) {
  await redis.setex(TRADING_HALT_KEY, TRADING_HALT_TTL_SECONDS, reason);
}

// Clear trading halt
async function resumeTrading() {
  await redis.del(TRADING_HALT_KEY);
}
```

## Pub/Sub Channels (Phase 1.3.3)

### Strategy Health Channel

#### `strategy-health`
- **Purpose:** Dark Forest Monitor publishes strategy health updates
- **Subscribers:** Trade Manager
- **Format:** JSON string `{ id, half_life_months, toxicity, status, timestamp }`
- **Constant:** `STRATEGY_HEALTH_CHANNEL`

**Message Format:**
```typescript
interface StrategyHealthMessage {
  id: number; // Strategy ID
  half_life_months: number; // Strategy half-life in months
  toxicity: number; // Strategy toxicity score
  status: 'HEALTHY' | 'DECAYING'; // Strategy health status
  timestamp: number; // Unix timestamp when health was calculated
}
```

**Example - Publishing (Dark Forest Monitor):**
```typescript
import {
  STRATEGY_HEALTH_CHANNEL,
  serializeStrategyHealthMessage,
} from './shared/constants/redisKeys';
import Redis from 'ioredis';

const redis = new Redis();

// Publish strategy health update
const message = {
  id: 123,
  half_life_months: 6.5,
  toxicity: 0.15,
  status: 'HEALTHY' as const,
  timestamp: Date.now(),
};

const jsonString = serializeStrategyHealthMessage(message);
await redis.publish(STRATEGY_HEALTH_CHANNEL, jsonString);
```

**Example - Subscribing (Trade Manager):**
```typescript
import {
  STRATEGY_HEALTH_CHANNEL,
  parseStrategyHealthMessage,
} from './shared/constants/redisKeys';
import Redis from 'ioredis';

const redis = new Redis();
const subscriber = new Redis();

// Subscribe to strategy health updates
await subscriber.subscribe(STRATEGY_HEALTH_CHANNEL);

subscriber.on('message', (channel, message) => {
  if (channel === STRATEGY_HEALTH_CHANNEL) {
    const healthUpdate = parseStrategyHealthMessage(message);
    
    // Update strategy health cache
    const healthKey = getStrategyHealthKey(healthUpdate.id);
    const healthValue = {
      status: healthUpdate.status,
      halfLifeMonths: healthUpdate.half_life_months,
      toxicity: healthUpdate.toxicity,
      timestamp: healthUpdate.timestamp,
    };
    
    await redis.setex(
      healthKey,
      STRATEGY_HEALTH_TTL_SECONDS,
      serializeStrategyHealthValue(healthValue)
    );
  }
});
```

### Forecast Updates Channel

#### `forecast-updates`
- **Purpose:** Forecast Engine publishes regime updates
- **Subscribers:** Signal Generator, Trade Hub UI
- **Format:** JSON string `{ symbol, timeframe, regime, timestamp }`
- **Constant:** `FORECAST_UPDATES_CHANNEL`

**Message Format:**
```typescript
interface ForecastUpdateMessage {
  symbol: string; // Trading symbol (e.g., 'ES', 'NQ')
  timeframe: string; // Timeframe (e.g., '5m', '15m', '1h')
  regime: string; // Market regime (e.g., 'TRENDING', 'MEAN_REVERTING', 'HIGH_VIX', 'LOW_VIX')
  timestamp: number; // Unix timestamp when regime was detected
}
```

**Example - Publishing (Forecast Engine):**
```typescript
import {
  FORECAST_UPDATES_CHANNEL,
  serializeForecastUpdateMessage,
} from './shared/constants/redisKeys';
import Redis from 'ioredis';

const redis = new Redis();

// Publish forecast regime update
const message = {
  symbol: 'ES',
  timeframe: '5m',
  regime: 'TRENDING',
  timestamp: Date.now(),
};

const jsonString = serializeForecastUpdateMessage(message);
await redis.publish(FORECAST_UPDATES_CHANNEL, jsonString);
```

**Example - Subscribing (Signal Generator):**
```typescript
import {
  FORECAST_UPDATES_CHANNEL,
  parseForecastUpdateMessage,
} from './shared/constants/redisKeys';
import Redis from 'ioredis';

const redis = new Redis();
const subscriber = new Redis();

// Subscribe to forecast updates
await subscriber.subscribe(FORECAST_UPDATES_CHANNEL);

subscriber.on('message', (channel, message) => {
  if (channel === FORECAST_UPDATES_CHANNEL) {
    const forecastUpdate = parseForecastUpdateMessage(message);
    
    // Update regime cache for signal generation
    const regimeKey = `forecast:regime:${forecastUpdate.symbol}:${forecastUpdate.timeframe}`;
    await redis.setex(
      regimeKey,
      3600, // 1 hour TTL
      forecastUpdate.regime
    );
    
    // Use regime for signal generation logic
    if (forecastUpdate.regime === 'TRENDING') {
      // Generate trend-following signals
    } else if (forecastUpdate.regime === 'MEAN_REVERTING') {
      // Generate mean-reversion signals
    }
  }
});
```

### Helper Functions

#### `parseStrategyHealthMessage(jsonString: string): StrategyHealthMessage`
Converts a JSON string from Redis pub/sub into a StrategyHealthMessage object with validation.

#### `serializeStrategyHealthMessage(message: StrategyHealthMessage): string`
Converts a StrategyHealthMessage object into a JSON string for publishing to Redis.

#### `parseForecastUpdateMessage(jsonString: string): ForecastUpdateMessage`
Converts a JSON string from Redis pub/sub into a ForecastUpdateMessage object with validation.

#### `serializeForecastUpdateMessage(message: ForecastUpdateMessage): string`
Converts a ForecastUpdateMessage object into a JSON string for publishing to Redis.

## Complete Pub/Sub Usage Example

```typescript
import {
  // Channels
  STRATEGY_HEALTH_CHANNEL,
  FORECAST_UPDATES_CHANNEL,
  
  // Message parsing/serializing
  parseStrategyHealthMessage,
  serializeStrategyHealthMessage,
  parseForecastUpdateMessage,
  serializeForecastUpdateMessage,
  
  // Related keys
  getStrategyHealthKey,
  STRATEGY_HEALTH_TTL_SECONDS,
  serializeStrategyHealthValue,
} from './shared/constants/redisKeys';
import Redis from 'ioredis';

const redis = new Redis();
const subscriber = new Redis();

// Subscribe to all channels
await subscriber.subscribe(STRATEGY_HEALTH_CHANNEL, FORECAST_UPDATES_CHANNEL);

subscriber.on('message', async (channel, message) => {
  try {
    if (channel === STRATEGY_HEALTH_CHANNEL) {
      const healthUpdate = parseStrategyHealthMessage(message);
      
      // Update strategy health cache
      const healthKey = getStrategyHealthKey(healthUpdate.id);
      const healthValue = {
        status: healthUpdate.status,
        halfLifeMonths: healthUpdate.half_life_months,
        toxicity: healthUpdate.toxicity,
        timestamp: healthUpdate.timestamp,
      };
      
      await redis.setex(
        healthKey,
        STRATEGY_HEALTH_TTL_SECONDS,
        serializeStrategyHealthValue(healthValue)
      );
      
      console.log(`Strategy ${healthUpdate.id} health updated: ${healthUpdate.status}`);
      
    } else if (channel === FORECAST_UPDATES_CHANNEL) {
      const forecastUpdate = parseForecastUpdateMessage(message);
      
      // Cache regime for signal generation
      const regimeKey = `forecast:regime:${forecastUpdate.symbol}:${forecastUpdate.timeframe}`;
      await redis.setex(regimeKey, 3600, forecastUpdate.regime);
      
      console.log(`Regime update: ${forecastUpdate.symbol} ${forecastUpdate.timeframe} → ${forecastUpdate.regime}`);
    }
  } catch (error) {
    console.error(`Error processing ${channel} message:`, error);
  }
});
```

## Implementation Status

- ✅ **Phase 1.3.1:** Strategy Cache Keys
  - ✅ `strategy:{id}:active` pattern and helper function
  - ✅ `strategies:active` set key constant
  - ✅ TTL constants (24 hours)
  - ✅ Helper functions for parsing/serializing
  - ✅ Type definitions for StrategyCacheValue

- ✅ **Phase 1.3.2:** Trading State Keys
  - ✅ `midas:trading:halted` key constant
  - ✅ Trading halt reasons enum/constants
  - ✅ `strategy:health:{strategyId}` pattern and helper function
  - ✅ TTL constants (1 hour for halt, 24 hours for health)
  - ✅ Helper functions for parsing/serializing strategy health
  - ✅ Helper function for checking trading halt status
  - ✅ Type definitions for StrategyHealthValue and TradingHaltReason

- ✅ **Phase 1.3.3:** Pub/Sub Channels
  - ✅ `strategy-health` channel constant
  - ✅ `forecast-updates` channel constant
  - ✅ Helper functions for parsing/serializing strategy health messages
  - ✅ Helper functions for parsing/serializing forecast update messages
  - ✅ Type definitions for StrategyHealthMessage and ForecastUpdateMessage

## Streams and Queues (Phase 1.3.4)

### Signal Stream

#### `signal-stream`
- **Purpose:** Signal Generator emits signals
- **Consumer:** Trade Manager
- **Format:** Signal object (from `shared/types/Signal.ts`)
- **Constant:** `SIGNAL_STREAM`

**Message Format:**
Uses the `Signal` interface from `shared/types/Signal.ts`:
```typescript
interface Signal {
  strategyId: string;
  symbol: string;
  direction: 'long' | 'short';
  confidence: number;
  entry: number;
  stopPrice: number; // ⚠️ MANDATORY (TIER-1 FIX #1)
  stopDistanceTicks?: number;
  atrDistance?: number;
  target: number;
  timestamp: number;
  barTimestamp?: number;
  timeframe?: string;
}
```

**Example - Publishing (Signal Generator):**
```typescript
import { SIGNAL_STREAM } from './shared/constants/redisKeys';
import { Signal } from './shared/types/Signal';
import Redis from 'ioredis';

const redis = new Redis();

// Create signal
const signal: Signal = {
  strategyId: '123',
  symbol: 'ES',
  direction: 'long',
  confidence: 85,
  entry: 4500.25,
  stopPrice: 4495.00, // ⚠️ MANDATORY
  target: 4510.50,
  timestamp: Date.now(),
  timeframe: '5m',
};

// Add to stream
await redis.xadd(
  SIGNAL_STREAM,
  '*', // Auto-generate ID
  'signal', JSON.stringify(signal)
);
```

**Example - Consuming (Trade Manager):**
```typescript
import { SIGNAL_STREAM } from './shared/constants/redisKeys';
import { Signal } from './shared/types/Signal';
import Redis from 'ioredis';

const redis = new Redis();

// Read from stream (with consumer group)
const messages = await redis.xreadgroup(
  'GROUP', 'trade-manager', 'worker-1',
  'COUNT', 10,
  'BLOCK', 1000,
  'STREAMS', SIGNAL_STREAM, '>'
);

for (const [stream, streamMessages] of messages) {
  for (const [id, fields] of streamMessages) {
    const signal: Signal = JSON.parse(fields[1]);
    
    // Process signal through risk checks
    await processSignal(signal);
    
    // Acknowledge message
    await redis.xack(SIGNAL_STREAM, 'trade-manager', id);
  }
}
```

### Order Intent Queue

#### `order-intent-queue` (BullMQ)
- **Purpose:** Trade Manager emits OrderIntent
- **Consumer:** Execution Service
- **Format:** OrderIntent object (from `shared/types/OrderIntent.ts`)
- **Constant:** `ORDER_INTENT_QUEUE`

**Message Format:**
Uses the `OrderIntent` interface from `shared/types/OrderIntent.ts`:
```typescript
interface OrderIntent {
  strategyId: string;
  symbol: string;
  direction: 'long' | 'short';
  quantity: number;
  entry: number;
  stop: number;
  target: number;
  riskAdjusted: boolean;
  riskMetrics: {
    portfolioHeat: number;
    drawdown: number;
    factorExposure: { momentum: number; meanReversion: number; carry: number; };
    sectorExposure: number;
    volatilityMultiplier: number;
    kellyFraction: number;
    dollarRiskAtStop: number;
  };
  ocaFingerprint: string;
  timestamp: number;
}
```

**Example - Publishing (Trade Manager with BullMQ):**
```typescript
import { ORDER_INTENT_QUEUE } from './shared/constants/redisKeys';
import { OrderIntent } from './shared/types/OrderIntent';
import { Queue } from 'bullmq';

const orderIntentQueue = new Queue(ORDER_INTENT_QUEUE, {
  connection: {
    host: process.env.REDIS_HOST,
    port: parseInt(process.env.REDIS_PORT || '6379'),
  },
});

// Create order intent
const orderIntent: OrderIntent = {
  strategyId: '123',
  symbol: 'ES',
  direction: 'long',
  quantity: 2,
  entry: 4500.25,
  stop: 4495.00,
  target: 4510.50,
  riskAdjusted: true,
  riskMetrics: {
    portfolioHeat: 0.015,
    drawdown: 0.01,
    factorExposure: { momentum: 0.2, meanReversion: 0.1, carry: 0.05 },
    sectorExposure: 0.15,
    volatilityMultiplier: 1.2,
    kellyFraction: 0.25,
    dollarRiskAtStop: 1050.00,
  },
  ocaFingerprint: 'ES-long-2025-11-22:1430',
  timestamp: Date.now(),
};

// Add to queue
await orderIntentQueue.add('execute-order', orderIntent, {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 2000,
  },
});
```

**Example - Consuming (Execution Service with BullMQ):**
```typescript
import { ORDER_INTENT_QUEUE } from './shared/constants/redisKeys';
import { OrderIntent } from './shared/types/OrderIntent';
import { Worker } from 'bullmq';

const worker = new Worker(ORDER_INTENT_QUEUE, async (job) => {
  const orderIntent: OrderIntent = job.data;
  
  // Execute order via IBKR
  await executeOrder(orderIntent);
  
  return { success: true, orderId: orderIntent.ocaFingerprint };
}, {
  connection: {
    host: process.env.REDIS_HOST,
    port: parseInt(process.env.REDIS_PORT || '6379'),
  },
  concurrency: 5,
});
```

### Realized P&L Stream

#### `realized-pnl-stream`
- **Purpose:** Execution Service emits realized P&L
- **Consumer:** Alpha Miner (for feedback loop)
- **Format:** RealizedPnLMessage object
- **Constant:** `REALIZED_PNL_STREAM`

**Message Format:**
```typescript
interface RealizedPnLMessage {
  strategyId: number | string;
  symbol: string;
  realizedPnL: number;
  entryPrice: number;
  exitPrice: number;
  entryTime: number;
  exitTime: number;
  holdingPeriod: number;
  direction?: 'long' | 'short';
  exitReason?: string; // 'STOP' | 'TARGET' | 'MANUAL' | 'TIMEOUT'
}
```

**Example - Publishing (Execution Service):**
```typescript
import {
  REALIZED_PNL_STREAM,
  serializeRealizedPnLMessage,
} from './shared/constants/redisKeys';
import Redis from 'ioredis';

const redis = new Redis();

// Create realized P&L message
const pnlMessage = {
  strategyId: 123,
  symbol: 'ES',
  realizedPnL: -250.00,
  entryPrice: 4500.25,
  exitPrice: 4495.00,
  entryTime: Date.now() - 3600000, // 1 hour ago
  exitTime: Date.now(),
  holdingPeriod: 3600, // 1 hour in seconds
  direction: 'long' as const,
  exitReason: 'STOP',
};

// Add to stream
await redis.xadd(
  REALIZED_PNL_STREAM,
  '*',
  'pnl', serializeRealizedPnLMessage(pnlMessage)
);
```

**Example - Consuming (Alpha Miner):**
```typescript
import {
  REALIZED_PNL_STREAM,
  parseRealizedPnLMessage,
} from './shared/constants/redisKeys';
import Redis from 'ioredis';

const redis = new Redis();

// Read from stream (with consumer group)
const messages = await redis.xreadgroup(
  'GROUP', 'alpha-miner', 'worker-1',
  'COUNT', 10,
  'BLOCK', 1000,
  'STREAMS', REALIZED_PNL_STREAM, '>'
);

for (const [stream, streamMessages] of messages) {
  for (const [id, fields] of streamMessages) {
    const pnlMessage = parseRealizedPnLMessage(fields[1]);
    
    // Update strategy metrics for Dark Forest feedback loop
    await updateStrategyMetrics(pnlMessage);
    
    // Acknowledge message
    await redis.xack(REALIZED_PNL_STREAM, 'alpha-miner', id);
  }
}
```

### Helper Functions

#### `parseRealizedPnLMessage(jsonString: string): RealizedPnLMessage`
Converts a JSON string from Redis stream into a RealizedPnLMessage object with validation.

#### `serializeRealizedPnLMessage(message: RealizedPnLMessage): string`
Converts a RealizedPnLMessage object into a JSON string for publishing to Redis stream.

## Complete Streams/Queues Usage Example

```typescript
import {
  // Streams and Queues
  SIGNAL_STREAM,
  ORDER_INTENT_QUEUE,
  REALIZED_PNL_STREAM,
  
  // Helper Functions
  parseRealizedPnLMessage,
  serializeRealizedPnLMessage,
} from './shared/constants/redisKeys';
import { Signal } from './shared/types/Signal';
import { OrderIntent } from './shared/types/OrderIntent';
import Redis from 'ioredis';
import { Queue, Worker } from 'bullmq';

const redis = new Redis();

// Signal Generator → Trade Manager (Stream)
async function emitSignal(signal: Signal) {
  await redis.xadd(SIGNAL_STREAM, '*', 'signal', JSON.stringify(signal));
}

// Trade Manager → Execution Service (BullMQ Queue)
const orderIntentQueue = new Queue(ORDER_INTENT_QUEUE);
async function emitOrderIntent(orderIntent: OrderIntent) {
  await orderIntentQueue.add('execute-order', orderIntent);
}

// Execution Service → Alpha Miner (Stream)
async function emitRealizedPnL(pnlMessage: RealizedPnLMessage) {
  await redis.xadd(
    REALIZED_PNL_STREAM,
    '*',
    'pnl',
    serializeRealizedPnLMessage(pnlMessage)
  );
}
```

## Implementation Status

- ✅ **Phase 1.3.1:** Strategy Cache Keys
  - ✅ `strategy:{id}:active` pattern and helper function
  - ✅ `strategies:active` set key constant
  - ✅ TTL constants (24 hours)
  - ✅ Helper functions for parsing/serializing
  - ✅ Type definitions for StrategyCacheValue

- ✅ **Phase 1.3.2:** Trading State Keys
  - ✅ `midas:trading:halted` key constant
  - ✅ Trading halt reasons enum/constants
  - ✅ `strategy:health:{strategyId}` pattern and helper function
  - ✅ TTL constants (1 hour for halt, 24 hours for health)
  - ✅ Helper functions for parsing/serializing strategy health
  - ✅ Helper function for checking trading halt status
  - ✅ Type definitions for StrategyHealthValue and TradingHaltReason

- ✅ **Phase 1.3.3:** Pub/Sub Channels
  - ✅ `strategy-health` channel constant
  - ✅ `forecast-updates` channel constant
  - ✅ Helper functions for parsing/serializing strategy health messages
  - ✅ Helper functions for parsing/serializing forecast update messages
  - ✅ Type definitions for StrategyHealthMessage and ForecastUpdateMessage

- ✅ **Phase 1.3.4:** Streams and Queues
  - ✅ `signal-stream` stream constant
  - ✅ `order-intent-queue` queue constant (BullMQ)
  - ✅ `realized-pnl-stream` stream constant
  - ✅ Helper functions for parsing/serializing realized P&L messages
  - ✅ Type definitions for RealizedPnLMessage
  - ✅ Integration with Signal and OrderIntent types from shared/types

## OCA Fingerprint Tracking (Phase 1.3.5)

### OCA Fingerprint Key Pattern

#### `signal:fingerprint:{fingerprint}`
- **Purpose:** Track signal fingerprints for OCA deduplication (TIER-2 FIX #5)
- **TTL:** 15 minutes
- **Format:** `{symbol}-{direction}-{YYYY-MM-DD}:{HHMM}` (session day + rounded 5-minute clock time)
- **Example:** `ES-long-2025-11-22:1430`
- **Helper Function:** `getOCAFingerprintKey(fingerprint)`

**Fingerprint Format:**
- `{symbol}` - Trading symbol (e.g., 'ES', 'NQ')
- `{direction}` - Trade direction ('long' | 'short')
- `{YYYY-MM-DD}` - Session date
- `{HHMM}` - Time rounded to nearest 5-minute interval (24-hour format)

**Example:**
```typescript
import {
  generateOCAFingerprint,
  getOCAFingerprintKey,
  OCA_FINGERPRINT_TTL_SECONDS,
  checkAndSetOCAFingerprint,
} from './shared/constants/redisKeys';

// Generate fingerprint
const fingerprint = generateOCAFingerprint('ES', 'long', Date.now());
// Returns: "ES-long-2025-11-22:1430" (rounded to nearest 5 minutes)

// Get Redis key
const key = getOCAFingerprintKey(fingerprint);
// Returns: "signal:fingerprint:ES-long-2025-11-22:1430"
```

### TTL Constants

- `OCA_FINGERPRINT_TTL_SECONDS`: 900 (15 minutes in seconds)
- `OCA_FINGERPRINT_TTL_MS`: 900000 (15 minutes in milliseconds)

### Helper Functions

#### `generateOCAFingerprint(symbol: string, direction: 'long' | 'short', timestamp?: number | Date): string`
Generates an OCA fingerprint string for signal deduplication. Timestamp is rounded to the nearest 5-minute interval.

**Example:**
```typescript
// Current time: 2025-11-22 14:32:15
const fingerprint = generateOCAFingerprint('ES', 'long', Date.now());
// Returns: "ES-long-2025-11-22:1430" (rounded to 14:30)
```

#### `checkOCAFingerprintExists(redis: Redis, fingerprint: string): Promise<boolean>`
Checks if an OCA fingerprint already exists in Redis.

**Example:**
```typescript
const fingerprint = generateOCAFingerprint('ES', 'long', Date.now());
const exists = await checkOCAFingerprintExists(redis, fingerprint);
if (exists) {
  // Skip duplicate signal
}
```

#### `setOCAFingerprint(redis: Redis, fingerprint: string): Promise<void>`
Stores an OCA fingerprint in Redis with TTL.

**Example:**
```typescript
const fingerprint = generateOCAFingerprint('ES', 'long', Date.now());
await setOCAFingerprint(redis, fingerprint);
```

#### `checkAndSetOCAFingerprint(redis: Redis, fingerprint: string): Promise<boolean>`
Atomically checks if fingerprint exists and sets it if it doesn't. Returns `true` if fingerprint was set (new), `false` if it already existed.

**Example:**
```typescript
const fingerprint = generateOCAFingerprint('ES', 'long', Date.now());
const isNew = await checkAndSetOCAFingerprint(redis, fingerprint);
if (isNew) {
  // Process signal (not a duplicate)
} else {
  // Skip duplicate signal
}
```

## Complete OCA Fingerprint Usage Example

```typescript
import {
  generateOCAFingerprint,
  getOCAFingerprintKey,
  OCA_FINGERPRINT_TTL_SECONDS,
  checkAndSetOCAFingerprint,
} from './shared/constants/redisKeys';
import { Signal } from './shared/types/Signal';
import Redis from 'ioredis';

const redis = new Redis();

// Signal Generator: Check for duplicates before emitting signal
async function processSignal(signal: Signal): Promise<boolean> {
  // Generate OCA fingerprint
  const fingerprint = generateOCAFingerprint(
    signal.symbol,
    signal.direction,
    signal.timestamp
  );
  
  // Check and set fingerprint atomically (TIER-2 FIX #5)
  const isNew = await checkAndSetOCAFingerprint(redis, fingerprint);
  
  if (!isNew) {
    // Duplicate signal detected, skip processing
    console.log(`Duplicate signal detected: ${fingerprint}`);
    return false;
  }
  
  // New signal, process it
  console.log(`Processing new signal: ${fingerprint}`);
  
  // Emit signal to stream
  await redis.xadd(
    SIGNAL_STREAM,
    '*',
    'signal',
    JSON.stringify(signal)
  );
  
  return true;
}

// Trade Manager: Use fingerprint from OrderIntent
async function checkOCADuplicate(orderIntent: OrderIntent): Promise<boolean> {
  // OrderIntent already contains ocaFingerprint
  const fingerprint = orderIntent.ocaFingerprint;
  const key = getOCAFingerprintKey(fingerprint);
  
  // Check if fingerprint exists
  const exists = await redis.exists(key);
  
  if (exists) {
    // OCA group already has an order, skip
    return true; // Is duplicate
  }
  
  // Set fingerprint for OCA group
  await redis.setex(key, OCA_FINGERPRINT_TTL_SECONDS, '1');
  return false; // Not duplicate
}
```

## Implementation Status

- ✅ **Phase 1.3.1:** Strategy Cache Keys
  - ✅ `strategy:{id}:active` pattern and helper function
  - ✅ `strategies:active` set key constant
  - ✅ TTL constants (24 hours)
  - ✅ Helper functions for parsing/serializing
  - ✅ Type definitions for StrategyCacheValue

- ✅ **Phase 1.3.2:** Trading State Keys
  - ✅ `midas:trading:halted` key constant
  - ✅ Trading halt reasons enum/constants
  - ✅ `strategy:health:{strategyId}` pattern and helper function
  - ✅ TTL constants (1 hour for halt, 24 hours for health)
  - ✅ Helper functions for parsing/serializing strategy health
  - ✅ Helper function for checking trading halt status
  - ✅ Type definitions for StrategyHealthValue and TradingHaltReason

- ✅ **Phase 1.3.3:** Pub/Sub Channels
  - ✅ `strategy-health` channel constant
  - ✅ `forecast-updates` channel constant
  - ✅ Helper functions for parsing/serializing strategy health messages
  - ✅ Helper functions for parsing/serializing forecast update messages
  - ✅ Type definitions for StrategyHealthMessage and ForecastUpdateMessage

- ✅ **Phase 1.3.4:** Streams and Queues
  - ✅ `signal-stream` stream constant
  - ✅ `order-intent-queue` queue constant (BullMQ)
  - ✅ `realized-pnl-stream` stream constant
  - ✅ Helper functions for parsing/serializing realized P&L messages
  - ✅ Type definitions for RealizedPnLMessage
  - ✅ Integration with Signal and OrderIntent types from shared/types

- ✅ **Phase 1.3.5:** OCA Fingerprint Tracking
  - ✅ `signal:fingerprint:{fingerprint}` pattern and helper function
  - ✅ TTL constants (15 minutes)
  - ✅ Helper function for generating OCA fingerprints
  - ✅ Helper functions for checking/setting fingerprints
  - ✅ Atomic check-and-set function for deduplication
  - ✅ Time rounding to 5-minute intervals

---

**Last Updated:** November 2025  
**Foundation Phase:** 1.3.1 Complete (Strategy Cache Keys)  
**Foundation Phase:** 1.3.2 Complete (Trading State Keys)  
**Foundation Phase:** 1.3.3 Complete (Pub/Sub Channels)  
**Foundation Phase:** 1.3.4 Complete (Streams and Queues)  
**Foundation Phase:** 1.3.5 Complete (OCA Fingerprint Tracking)

