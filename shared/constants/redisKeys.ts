/**
 * Redis Key Patterns and Constants
 *
 * PHASE 1.3.1: Foundation - Redis Structure - Strategy Cache Keys
 * PHASE 1.3.2: Foundation - Redis Structure - Trading State Keys
 * PHASE 1.3.3: Foundation - Redis Structure - Pub/Sub Channels
 * PHASE 1.3.4: Foundation - Redis Structure - Streams and Queues
 * PHASE 1.3.5: Foundation - Redis Structure - OCA Fingerprint Tracking
 *
 * Defines all Redis key patterns, TTL values, pub/sub channels, streams, queues, OCA fingerprints, and formats used across MIDAS modules.
 * All keys follow a consistent naming pattern for easy identification and management.
 */

// ============================================================================
// Strategy Cache Keys (Phase 1.3.1)
// ============================================================================

/**
 * Strategy Cache Key Pattern
 *
 * Pattern: `strategy:{id}:active`
 * Purpose: Cache active strategy definitions
 * TTL: 24 hours (refreshed on updates)
 * Format: JSON string of Strategy object
 *
 * @param strategyId - The strategy ID (number or string)
 * @returns Redis key string
 *
 * @example
 * ```typescript
 * const key = getStrategyCacheKey(123);
 * // Returns: "strategy:123:active"
 * ```
 */
export function getStrategyCacheKey(strategyId: number | string): string {
  return `strategy:${strategyId}:active`;
}

/**
 * Active Strategies Set Key
 *
 * Pattern: `strategies:active`
 * Purpose: List of active strategy IDs
 * TTL: 24 hours
 * Format: Redis SET of strategy IDs (as strings)
 *
 * @example
 * ```typescript
 * const key = ACTIVE_STRATEGIES_KEY;
 * // Returns: "strategies:active"
 * ```
 */
export const ACTIVE_STRATEGIES_KEY = 'strategies:active';

/**
 * Strategy Cache TTL
 *
 * Time-to-live for strategy cache keys in seconds.
 * Set to 24 hours (86400 seconds).
 */
export const STRATEGY_CACHE_TTL_SECONDS = 24 * 60 * 60; // 24 hours

/**
 * Strategy Cache TTL in milliseconds
 *
 * Time-to-live for strategy cache keys in milliseconds.
 * Set to 24 hours (86400000 milliseconds).
 */
export const STRATEGY_CACHE_TTL_MS = STRATEGY_CACHE_TTL_SECONDS * 1000;

// ============================================================================
// Trading State Keys (Phase 1.3.2)
// ============================================================================

/**
 * Global Trading Halt Key
 *
 * Key: `midas:trading:halted`
 * Purpose: Global trading halt flag (TIER-1 FIX #4)
 * TTL: 1 hour (or until manually cleared)
 * Values: 'EMERGENCY_FLATTEN' | 'IBKR_DISCONNECTED' | 'MANUAL_HALT'
 * Checked by: Signal Generator (on every bar), Trade Manager (before risk checks)
 *
 * @example
 * ```typescript
 * const key = TRADING_HALT_KEY;
 * // Returns: "midas:trading:halted"
 * ```
 */
export const TRADING_HALT_KEY = 'midas:trading:halted';

/**
 * Trading Halt Reasons
 *
 * Valid values for the trading halt flag.
 * Used to indicate why trading has been halted.
 */
export const TRADING_HALT_REASONS = {
  EMERGENCY_FLATTEN: 'EMERGENCY_FLATTEN',
  IBKR_DISCONNECTED: 'IBKR_DISCONNECTED',
  MANUAL_HALT: 'MANUAL_HALT',
} as const;

export type TradingHaltReason = (typeof TRADING_HALT_REASONS)[keyof typeof TRADING_HALT_REASONS];

/**
 * Trading Halt TTL
 *
 * Time-to-live for trading halt key in seconds.
 * Set to 1 hour (3600 seconds).
 * Can be manually cleared before TTL expires.
 */
export const TRADING_HALT_TTL_SECONDS = 60 * 60; // 1 hour

/**
 * Trading Halt TTL in milliseconds
 *
 * Time-to-live for trading halt key in milliseconds.
 * Set to 1 hour (3600000 milliseconds).
 */
