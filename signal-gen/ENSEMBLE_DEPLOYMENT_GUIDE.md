# Ensemble Deployment Guide

## Overview

Ensemble deployments combine multiple strategies using voting rules to generate signals. Only signals that meet the voting threshold are generated, providing higher confidence and reduced false positives.

## Database Schema

Ensemble deployments are stored in the `strategy_deployments` table with:
- `strategy_id`: NULL (no single strategy for ensemble)
- `parameters`: JSONB containing ensemble configuration:
  ```json
  {
    "ensemble": true,
    "votingRule": "MAJORITY",
    "strategyIds": [1, 2, 3]
  }
  ```

## Voting Rules

1. **MAJORITY** (default): Requires strict majority (>50%) of strategies to agree
2. **UNANIMOUS**: Requires all strategies to agree
3. **WEIGHTED**: Weighted by strategy confidence (higher confidence = more weight)

## Creating Ensemble Deployments

### Using the CLI Script

```bash
# Create ensemble deployment with MAJORITY voting
node signal-gen/scripts/createEnsembleDeployment.js create ES 5min "1,2,3" MAJORITY

# Create ensemble deployment with WEIGHTED voting
node signal-gen/scripts/createEnsembleDeployment.js create ES 5min "1,2,3" WEIGHTED

# List all ensemble deployments
node signal-gen/scripts/createEnsembleDeployment.js list

# Get specific ensemble deployment
node signal-gen/scripts/createEnsembleDeployment.js get 123

# Delete ensemble deployment
node signal-gen/scripts/createEnsembleDeployment.js delete 123
```

### Using the Module Programmatically

```javascript
const { createEnsembleDeployment } = require('./signal-gen/scripts/createEnsembleDeployment');

const deployment = await createEnsembleDeployment(
  'ES',           // symbol
  '5min',         // timeframe
  [1, 2, 3],      // strategyIds array
  'MAJORITY',     // votingRule (optional, default: 'MAJORITY')
  {               // options (optional)
    active: true
  }
);
```

## How It Works

1. **Detection**: Signal engine detects ensemble deployments by checking:
   - `deployment.type === 'ensemble'` OR
   - `deployment.parameters.ensemble === true` OR
   - `deployment.parameters.strategyIds` is an array

2. **Processing**: For each ensemble deployment:
   - Creates virtual deployments for each strategy in the ensemble
   - Processes each strategy individually using `processDeployment()`
   - Collects all signals from individual strategies
   - Performs ensemble voting using the specified voting rule
   - Returns combined signal if voting threshold is met

3. **Signal Combination**: When voting threshold is met:
   - Averages entry/stop/target prices from winning strategies
   - Calculates ensemble confidence (average of winning signals)
   - Adds ensemble metadata to signal

## Example

```javascript
// Ensemble deployment configuration
{
  id: 100,
  symbol: 'ES',
  timeframe: '5min',
  parameters: {
    ensemble: true,
    votingRule: 'MAJORITY',
    strategyIds: [1, 2, 3]
  }
}

// Processing flow:
// 1. Strategy 1 generates: { direction: 'long', confidence: 80 }
// 2. Strategy 2 generates: { direction: 'long', confidence: 75 }
// 3. Strategy 3 generates: { direction: 'short', confidence: 60 }
// 4. Ensemble vote: MAJORITY → 2 long vs 1 short → long wins
// 5. Combined signal: { direction: 'long', confidence: 77.5, ensemble: {...} }
```

## Database Migration

The `parameters` column is automatically added to `strategy_deployments` if it doesn't exist. To ensure it's present, run:

```bash
node seed-app/1-create-db-tables.js
```

This will add the `parameters` column if missing.

## Integration Status

✅ **Phase 6.3.4 Complete**: Ensemble voting is fully integrated into the signal engine
- Ensemble deployments are automatically detected
- Processed using `processEnsembleDeployment()`
- Signals are combined using voting rules
- Ready for production use

## Requirements

- At least 2 strategies must exist in the `strategies` table
- Strategies must be active (or script will warn but continue)
- `strategy_deployments` table must have `parameters` JSONB column

