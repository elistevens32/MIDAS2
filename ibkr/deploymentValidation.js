/**
 * Deployment Validation
 * Phase 4: Run Engine Integration - DEPRECATED
 * 
 * ⚠️ NOTE: This module previously validated backtest results from Run Engine.
 * Run Engine has been removed (Phase 4), so this module now validates strategies
 * from the strategies table instead.
 * 
 * Validates if a strategy is deployable based on its metrics
 */

const pool = require('../config/dbConfig');
const { logger } = require('../utils/logger');

/**
 * Check if a strategy is deployable
 * 
 * Deployability criteria:
 * - Sharpe ratio >= 1.0
 * - Max drawdown <= 20%
 * - Win rate >= 45%
 * - Trades >= 30
 * 
 * @param {number} strategyId - Strategy ID from strategies table
 * @returns {Promise<Object>} { deployable: boolean, reasons: string[] }
 */
const isDeployable = async (strategyId) => {
  try {
    const result = await pool.query(
      `SELECT sharpe, max_drawdown, win_rate, total_trades 
       FROM strategies 
       WHERE id = $1`,
      [strategyId]
    );
    
    if (result.rows.length === 0) {
      return {
        deployable: false,
        reasons: ['Strategy not found']
      };
    }
    
    const row = result.rows[0];
    const reasons = [];
    
    // Check Sharpe ratio
    if (!row.sharpe || row.sharpe < 1.0) {
      reasons.push(`Sharpe ratio ${row.sharpe || 'N/A'} < 1.0`);
    }
    
    // Check max drawdown
    if (row.max_drawdown === null || row.max_drawdown > 0.20) {
      reasons.push(`Max drawdown ${(row.max_drawdown * 100).toFixed(2) || 'N/A'}% > 20%`);
    }
    
    // Check win rate
    if (!row.win_rate || row.win_rate < 0.45) {
      reasons.push(`Win rate ${(row.win_rate * 100).toFixed(2) || 'N/A'}% < 45%`);
    }
    
    // Check trades
    if (!row.total_trades || row.total_trades < 30) {
      reasons.push(`Trades ${row.total_trades || 'N/A'} < 30`);
    }
    
    return {
      deployable: reasons.length === 0,
      reasons: reasons.length > 0 ? reasons : ['All criteria met']
    };
    
  } catch (error) {
    logger.error('Error checking deployability', {
      strategyId,
      error: error.message
    });
    return {
      deployable: false,
      reasons: [`Error: ${error.message}`]
    };
  }
};

/**
 * Get deployability badge class
 * @param {Object} result - Backtest result object
 * @returns {string} Badge class (success, warning, danger)
 */
const getDeployabilityBadge = (result) => {
  if (!result) return 'secondary';
  
  const sharpe = result.sharpe || 0;
  const maxDD = result.max_drawdown || 1;
  const winRate = result.win_rate || 0;
  const trades = result.total_trades || 0;
  
  // Check all criteria
  const criteriaMet = 
    sharpe >= 1.0 &&
    maxDD <= 0.20 &&
    winRate >= 0.45 &&
    trades >= 30;
  
  if (criteriaMet) {
    return 'success'; // Green - Deployable
  } else if (sharpe >= 0.5 && maxDD <= 0.30 && winRate >= 0.40) {
    return 'warning'; // Yellow - Borderline
  } else {
    return 'danger'; // Red - Not deployable
  }
};

/**
 * Get deployability badge text
 * @param {Object} result - Backtest result object
 * @returns {string} Badge text
 */
const getDeployabilityText = (result) => {
  if (!result) return 'Unknown';
  
  const sharpe = result.sharpe || 0;
  const maxDD = result.max_drawdown || 1;
  const winRate = result.win_rate || 0;
  const trades = result.total_trades || 0;
  
  // Check all criteria
  const criteriaMet = 
    sharpe >= 1.0 &&
    maxDD <= 0.20 &&
    winRate >= 0.45 &&
    trades >= 30;
  
  if (criteriaMet) {
    return 'Deployable';
  } else if (sharpe >= 0.5 && maxDD <= 0.30 && winRate >= 0.40) {
    return 'Borderline';
  } else {
    return 'Not Deployable';
  }
};

module.exports = {
  isDeployable,
  getDeployabilityBadge,
  getDeployabilityText
};

