/**
 * R-Multiple Targets (Elite Tier)
 * Phase 2.5.7: R-Multiple Metrics & Targets (Elite Tier)
 * 
 * Centralized configuration for R-Multiple performance targets.
 * These targets define what constitutes "elite-tier" strategy performance.
 * 
 * **Why These Targets Matter:**
 * - Average R-Multiple ≥ 2.0: Ensures strategies have sufficient reward-to-risk ratio
 *   to compound effectively. Strategies with R < 1.8 are at risk of slow death even
 *   with high Sharpe ratios.
 * 
 * - % of trades R ≥ 2.0 ≥ 35%: Ensures at least 35% of trades achieve R >= 2.0,
 *   which is critical for sustainable compounding. Without enough high-R trades,
 *   strategies cannot overcome drawdowns and transaction costs.
 * 
 * - % of trades R ≥ 3.0 ≥ 12%: Elite-tier strategies need at least 12% of trades
 *   to achieve R >= 3.0. These "home run" trades are what drive exceptional
 *   performance and allow strategies to survive extended drawdown periods.
 * 
 * - Max consecutive R < 1 ≤ 6: Strategies must not have more than 6 consecutive
 *   losing trades (R < 1). Extended losing streaks indicate the strategy may be
 *   broken or the market regime has shifted.
 * 
 * **Usage:**
 * ```javascript
 * const { ELITE_TIER_TARGETS } = require('./utils/rMultipleTargets');
 * 
 * if (avgRMultiple >= ELITE_TIER_TARGETS.AVG_R_MULTIPLE) {
 *   // Strategy meets elite-tier average R-Multiple target
 * }
 * ```
 * 
 * @module utils/rMultipleTargets
 */

/**
 * Elite Tier R-Multiple Targets
 * 
 * These are the minimum thresholds for strategies to be considered "elite-tier".
 * Strategies that meet all these targets have demonstrated:
 * - Sufficient reward-to-risk ratio for compounding
 * - Consistent high-R trade generation
 * - Resilience to drawdowns
 * - Sustainable long-term performance
 */
const ELITE_TIER_TARGETS = {
  /**
   * Average R-Multiple Target
   * 
   * Minimum: 2.0 (elite-tier)
   * Minimum for acceptance: 1.8 (Alpha Miner threshold)
   * 
   * Strategies with average R < 1.8 are at risk of slow death even with high Sharpe.
   * Elite-tier strategies should average R >= 2.0 for optimal compounding.
   */
  AVG_R_MULTIPLE: 2.0,
  
  /**
   * Minimum Average R-Multiple for Strategy Acceptance
   * 
   * Used by Alpha Miner to reject strategies that are clearly suboptimal.
   * This is lower than the elite-tier target to allow some flexibility while
   * still maintaining quality standards.
   */
  AVG_R_MULTIPLE_MIN: 1.8,
  
  /**
   * R2+ Distribution Target (Percentage of trades with R >= 2.0)
   * 
   * Minimum: 35%
   * 
   * At least 35% of trades must achieve R >= 2.0 for sustainable compounding.
   * This ensures the strategy generates enough high-R trades to overcome
   * drawdowns and transaction costs.
   */
  R2_PLUS_PERCENTAGE: 35,
  
  /**
   * R3+ Distribution Target (Percentage of trades with R >= 3.0)
   * 
   * Minimum: 12%
   * 
   * Elite-tier strategies need at least 12% of trades to achieve R >= 3.0.
   * These "home run" trades are critical for exceptional performance and
   * allow strategies to survive extended drawdown periods.
   */
  R3_PLUS_PERCENTAGE: 12,
  
  /**
   * Max Consecutive R < 1 Target
   * 
   * Maximum: 6 consecutive trades
   * 
   * Strategies must not have more than 6 consecutive losing trades (R < 1).
   * Extended losing streaks indicate the strategy may be broken or the market
   * regime has shifted significantly.
   */
  MAX_CONSECUTIVE_R_LESS_THAN_1: 6,
  
  /**
   * High Win Rate Elite Filter
   * 
   * Strategies with win rate > 65% must have average R >= 2.2 to avoid
   * the "high win% + tiny winners" trap. This prevents strategies that
   * look safe but actually have insufficient reward-to-risk ratio.
   */
  HIGH_WIN_RATE_THRESHOLD: 0.65, // 65%
  HIGH_WIN_RATE_MIN_R: 2.2,
  
  /**
   * R-Multiple Decay Thresholds
   * 
   * Used by Decay Radar to detect when strategies are decaying.
   */
  DECAY: {
    /**
     * High Severity Decay
     * 
     * Current R < 1.7 AND backtest R > 2.0
     * This indicates severe decay and strategy may be at risk of death.
     */
    HIGH_SEVERITY_THRESHOLD: 1.7,
    HIGH_SEVERITY_BACKTEST_MIN: 2.0,
    
    /**
     * Warning Decay
     * 
     * Current R < 70% of backtest R
     * This indicates significant decay but may still be recoverable.
     */
    WARNING_PERCENTAGE: 0.7 // 70%
  }
};

