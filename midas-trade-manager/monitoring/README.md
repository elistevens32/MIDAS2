# Dark Forest Monitor Integration

## Overview

Real-time integration with Dark Forest Monitor (midas-darkforest module) to automatically pause strategies that are marked as decaying.

## Features

- **Real-time Subscription**: Subscribes to `strategy-health` Redis pub/sub channel
- **Automatic Strategy Blocking**: Blocks new signals from decaying strategies (sets Redis key)
- **Automatic Strategy Pausing**: Pauses strategies in Strategy Registry (database + Redis flags)
- **Recovery Handling**: Automatically resumes strategies when they recover
- **Alert Integration**: Sends alerts when strategies are paused/resumed

## Decay Conditions

Strategies are marked as decaying if:
- `half_life_months < 6` (strategy performance decaying)
- `toxicity > 0.7` (strategy becoming toxic/unreliable)

These thresholds match the Alpha Miner Dark Forest Monitor thresholds.

## Integration Points

### 1. Signal Processor (TIER-1 FIX #2)

Signal Processor checks `strategy:health:{strategyId}` Redis key **FIRST** before any other checks:

```javascript
// In signalProcessor.js
const healthCheck = await checkStrategyHealth(signal.strategyId);
if (!healthCheck.allowed) {
  return { allowed: false, reason: 'DARKFOREST_KILL' };
}
```

### 2. Dark Forest Monitor Pub/Sub

Dark Forest Monitor publishes strategy health updates:

```javascript
// Dark Forest Monitor publishes:
await redis.publish('strategy-health', JSON.stringify({
  id: strategyId,
  half_life_months: 5.2,
  toxicity: 0.75,
  status: 'DECAYING',
  timestamp: Date.now()
}));
```

### 3. Trade Manager Subscribes

Trade Manager subscribes and handles messages:

```javascript
// In darkForestIntegration.js
await subscriber.subscribe('strategy-health');
subscriber.on('message', async (channel, message) => {
  const parsed = parseStrategyHealthMessage(message);
  await handleStrategyHealthMessage(parsed);
});
```

## Workflow

### When Strategy is Marked as DECAYING:

1. **Block Strategy** (Redis key)
   - Sets `strategy:health:{strategyId}` with status='DECAYING'
   - TTL: 24 hours
   - Signal Processor checks this key FIRST

2. **Pause Strategy** (Database + Redis flags)
   - Updates `strategy_deployments` table: `status = 'paused'`, `pause_reason = 'DARK_FOREST_DECAY'`
   - Sets Redis flag: `deployment:{deploymentId}:paused = 'true'`
   - Signal Generator checks this flag

3. **Log Action**
   - Logs strategy pause with context (half-life, toxicity, timestamp)

4. **Send Alert**
   - Creates alert: `strategy-decay-detected`
   - Severity: `warning`
   - Includes strategy ID, half-life, toxicity

### When Strategy is Marked as HEALTHY:

1. **Unblock Strategy** (Redis key)
   - Deletes `strategy:health:{strategyId}` Redis key
   - Signal Processor will now allow signals

2. **Resume Strategy** (Database + Redis flags)
   - Updates `strategy_deployments` table: `status = 'active'`, `pause_reason = NULL`
   - Only resumes if `pause_reason = 'DARK_FOREST_DECAY'`
   - Removes Redis flags

3. **Send Alert**
   - Creates alert: `strategy-recovery-detected`
   - Severity: `info`
   - Includes recovery metrics

## Usage

### Starting Integration

```javascript
const darkForest = require('./midas-trade-manager/monitoring/darkForestIntegration');

// Subscribe to Dark Forest Monitor
await darkForest.subscribeToDarkForestMonitor();

// Get status
const status = darkForest.getSubscriptionStatus();
console.log(status);

// Get blocked strategies
const blocked = darkForest.getBlockedStrategies();
console.log(blocked);

// Check if strategy is blocked
const isBlocked = darkForest.isStrategyBlocked('123');
```

### Integration with Trade Manager

The integration is automatically started when Trade Manager starts:

```javascript
// In index.js
await subscribeToDarkForestMonitor();
```

## Testing

### Test Strategy Health Message

```javascript
const redis = require('./config/redisConfig');

// Publish test decay message
await redis.publish('strategy-health', JSON.stringify({
  id: 123,
  half_life_months: 5.2,
  toxicity: 0.75,
  status: 'DECAYING',
  timestamp: Date.now()
}));

// Publish test recovery message
await redis.publish('strategy-health', JSON.stringify({
  id: 123,
  half_life_months: 6.5,
  toxicity: 0.15,
  status: 'HEALTHY',
  timestamp: Date.now()
}));
```

## Configuration

Configuration in `config/config.json`:

```json
{
  "darkForestIntegration": {
    "enabled": true,
    "redisChannel": "strategy-health",
    "decayThresholds": {
      "halfLifeMonths": 6,
      "toxicity": 0.7
    }
  }
}
```

## Redis Keys

### Strategy Health Key
- **Pattern**: `strategy:health:{strategyId}`
- **TTL**: 24 hours
- **Format**: JSON string `{ status: 'DECAYING', halfLifeMonths: number, toxicity: number, timestamp: number }`
- **Set by**: Dark Forest Integration (when strategy decays)
- **Checked by**: Signal Processor (TIER-1 FIX #2)

### Deployment Pause Flags
- **Pattern**: `deployment:{deploymentId}:paused`
- **Value**: `'true'`
- **Set by**: Dark Forest Integration (when strategy decays)
- **Checked by**: Signal Generator (prevents signal generation)

## Alert Types

### Strategy Decay Alert
- **Type**: `strategy-decay-detected`
- **Category**: `risk`
- **Severity**: `warning`
- **Context**: Strategy ID, half-life, toxicity, thresholds

### Strategy Recovery Alert
- **Type**: `strategy-recovery-detected`
- **Category**: `risk`
- **Severity**: `info`
- **Context**: Strategy ID, recovery metrics

## Error Handling

- Pub/sub subscription errors are logged but don't crash the application
- Database errors are logged but don't prevent Redis key updates
- Invalid messages are logged and ignored
- Connection failures trigger reconnection attempts

## Status Monitoring

```javascript
const status = darkForest.getSubscriptionStatus();
// Returns:
{
  isSubscribed: true,
  channel: 'strategy-health',
  blockedStrategiesCount: 2,
  blockedStrategies: ['123', '456'],
  decayThresholds: {
    MIN_HALF_LIFE_MONTHS: 6,
    MAX_TOXICITY: 0.7
  }
}
```