export const TRADING_HALT_TTL_MS = TRADING_HALT_TTL_SECONDS * 1000;

/**
 * Strategy Health Key Pattern
 *
 * Pattern: `strategy:health:{strategyId}`
 * Purpose: Strategy health status from Dark Forest Monitor (TIER-1 FIX #2)
 * TTL: 24 hours
 * Format: JSON string { status: 'HEALTHY' | 'DECAYING', halfLifeMonths: number, toxicity: number }
 * Checked by: Trade Manager (FIRST check before any risk checks)
 *
 * @param strategyId - The strategy ID (number or string)
 * @returns Redis key string
 *
 * @example
 * ```typescript
 * const key = getStrategyHealthKey(123);
 * // Returns: "strategy:health:123"
 * ```
 */
export function getStrategyHealthKey(strategyId: number | string): string {
  return `strategy:health:${strategyId}`;
}

/**
 * Strategy Health TTL
 *
 * Time-to-live for strategy health keys in seconds.
 * Set to 24 hours (86400 seconds).
 */
export const STRATEGY_HEALTH_TTL_SECONDS = 24 * 60 * 60; // 24 hours

/**
 * Strategy Health TTL in milliseconds
 *
 * Time-to-live for strategy health keys in milliseconds.
 * Set to 24 hours (86400000 milliseconds).
 */
export const STRATEGY_HEALTH_TTL_MS = STRATEGY_HEALTH_TTL_SECONDS * 1000;

// ============================================================================
// Type Definitions
// ============================================================================

/**
 * Strategy Cache Value Format
 *
 * The format of the cached Strategy object stored in Redis.
 * This matches the Strategy type from shared/types/Strategy.ts
 */
export interface StrategyCacheValue {
  id: number;
  name: string;
  strategy_file: string;
  bar_type: string;
  parameters: Record<string, any>;
  sharpe: number;
  max_drawdown: number;
  half_life_months: number | null;
  darkforest_score: number;
  toxicity_score: number;
  predator_score: number;
  total_trades: number;
  trades_per_year: number;
  win_rate: number;
  profit_factor: number;
  oos_is_ratio: number;
  slippage_sharpe_degradation: number;
  active: boolean;
  created_at: Date;
  updated_at: Date;
}

/**
 * Strategy Health Value Format
 *
 * The format of the strategy health status stored in Redis.
 * Published by Dark Forest Monitor, consumed by Trade Manager.
 */
