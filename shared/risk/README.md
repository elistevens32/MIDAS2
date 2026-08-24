# Risk Utilities

**Purpose:** Risk calculation utilities for position sizing and correlation analysis

**Status:** ✅ Phase 1.1.4 Complete

## Utilities

### Position Sizing
**File:** `positionSizing.ts`

Risk-adjusted position sizing using fractional Kelly criterion with volatility scaling.

**Function:** `calculatePositionSize()`

Calculates position size based on:
- Equity (account size)
- Stop distance (risk per trade)
- Dollars per point (contract multiplier)
- Win rate and payoff ratio (for Kelly calculation)
- Volatility multiplier (for volatility scaling)

**Parameters:**
- `equity`: Account equity
- `stopDistance`: Stop loss distance in price points
- `dollarsPerPoint`: Dollar value per point movement
- `winRate`: Win rate (0-1)
- `avgWin`: Average winning trade amount
- `avgLoss`: Average losing trade amount
- `volatilityMultiplier`: Volatility adjustment (default: 1.0)

**Returns:** `PositionSizeResult`
- `quantity`: Number of contracts (minimum 1)
- `riskDollars`: Dollar amount at risk
- `stopDistance`: Stop distance used
- `kellyFraction`: Fractional Kelly fraction used

**Key Features:**
- Uses fractional Kelly (15-35% of full Kelly)
- Applies volatility scaling
- Enforces minimum 1 contract
- Uses risk limits from `RISK_LIMITS` constants

### Correlation
**File:** `correlation.ts`

Dynamic factor exposure and correlation calculations for portfolio risk management.

**Functions:**

1. **`calculateRealizedBeta()`**
   - Calculates realized beta to SPY/basket over recent period
   - Replaces laggy Pearson correlation with real-time factor exposure
   - Requires minimum 20 data points
   - Returns 0 if insufficient data

2. **`calculateFactorExposure()`**
   - Calculates dynamic factor exposure (momentum, mean-reversion, carry)
   - Used for correlation kill-switch in Trade Manager
   - Considers dollar risk at stop for each position
   - Returns normalized factor exposures (0-1)

**Type:** `FactorExposure`
- `momentum`: Momentum factor exposure
- `meanReversion`: Mean-reversion factor exposure
- `carry`: Carry factor exposure

**Key Features:**
- Real-time factor exposure calculation
- Dollar-risk weighted (not notional weighted)
- Used for correlation kill-switch (max 40% factor exposure)

## Usage

```typescript
import { calculatePositionSize } from './shared/risk/positionSizing';
import { calculateRealizedBeta, calculateFactorExposure } from './shared/risk/correlation';

// Position sizing example
const result = calculatePositionSize(
  100000,        // equity
  10,            // stopDistance (10 points)
  50,            // dollarsPerPoint (ES = $50/point)
  0.60,          // winRate (60%)
  500,           // avgWin ($500)
  300,           // avgLoss ($300)
  1.2            // volatilityMultiplier (20% higher volatility)
);

console.log(`Position size: ${result.quantity} contracts`);
console.log(`Risk dollars: $${result.riskDollars}`);
console.log(`Kelly fraction: ${result.kellyFraction}`);

// Correlation example
const symbolReturns = [0.01, 0.02, -0.01, 0.015, ...]; // Last 20-60 minutes
const spyReturns = [0.008, 0.015, -0.008, 0.012, ...];
const beta = calculateRealizedBeta(symbolReturns, spyReturns);

// Factor exposure example
const positions = [
  { symbol: 'ES', dollarRisk: 1000, factorBetas: { momentum: 0.8, meanReversion: 0.2, carry: 0.0 } },
  { symbol: 'NQ', dollarRisk: 800, factorBetas: { momentum: 0.9, meanReversion: 0.1, carry: 0.0 } }
];

const newPosition = {
  symbol: 'RTY',
  dollarRisk: 600,
  factorBetas: { momentum: 0.7, meanReversion: 0.3, carry: 0.0 }
};

const factorExposure = calculateFactorExposure(positions, newPosition);
// Returns: { momentum: 0.79, meanReversion: 0.21, carry: 0.0 }

// Check if factor exposure exceeds limit
if (factorExposure.momentum > RISK_LIMITS.MAX_FACTOR_EXPOSURE) {
  // Block trade - too much momentum exposure
}
```

## Implementation Notes

- **Position Sizing:** Uses fractional Kelly (not full Kelly) for safety
- **Volatility Scaling:** Adjusts position size based on current volatility
- **Factor Exposure:** Replaces Pearson correlation with dynamic factor model
- **Real-time:** Both utilities designed for real-time use in Trade Manager
- **Dollar Risk:** All calculations use dollar risk at stop (not notional value)

## Integration

- **Trade Manager:** Uses `calculatePositionSize()` for risk-adjusted position sizing
- **Trade Manager:** Uses `calculateFactorExposure()` for correlation kill-switch
- **Trade Manager:** Uses `calculateRealizedBeta()` for dynamic correlation checks

---

**Last Updated:** November 2025  
**Foundation Phase:** 1.1.4 Complete

