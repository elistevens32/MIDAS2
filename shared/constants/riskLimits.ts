/**
 * Risk Limit Constants
 *
 * Global risk limits used across all modules
 */

export const RISK_LIMITS = {
  // Portfolio heat limits
  PORTFOLIO_HEAT_SOFT_HALT: 0.02, // 2% daily loss → soft halt
  PORTFOLIO_HEAT_HARD_HALT: 0.04, // 4% daily loss → hard halt

  // Drawdown limits
  MAX_DRAWDOWN_ALERT: 0.02, // 2% drawdown → alert
  MAX_DRAWDOWN_HALT: 0.04, // 4% drawdown → halt

  // Correlation limits
  MAX_FACTOR_EXPOSURE: 0.4, // 40% max factor exposure

  // Position limits
  MAX_CONCURRENT_POSITIONS: 15, // Max concurrent positions globally
  MAX_CONTRACTS_PER_SYMBOL: 50, // Max contracts per symbol
  MAX_CONTRACTS_PER_SECTOR: 100, // Max contracts per sector

  // Daily loss limits (volatility-scaled)
  DAILY_LOSS_MULTIPLIER: 2.0, // Multiplier × equity ATR

  // Kelly sizing
  KELLY_FRACTION_MIN: 0.15, // Minimum fractional Kelly
  KELLY_FRACTION_MAX: 0.35, // Maximum fractional Kelly
  KELLY_MULTIPLIER: 0.25, // Fraction of full Kelly to use
} as const;
