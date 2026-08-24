/**
 * Signal Type Definition
 *
 * Lightweight signal emitted by Signal Generator
 * Consumed by Trade Manager for risk checks and position sizing
 *
 * ⚠️ TIER-1 FIX #1: Signal MUST include stopPrice or stopTicks (mandatory)
 * Trade Manager cannot compute true dollar risk without stopPrice → portfolio heat check is fake → you blow up in the first volatility spike
 */

export type Direction = 'long' | 'short';

export interface Signal {
  strategyId: string; // Strategy ID from Strategy Registry
  deploymentId: string; // ← critical for per-deployment counters
  symbol: string; // Trading symbol (e.g., 'ES', 'NQ')
  direction: Direction;

  // ENTRY
  entryPrice?: number; // optional: limit entry
  entryType: 'limit' | 'market';

  // RISK — BOTH MANDATORY
  stopPrice: number; // ← ABSOLUTE price (e.g., 5200.25) - MANDATORY
  stopTicks?: number; // ← alternative: distance in ticks (e.g., 12)

  // PROFIT
  targetPrice?: number; // optional: take-profit
  targetTicks?: number;

  // METADATA
  confidence: number; // 0–100
  timestamp: number; // bar close time (Unix timestamp in milliseconds)
  barTime: string; // ISO string for OCA fingerprint
  regime?: string; // optional: from Forecast Engine

  // INTERNAL
  _version: 2; // ← bump on every breaking change
}
