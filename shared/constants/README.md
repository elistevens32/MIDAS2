# Constants

**Purpose:** Global constants used across all MIDAS modules

**Status:** ✅ Phase 1.1.3 Complete

## Constants

### Risk Limits
**File:** `riskLimits.ts`

Global risk limits for portfolio management and position sizing.

**Key Constants:**
- `PORTFOLIO_HEAT_SOFT_HALT`: 0.02 (2% daily loss → soft halt)
- `PORTFOLIO_HEAT_HARD_HALT`: 0.04 (4% daily loss → hard halt)
- `MAX_DRAWDOWN_ALERT`: 0.02 (2% drawdown → alert)
- `MAX_DRAWDOWN_HALT`: 0.04 (4% drawdown → halt)
- `MAX_FACTOR_EXPOSURE`: 0.40 (40% max factor exposure)
- `MAX_CONCURRENT_POSITIONS`: 15 (max concurrent positions globally)
- `MAX_CONTRACTS_PER_SYMBOL`: 50 (max contracts per symbol)
- `MAX_CONTRACTS_PER_SECTOR`: 100 (max contracts per sector)
- `DAILY_LOSS_MULTIPLIER`: 2.0 (multiplier × equity ATR)
- `KELLY_FRACTION_MIN`: 0.15 (minimum fractional Kelly)
- `KELLY_FRACTION_MAX`: 0.35 (maximum fractional Kelly)
- `KELLY_MULTIPLIER`: 0.25 (fraction of full Kelly to use)

### Trading Hours
**File:** `tradingHours.ts`

Trading hours and session rules. All times in EST (America/New_York) per MIDAS standards.

