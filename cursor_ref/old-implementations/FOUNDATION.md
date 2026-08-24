# MIDAS Foundation - Pre-Implementation Setup Guide

**Status:** 📋 PLANNING  
**Version:** 1.0  
**Last Updated:** November 2025  
**Purpose:** All foundational infrastructure and setup required before starting any Implementation Plan development

---

## Executive Summary

This document outlines all foundational development work that must be completed **before** starting implementation of the five main modules:

- **Alpha Miner** (ALPHA_MINER.md)
- **Signal Generator** (SIGNAL_GEN.md)
- **Trade Manager** (TRADE_MANAGER.md)
- **MIDAS Execution** (MIDAS_EXECUTION.md)
- **Forecast Engine** (FORECAST_ENGINE.md)

**⚠️ CRITICAL:** No implementation plan can begin until all Foundation work is complete. This ensures:
- Shared types and constants are defined
- Database schema supports all modules
- Redis structure is established
- Common utilities are available
- Development environment is configured

---

## Table of Contents

1. [Overview](#overview)
2. [Foundation Components](#foundation-components)
3. [Shared Module Structure](#shared-module-structure)
4. [Database Schema](#database-schema)
5. [Redis Structure](#redis-structure)
6. [Development Environment](#development-environment)
7. [Pre-Implementation Checklist](#pre-implementation-checklist)

---

## Overview

The Foundation phase establishes the core infrastructure that all MIDAS modules depend on. This includes:

1. **Shared Module** - Common types, constants, and utilities
2. **Database Schema** - Tables for strategies, deployments, positions, P&L tracking
3. **Redis Structure** - Caching and pub/sub channels
4. **Development Tools** - Testing, linting, build configuration
5. **Environment Configuration** - Dev, staging, production setup

**Timeline:** 1-2 weeks (Week 1-2 in IMPLEMENTATION_ORDER.md)

---

## Foundation Components

### Component 1: Shared Module (`shared/`)

**Purpose:** Common types, constants, and utilities used across all modules

**Structure:**
```
shared/
├── types/
│   ├── Signal.ts              # Signal type definition (TIER-1 FIX #1 - stopPrice mandatory)
│   ├── Strategy.ts            # Strategy type definition
│   └── OrderIntent.ts          # OrderIntent type definition
├── constants/
│   ├── riskLimits.ts          # Risk limit constants
│   ├── tradingHours.ts        # Trading hours constants
│   └── timeframes.ts          # Timeframe constants
└── risk/
    ├── positionSizing.ts      # Position sizing utilities
    └── correlation.ts         # Correlation calculation utilities
```

### Component 2: Database Schema (`midas-db/`)

**Purpose:** PostgreSQL schema for Strategy Registry, deployments, positions, P&L tracking

**Tables Required:**
- `strategies` - Strategy Registry
- `strategy_deployments` - Live strategy deployments
- `positions` - Open positions tracking
- `strategy_live_pnl` - Realized P&L for Dark Forest feedback loop

### Component 3: Redis Structure

**Purpose:** Caching, pub/sub channels, and state management

**Keys/Channels:**
- `strategy:{id}:active` - Active strategy cache
- `strategies:active` - List of active strategies
- `midas:trading:halted` - Global trading halt flag
- `strategy-health` - Pub/sub channel for Dark Forest Monitor
- `signal-stream` - Signal stream from Signal Generator
- `order-intent-queue` - OrderIntent queue for Execution Service

### Component 4: Development Environment

**Purpose:** Build tools, testing, linting, TypeScript configuration

---

## Shared Module Structure

### PHASE 1.1: Create Shared Module Structure

#### 1.1.1 Create Directory Structure
- [ ] Create `shared/` directory at project root
- [ ] Create `shared/types/` subdirectory
- [ ] Create `shared/constants/` subdirectory
- [ ] Create `shared/risk/` subdirectory

#### 1.1.2 Create Type Definitions

**File:** `shared/types/Signal.ts`

**⚠️ TIER-1 FIX #1:** Signal MUST include `stopPrice` or `stopDistanceTicks` (mandatory)

```typescript
/**
 * Signal Type Definition
 * 
 * Lightweight signal emitted by Signal Generator
 * Consumed by Trade Manager for risk checks and position sizing
 */

export interface Signal {
  strategyId: string;              // Strategy ID from Strategy Registry
  symbol: string;                  // Trading symbol (e.g., 'ES', 'NQ')
  direction: 'long' | 'short';     // Trade direction
  confidence: number;               // Confidence score (0-100)
  entry: number;                   // Entry price
  stopPrice: number;                // ⚠️ MANDATORY - Stop loss price (TIER-1 FIX #1)
  stopDistanceTicks?: number;      // Alternative: stop distance in ticks
  atrDistance?: number;             // ATR-based stop distance
  target: number;                   // Take profit target
  timestamp: number;                // Unix timestamp (milliseconds)
  barTimestamp?: number;            // Bar timestamp that generated signal
  timeframe?: string;               // Timeframe (e.g., '5m', '15m')
}
```

**File:** `shared/types/Strategy.ts`

```typescript
/**
 * Strategy Type Definition
 * 
 * Strategy definition from Strategy Registry
 * Used by Signal Generator to generate signals
 */

export interface Strategy {
  id: number;                      // Strategy ID
  name: string;                    // Strategy name (unique)
  strategy_file: string;           // Strategy file path
  bar_type: string;                // Bar type (e.g., '5m', '15m')
  parameters: Record<string, any>; // Strategy parameters
  sharpe: number;                  // Sharpe ratio
  max_drawdown: number;           // Maximum drawdown
  half_life_months: number | null; // Half-life in months
  darkforest_score: number;       // Dark Forest score (0-100)
  toxicity_score: number;         // Toxicity score (0-1)
  predator_score: number;          // Predator score (0-1)
  total_trades: number;           // Total trades
  trades_per_year: number;         // Trades per year (must be ≥40)
  win_rate: number;               // Win rate (0-1)
  profit_factor: number;          // Profit factor
  oos_is_ratio: number;           // OOS:IS ratio (must be ≥3.0)
  slippage_sharpe_degradation: number; // Sharpe degradation with slippage (must be <0.30)
  active: boolean;                // Active status
  created_at: Date;               // Creation timestamp
  updated_at: Date;                // Last update timestamp
}
```

**File:** `shared/types/OrderIntent.ts`

```typescript
/**
 * OrderIntent Type Definition
 * 
 * Enriched order intent emitted by Trade Manager
 * Consumed by Execution Service for order placement
 */

export interface OrderIntent {
  strategyId: string;              // Strategy ID
  symbol: string;                  // Trading symbol
  direction: 'long' | 'short';     // Trade direction
  quantity: number;                // Risk-adjusted quantity
  entry: number;                   // Entry price
  stop: number;                    // Stop loss price
  target: number;                  // Take profit target
  riskAdjusted: boolean;          // Whether quantity is risk-adjusted
  riskMetrics: {
    portfolioHeat: number;         // Portfolio heat (dollar risk / equity)
    drawdown: number;              // Current drawdown
    factorExposure: {              // Dynamic factor exposure
      momentum: number;
      meanReversion: number;
      carry: number;
    };
    sectorExposure: number;         // Sector exposure
    volatilityMultiplier: number;  // Volatility multiplier
    kellyFraction: number;         // Fractional Kelly used
    dollarRiskAtStop: number;      // Dollar risk at stop
  };
  ocaFingerprint: string;          // OCA fingerprint (YYYY-MM-DD:HHMM)
  timestamp: number;               // Unix timestamp
}
```

#### 1.1.3 Create Constants

**File:** `shared/constants/riskLimits.ts`

```typescript
/**
 * Risk Limit Constants
 * 
 * Global risk limits used across all modules
 */

export const RISK_LIMITS = {
  // Portfolio heat limits
  PORTFOLIO_HEAT_SOFT_HALT: 0.02,    // 2% daily loss → soft halt
  PORTFOLIO_HEAT_HARD_HALT: 0.04,    // 4% daily loss → hard halt
  
  // Drawdown limits
  MAX_DRAWDOWN_ALERT: 0.02,          // 2% drawdown → alert
  MAX_DRAWDOWN_HALT: 0.04,           // 4% drawdown → halt
  
  // Correlation limits
  MAX_FACTOR_EXPOSURE: 0.40,         // 40% max factor exposure
  
  // Position limits
  MAX_CONCURRENT_POSITIONS: 15,      // Max concurrent positions globally
  MAX_CONTRACTS_PER_SYMBOL: 50,     // Max contracts per symbol
  MAX_CONTRACTS_PER_SECTOR: 100,    // Max contracts per sector
  
  // Daily loss limits (volatility-scaled)
  DAILY_LOSS_MULTIPLIER: 2.0,        // Multiplier × equity ATR
  
  // Kelly sizing
  KELLY_FRACTION_MIN: 0.15,          // Minimum fractional Kelly
  KELLY_FRACTION_MAX: 0.35,          // Maximum fractional Kelly
  KELLY_MULTIPLIER: 0.25,            // Fraction of full Kelly to use
} as const;
```

**File:** `shared/constants/tradingHours.ts`

```typescript
/**
 * Trading Hours Constants
 * 
 * Trading hours and session rules
 * All times in EST (America/New_York) per MIDAS standards
 */

export const TRADING_HOURS = {
  // Regular trading hours (EST)
  REGULAR_OPEN: '09:30',
  REGULAR_CLOSE: '16:00',
  
  // Extended hours
  PRE_MARKET_OPEN: '04:00',
  AFTER_HOURS_CLOSE: '20:00',
  
  // Session blocks
  SESSION_END_BLOCK_MINUTES: 15,     // Block new trades in last 15 minutes
  SESSION_START_BLOCK_MINUTES: 30,   // Block new trades in first 30 minutes
  
  // Market holidays (add as needed)
  HOLIDAYS: [
    '2025-01-01', // New Year's Day
    '2025-07-04', // Independence Day
    '2025-12-25', // Christmas
    // ... add more
  ],
} as const;
```

**File:** `shared/constants/timeframes.ts`

```typescript
/**
 * Timeframe Constants
 * 
 * Supported timeframes across all modules
 */

export const TIMEFRAMES = {
  '1m': { seconds: 60, barsNeeded: 500 },
  '5m': { seconds: 300, barsNeeded: 500 },
  '15m': { seconds: 900, barsNeeded: 500 },
  '1h': { seconds: 3600, barsNeeded: 1000 },
  '4h': { seconds: 14400, barsNeeded: 1000 },
  'daily': { seconds: 86400, barsNeeded: 1000 },
  'weekly': { seconds: 604800, barsNeeded: 520 },
  'monthly': { seconds: 2592000, barsNeeded: 365 },
} as const;

export type Timeframe = keyof typeof TIMEFRAMES;
```

#### 1.1.4 Create Risk Utilities

**File:** `shared/risk/positionSizing.ts`

```typescript
/**
 * Position Sizing Utilities
 * 
 * Risk-adjusted position sizing calculations
 */

import { RISK_LIMITS } from '../constants/riskLimits';

export interface PositionSizeResult {
  quantity: number;
  riskDollars: number;
  stopDistance: number;
  kellyFraction: number;
}

/**
 * Calculate risk-adjusted position size using fractional Kelly
 */
export function calculatePositionSize(
  equity: number,
  stopDistance: number,
  dollarsPerPoint: number,
  winRate: number,
  avgWin: number,
  avgLoss: number,
  volatilityMultiplier: number = 1.0
): PositionSizeResult {
  // Calculate payoff ratio
  const payoffRatio = avgWin / avgLoss;
  
  // Calculate fractional Kelly
  const kellyFraction = (winRate * payoffRatio - (1 - winRate)) / payoffRatio;
  const fractionalKelly = Math.max(
    RISK_LIMITS.KELLY_FRACTION_MIN,
    Math.min(RISK_LIMITS.KELLY_FRACTION_MAX, kellyFraction * RISK_LIMITS.KELLY_MULTIPLIER)
  );
  
  // Apply volatility scaling
  const adjustedKelly = fractionalKelly * volatilityMultiplier;
  
  // Calculate position size
  const riskDollars = equity * adjustedKelly;
  const quantity = Math.floor(riskDollars / (stopDistance * dollarsPerPoint));
  
  return {
    quantity: Math.max(1, quantity), // Minimum 1 contract
    riskDollars,
    stopDistance,
    kellyFraction: adjustedKelly,
  };
}
```

**File:** `shared/risk/correlation.ts`

```typescript
/**
 * Correlation Calculation Utilities
 * 
 * Dynamic factor exposure and correlation calculations
 */

export interface FactorExposure {
  momentum: number;
  meanReversion: number;
  carry: number;
}

/**
 * Calculate realized beta to SPY/basket over recent period
 */
export function calculateRealizedBeta(
  symbolReturns: number[],
  spyReturns: number[]
): number {
  if (symbolReturns.length !== spyReturns.length || symbolReturns.length < 20) {
    return 0;
  }
  
  // Calculate covariance and variance
  const n = symbolReturns.length;
  const symbolMean = symbolReturns.reduce((a, b) => a + b, 0) / n;
  const spyMean = spyReturns.reduce((a, b) => a + b, 0) / n;
  
  let covariance = 0;
  let spyVariance = 0;
  
  for (let i = 0; i < n; i++) {
    covariance += (symbolReturns[i] - symbolMean) * (spyReturns[i] - spyMean);
    spyVariance += Math.pow(spyReturns[i] - spyMean, 2);
  }
  
  covariance /= n;
  spyVariance /= n;
  
  return spyVariance > 0 ? covariance / spyVariance : 0;
}

/**
 * Calculate dynamic factor exposure
 */
export function calculateFactorExposure(
  positions: Array<{ symbol: string; dollarRisk: number; factorBetas: FactorExposure }>,
  newPosition: { symbol: string; dollarRisk: number; factorBetas: FactorExposure }
): FactorExposure {
  const totalRisk = positions.reduce((sum, p) => sum + p.dollarRisk, 0) + newPosition.dollarRisk;
  
  if (totalRisk === 0) {
    return { momentum: 0, meanReversion: 0, carry: 0 };
  }
  
  const momentum = positions.reduce((sum, p) => 
    sum + (p.dollarRisk * p.factorBetas.momentum), 0
  ) + (newPosition.dollarRisk * newPosition.factorBetas.momentum);
  
  const meanReversion = positions.reduce((sum, p) => 
    sum + (p.dollarRisk * p.factorBetas.meanReversion), 0
  ) + (newPosition.dollarRisk * newPosition.factorBetas.meanReversion);
  
  const carry = positions.reduce((sum, p) => 
    sum + (p.dollarRisk * p.factorBetas.carry), 0
  ) + (newPosition.dollarRisk * newPosition.factorBetas.carry);
  
  return {
    momentum: momentum / totalRisk,
    meanReversion: meanReversion / totalRisk,
    carry: carry / totalRisk,
  };
}
```

**Deliverables:**
- ✅ Shared module structure created
- ✅ All type definitions complete (Signal, Strategy, OrderIntent)
- ✅ All constants defined (risk limits, trading hours, timeframes)
- ✅ Risk utilities implemented (position sizing, correlation)

---

## Database Schema

### PHASE 1.2: Create Database Schema

#### 1.2.1 Strategy Registry Table

**File:** `db/migrations/create_strategies_table.js`

```javascript
/**
 * Create Strategies Table
 * 
 * Strategy Registry - stores all discovered strategies from Alpha Miner
 */

exports.up = async function(knex) {
  await knex.schema.createTable('strategies', (table) => {
    table.increments('id').primary();
    table.string('name', 255).unique().notNullable();
    table.string('strategy_file', 255).notNullable();
    table.string('bar_type', 10).notNullable(); // '1m', '5m', '15m', etc.
    table.jsonb('parameters').notNullable();
    
    // Performance metrics
    table.decimal('sharpe', 10, 4);
    table.decimal('max_drawdown', 10, 4);
    table.decimal('half_life_months', 10, 2);
    table.decimal('darkforest_score', 10, 2);
    table.decimal('toxicity_score', 10, 4);
    table.decimal('predator_score', 10, 4);
    table.integer('total_trades');
    table.decimal('trades_per_year', 10, 2); // Must be ≥40
    table.decimal('win_rate', 5, 4);
    table.decimal('profit_factor', 10, 4);
    
    // Validation metrics
    table.decimal('oos_is_ratio', 10, 2); // Must be ≥3.0
    table.decimal('slippage_sharpe_degradation', 10, 4); // Must be <0.30
    
    // Regime-filtered half-life (optional)
    table.decimal('regime_half_life_low_vix', 10, 2);
    table.decimal('regime_half_life_high_vix', 10, 2);
    table.decimal('regime_half_life_trending', 10, 2);
    table.decimal('regime_half_life_mean_reverting', 10, 2);
    
    // Spoofing test (optional)
    table.boolean('spoofing_test_passed').defaultTo(false);
    table.decimal('spoofing_sharpe_degradation', 10, 4);
    
    // Strategy DNA fingerprint (optional)
    table.string('dna_fingerprint', 255);
    
    // Status
    table.boolean('active').defaultTo(false);
    table.timestamp('created_at').defaultTo(knex.fn.now());
    table.timestamp('updated_at').defaultTo(knex.fn.now());
  });
  
  // Indexes
  await knex.schema.raw(`
    CREATE INDEX IF NOT EXISTS idx_strategies_active ON strategies(active);
    CREATE INDEX IF NOT EXISTS idx_strategies_darkforest_score ON strategies(darkforest_score DESC);
    CREATE INDEX IF NOT EXISTS idx_strategies_sharpe ON strategies(sharpe DESC);
  `);
};

exports.down = async function(knex) {
  await knex.schema.dropTable('strategies');
};
```

#### 1.2.2 Strategy Deployments Table

**File:** `db/migrations/create_strategy_deployments_table.js`

```javascript
/**
 * Create Strategy Deployments Table
 * 
 * Tracks live strategy deployments and TSN overrides
 */

exports.up = async function(knex) {
  await knex.schema.createTable('strategy_deployments', (table) => {
    table.increments('id').primary();
    table.integer('strategy_id').references('strategies.id').onDelete('CASCADE');
    table.string('symbol', 50).notNullable();
    table.boolean('active').defaultTo(true);
    
    // TSN overrides (Thou Shalt Not filters)
    table.jsonb('tsn_overrides').defaultTo('{}'); // { adx: false, vix: false, etc. }
    
    // Consecutive losses tracking
    table.integer('consecutive_losses').defaultTo(0);
    table.timestamp('last_loss_at');
    
    // Deployment metadata
    table.timestamp('deployed_at').defaultTo(knex.fn.now());
    table.timestamp('paused_at');
    table.string('pause_reason', 255);
    table.timestamp('created_at').defaultTo(knex.fn.now());
    table.timestamp('updated_at').defaultTo(knex.fn.now());
  });
  
  await knex.schema.raw(`
    CREATE INDEX IF NOT EXISTS idx_strategy_deployments_strategy_id ON strategy_deployments(strategy_id);
    CREATE INDEX IF NOT EXISTS idx_strategy_deployments_active ON strategy_deployments(active);
  `);
};

exports.down = async function(knex) {
  await knex.schema.dropTable('strategy_deployments');
};
```

#### 1.2.3 Positions Table

**File:** `db/migrations/create_positions_table.js`

```javascript
/**
 * Create Positions Table
 * 
 * Tracks open positions for max holding watchdog
 */

exports.up = async function(knex) {
  await knex.schema.createTable('positions', (table) => {
    table.increments('id').primary();
    table.integer('strategy_id').references('strategies.id').onDelete('SET NULL');
    table.string('symbol', 50).notNullable();
    table.string('direction', 10).notNullable(); // 'long' | 'short'
    table.integer('quantity').notNullable();
    table.decimal('entry_price', 10, 2).notNullable();
    table.decimal('stop_price', 10, 2).notNullable();
    table.decimal('target_price', 10, 2);
    
    // Order tracking
    table.string('entry_order_id', 100);
    table.string('stop_order_id', 100);
    table.string('target_order_id', 100);
    
    // Status
    table.string('status', 20).defaultTo('OPEN'); // 'OPEN' | 'CLOSED' | 'FLATTENED'
    table.timestamp('opened_at').defaultTo(knex.fn.now());
    table.timestamp('closed_at');
    table.decimal('realized_pnl', 10, 2);
    
    table.timestamp('created_at').defaultTo(knex.fn.now());
    table.timestamp('updated_at').defaultTo(knex.fn.now());
  });
  
  await knex.schema.raw(`
    CREATE INDEX IF NOT EXISTS idx_positions_strategy_id ON positions(strategy_id);
    CREATE INDEX IF NOT EXISTS idx_positions_status ON positions(status);
    CREATE INDEX IF NOT EXISTS idx_positions_symbol ON positions(symbol);
  `);
};

exports.down = async function(knex) {
  await knex.schema.dropTable('positions');
};
```

#### 1.2.4 Strategy Live P&L Table

**File:** `db/migrations/create_strategy_live_pnl_table.js`

```javascript
/**
 * Create Strategy Live P&L Table
 * 
 * Realized P&L tracking for Dark Forest feedback loop
 */

exports.up = async function(knex) {
  await knex.schema.createTable('strategy_live_pnl', (table) => {
    table.increments('id').primary();
    table.integer('strategy_id').references('strategies.id').onDelete('CASCADE');
    table.string('symbol', 50).notNullable();
    table.decimal('realized_pnl', 10, 2).notNullable();
    table.decimal('entry_price', 10, 2).notNullable();
    table.decimal('exit_price', 10, 2).notNullable();
    table.timestamp('entry_time').notNullable();
    table.timestamp('exit_time').notNullable();
    table.integer('holding_period_seconds');
    table.integer('fill_quantity').notNullable();
    
    // Trade metadata
    table.string('direction', 10).notNullable(); // 'long' | 'short'
    table.decimal('stop_price', 10, 2);
    table.decimal('target_price', 10, 2);
    table.string('exit_reason', 50); // 'STOP' | 'TARGET' | 'MANUAL' | 'TIMEOUT'
    
    table.timestamp('created_at').defaultTo(knex.fn.now());
  });
  
  await knex.schema.raw(`
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_strategy_id ON strategy_live_pnl(strategy_id);
    CREATE INDEX IF NOT EXISTS idx_strategy_live_pnl_exit_time ON strategy_live_pnl(exit_time DESC);
  `);
};

exports.down = async function(knex) {
  await knex.schema.dropTable('strategy_live_pnl');
};
```

**Deliverables:**
- ✅ All database tables created
- ✅ Indexes added for performance
- ✅ Foreign keys established
- ✅ Migration scripts ready

---

## Redis Structure

### PHASE 1.3: Create Redis Structure

#### 1.3.1 Strategy Cache Keys

**Pattern:** `strategy:{id}:active`
- **Purpose:** Cache active strategy definitions
- **TTL:** 24 hours (refreshed on updates)
- **Format:** JSON string of Strategy object

**Pattern:** `strategies:active`
- **Purpose:** List of active strategy IDs
- **TTL:** 24 hours
- **Format:** Redis SET of strategy IDs

#### 1.3.2 Trading State Keys

**Key:** `midas:trading:halted`
- **Purpose:** Global trading halt flag (TIER-1 FIX #4)
- **TTL:** 1 hour (or until manually cleared)
- **Values:** `'EMERGENCY_FLATTEN'` | `'IBKR_DISCONNECTED'` | `'MANUAL_HALT'`
- **Checked by:** Signal Generator (on every bar), Trade Manager (before risk checks)

**Key:** `strategy:health:{strategyId}`
- **Purpose:** Strategy health status from Dark Forest Monitor (TIER-1 FIX #2)
- **TTL:** 24 hours
- **Format:** JSON string `{ status: 'HEALTHY' | 'DECAYING', halfLifeMonths: number, toxicity: number }`
- **Checked by:** Trade Manager (FIRST check before any risk checks)

#### 1.3.3 Pub/Sub Channels

**Channel:** `strategy-health`
- **Purpose:** Dark Forest Monitor publishes strategy health updates
- **Subscribers:** Trade Manager
- **Format:** JSON string `{ id, half_life_months, toxicity, status, timestamp }`

**Channel:** `forecast-updates`
- **Purpose:** Forecast Engine publishes regime updates
- **Subscribers:** Signal Generator, Trade Hub UI
- **Format:** JSON string `{ symbol, timeframe, regime, timestamp }`

#### 1.3.4 Streams and Queues

**Stream:** `signal-stream`
- **Purpose:** Signal Generator emits signals
- **Consumer:** Trade Manager
- **Format:** Signal object

**Queue:** `order-intent-queue` (BullMQ)
- **Purpose:** Trade Manager emits OrderIntent
- **Consumer:** Execution Service
- **Format:** OrderIntent object

**Stream:** `realized-pnl-stream`
- **Purpose:** Execution Service emits realized P&L
- **Consumer:** Alpha Miner (for feedback loop)
- **Format:** `{ strategyId, symbol, realizedPnL, entryPrice, exitPrice, entryTime, exitTime, holdingPeriod }`

#### 1.3.5 OCA Fingerprint Tracking

**Pattern:** `signal:fingerprint:{fingerprint}`
- **Purpose:** Track signal fingerprints for OCA deduplication (TIER-2 FIX #5)
- **TTL:** 15 minutes
- **Format:** `YYYY-MM-DD:HHMM` (session day + rounded 5-minute clock time)
- **Example:** `ES-long-2025-11-22:1430`

**Deliverables:**
- ✅ Redis key patterns documented
- ✅ Pub/sub channels defined
- ✅ Streams and queues configured
- ✅ TTL values set appropriately

---

## Development Environment

### PHASE 1.4: Development Environment Setup

#### 1.4.1 TypeScript Configuration

**File:** `tsconfig.json` (if using TypeScript)

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "commonjs",
    "outDir": "./dist",
    "rootDir": "./src",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "declaration": true
  },
  "include": ["src/**/*", "shared/**/*"],
  "exclude": ["node_modules", "dist", "tests"]
}
```

#### 1.4.2 Environment Variables

**File:** `.env.example`

```bash
# Database
DB_HOST=localhost
DB_PORT=5432
DB_NAME=midas
DB_USER=midas_user
DB_PASSWORD=your_password

# Redis
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=

# IBKR (for Execution Service)
IBKR_HOST=127.0.0.1
IBKR_PORT=7497
IBKR_CLIENT_ID=100

# Environment
NODE_ENV=development
LOG_LEVEL=info
```

#### 1.4.3 Testing Setup

- [ ] Install testing framework (Jest recommended)
- [ ] Create `tests/` directory structure
- [ ] Set up test database
- [ ] Configure test Redis instance
- [ ] Create test utilities for shared types

#### 1.4.4 Linting and Formatting

- [ ] Install ESLint
- [ ] Install Prettier
- [ ] Create `.eslintrc.js`
- [ ] Create `.prettierrc`
- [ ] Add pre-commit hooks (optional)

**Deliverables:**
- ✅ TypeScript configuration ready
- ✅ Environment variables documented
- ✅ Testing framework configured
- ✅ Linting and formatting set up

---

## Pre-Implementation Checklist

Before starting any Implementation Plan, verify ALL Foundation items are complete:

### ✅ Shared Module
- [ ] `shared/types/Signal.ts` created with stopPrice mandatory
- [ ] `shared/types/Strategy.ts` created
- [ ] `shared/types/OrderIntent.ts` created
- [ ] `shared/constants/riskLimits.ts` created
- [ ] `shared/constants/tradingHours.ts` created
- [ ] `shared/constants/timeframes.ts` created
- [ ] `shared/risk/positionSizing.ts` implemented
- [ ] `shared/risk/correlation.ts` implemented

### ✅ Database Schema
- [ ] `strategies` table created with all columns
- [ ] `strategy_deployments` table created
- [ ] `positions` table created
- [ ] `strategy_live_pnl` table created
- [ ] All indexes created
- [ ] Foreign keys established
- [ ] Migration scripts tested

### ✅ Redis Structure
- [ ] Strategy cache keys documented
- [ ] Trading state keys documented
- [ ] Pub/sub channels configured
- [ ] Streams and queues configured
- [ ] OCA fingerprint tracking implemented

### ✅ Development Environment
- [ ] TypeScript configuration ready (if using TS)
- [ ] Environment variables documented
- [ ] Testing framework configured
- [ ] Linting and formatting set up

### ✅ Verification
- [ ] All shared types compile without errors
- [ ] Database migrations run successfully
- [ ] Redis connections tested
- [ ] Test suite runs successfully

---

## Timeline Estimate

- **Phase 1.1:** 2-3 days (Shared Module)
- **Phase 1.2:** 2-3 days (Database Schema)
- **Phase 1.3:** 1 day (Redis Structure)
- **Phase 1.4:** 1-2 days (Development Environment)

**Total:** 6-9 days (1-2 weeks)

---

## Critical Notes

### ⚠️ MANDATORY: Foundation Must Be Complete First

- **NO** module implementation can begin until Foundation is complete
- **ALL** modules depend on shared types and database schema
- **ANY** changes to Foundation may require updates to all modules

### ⚠️ TIER-1 FIXES in Foundation

1. **Signal.stopPrice Mandatory (TIER-1 FIX #1):**
   - Signal type MUST include `stopPrice` or `stopDistanceTicks`
   - Trade Manager cannot calculate dollar risk without stop price
   - Enforced at type level

2. **Global Trading Halt Flag (TIER-1 FIX #4):**
   - Redis key `midas:trading:halted` must be checked by Signal Generator
   - Set by Trade Manager emergency flatten endpoint
   - Prevents new signals during emergency flatten

3. **Strategy Health Check (TIER-1 FIX #2):**
   - Redis key `strategy:health:{strategyId}` must be checked FIRST by Trade Manager
   - Published by Dark Forest Monitor
   - Blocks signals from decaying strategies

---

**Last Updated:** November 2025  
**Status:** Planning Phase - Ready for Implementation

