/**
 * Shared Dark Forest Metrics Loader
 * 
 * Phase 2.2 - Check 5: Dark Forest Health Metrics
 * 
 * CRITICAL: All modules (Alpha Miner, Signal Gen, Backtester) must read/write
 * Dark Forest metrics from/to the same source (strategies table) to ensure
 * identical metric format and behavior.
 * 
 * Single Source: strategies table
 * 
 * Key Metrics:
 * - toxicity_score: Toxicity score (0-1, higher is worse)
 * - half_life_months: Half-life in months (lower is worse)
 * - predator_score: Predator score (0-1, lower is better)
 * - darkforest_score: Composite Dark Forest score (0-100, higher is better)
 * 
 * Decay Thresholds (NON-NEGOTIABLE):
 * - half_life_months < 6 → DECAYING
 * - toxicity > 0.7 → DECAYING
 */

const pool = require('../../config/dbConfig');

// Decay thresholds (NON-NEGOTIABLE - matches Alpha Miner)
const DECAY_THRESHOLDS = {
  MIN_HALF_LIFE_MONTHS: 6,
  MAX_TOXICITY: 0.7
};

/**
 * Get Dark Forest metrics for a strategy
 * 
 * Reads from strategies table (single source of truth).
 * 
 * @param {number|string} strategyId - Strategy ID
 * @returns {Promise<Object|null>} Dark Forest metrics or null if not found:
 *   {
 *     toxicity: number|null,
 *     halfLifeMonths: number|null,
 *     predatorScore: number|null,
 *     darkforestScore: number|null
 *   }
 */
async function getDarkForestMetrics(strategyId) {
  try {
    const result = await pool.query(
      `SELECT 
        toxicity_score,
        half_life_months,
        predator_score,
        darkforest_score
       FROM strategies
       WHERE id = $1`,
      [strategyId]
    );

    if (result.rows.length === 0) {
      return null;
    }

    const row = result.rows[0];
    
    return {
      toxicity: row.toxicity_score ? parseFloat(row.toxicity_score) : null,
      halfLifeMonths: row.half_life_months ? parseFloat(row.half_life_months) : null,
      predatorScore: row.predator_score ? parseFloat(row.predator_score) : null,
      darkforestScore: row.darkforest_score ? parseFloat(row.darkforest_score) : null
    };
  } catch (error) {
    console.error(`Error getting Dark Forest metrics for strategy ${strategyId}:`, error.message);
    throw error;
  }
}

/**
 * Check if strategy is decaying based on Dark Forest metrics
 * 
 * Strategy is decaying if:
 * - half_life_months < 6 OR
 * - toxicity > 0.7
 * 
 * @param {Object} metrics - Dark Forest metrics
 * @param {number|null} metrics.halfLifeMonths - Half-life in months
 * @param {number|null} metrics.toxicity - Toxicity score (0-1)
 * @returns {Object} { decaying: boolean, reasons: string[] }
 */
function isStrategyDecaying(metrics) {
  if (!metrics) {
    return { decaying: false, reasons: ['No metrics available'] };
  }

  const reasons = [];
  let decaying = false;

  // Check half-life
  if (metrics.halfLifeMonths !== null && metrics.halfLifeMonths < DECAY_THRESHOLDS.MIN_HALF_LIFE_MONTHS) {
    decaying = true;
    reasons.push(`Half-life ${metrics.halfLifeMonths.toFixed(2)} months < ${DECAY_THRESHOLDS.MIN_HALF_LIFE_MONTHS} months`);
  }

  // Check toxicity
  if (metrics.toxicity !== null && metrics.toxicity > DECAY_THRESHOLDS.MAX_TOXICITY) {
    decaying = true;
    reasons.push(`Toxicity ${metrics.toxicity.toFixed(4)} > ${DECAY_THRESHOLDS.MAX_TOXICITY}`);
  }

  return { decaying, reasons };
}

/**
 * Get strategy health status
 * 
 * @param {Object} metrics - Dark Forest metrics
 * @returns {string} 'HEALTHY' or 'DECAYING'
 */
function getStrategyHealthStatus(metrics) {
  const { decaying } = isStrategyDecaying(metrics);
  return decaying ? 'DECAYING' : 'HEALTHY';
}

/**
 * Get all active strategies with Dark Forest metrics
 * 
 * Useful for daily health checks in Signal Gen.
 * 
 * @returns {Promise<Array>} Array of strategies with Dark Forest metrics:
 *   [
 *     {
 *       id: number,
 *       name: string,
 *       toxicity: number|null,
 *       halfLifeMonths: number|null,
 *       predatorScore: number|null,
 *       darkforestScore: number|null,
 *       healthStatus: 'HEALTHY'|'DECAYING'
 *     },
 *     ...
 *   ]
 */
async function getAllActiveStrategiesWithMetrics() {
  try {
    const result = await pool.query(
      `SELECT 
        id,
        name,
        toxicity_score,
        half_life_months,
        predator_score,
        darkforest_score
       FROM strategies
       WHERE active = true
       ORDER BY id`
    );

    return result.rows.map(row => {
      const metrics = {
        toxicity: row.toxicity_score ? parseFloat(row.toxicity_score) : null,
        halfLifeMonths: row.half_life_months ? parseFloat(row.half_life_months) : null,
        predatorScore: row.predator_score ? parseFloat(row.predator_score) : null,
        darkforestScore: row.darkforest_score ? parseFloat(row.darkforest_score) : null
      };

      return {
        id: row.id,
        name: row.name,
        ...metrics,
        healthStatus: getStrategyHealthStatus(metrics)
      };
    });
  } catch (error) {
    console.error('Error getting active strategies with Dark Forest metrics:', error.message);
    throw error;
  }
}

/**
 * Get decay thresholds
 * 
 * @returns {Object} Decay thresholds
 */
function getDecayThresholds() {
  return { ...DECAY_THRESHOLDS };
}

module.exports = {
  getDarkForestMetrics,
  isStrategyDecaying,
  getStrategyHealthStatus,
  getAllActiveStrategiesWithMetrics,
  getDecayThresholds,
  DECAY_THRESHOLDS
};

