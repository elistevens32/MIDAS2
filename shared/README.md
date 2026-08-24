# Shared Module

**Purpose:** Common types, constants, and utilities used across all MIDAS modules

**Status:** ✅ FOUNDATION - Phase 1.1 Complete (All Sub-Phases Done)

## Directory Structure

```
shared/
├── types/              # TypeScript/JavaScript type definitions
│   ├── Signal.ts       # Signal type (TIER-1 FIX #1 - stopPrice mandatory)
│   ├── Strategy.ts     # Strategy type from Strategy Registry
│   └── OrderIntent.ts  # OrderIntent type for Trade Manager → Execution Service
├── constants/          # Global constants
│   ├── riskLimits.ts   # Risk limit constants
│   ├── tradingHours.ts # Trading hours and session rules
│   └── timeframes.ts   # Supported timeframe definitions
└── risk/               # Risk calculation utilities
    ├── positionSizing.ts  # Position sizing calculations (Kelly-based)
    └── correlation.ts     # Correlation and factor exposure calculations
```

## Usage

All MIDAS modules should import from this shared module:

```javascript
// Types
const { Signal } = require('./shared/types/Signal');
const { Strategy } = require('./shared/types/Strategy');
const { OrderIntent } = require('./shared/types/OrderIntent');

// Constants
const { RISK_LIMITS } = require('./shared/constants/riskLimits');
const { TRADING_HOURS } = require('./shared/constants/tradingHours');
const { TIMEFRAMES } = require('./shared/constants/timeframes');

// Risk Utilities
const { calculatePositionSize } = require('./shared/risk/positionSizing');
const { calculateRealizedBeta, calculateFactorExposure } = require('./shared/risk/correlation');
```

## Implementation Status

- ✅ **Phase 1.1.1:** Directory structure created
- ✅ **Phase 1.1.2:** Type definitions complete
  - ✅ `Signal.ts` - Signal type (TIER-1 FIX #1 - stopPrice mandatory)
  - ✅ `Strategy.ts` - Strategy type from Strategy Registry
  - ✅ `OrderIntent.ts` - OrderIntent type for Trade Manager → Execution Service
  - ✅ `index.ts` - Central export point
- ✅ **Phase 1.1.3:** Constants complete
  - ✅ `riskLimits.ts` - Risk limit constants (portfolio heat, drawdown, position limits, Kelly sizing)
  - ✅ `tradingHours.ts` - Trading hours and session rules (EST timezone, session blocks, holidays)
  - ✅ `timeframes.ts` - Supported timeframe definitions with configuration
  - ✅ `index.ts` - Central export point
- ✅ **Phase 1.1.4:** Risk utilities complete
  - ✅ `positionSizing.ts` - Kelly-based position sizing with volatility scaling
  - ✅ `correlation.ts` - Realized beta and dynamic factor exposure calculations
  - ✅ `index.ts` - Central export point

---

**Last Updated:** November 2025  
**Foundation Phase:** 1.1 Complete (All Sub-Phases: 1.1.1, 1.1.2, 1.1.3, 1.1.4)

