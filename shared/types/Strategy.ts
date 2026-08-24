/**
 * Strategy Type Definition
 *
 * Strategy definition from Strategy Registry
 * Used by Signal Generator to generate signals
 */

export interface Strategy {
  id: number; // Strategy ID
  name: string; // Strategy name (unique)
  strategy_file: string; // Strategy file path
  bar_type: string; // Bar type (e.g., '5m', '15m')
  parameters: Record<string, any>; // Strategy parameters
  sharpe: number; // Sharpe ratio
  max_drawdown: number; // Maximum drawdown
  half_life_months: number | null; // Half-life in months
  darkforest_score: number; // Dark Forest score (0-100)
  toxicity_score: number; // Toxicity score (0-1)
  predator_score: number; // Predator score (0-1)
  total_trades: number; // Total trades
  trades_per_year: number; // Trades per year (must be ≥40)
  win_rate: number; // Win rate (0-1)
  profit_factor: number; // Profit factor
  oos_is_ratio: number; // OOS:IS ratio (must be ≥3.0)
  slippage_sharpe_degradation: number; // Sharpe degradation with slippage (must be <0.30)
  active: boolean; // Active status
  created_at: Date; // Creation timestamp
  updated_at: Date; // Last update timestamp
}