/**
 * R-Multiple Category Thresholds
 * 
 * Used for categorizing individual trades by their R-Multiple value.
 */
const R_MULTIPLE_CATEGORIES = {
  R3_PLUS: 3.0,  // R >= 3.0 (home runs)
  R2_PLUS: 2.0,  // R >= 2.0 (high-R trades)
  R1_PLUS: 1.0,  // R >= 1.0 (profitable trades)
  R_LESS_THAN_1: 1.0 // R < 1.0 (losing trades)
};

/**
 * Color Coding for R-Multiple Values
 * 
 * Used in UI to visually indicate R-Multiple performance.
 */
const R_MULTIPLE_COLORS = {
  ELITE: '#28a745',      // Green: R >= 2.0 (elite-tier)
  GOOD: '#ffc107',       // Yellow: 1.5 <= R < 2.0 (good)
  POOR: '#dc3545',       // Red: R < 1.5 (poor)
  NEUTRAL: '#6c757d'     // Gray: No data
};

/**
 * Get color for R-Multiple value
 * @param {number|null} value - R-Multiple value
 * @returns {string} Color code
 */
function getRMultipleColor(value) {
  if (value === null || value === undefined) {
    return R_MULTIPLE_COLORS.NEUTRAL;
  }
  if (value >= ELITE_TIER_TARGETS.AVG_R_MULTIPLE) {
    return R_MULTIPLE_COLORS.ELITE;
  }
  if (value >= 1.5) {
    return R_MULTIPLE_COLORS.GOOD;
  }
  return R_MULTIPLE_COLORS.POOR;
}

/**
 * Check if strategy meets elite-tier targets
 * @param {Object} strategy - Strategy object with R-Multiple metrics
 * @returns {Object} Result with all target checks
 */
function checkEliteTierTargets(strategy) {
  const avgRMultiple = strategy.avg_r_multiple;
  const distribution = strategy.r_multiple_distribution || {};
  const totalTrades = strategy.total_trades || 0;
  
  // Normalize distribution
  const r2_3 = distribution.R2_3 || 0;
  const r3plus = distribution.R3plus || 0;
  const r2plus_count = r2_3 + r3plus;
  const r2plus_percentage = totalTrades > 0 ? (r2plus_count / totalTrades) * 100 : 0;
  const r3plus_percentage = totalTrades > 0 ? (r3plus / totalTrades) * 100 : 0;
  
  const checks = {
    avgRMultiple: {
      target: ELITE_TIER_TARGETS.AVG_R_MULTIPLE,
      actual: avgRMultiple,
      achieved: avgRMultiple !== null && avgRMultiple >= ELITE_TIER_TARGETS.AVG_R_MULTIPLE,
      passed: avgRMultiple !== null && avgRMultiple >= ELITE_TIER_TARGETS.AVG_R_MULTIPLE
    },
    r2PlusPercentage: {
      target: ELITE_TIER_TARGETS.R2_PLUS_PERCENTAGE,
      actual: r2plus_percentage,
      achieved: r2plus_percentage >= ELITE_TIER_TARGETS.R2_PLUS_PERCENTAGE,
      passed: r2plus_percentage >= ELITE_TIER_TARGETS.R2_PLUS_PERCENTAGE
    },
    r3PlusPercentage: {
      target: ELITE_TIER_TARGETS.R3_PLUS_PERCENTAGE,
      actual: r3plus_percentage,
      achieved: r3plus_percentage >= ELITE_TIER_TARGETS.R3_PLUS_PERCENTAGE,
      passed: r3plus_percentage >= ELITE_TIER_TARGETS.R3_PLUS_PERCENTAGE
    },
    maxConsecutiveR1: {
      target: ELITE_TIER_TARGETS.MAX_CONSECUTIVE_R_LESS_THAN_1,
      actual: null, // Would need trade sequence to calculate
      achieved: null,
      passed: null
    }
  };
  
  // Calculate overall elite-tier status
  const allChecks = [
    checks.avgRMultiple.passed,
    checks.r2PlusPercentage.passed,
    checks.r3PlusPercentage.passed
  ].filter(c => c !== null);
  
  checks.allTargetsMet = allChecks.length > 0 && allChecks.every(c => c === true);
  
  return checks;
}

module.exports = {
  ELITE_TIER_TARGETS,
  R_MULTIPLE_CATEGORIES,
  R_MULTIPLE_COLORS,
  getRMultipleColor,
  checkEliteTierTargets
};

