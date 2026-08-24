/**
 * R-Multiple Calculator Utility
 * 
 * Phase 2.5: R-Multiple Calculation & Reporting
 * Phase 2.5.7: R-Multiple Metrics & Targets (Elite Tier)
 * 
 * R-Multiple (Reward-to-Risk) is the single most important predictor of long-term survival after Sharpe.
 * 
 * **Calculation:**
 * - Initial Risk = entryPrice - stopPrice (for long) or stopPrice - entryPrice (for short)
 * - Falls back to ATR * multiplier if stopPrice not available
 * - Falls back to 1% of entryPrice if ATR not available
 * - R-Multiple = profit / initial_risk
 * 
 * **Categories:**
 * - R3+: R >= 3.0 (home run trades)
 * - R2+: R >= 2.0 (high-R trades)
 * - R1+: R >= 1.0 (profitable trades)
 * - R<1: R < 1.0 (losing trades)
 * 
 * **Elite Tier Targets:**
 * See utils/rMultipleTargets.js for centralized target definitions:
 * - Average R-Multiple: ≥ 2.0 (elite-tier), ≥ 1.8 (minimum acceptance)
 * - % of trades R ≥ 2.0: ≥ 35%
 * - % of trades R ≥ 3.0: ≥ 12%
 * - Max consecutive R < 1: ≤ 6
 * 
 * @module utils/rMultipleCalculator
 */

/**
 * Calculate initial risk based on entry price and stop price
 * 
 * @param {number} entryPrice - Entry price
 * @param {number} stopPrice - Stop loss price (optional, can use ATR-based fallback)
 * @param {string} direction - 'long' | 'short'
 * @param {number} atr - Average True Range (optional, used as fallback if stopPrice not available)
 * @param {number} atrMultiplier - ATR multiplier for risk calculation (default: 2.0)
 * @returns {number} Initial risk (always positive)
 */
function calculateInitialRisk(entryPrice, stopPrice, direction, atr = null, atrMultiplier = 2.0) {
  if (!entryPrice || entryPrice <= 0) {
    return 0;
  }

  // If stopPrice is provided, use it
  if (stopPrice && stopPrice > 0) {
    if (direction === 'long') {
      const risk = entryPrice - stopPrice;
      return Math.max(0, risk); // Ensure non-negative
    } else if (direction === 'short') {
      const risk = stopPrice - entryPrice;
      return Math.max(0, risk); // Ensure non-negative
    }
  }

  // Fallback to ATR-based calculation if stopPrice not available
  if (atr && atr > 0) {
    return atr * atrMultiplier;
  }

  // Final fallback: use 1% of entry price as risk
  // This is a conservative estimate when no stop price or ATR is available
  return entryPrice * 0.01;
}

/**
 * Calculate R-Multiple from profit and initial risk
 * 
 * @param {number} profit - Profit (or loss if negative)
 * @param {number} initialRisk - Initial risk (must be > 0)
 * @returns {number} R-Multiple (can be negative for losses)
 */
function calculateRMultiple(profit, initialRisk) {
  if (!initialRisk || initialRisk <= 0) {
    // If no initial risk, return 0 (cannot calculate R-Multiple)
    return 0;
  }

  return profit / initialRisk;
}

/**
 * Categorize R-Multiple into category string
 * 
 * @param {number} rMultiple - R-Multiple value
 * @returns {string} Category: 'R3+', 'R2+', 'R1+', 'R<1'
 */
function categorizeRMultiple(rMultiple) {
  if (rMultiple >= 3.0) {
    return 'R3+';
  } else if (rMultiple >= 2.0) {
    return 'R2+';
  } else if (rMultiple >= 1.0) {
    return 'R1+';
  } else {
    return 'R<1';
  }
}

/**
 * Calculate R-Multiple for a trade
 * 
 * @param {Object} trade - Trade object with entryPrice, exitPrice, direction, stopPrice (optional), atr (optional)
 * @returns {Object} R-Multiple calculation result:
 *   - {number} initialRisk - Initial risk
 *   - {number} rMultiple - R-Multiple value
 *   - {string} rCategory - R-Multiple category
 */