export interface StrategyHealthValue {
  status: 'HEALTHY' | 'DECAYING';
  halfLifeMonths: number;
  toxicity: number;
  timestamp?: number; // Optional timestamp when health was calculated
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Parse strategy cache value from Redis
 *
 * Converts a JSON string from Redis into a StrategyCacheValue object.
 *
 * @param jsonString - JSON string from Redis
 * @returns Parsed StrategyCacheValue object
 * @throws Error if JSON parsing fails
 */
export function parseStrategyCacheValue(jsonString: string): StrategyCacheValue {
  try {
    const parsed = JSON.parse(jsonString);
    // Convert date strings back to Date objects
    if (parsed.created_at) parsed.created_at = new Date(parsed.created_at);
    if (parsed.updated_at) parsed.updated_at = new Date(parsed.updated_at);
    return parsed;
  } catch (error) {
    throw new Error(
      `Failed to parse strategy cache value: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Serialize strategy cache value for Redis
 *
 * Converts a StrategyCacheValue object into a JSON string for storage in Redis.
 *
 * @param strategy - StrategyCacheValue object
 * @returns JSON string for Redis storage
 * @throws Error if JSON serialization fails
 */
export function serializeStrategyCacheValue(strategy: StrategyCacheValue): string {
  try {
    return JSON.stringify(strategy);
  } catch (error) {
    throw new Error(
      `Failed to serialize strategy cache value: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Parse strategy health value from Redis
 *
 * Converts a JSON string from Redis into a StrategyHealthValue object.
 *
 * @param jsonString - JSON string from Redis
 * @returns Parsed StrategyHealthValue object
 * @throws Error if JSON parsing fails or value is invalid
 */
export function parseStrategyHealthValue(jsonString: string): StrategyHealthValue {
  try {
    const parsed = JSON.parse(jsonString);

    // Validate required fields
    if (parsed.status !== 'HEALTHY' && parsed.status !== 'DECAYING') {
      throw new Error(`Invalid status: ${parsed.status}. Must be 'HEALTHY' or 'DECAYING'`);
    }

    if (typeof parsed.halfLifeMonths !== 'number') {
      throw new Error(`Invalid halfLifeMonths: ${parsed.halfLifeMonths}. Must be a number`);
    }

    if (typeof parsed.toxicity !== 'number') {
      throw new Error(`Invalid toxicity: ${parsed.toxicity}. Must be a number`);
    }

    return parsed as StrategyHealthValue;
  } catch (error) {
    throw new Error(
      `Failed to parse strategy health value: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Serialize strategy health value for Redis
 *
 * Converts a StrategyHealthValue object into a JSON string for storage in Redis.
 *
 * @param health - StrategyHealthValue object
 * @returns JSON string for Redis storage
 * @throws Error if JSON serialization fails
 */
export function serializeStrategyHealthValue(health: StrategyHealthValue): string {
  try {
    return JSON.stringify(health);
  } catch (error) {
    throw new Error(
      `Failed to serialize strategy health value: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Check if trading is halted
 *
 * Helper function to check if a trading halt reason indicates trading is halted.
 * Returns true if the value is a valid halt reason, false if null/undefined/empty.
 *
 * @param haltValue - Value from Redis (can be null, undefined, or halt reason string)
 * @returns true if trading is halted, false otherwise
 */
export function isTradingHalted(haltValue: string | null | undefined): boolean {
  if (!haltValue) {
    return false;
  }

  return Object.values(TRADING_HALT_REASONS).includes(haltValue as TradingHaltReason);
}

// ============================================================================
// Pub/Sub Channels (Phase 1.3.3)
// ============================================================================

/**
 * Strategy Health Channel
 *
 * Channel: `strategy-health`
 * Purpose: Dark Forest Monitor publishes strategy health updates
 * Subscribers: Trade Manager
 * Format: JSON string { id, half_life_months, toxicity, status, timestamp }
 *
 * @example
 * ```typescript
 * const channel = STRATEGY_HEALTH_CHANNEL;
 * // Returns: "strategy-health"
 * ```
 */
export const STRATEGY_HEALTH_CHANNEL = 'strategy-health';

/**
 * Forecast Updates Channel
 *
 * Channel: `forecast-updates`
 * Purpose: Forecast Engine publishes regime updates
 * Subscribers: Signal Generator, Trade Hub UI
 * Format: JSON string { symbol, timeframe, regime, timestamp }
 *
 * @example
 * ```typescript
 * const channel = FORECAST_UPDATES_CHANNEL;
 * // Returns: "forecast-updates"
 * ```
 */
export const FORECAST_UPDATES_CHANNEL = 'forecast-updates';

// ============================================================================
// Pub/Sub Message Type Definitions
// ============================================================================

/**
 * Strategy Health Message Format
 *
 * Message format published to STRATEGY_HEALTH_CHANNEL by Dark Forest Monitor.
 * Consumed by Trade Manager to check strategy health before risk checks.
 */
export interface StrategyHealthMessage {
  id: number; // Strategy ID
  half_life_months: number; // Strategy half-life in months
  toxicity: number; // Strategy toxicity score
  status: 'HEALTHY' | 'DECAYING'; // Strategy health status
  timestamp: number; // Unix timestamp when health was calculated
}

/**
 * Forecast Update Message Format
 *
 * Message format published to FORECAST_UPDATES_CHANNEL by Forecast Engine.
 * Consumed by Signal Generator and Trade Hub UI for regime-aware trading.
 */
export interface ForecastUpdateMessage {
  symbol: string; // Trading symbol (e.g., 'ES', 'NQ')
  timeframe: string; // Timeframe (e.g., '5m', '15m', '1h')
  regime: string; // Market regime (e.g., 'TRENDING', 'MEAN_REVERTING', 'HIGH_VIX', 'LOW_VIX')
  timestamp: number; // Unix timestamp when regime was detected
}

// ============================================================================
// Pub/Sub Helper Functions
// ============================================================================

/**
 * Parse strategy health message from Redis pub/sub
 *
 * Converts a JSON string from Redis pub/sub into a StrategyHealthMessage object.
 *
 * @param jsonString - JSON string from Redis pub/sub
 * @returns Parsed StrategyHealthMessage object
 * @throws Error if JSON parsing fails or message is invalid
 */
export function parseStrategyHealthMessage(jsonString: string): StrategyHealthMessage {
  try {
    const parsed = JSON.parse(jsonString);

    // Validate required fields
    if (typeof parsed.id !== 'number') {
      throw new Error(`Invalid id: ${parsed.id}. Must be a number`);
    }

    if (typeof parsed.half_life_months !== 'number') {
      throw new Error(`Invalid half_life_months: ${parsed.half_life_months}. Must be a number`);
    }

    if (typeof parsed.toxicity !== 'number') {
      throw new Error(`Invalid toxicity: ${parsed.toxicity}. Must be a number`);
    }

    if (parsed.status !== 'HEALTHY' && parsed.status !== 'DECAYING') {
      throw new Error(`Invalid status: ${parsed.status}. Must be 'HEALTHY' or 'DECAYING'`);
    }

    if (typeof parsed.timestamp !== 'number') {
      throw new Error(`Invalid timestamp: ${parsed.timestamp}. Must be a number`);
    }

    return parsed as StrategyHealthMessage;
  } catch (error) {
    throw new Error(
      `Failed to parse strategy health message: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Serialize strategy health message for Redis pub/sub
 *
 * Converts a StrategyHealthMessage object into a JSON string for publishing to Redis.
 *
 * @param message - StrategyHealthMessage object
 * @returns JSON string for Redis pub/sub
 * @throws Error if JSON serialization fails
 */
export function serializeStrategyHealthMessage(message: StrategyHealthMessage): string {
  try {
    return JSON.stringify(message);
  } catch (error) {
    throw new Error(
      `Failed to serialize strategy health message: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Parse forecast update message from Redis pub/sub
 *
 * Converts a JSON string from Redis pub/sub into a ForecastUpdateMessage object.
 *
 * @param jsonString - JSON string from Redis pub/sub
 * @returns Parsed ForecastUpdateMessage object
 * @throws Error if JSON parsing fails or message is invalid
 */
export function parseForecastUpdateMessage(jsonString: string): ForecastUpdateMessage {
  try {
    const parsed = JSON.parse(jsonString);

    // Validate required fields
    if (typeof parsed.symbol !== 'string' || !parsed.symbol) {
      throw new Error(`Invalid symbol: ${parsed.symbol}. Must be a non-empty string`);
    }

    if (typeof parsed.timeframe !== 'string' || !parsed.timeframe) {
      throw new Error(`Invalid timeframe: ${parsed.timeframe}. Must be a non-empty string`);
    }

    if (typeof parsed.regime !== 'string' || !parsed.regime) {
      throw new Error(`Invalid regime: ${parsed.regime}. Must be a non-empty string`);
    }

    if (typeof parsed.timestamp !== 'number') {
      throw new Error(`Invalid timestamp: ${parsed.timestamp}. Must be a number`);
    }

    return parsed as ForecastUpdateMessage;
  } catch (error) {
    throw new Error(
      `Failed to parse forecast update message: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Serialize forecast update message for Redis pub/sub
 *
 * Converts a ForecastUpdateMessage object into a JSON string for publishing to Redis.
 *
 * @param message - ForecastUpdateMessage object
 * @returns JSON string for Redis pub/sub
 * @throws Error if JSON serialization fails
 */
export function serializeForecastUpdateMessage(message: ForecastUpdateMessage): string {
  try {
    return JSON.stringify(message);
  } catch (error) {
    throw new Error(
      `Failed to serialize forecast update message: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

// ============================================================================
// Streams and Queues (Phase 1.3.4)
// ============================================================================

/**
 * Signal Stream
 *
 * Stream: `signal-stream`
 * Purpose: Signal Generator emits signals
 * Consumer: Trade Manager
 * Format: Signal object (from shared/types/Signal.ts)
 *
 * @example
 * ```typescript
 * const stream = SIGNAL_STREAM;
 * // Returns: "signal-stream"
 * ```
 */
export const SIGNAL_STREAM = 'signal-stream';

/**
 * Order Intent Queue
 *
 * Queue: `order-intent-queue` (BullMQ)
 * Purpose: Trade Manager emits OrderIntent
 * Consumer: Execution Service
 * Format: OrderIntent object (from shared/types/OrderIntent.ts)
 *
 * @example
 * ```typescript
 * const queue = ORDER_INTENT_QUEUE;
 * // Returns: "order-intent-queue"
 * ```
 */
export const ORDER_INTENT_QUEUE = 'order-intent-queue';

/**
 * Realized P&L Stream
 *
 * Stream: `realized-pnl-stream`
 * Purpose: Execution Service emits realized P&L
 * Consumer: Alpha Miner (for feedback loop)
 * Format: RealizedPnLMessage object
 *
 * @example
 * ```typescript
 * const stream = REALIZED_PNL_STREAM;
 * // Returns: "realized-pnl-stream"
 * ```
 */
export const REALIZED_PNL_STREAM = 'realized-pnl-stream';

// ============================================================================
// Stream/Queue Message Type Definitions
// ============================================================================

/**
 * Realized P&L Message Format
 *
 * Message format published to REALIZED_PNL_STREAM by Execution Service.
 * Consumed by Alpha Miner for Dark Forest feedback loop.
 */
export interface RealizedPnLMessage {
  strategyId: number | string; // Strategy ID
  symbol: string; // Trading symbol (e.g., 'ES', 'NQ')
  realizedPnL: number; // Realized P&L in dollars
  entryPrice: number; // Entry price
  exitPrice: number; // Exit price
  entryTime: number; // Unix timestamp (milliseconds) when position was entered
  exitTime: number; // Unix timestamp (milliseconds) when position was exited
  holdingPeriod: number; // Holding period in seconds
  direction?: 'long' | 'short'; // Trade direction (optional)
  exitReason?: string; // Exit reason (e.g., 'STOP', 'TARGET', 'MANUAL', 'TIMEOUT')
}

// ============================================================================
// Stream/Queue Helper Functions
// ============================================================================

/**
 * Parse realized P&L message from Redis stream
 *
 * Converts a JSON string from Redis stream into a RealizedPnLMessage object.
 *
 * @param jsonString - JSON string from Redis stream
 * @returns Parsed RealizedPnLMessage object
 * @throws Error if JSON parsing fails or message is invalid
 */
export function parseRealizedPnLMessage(jsonString: string): RealizedPnLMessage {
  try {
    const parsed = JSON.parse(jsonString);

    // Validate required fields
    if (parsed.strategyId === undefined || parsed.strategyId === null) {
      throw new Error(`Invalid strategyId: ${parsed.strategyId}. Must be provided`);
    }

    if (typeof parsed.symbol !== 'string' || !parsed.symbol) {
      throw new Error(`Invalid symbol: ${parsed.symbol}. Must be a non-empty string`);
    }

    if (typeof parsed.realizedPnL !== 'number') {
      throw new Error(`Invalid realizedPnL: ${parsed.realizedPnL}. Must be a number`);
    }

    if (typeof parsed.entryPrice !== 'number') {
      throw new Error(`Invalid entryPrice: ${parsed.entryPrice}. Must be a number`);
    }

    if (typeof parsed.exitPrice !== 'number') {
      throw new Error(`Invalid exitPrice: ${parsed.exitPrice}. Must be a number`);
    }

    if (typeof parsed.entryTime !== 'number') {
      throw new Error(`Invalid entryTime: ${parsed.entryTime}. Must be a number`);
    }

    if (typeof parsed.exitTime !== 'number') {
      throw new Error(`Invalid exitTime: ${parsed.exitTime}. Must be a number`);
    }

    if (typeof parsed.holdingPeriod !== 'number') {
      throw new Error(`Invalid holdingPeriod: ${parsed.holdingPeriod}. Must be a number`);
    }

    return parsed as RealizedPnLMessage;
  } catch (error) {
    throw new Error(
      `Failed to parse realized P&L message: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

/**
 * Serialize realized P&L message for Redis stream
 *
 * Converts a RealizedPnLMessage object into a JSON string for publishing to Redis stream.
 *
 * @param message - RealizedPnLMessage object
 * @returns JSON string for Redis stream
 * @throws Error if JSON serialization fails
 */
export function serializeRealizedPnLMessage(message: RealizedPnLMessage): string {
  try {
    return JSON.stringify(message);
  } catch (error) {
    throw new Error(
      `Failed to serialize realized P&L message: ${error instanceof Error ? error.message : 'Unknown error'}`
    );
  }
}

// ============================================================================
// OCA Fingerprint Tracking (Phase 1.3.5)
// ============================================================================

/**
 * OCA Fingerprint Key Pattern
 *
 * Pattern: `signal:fingerprint:{fingerprint}`
 * Purpose: Track signal fingerprints for OCA deduplication (TIER-2 FIX #5)
 * TTL: 15 minutes
 * Format: `{symbol}-{direction}-{YYYY-MM-DD}:{HHMM}` (session day + rounded 5-minute clock time)
 * Example: `ES-long-2025-11-22:1430`
 *
 * @param fingerprint - The OCA fingerprint string (e.g., 'ES-long-2025-11-22:1430')
 * @returns Redis key string
 *
 * @example
 * ```typescript
 * const fingerprint = generateOCAFingerprint('ES', 'long', new Date());
 * const key = getOCAFingerprintKey(fingerprint);
 * // Returns: "signal:fingerprint:ES-long-2025-11-22:1430"
 * ```
 */
export function getOCAFingerprintKey(fingerprint: string): string {
  return `signal:fingerprint:${fingerprint}`;
}

/**
 * OCA Fingerprint TTL
 *
 * Time-to-live for OCA fingerprint keys in seconds.
 * Set to 15 minutes (900 seconds).
 */
export const OCA_FINGERPRINT_TTL_SECONDS = 15 * 60; // 15 minutes

/**
 * OCA Fingerprint TTL in milliseconds
 *
 * Time-to-live for OCA fingerprint keys in milliseconds.
 * Set to 15 minutes (900000 milliseconds).
 */
export const OCA_FINGERPRINT_TTL_MS = OCA_FINGERPRINT_TTL_SECONDS * 1000;

/**
 * Generate OCA Fingerprint
 *
 * Generates an OCA fingerprint string for signal deduplication.
 * Format: `{symbol}-{direction}-{YYYY-MM-DD}:{HHMM}`
 *
 * The timestamp is rounded to the nearest 5-minute interval to group
 * similar signals within the same time window.
 *
 * @param symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @param direction - Trade direction ('long' | 'short')
 * @param timestamp - Date or timestamp (milliseconds) to use for fingerprint
 * @returns OCA fingerprint string (e.g., 'ES-long-2025-11-22:1430')
 *
 * @example
 * ```typescript
 * const fingerprint = generateOCAFingerprint('ES', 'long', Date.now());
 * // Returns: "ES-long-2025-11-22:1430" (rounded to nearest 5 minutes)
 * ```
 */
export function generateOCAFingerprint(
  symbol: string,
  direction: 'long' | 'short',
  timestamp: number | Date = Date.now()
): string {
  const date = timestamp instanceof Date ? timestamp : new Date(timestamp);

  // Round to nearest 5-minute interval
  const minutes = date.getMinutes();
  const roundedMinutes = Math.floor(minutes / 5) * 5;

  // Format: YYYY-MM-DD
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const dateStr = `${year}-${month}-${day}`;

  // Format: HHMM (24-hour format, rounded to 5-minute interval)
  const hours = String(date.getHours()).padStart(2, '0');
  const mins = String(roundedMinutes).padStart(2, '0');
  const timeStr = `${hours}${mins}`;

  // Combine: {symbol}-{direction}-{YYYY-MM-DD}:{HHMM}
  return `${symbol}-${direction}-${dateStr}:${timeStr}`;
}

/**
 * Check if OCA fingerprint exists in Redis
 *
 * Helper function to check if a signal fingerprint already exists,
 * indicating that a similar signal was already processed.
 *
 * @param redis - Redis client instance
 * @param fingerprint - OCA fingerprint string
 * @returns true if fingerprint exists, false otherwise
 *
 * @example
 * ```typescript
 * const fingerprint = generateOCAFingerprint('ES', 'long', Date.now());
 * const exists = await checkOCAFingerprintExists(redis, fingerprint);
 * if (exists) {
 *   // Skip duplicate signal
 * }
 * ```
 */
export async function checkOCAFingerprintExists(
  redis: any, // Redis client (ioredis or compatible)
  fingerprint: string
): Promise<boolean> {
  const key = getOCAFingerprintKey(fingerprint);
  const exists = await redis.exists(key);
  return exists === 1;
}

/**
 * Set OCA fingerprint in Redis
 *
 * Stores an OCA fingerprint in Redis with TTL to prevent duplicate signals.
 *
 * @param redis - Redis client instance
 * @param fingerprint - OCA fingerprint string
 * @returns Promise that resolves when fingerprint is set
 *
 * @example
 * ```typescript
 * const fingerprint = generateOCAFingerprint('ES', 'long', Date.now());
 * await setOCAFingerprint(redis, fingerprint);
 * ```
 */
export async function setOCAFingerprint(
  redis: any, // Redis client (ioredis or compatible)
  fingerprint: string
): Promise<void> {
  const key = getOCAFingerprintKey(fingerprint);
  await redis.setex(key, OCA_FINGERPRINT_TTL_SECONDS, '1');
}

/**
 * Check and set OCA fingerprint atomically
 *
 * Atomically checks if fingerprint exists and sets it if it doesn't.
 * Returns true if fingerprint was set (didn't exist), false if it already existed.
 *
 * This is useful for deduplication logic where you want to ensure
 * only one signal with the same fingerprint is processed.
 *
 * @param redis - Redis client instance
 * @param fingerprint - OCA fingerprint string
 * @returns true if fingerprint was set (new), false if it already existed
 *
 * @example
 * ```typescript
 * const fingerprint = generateOCAFingerprint('ES', 'long', Date.now());
 * const isNew = await checkAndSetOCAFingerprint(redis, fingerprint);
 * if (isNew) {
 *   // Process signal (not a duplicate)
 * } else {
 *   // Skip duplicate signal
 * }
 * ```
 */
export async function checkAndSetOCAFingerprint(
  redis: any, // Redis client (ioredis or compatible)
  fingerprint: string
): Promise<boolean> {
  const key = getOCAFingerprintKey(fingerprint);

  // Use SET with NX (only set if not exists) and EX (expiration)
  const result = await redis.set(key, '1', 'EX', OCA_FINGERPRINT_TTL_SECONDS, 'NX');

  // SET with NX returns 'OK' if key was set, null if key already existed
  return result === 'OK';
}

// ============================================================================
// Export All
// ============================================================================

export const REDIS_KEYS = {
  // Strategy Cache Keys
  getStrategyCacheKey,
  ACTIVE_STRATEGIES_KEY,
  STRATEGY_CACHE_TTL_SECONDS,
  STRATEGY_CACHE_TTL_MS,

  // Trading State Keys
  TRADING_HALT_KEY,
  TRADING_HALT_REASONS,
  TRADING_HALT_TTL_SECONDS,
  TRADING_HALT_TTL_MS,
  getStrategyHealthKey,
  STRATEGY_HEALTH_TTL_SECONDS,
  STRATEGY_HEALTH_TTL_MS,

  // Pub/Sub Channels
  STRATEGY_HEALTH_CHANNEL,
  FORECAST_UPDATES_CHANNEL,

  // Streams and Queues
  SIGNAL_STREAM,
  ORDER_INTENT_QUEUE,
  REALIZED_PNL_STREAM,

  // OCA Fingerprint Tracking
  getOCAFingerprintKey,
  OCA_FINGERPRINT_TTL_SECONDS,
  OCA_FINGERPRINT_TTL_MS,
  generateOCAFingerprint,
  checkOCAFingerprintExists,
  setOCAFingerprint,
  checkAndSetOCAFingerprint,

  // Helper Functions
  parseStrategyCacheValue,
  serializeStrategyCacheValue,
  parseStrategyHealthValue,
  serializeStrategyHealthValue,
  isTradingHalted,
  parseStrategyHealthMessage,
  serializeStrategyHealthMessage,
  parseForecastUpdateMessage,
  serializeForecastUpdateMessage,
  parseRealizedPnLMessage,
  serializeRealizedPnLMessage,
} as const;