**Key Constants:**
- `REGULAR_OPEN`: '09:30' (regular trading hours open)
- `REGULAR_CLOSE`: '16:00' (regular trading hours close)
- `PRE_MARKET_OPEN`: '04:00' (pre-market open)
- `AFTER_HOURS_CLOSE`: '20:00' (after-hours close)
- `SESSION_END_BLOCK_MINUTES`: 15 (block new trades in last 15 minutes - TIER-2 FIX #8)
- `SESSION_START_BLOCK_MINUTES`: 30 (block new trades in first 30 minutes)
- `HOLIDAYS`: Array of market holidays (YYYY-MM-DD format)

### Timeframes
**File:** `timeframes.ts`

Supported timeframes across all modules with their configuration.

**Supported Timeframes:**
- `1m`: 60 seconds, 500 bars needed
- `5m`: 300 seconds, 500 bars needed
- `15m`: 900 seconds, 500 bars needed
- `1h`: 3600 seconds, 1000 bars needed
- `4h`: 14400 seconds, 1000 bars needed
- `daily`: 86400 seconds, 1000 bars needed
- `weekly`: 604800 seconds, 520 bars needed
- `monthly`: 2592000 seconds, 365 bars needed

**Type Export:**
- `Timeframe` - Type for all supported timeframes

### Redis Keys
**File:** `redisKeys.ts`

Redis key patterns, TTL values, and helper functions for MIDAS Redis structure.

**Strategy Cache Keys (Phase 1.3.1):**
- `getStrategyCacheKey(strategyId)` - Generate `strategy:{id}:active` key
- `ACTIVE_STRATEGIES_KEY` - `strategies:active` set key constant
- `STRATEGY_CACHE_TTL_SECONDS` - 24 hours TTL in seconds (86400)
- `STRATEGY_CACHE_TTL_MS` - 24 hours TTL in milliseconds (86400000)
- `parseStrategyCacheValue(jsonString)` - Parse strategy from Redis JSON
- `serializeStrategyCacheValue(strategy)` - Serialize strategy to Redis JSON

**Trading State Keys (Phase 1.3.2):**
- `TRADING_HALT_KEY` - `midas:trading:halted` key constant (TIER-1 FIX #4)
- `TRADING_HALT_REASONS` - Enum of halt reasons (EMERGENCY_FLATTEN, IBKR_DISCONNECTED, MANUAL_HALT)
- `TRADING_HALT_TTL_SECONDS` - 1 hour TTL in seconds (3600)
- `getStrategyHealthKey(strategyId)` - Generate `strategy:health:{strategyId}` key (TIER-1 FIX #2)
- `STRATEGY_HEALTH_TTL_SECONDS` - 24 hours TTL in seconds (86400)
- `parseStrategyHealthValue(jsonString)` - Parse strategy health from Redis JSON
- `serializeStrategyHealthValue(health)` - Serialize strategy health to Redis JSON
- `isTradingHalted(haltValue)` - Check if trading is halted

**Pub/Sub Channels (Phase 1.3.3):**
- `STRATEGY_HEALTH_CHANNEL` - `strategy-health` channel constant
- `FORECAST_UPDATES_CHANNEL` - `forecast-updates` channel constant
- `parseStrategyHealthMessage(jsonString)` - Parse strategy health message from pub/sub
- `serializeStrategyHealthMessage(message)` - Serialize strategy health message for pub/sub
- `parseForecastUpdateMessage(jsonString)` - Parse forecast update message from pub/sub
- `serializeForecastUpdateMessage(message)` - Serialize forecast update message for pub/sub

**Streams and Queues (Phase 1.3.4):**
- `SIGNAL_STREAM` - `signal-stream` stream constant (Signal Generator → Trade Manager)
- `ORDER_INTENT_QUEUE` - `order-intent-queue` queue constant (Trade Manager → Execution Service, BullMQ)
- `REALIZED_PNL_STREAM` - `realized-pnl-stream` stream constant (Execution Service → Alpha Miner)
- `parseRealizedPnLMessage(jsonString)` - Parse realized P&L message from stream
- `serializeRealizedPnLMessage(message)` - Serialize realized P&L message for stream

**OCA Fingerprint Tracking (Phase 1.3.5):**
- `getOCAFingerprintKey(fingerprint)` - Generate `signal:fingerprint:{fingerprint}` key (TIER-2 FIX #5)
- `OCA_FINGERPRINT_TTL_SECONDS` - 15 minutes TTL in seconds (900)
- `generateOCAFingerprint(symbol, direction, timestamp)` - Generate OCA fingerprint string
- `checkOCAFingerprintExists(redis, fingerprint)` - Check if fingerprint exists
- `setOCAFingerprint(redis, fingerprint)` - Set fingerprint in Redis
- `checkAndSetOCAFingerprint(redis, fingerprint)` - Atomically check and set fingerprint

**See:** `redisKeys.md` for detailed documentation and usage examples.

## Usage

```typescript
// Import individual constants
import { RISK_LIMITS } from './shared/constants/riskLimits';
import { TRADING_HOURS } from './shared/constants/tradingHours';
import { TIMEFRAMES, Timeframe } from './shared/constants/timeframes';

// Or import all from index
import { RISK_LIMITS, TRADING_HOURS, TIMEFRAMES, Timeframe } from './shared/constants';

// Example usage
if (portfolioHeat > RISK_LIMITS.PORTFOLIO_HEAT_HARD_HALT) {
  // Hard halt trading
}

const currentTime = '15:50';
const minutesUntilClose = calculateMinutesUntilClose(currentTime, TRADING_HOURS.REGULAR_CLOSE);
if (minutesUntilClose < TRADING_HOURS.SESSION_END_BLOCK_MINUTES) {
  // Block new trades (TIER-2 FIX #8)
}

const timeframe: Timeframe = '5m';
const config = TIMEFRAMES[timeframe];
// config.seconds = 300, config.barsNeeded = 500
```

## Implementation Notes

- All constants use `as const` for type safety
- Trading hours are in EST (America/New_York) per MIDAS standards
- Risk limits are enforced across all modules
- Timeframes are used by Signal Generator, Forecast Engine, and Alpha Miner

---

**Last Updated:** November 2025  
**Foundation Phase:** 1.1.3 Complete

