/**
 * OrderIntent Type Definition
 *
 * Enriched order intent emitted by Trade Manager
 * Consumed by Execution Service for order placement
 */

export interface OrderIntent {
  strategyId: string; // Strategy ID
  symbol: string; // Trading symbol
  direction: 'long' | 'short'; // Trade direction
  quantity: number; // Risk-adjusted quantity
  entry: number; // Entry price
  stop: number; // Stop loss price
  target: number; // Take profit target
  riskAdjusted: boolean; // Whether quantity is risk-adjusted
  riskMetrics: {
    portfolioHeat: number; // Portfolio heat (dollar risk / equity)
    drawdown: number; // Current drawdown
    factorExposure: {
      // Dynamic factor exposure
      momentum: number;
      meanReversion: number;
      carry: number;
    };
    sectorExposure: number; // Sector exposure
    volatilityMultiplier: number; // Volatility multiplier
    kellyFraction: number; // Fractional Kelly used
    dollarRiskAtStop: number; // Dollar risk at stop
  };
  ocaFingerprint: string; // OCA fingerprint (YYYY-MM-DD:HHMM)
  timestamp: number; // Unix timestamp
}