function calculateTradeRMultiple(trade) {
  const {
    entryPrice,
    exitPrice,
    direction,
    stopPrice,
    atr,
    pnl
  } = trade;

  // Validate required fields
  if (!entryPrice || entryPrice <= 0) {
    return {
      initialRisk: 0,
      rMultiple: 0,
      rCategory: 'R<1'
    };
  }

  // Calculate initial risk
  const initialRisk = calculateInitialRisk(entryPrice, stopPrice, direction, atr);

  // Calculate profit if not provided
  let profit = pnl;
  if (profit === undefined || profit === null) {
    if (!exitPrice || exitPrice <= 0) {
      return {
        initialRisk,
        rMultiple: 0,
        rCategory: 'R<1'
      };
    }

    // Calculate profit from entry and exit prices
    if (direction === 'long') {
      profit = (exitPrice - entryPrice) * (trade.size || 1);
    } else if (direction === 'short') {
      profit = (entryPrice - exitPrice) * (trade.size || 1);
    } else {
      profit = 0;
    }
  }

  // Calculate R-Multiple
  const rMultiple = calculateRMultiple(profit, initialRisk);
  const rCategory = categorizeRMultiple(rMultiple);

  return {
    initialRisk,
    rMultiple,
    rCategory
  };
}

/**
 * Aggregate R-Multiple metrics from an array of trades
 * 
 * Calculates average R-Multiple and distribution across all trades.
 * Distribution categories match R-Multiple category thresholds:
 * - R0_1: R < 1.0 (losing trades)
 * - R1_2: 1.0 <= R < 2.0 (profitable but low-R trades)
 * - R2_3: 2.0 <= R < 3.0 (high-R trades)
 * - R3plus: R >= 3.0 (home run trades)
 * 
 * **Elite Tier Targets:**
 * - Average R-Multiple: ≥ 2.0 (see utils/rMultipleTargets.js)
 * - R2+ percentage (R2_3 + R3plus): ≥ 35%
 * - R3+ percentage: ≥ 12%
 * 
 * @param {Array<Object>} trades - Array of trade objects with rMultiple and rCategory
 * @returns {Object} Aggregated R-Multiple metrics:
 *   - {number} avg_r_multiple - Average R-Multiple across all trades
 *   - {Object} r_multiple_distribution - Distribution by category: { "R0_1": 12, "R1_2": 45, "R2_3": 78, "R3plus": 34 }
 */
function aggregateRMultipleMetrics(trades) {
  if (!trades || !Array.isArray(trades) || trades.length === 0) {
    return {
      avg_r_multiple: null,
      r_multiple_distribution: {
        R0_1: 0,
        R1_2: 0,
        R2_3: 0,
        R3plus: 0
      }
    };
  }

  // Filter trades that have R-Multiple calculated
  const tradesWithRMultiple = trades.filter(t => 
    t.rMultiple !== undefined && t.rMultiple !== null && !isNaN(t.rMultiple)
  );

  if (tradesWithRMultiple.length === 0) {
    return {
      avg_r_multiple: null,
      r_multiple_distribution: {
        R0_1: 0,
        R1_2: 0,
        R2_3: 0,
        R3plus: 0
      }
    };
  }

  // Calculate average R-Multiple
  const sumRMultiple = tradesWithRMultiple.reduce((sum, trade) => {
    return sum + (trade.rMultiple || 0);
  }, 0);
  const avg_r_multiple = sumRMultiple / tradesWithRMultiple.length;

  // Count trades by category
  const distribution = {
    R0_1: 0,   // R < 1.0
    R1_2: 0,   // 1.0 <= R < 2.0
    R2_3: 0,   // 2.0 <= R < 3.0
    R3plus: 0  // R >= 3.0
  };

  tradesWithRMultiple.forEach(trade => {
    const rMultiple = trade.rMultiple || 0;
    const category = trade.rCategory || categorizeRMultiple(rMultiple);
    
    // Count by category (use category if available, otherwise calculate)
    if (category === 'R3+') {
      distribution.R3plus++;
    } else if (category === 'R2+') {
      // R2+ means >= 2.0, so could be R2_3 or R3plus
      if (rMultiple >= 3.0) {
        distribution.R3plus++;
      } else {
        distribution.R2_3++;
      }
    } else if (category === 'R1+') {
      // R1+ means >= 1.0, so could be R1_2, R2_3, or R3plus
      if (rMultiple >= 3.0) {
        distribution.R3plus++;
      } else if (rMultiple >= 2.0) {
        distribution.R2_3++;
      } else {
        distribution.R1_2++;
      }
    } else {
      // R<1 or no category
      distribution.R0_1++;
    }
  });

  return {
    avg_r_multiple: avg_r_multiple,
    r_multiple_distribution: distribution
  };
}

module.exports = {
  calculateInitialRisk,
  calculateRMultiple,
  categorizeRMultiple,
  calculateTradeRMultiple,
  aggregateRMultipleMetrics
};

