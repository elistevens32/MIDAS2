# Feature 5.6: 63-Day Warm-up Rule (MANDATORY) - Implementation Summary

## Status: ✅ Complete

## Overview

The 63-Day Warm-up Rule is a MANDATORY safety mechanism that enforces a 63-trading-day warm-up period after deployment. During this period, strategies run in shadow mode with 10% allocation (not full Kelly sizing) to prevent instant drawdown when activating strategies that have never traded the current regime.

## Implementation

### Core Module: `midas-trade-manager/sizing/warmupEnforcement.js`

**Key Functions:**
- `checkWarmupStatus()` - Check if deployment is in warm-up period
- `enforceWarmupRule()` - Enforce 10% max Kelly during warm-up
- `isWarmupCompleted()` - Check if warm-up period is completed
- `getWarmupConstants()` - Get warm-up constants (read-only)

### Hard-Coded Constants (NO EXCEPTIONS)

```javascript
const WARMUP_CONSTANTS = {
  TRADING_DAYS: 63, // 63 trading days = ~3 months
  MAX_KELLY_DURING_WARMUP: 0.10, // 10% max Kelly during warm-up
  NO_OVERRIDE: true // Cannot be overridden, even by root user
};
```

### Enforcement Mechanism

**Trade Manager Integration:**
- Warm-up check happens in `positionSizer.js` after volatility scaling
- If deployment is in warm-up period: Kelly fraction is capped at 10%
- If warm-up period completed: Full Kelly sizing is allowed
- Deployment ID is looked up from strategy ID if not provided in signal

**Database:**
- `strategy_deployments.warmup_until` column (DATE type) stores warm-up end date
- Calculated as 63 trading days from deployment date
- Automatically set when deployment is created
- Added to database schema in `seed-app/1-create-db-tables.js` (Phase 5.6)
- `strategy_deployments.backtest_run_id` column links deployment to backtest run

### Integration Points

1. **Deployment Creation** (`backtester/deployment/deploymentExporter.js`):
   - Calculates `warmup_until` date (63 trading days from now)
   - Stores in `strategy_deployments.warmup_until` column

2. **Position Sizing** (`midas-trade-manager/sizing/positionSizer.js`):
   - Checks warm-up status before calculating position size
   - Caps Kelly fraction at 10% if in warm-up period
   - Logs warning when Kelly is capped

3. **Trade Manager** (`midas-trade-manager/sizing/warmupEnforcement.js`):
   - Enforces warm-up rule with no exceptions
   - Cannot be overridden, even by root user

### Warm-up Period Calculation

- **Duration:** 63 trading days (~3 months)
- **Calculation:** Skips weekends, adds 63 trading days from deployment date
- **Storage:** `warmup_until` DATE column in `strategy_deployments` table

### Enforcement Logic

```javascript
// In positionSizer.js
if (deploymentId) {
  const warmupEnforcement = await enforceWarmupRule(deploymentId, adjustedKelly);
  adjustedKelly = warmupEnforcement.kellyFraction;
  
  if (warmupEnforcement.wasCapped) {
    // Kelly was capped at 10% due to warm-up period
    logger.info('Kelly fraction capped due to warm-up period', {
      deploymentId,
      originalKelly: calculatedKelly,
      cappedKelly: 0.10,
      daysRemaining: warmupStatus.daysRemaining
    });
  }
}
```

### Test Results

- **Total Tests:** 7
- **Passed:** 7 ✅
- **Failed:** 0 ❌
- **Success Rate:** 100%

**Test Coverage:**
- ✅ Warm-up constants
- ✅ Warm-up status checking
- ✅ Kelly fraction capping
- ✅ Enforcement logic

## Usage Example

```javascript
const { enforceWarmupRule, checkWarmupStatus } = require('./midas-trade-manager/sizing/warmupEnforcement');

// Check warm-up status
const status = await checkWarmupStatus(deploymentId);
if (status.inWarmup) {
  console.log(`In warm-up period: ${status.daysRemaining} days remaining`);
  console.log(`Max Kelly: ${(status.maxKelly * 100).toFixed(1)}%`);
}

// Enforce warm-up rule on Kelly fraction
const calculatedKelly = 0.25; // 25% Kelly
const enforcement = await enforceWarmupRule(deploymentId, calculatedKelly);

if (enforcement.wasCapped) {
  console.log(`Kelly capped from ${calculatedKelly} to ${enforcement.kellyFraction}`);
  console.log(`Reason: ${enforcement.reason}`);
}
```

## Benefits

1. **Safety:** Prevents instant drawdown on new deployments
2. **Mandatory:** Hard-coded rule with no exceptions
3. **Automatic:** Transitions to full Kelly after warm-up period
4. **Transparent:** Logs all warm-up enforcement actions

## Next Steps

- [ ] Add warm-up period completion alerts
- [ ] Add warm-up period tracking dashboard
- [ ] Add warm-up period statistics
- [ ] Add warm-up period override audit log (if needed for compliance)

