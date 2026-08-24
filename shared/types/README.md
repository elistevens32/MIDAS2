# Type Definitions

**Purpose:** TypeScript/JavaScript type definitions used across all MIDAS modules

**Status:** ✅ Phase 1.1.2 Complete

## Types

### Signal
**File:** `Signal.ts`

Lightweight signal emitted by Signal Generator, consumed by Trade Manager.

**⚠️ TIER-1 FIX #1:** `stopPrice` is **MANDATORY** - Trade Manager cannot calculate dollar risk without it.

**Key Fields:**
- `strategyId`: Strategy ID from Strategy Registry
- `symbol`: Trading symbol (e.g., 'ES', 'NQ')
- `direction`: 'long' | 'short'
- `stopPrice`: **MANDATORY** - Stop loss price
- `entry`: Entry price
- `target`: Take profit target
- `confidence`: Confidence score (0-100)

### Strategy
**File:** `Strategy.ts`

Strategy definition from Strategy Registry, used by Signal Generator to generate signals.

**Key Fields:**
- `id`: Strategy ID
- `name`: Unique strategy name
- `strategy_file`: Strategy file path
- `bar_type`: Bar type (e.g., '5m', '15m')
- `parameters`: Strategy parameters (JSONB)
- `sharpe`: Sharpe ratio
- `darkforest_score`: Dark Forest score (0-100)
- `half_life_months`: Half-life in months
- `active`: Active status

### OrderIntent
**File:** `OrderIntent.ts`

Enriched order intent emitted by Trade Manager, consumed by Execution Service.

**Key Fields:**
- `strategyId`: Strategy ID
- `symbol`: Trading symbol
- `direction`: 'long' | 'short'
- `quantity`: Risk-adjusted quantity
- `entry`: Entry price
- `stop`: Stop loss price
- `target`: Take profit target
- `riskMetrics`: Complete risk metrics including portfolio heat, drawdown, factor exposure
- `ocaFingerprint`: OCA fingerprint (YYYY-MM-DD:HHMM) for deduplication

## Usage

```typescript
// Import individual types
import { Signal } from './shared/types/Signal';
import { Strategy } from './shared/types/Strategy';
import { OrderIntent } from './shared/types/OrderIntent';

// Or import all from index
import { Signal, Strategy, OrderIntent } from './shared/types';
```

## Implementation Notes

- All types are TypeScript interfaces
- TypeScript configuration will be set up in Phase 1.4.1
- These types enforce type safety across all MIDAS modules
- Critical fixes (TIER-1) are enforced at the type level

---

**Last Updated:** November 2025  
**Foundation Phase:** 1.1.2 Complete

