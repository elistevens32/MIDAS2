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
  daily: { seconds: 86400, barsNeeded: 1000 },
  weekly: { seconds: 604800, barsNeeded: 520 },
  monthly: { seconds: 2592000, barsNeeded: 365 },
} as const;

export type Timeframe = keyof typeof TIMEFRAMES;
