# Signal Gen API Documentation

**Last Updated:** December 2024  
**Version:** 1.0

## Table of Contents

1. [Overview](#overview)
2. [REST API Endpoints](#rest-api-endpoints)
3. [JavaScript API](#javascript-api)
4. [Signal Object Structure](#signal-object-structure)
5. [Error Handling](#error-handling)
6. [Rate Limiting](#rate-limiting)

## Overview

Signal Gen provides both REST API endpoints for the dashboard UI and JavaScript APIs for programmatic access.

## REST API Endpoints

All Signal Gen API endpoints are prefixed with `/api/signal-gen`.

### Configuration

#### `GET /api/signal-gen/config`

Get Signal Gen configuration.

**Response:**
```json
{
  "tsnFilters": {
    "adx": { "minAdxGlobal": 20, "defaultThreshold": 23 },
    "session": { "skipFirstMins": 15, "skipLastMins": 15 },
    "vix": { "maxVix": 35, "gapThreshold": 0.02 },
    "consecutiveLoss": { "maxLosses": 3, "pauseHours": 24 },
    "atrSpike": { "maxAtrRatio": 2.0, "action": "BLOCK" }
  },
  "cache": { "ttlMinutes": 60, "defaultLookback": 300 },
  "strategy": { "minBarsRequired": 300 },
  "position": { "defaultMaxBars": 50 }
}
```

### Overview Metrics

#### `GET /api/signal-gen/overview`

Get high-level dashboard metrics.

**Response:**
```json
{
  "activeDeployments": 5,
  "pausedDeployments": 1,
  "signalsToday": 42,
  "signals24h": 42,
  "signals7d": 287,
  "signals30d": 1205,
  "fillRate": 0.85,
  "avgConfidence": 72.5,
  "criticalErrors": 0,
  "tsnBlocks24h": 15
}
```

### Deployments

#### `GET /api/signal-gen/deployments`

List strategy deployments.

**Query Parameters:**
- `filter` - Filter by status: `all`, `active`, `paused`, `inactive` (default: `all`)

**Response:**
```json
[
  {
    "id": 1,
    "name": "ES Triple MA RSI",
    "strategy_name": "triple-ma-rsi",
    "symbol": "ES",
    "timeframe": "5m",
    "active": true,
    "current_position": "flat",
    "consecutive_losses": 0,
    "paused_until": null,
    "signals_today": 5,
    "last_signal_time": "2024-12-22T10:30:00Z",
    "avg_confidence": 75.5
  }
]
```

#### `GET /api/signal-gen/deployment/:id/performance`

Get detailed performance metrics for a deployment.

**Response:**
```json
{
  "deploymentId": 1,
  "signals24h": 5,
  "signals7d": 35,
  "signals30d": 150,
  "fillRate": 0.85,
  "avgConfidence": 75.5,
  "winRate": 0.65,
  "tsnBlocks24h": 3,
  "positionStateHistory": [
    { "timestamp": "2024-12-22T10:00:00Z", "position": "long" },
    { "timestamp": "2024-12-22T10:30:00Z", "position": "flat" }
  ]
}
```

#### `POST /api/signal-gen/deployment/:id/pause`

Pause a deployment.

**Request Body:**
```json
{
  "reason": "Manual pause",
  "pauseUntil": "2024-12-23T10:00:00Z"  // Optional
}
```

**Response:**
```json
{
  "success": true,
  "message": "Deployment paused",
  "pausedUntil": "2024-12-23T10:00:00Z"
}
```

#### `POST /api/signal-gen/deployment/:id/resume`

Resume a paused deployment.

**Response:**
```json
{
  "success": true,
  "message": "Deployment resumed"
}
```

### Signals

#### `GET /api/signal-gen/signals`

Get recent trade signals.

**Query Parameters:**
- `limit` - Number of signals to return (default: 50, max: 500)
- `offset` - Offset for pagination (default: 0)
- `deploymentId` - Filter by deployment ID
- `symbol` - Filter by symbol
- `signalType` - Filter by signal type
- `blocked` - Filter by blocked status (true/false)

**Response:**
```json
{
  "signals": [
    {
      "signal_id": "uuid-here",
      "deployment_id": 1,
      "strategy_id": "triple-ma-rsi",
      "symbol": "ES",
      "signal_type": "ENTRY_LONG",
      "direction": "long",
      "entry_price": 4000.5,
      "stop_price": 3999.5,
      "target_price": 4002.5,
      "confidence": 75,
      "reason": "Uptrend + RSI oversold",
      "blocked_by_tsn": false,
      "tsn_filter_name": null,
      "created_at": "2024-12-22T10:30:00Z",
      "status": "filled"
    }
  ],
  "total": 42,
  "limit": 50,
  "offset": 0
}
```

### TSN Filters

#### `GET /api/signal-gen/tsn-filters`

Get TSN filter status for all deployments.

**Response:**
```json
[
  {
    "filterName": "ADX",
    "deploymentId": 1,
    "deploymentName": "ES Triple MA RSI",
    "status": "PASS",
    "currentValue": 28.5,
    "threshold": 23,
    "blocksToday": 2,
    "lastBlocked": "2024-12-22T09:15:00Z"
  }
]
```

#### `GET /api/signal-gen/tsn-filters/overview`

Get TSN filter overview statistics.

**Response:**
```json
{
  "totalBlocks24h": 15,
  "blocksByFilter": {
    "ADX": 5,
    "SESSION": 3,
    "VIX": 2,
    "CONSECUTIVE_LOSS": 3,
    "ATR_SPIKE": 2
  },
  "activeFilters": 5
}
```

#### `POST /api/signal-gen/tsn-filters/:filterName/reset`

Reset a TSN filter for a deployment.

**Request Body:**
```json
{
  "deploymentId": 1
}
```

**Response:**
```json
{
  "success": true,
  "message": "TSN filter reset"
}
```

#### `GET /api/signal-gen/tsn-activity`

Get recent TSN filter activity.

**Query Parameters:**
- `limit` - Number of activities (default: 50)
- `deploymentId` - Filter by deployment ID
- `filterName` - Filter by filter name

**Response:**
```json
{
  "activities": [
    {
      "id": 1,
      "deployment_id": 1,
      "filter_name": "ADX",
      "blocked": true,
      "reason": "ADX 18.5 < threshold 23",
      "filter_value": 18.5,
      "threshold_value": 23,
      "created_at": "2024-12-22T09:15:00Z"
    }
  ],
  "total": 15
}
```

### Quality Metrics

#### `GET /api/signal-gen/quality-metrics`

Get signal quality metrics (confidence distribution).

**Response:**
```json
{
  "distribution": [
    { "bucket": "0-20", "count": 2 },
    { "bucket": "21-40", "count": 5 },
    { "bucket": "41-60", "count": 15 },
    { "bucket": "61-80", "count": 18 },
    { "bucket": "81-100", "count": 2 }
  ],
  "avgConfidence": 65.5,
  "totalSignals": 42
}
```

### Emergency Controls

#### `POST /api/v1/signal-gen/pause-all`

Emergency pause all signal generation.

**Request Body:**
```json
{
  "reason": "Emergency pause - market volatility"
}
```

**Response:**
```json
{
  "success": true,
  "message": "All signal generation paused",
  "reason": "Emergency pause - market volatility",
  "pausedUntil": "2024-12-23T10:00:00Z"
}
```

### Backtests (Stub)

#### `GET /api/signal-gen/backtests`

Get backtest results (stub - future implementation).

**Response:**
```json
{
  "message": "Backtest results coming soon",
  "backtests": []
}
```

## JavaScript API

### Engine API

#### `processDeployment(deployment)`

Process a single deployment and generate signal.

**Parameters:**
- `deployment` - Deployment object from database

**Returns:**
- `Promise<Object|null>` - Signal object or null

**Example:**
```javascript
const { processDeployment } = require('./signal-gen/engine');

const deployment = {
  id: 1,
  strategy_name: 'triple-ma-rsi',
  symbol: 'ES',
  timeframe: '5m',
  parameters: { fast: 20, mid: 50, slow: 200 },
  active: true,
  snapshot_id: 1,
  current_position: 'flat',
  consecutive_losses: 0
};

const signal = await processDeployment(deployment);
```

#### `processAllDeployments()`

Process all active deployments.

**Returns:**
- `Promise<Array<Object>>` - Array of generated signals

**Example:**
```javascript
const { processAllDeployments } = require('./signal-gen/engine');

const signals = await processAllDeployments();
```

#### `validateSignal(signal)`

Validate signal structure.

**Parameters:**
- `signal` - Signal object to validate

**Returns:**
- `Object` - `{ valid: boolean, errors: string[] }`

**Example:**
```javascript
const { validateSignal } = require('./signal-gen/engine');

const validation = validateSignal(signal);
if (!validation.valid) {
  console.error('Signal validation errors:', validation.errors);
}
```

### TSN Manager API

#### `checkAllTsnFilters(deployment, bars, symbol)`

Check all TSN filters for a deployment.

**Parameters:**
- `deployment` - Deployment object
- `bars` - Array of bar objects
- `symbol` - Trading symbol

**Returns:**
- `Promise<Object>` - `{ blocked: boolean, reason: string, filterName: string }`

**Example:**
```javascript
const tsnManager = require('./signal-gen/tsn/tsnManager');

const filterResult = await tsnManager.checkAllTsnFilters(deployment, bars, 'ES');
if (filterResult.blocked) {
  console.log(`Blocked by ${filterResult.filterName}: ${filterResult.reason}`);
}
```

#### `getTsnFilterStatus(deploymentId, bars, symbol)`

Get status of all TSN filters for a deployment.

**Parameters:**
- `deploymentId` - Deployment ID
- `bars` - Array of bar objects
- `symbol` - Trading symbol

**Returns:**
- `Promise<Object>` - Status of all filters

**Example:**
```javascript
const tsnManager = require('./signal-gen/tsn/tsnManager');

const status = await tsnManager.getTsnFilterStatus(1, bars, 'ES');
console.log('ADX status:', status.adx);
console.log('Session status:', status.session);
```

#### `resetTsnFilters(deploymentId)`

Reset all TSN filters for a deployment.

**Parameters:**
- `deploymentId` - Deployment ID

**Returns:**
- `Promise<void>`

**Example:**
```javascript
const tsnManager = require('./signal-gen/tsn/tsnManager');

await tsnManager.resetTsnFilters(1);
```

### Strategy Factory API

#### `createStrategy(strategyName, params)`

Create a strategy instance.

**Parameters:**
- `strategyName` - Strategy name (e.g., 'triple-ma-rsi')
- `params` - Strategy parameters object

**Returns:**
- `Object` - Strategy instance

**Example:**
```javascript
const strategyFactory = require('./signal-gen/strategies/strategyFactory');

const strategy = strategyFactory.createStrategy('triple-ma-rsi', {
  fast: 20,
  mid: 50,
  slow: 200,
  rsiPeriod: 14
});

const signal = strategy.generateSignal(bars, { currentPosition: 'flat', barsSinceEntry: 0 });
```

### Indicator API

#### `sma.calculate(values, period)`

Calculate Simple Moving Average.

**Parameters:**
- `values` - Array of price values
- `period` - Period for SMA

**Returns:**
- `Array<number|null>` - SMA values

**Example:**
```javascript
const { sma } = require('./signal-gen/indicators');

const close = bars.map(b => b.close);
const sma20 = sma.calculate(close, 20);
const latestSma = sma.getLatest(close, 20);
```

#### `rsi.calculate(values, period)`

Calculate Relative Strength Index.

**Parameters:**
- `values` - Array of price values
- `period` - Period for RSI (default: 14)

**Returns:**
- `Array<number|null>` - RSI values (0-100)

**Example:**
```javascript
const { rsi } = require('./signal-gen/indicators');

const close = bars.map(b => b.close);
const rsi14 = rsi.calculate(close, 14);
const latestRsi = rsi.getLatest(close, 14);
const isOversold = rsi.isOversold(close, 14, 30);
```

#### `atr.calculate(high, low, close, period)`

Calculate Average True Range.

**Parameters:**
- `high` - Array of high prices
- `low` - Array of low prices
- `close` - Array of close prices
- `period` - Period for ATR (default: 14)

**Returns:**
- `Array<number|null>` - ATR values

**Example:**
```javascript
const { atr } = require('./signal-gen/indicators');

const high = bars.map(b => b.high);
const low = bars.map(b => b.low);
const close = bars.map(b => b.close);

const atr14 = atr.calculate(high, low, close, 14);
const latestAtr = atr.getLatest(high, low, close, 14);
```

### Cache API

#### `getCachedBars(symbol, timeframe, lookback)`

Get cached bars from Redis or load from data_snapshots.

**Parameters:**
- `symbol` - Trading symbol
- `timeframe` - Timeframe
- `lookback` - Number of bars (optional)

**Returns:**
- `Promise<Array<Object>>` - Array of bar objects

**Example:**
```javascript
const cache = require('./signal-gen/cache');

const bars = await cache.getCachedBars('ES', '5m', 300);
```

#### `updateBarCache(symbol, timeframe, newBar)`

Update bar cache with new bar.

**Parameters:**
- `symbol` - Trading symbol
- `timeframe` - Timeframe
- `newBar` - New bar object

**Returns:**
- `Promise<void>`

**Example:**
```javascript
const cache = require('./signal-gen/cache');

const newBar = {
  open: 4000,
  high: 4005,
  low: 3995,
  close: 4002,
  volume: 1000,
  timestamp: Date.now()
};

await cache.updateBarCache('ES', '5m', newBar);
```

## Signal Object Structure

### Full Signal Object

```javascript
{
  // Required fields
  deploymentId: number,           // Added automatically
  strategyId: string,            // Added automatically
  symbol: string,                // Added automatically
  direction: 'long' | 'short' | 'flat',
  entryPrice: number,
  entryType: 'limit',            // Must be 'limit'
  stopPrice: number,             // Or stopTicks
  targetPrice: number,           // Optional but recommended
  confidence: number,            // 0-100
  timestamp: number,             // Unix ms
  barTime: string,              // ISO string
  reason: string,               // Human-readable
  
  // Optional fields
  signalType: 'ENTRY_LONG' | 'ENTRY_SHORT' | 'EXIT_PROFIT' | 'EXIT_STOP' | 'EXIT_TIME' | 'EXIT_REVERSAL',
  quantity: number | null,       // null = let Risk Engine size
  regime: string,               // Market regime
  barsUsed: number,             // Number of bars used
  
  // Metadata (added automatically)
  _version: number              // Signal version
}
```

## Error Handling

### Error Response Format

```json
{
  "success": false,
  "error": "Error message here",
  "code": "ERROR_CODE"  // Optional
}
```

### Common Error Codes

- `DEPLOYMENT_NOT_FOUND` - Deployment ID not found
- `INSUFFICIENT_BARS` - Not enough bars for strategy
- `SNAPSHOT_NOT_FOUND` - Data snapshot not found
- `INVALID_SIGNAL` - Signal validation failed
- `TSN_FILTER_BLOCKED` - Signal blocked by TSN filter
- `TRADING_HALTED` - Trading halted globally

## Rate Limiting

API endpoints may be rate-limited. Check response headers:

- `X-RateLimit-Limit` - Request limit per window
- `X-RateLimit-Remaining` - Remaining requests
- `X-RateLimit-Reset` - Reset timestamp

## Authentication

All API endpoints require authentication (session-based or API key). Check your authentication setup.

## Next Steps

- Review [Architecture Overview](./SIGNAL_GEN_ARCHITECTURE.md)
- See [Strategy Development Guide](./SIGNAL_GEN_STRATEGY_DEVELOPMENT.md)
- Check [Troubleshooting Guide](./SIGNAL_GEN_TROUBLESHOOTING.md)

