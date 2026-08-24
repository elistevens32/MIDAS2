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
  // Kelly formula: f = (p * b - (1 - p)) / b
  // where p = win rate, b = payoff ratio
  const rawKelly = (winRate * payoffRatio - (1 - winRate)) / payoffRatio;

  // Apply Kelly multiplier and clamp to limits
  // If raw Kelly is negative, use minimum fraction
  const kellyFraction =
    rawKelly > 0
      ? Math.max(
          RISK_LIMITS.KELLY_FRACTION_MIN,
          Math.min(RISK_LIMITS.KELLY_FRACTION_MAX, rawKelly * RISK_LIMITS.KELLY_MULTIPLIER)
        )
      : RISK_LIMITS.KELLY_FRACTION_MIN;

  const fractionalKelly = kellyFraction;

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
