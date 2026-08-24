/**
 * Pyramiding Rules
 * Phase 3.2: Position Sizing & Pyramiding
 * 
 * Manages position scaling and add-ons (pyramiding).
 * 
 * Allows pyramiding only when:
 * - Win rate > 70%
 * - R:R > 3:1
 * - Current position is profitable
 * - Max pyramid size not exceeded
 */

const { logger } = require('../../utils/logger');
const { getPositions } = require('../../ibkr/monitoring');
const { calculatePositionPnL } = require('../../ibkr/positionManager');
const { getPyramidingConfig } = require('../config/configLoader');
const { getStrategyPerformance } = require('./positionSizer');

/**
 * Calculate risk:reward ratio for a signal
 * 
 * @param {Object} signal - Signal object: { entryPrice, stopPrice, targetPrice, ... }
 * @returns {number | null} Risk:reward ratio (null if cannot calculate)
 */
function calculateRiskRewardRatio(signal) {
  try {
    // Need entryPrice, stopPrice, and targetPrice to calculate R:R
    if (!signal.entryPrice || !signal.stopPrice || !signal.targetPrice) {
      logger.debug('Signal missing required fields for R:R calculation', {
        hasEntryPrice: !!signal.entryPrice,
        hasStopPrice: !!signal.stopPrice,
        hasTargetPrice: !!signal.targetPrice
      });
      return null;
    }

    // Calculate risk (distance from entry to stop)
    const risk = Math.abs(signal.entryPrice - signal.stopPrice);
    
    if (risk <= 0) {
      logger.warn('Invalid risk distance for R:R calculation', {
        entryPrice: signal.entryPrice,
        stopPrice: signal.stopPrice,
        risk
      });
      return null;
    }

    // Calculate reward (distance from entry to target)
    const reward = Math.abs(signal.targetPrice - signal.entryPrice);
    
    if (reward <= 0) {
      logger.warn('Invalid reward distance for R:R calculation', {
        entryPrice: signal.entryPrice,
        targetPrice: signal.targetPrice,
        reward
      });
      return null;
    }

    // R:R = reward / risk
    const riskRewardRatio = reward / risk;
    
    return riskRewardRatio;
  } catch (error) {
    logger.error('Error calculating risk:reward ratio', {
      signal: {
        symbol: signal?.symbol,
        strategyId: signal?.strategyId
      },
      error: error.message
    });
    return null;
  }
}

/**
 * Check if current position for a symbol is profitable
 * 
 * @param {string} symbol - Trading symbol
 * @returns {Promise<Object>} { isProfitable: boolean, unrealizedPnL: number, position: Object | null }
 */
async function checkPositionProfitability(symbol) {
  try {
    const positions = getPositions();
    
    // Find position for this symbol
    // IBKR positions have structure: { contract: { symbol }, position, avgCost, marketPrice, ... }
    const position = positions?.find(p => {
      const posSymbol = p.contract?.symbol?.toUpperCase() || p.symbol?.toUpperCase();
      return posSymbol === symbol.toUpperCase();
    });

    if (!position) {
      // No position exists - cannot pyramid (need existing position)
      return {
        isProfitable: false,
        unrealizedPnL: 0,
        position: null,
        reason: 'NO_POSITION'
      };
    }

    // Calculate P&L for this position
    const pnlData = calculatePositionPnL(position);
    
    if (!pnlData) {
      logger.warn('Could not calculate P&L for position', {
        symbol,
        position
      });
      return {
        isProfitable: false,
        unrealizedPnL: 0,
        position: position,
        reason: 'PNL_CALCULATION_FAILED'
      };
    }

    // Position is profitable if unrealized P&L > 0
    const isProfitable = pnlData.unrealizedPnL > 0;

    return {
      isProfitable,
      unrealizedPnL: pnlData.unrealizedPnL,
      realizedPnL: pnlData.realizedPnL,
      totalPnL: pnlData.totalPnL,
      position: position,
      reason: isProfitable ? 'PROFITABLE' : 'NOT_PROFITABLE'
    };
  } catch (error) {
    logger.error('Error checking position profitability', {
      symbol,
      error: error.message,
      stack: error.stack
    });
    return {
      isProfitable: false,
      unrealizedPnL: 0,
      position: null,
      reason: 'ERROR'
    };
  }
}

/**
 * Count current pyramid size for a symbol
 * Tracks how many times position has been added to (pyramided)
 * 
 * @param {string} symbol - Trading symbol
 * @param {string} strategyId - Strategy ID (optional, for strategy-specific pyramiding)
 * @returns {Promise<number>} Current pyramid size (number of additions)
 */
async function getCurrentPyramidSize(symbol, strategyId = null) {
  try {
    // TODO: Phase 4 - Track pyramid size in database/Redis
    // For now, we'll use a simplified approach:
    // - Check if position exists (pyramid size = 1 if exists)
    // - In future, track actual pyramid additions in positions table
    
    const positions = getPositions();
    const position = positions?.find(p => {
      const posSymbol = p.contract?.symbol?.toUpperCase() || p.symbol?.toUpperCase();
      return posSymbol === symbol.toUpperCase();
    });

    if (!position) {
      return 0; // No position = no pyramid
    }

    // For now, if position exists, assume pyramid size = 1
    // This is a simplification - ideally we'd track actual pyramid additions
    // Phase 4: Add pyramid tracking to positions table or Redis
    
    // Check database for pyramid history if strategyId provided
    if (strategyId) {
      const pool = require('../../config/dbConfig');
      try {
        // Query for positions with same symbol and strategy
        // Count distinct entry times or pyramid additions
        // This is a placeholder - actual implementation would track pyramid additions
        const result = await pool.query(
          `SELECT COUNT(DISTINCT DATE(opened_at)) as pyramid_count
           FROM positions
           WHERE symbol = $1
             AND strategy_id = $2
             AND status = 'OPEN'
           GROUP BY symbol, strategy_id`,
          [symbol.toUpperCase(), strategyId]
        );

        if (result.rows.length > 0) {
          return parseInt(result.rows[0].pyramid_count, 10) || 1;
        }
      } catch (error) {
        logger.debug('Could not query pyramid size from database', {
          symbol,
          strategyId,
          error: error.message
        });
      }
    }

    // Fallback: if position exists, assume pyramid size = 1
    return position ? 1 : 0;
  } catch (error) {
    logger.error('Error getting current pyramid size', {
      symbol,
      strategyId,
      error: error.message
    });
    return 0; // Return 0 on error to allow checking
  }
}

/**
 * Check if pyramiding is allowed for a signal
 * 
 * @param {Object} signal - Signal object: { strategyId, symbol, direction, entryPrice, stopPrice, targetPrice, ... }
 * @param {Object} portfolioState - Portfolio state (optional): { equity, positions, dailyPnL, peakEquity }
 * @returns {Promise<Object>} { allowed: boolean, reason: string, maxPyramidSize: number, checks: Object }
 */
async function checkPyramiding(signal, portfolioState = null) {
  try {
    const config = getPyramidingConfig();

    // Check if pyramiding is enabled
    if (!config.enabled) {
      return {
        allowed: false,
        reason: 'PYRAMIDING_DISABLED',
        maxPyramidSize: config.rules.maxPyramidSize,
        checks: {
          enabled: false
        }
      };
    }

    const rules = config.rules;
    const checks = {
      winRate: null,
      riskRewardRatio: null,
      profitability: null,
      pyramidSize: null
    };

    // Check 1: Win rate > minWinRate (70%)
    let winRateCheck = false;
    try {
      const performance = await getStrategyPerformance(signal.strategyId, 60);
      
      if (performance.winRate !== null && performance.totalTrades >= 10) {
        winRateCheck = performance.winRate >= rules.minWinRate;
        checks.winRate = {
          value: performance.winRate,
          required: rules.minWinRate,
          passed: winRateCheck,
          totalTrades: performance.totalTrades
        };
      } else {
        // Insufficient data - fail win rate check
        checks.winRate = {
          value: performance.winRate,
          required: rules.minWinRate,
          passed: false,
          reason: 'INSUFFICIENT_DATA',
          totalTrades: performance.totalTrades
        };
      }
    } catch (error) {
      logger.error('Error checking win rate for pyramiding', {
        strategyId: signal.strategyId,
        error: error.message
      });
      checks.winRate = {
        passed: false,
        reason: 'ERROR',
        error: error.message
      };
    }

    // Check 2: R:R > minRiskRewardRatio (3:1)
    let riskRewardCheck = false;
    const riskRewardRatio = calculateRiskRewardRatio(signal);
    
    if (riskRewardRatio !== null) {
      riskRewardCheck = riskRewardRatio >= rules.minRiskRewardRatio;
      checks.riskRewardRatio = {
        value: riskRewardRatio,
        required: rules.minRiskRewardRatio,
        passed: riskRewardCheck
      };
    } else {
      // Cannot calculate R:R - fail check
      checks.riskRewardRatio = {
        passed: false,
        reason: 'CANNOT_CALCULATE',
        message: 'Signal missing entryPrice, stopPrice, or targetPrice'
      };
    }

    // Check 3: Current position is profitable (if requireProfitability is true)
    let profitabilityCheck = true; // Default to true if not required
    if (rules.requireProfitability) {
      const profitability = await checkPositionProfitability(signal.symbol);
      profitabilityCheck = profitability.isProfitable;
      checks.profitability = {
        isProfitable: profitability.isProfitable,
        unrealizedPnL: profitability.unrealizedPnL,
        passed: profitabilityCheck,
        reason: profitability.reason
      };
    } else {
      checks.profitability = {
        passed: true,
        reason: 'NOT_REQUIRED'
      };
    }

    // Check 4: Max pyramid size not exceeded
    let pyramidSizeCheck = false;
    const currentPyramidSize = await getCurrentPyramidSize(signal.symbol, signal.strategyId);
    pyramidSizeCheck = currentPyramidSize < rules.maxPyramidSize;
    checks.pyramidSize = {
      current: currentPyramidSize,
      max: rules.maxPyramidSize,
      passed: pyramidSizeCheck
    };

    // All checks must pass for pyramiding to be allowed
    const allowed = winRateCheck && riskRewardCheck && profitabilityCheck && pyramidSizeCheck;

    // Determine reason if not allowed
    let reason = 'ALLOWED';
    if (!allowed) {
      const failedChecks = [];
      if (!winRateCheck) failedChecks.push('WIN_RATE');
      if (!riskRewardCheck) failedChecks.push('RISK_REWARD_RATIO');
      if (!profitabilityCheck) failedChecks.push('PROFITABILITY');
      if (!pyramidSizeCheck) failedChecks.push('PYRAMID_SIZE');
      reason = `PYRAMIDING_BLOCKED: ${failedChecks.join(', ')}`;
    }

    logger.debug('Pyramiding check result', {
      signal: {
        strategyId: signal.strategyId,
        symbol: signal.symbol
      },
      allowed,
      reason,
      checks
    });

    return {
      allowed,
      reason,
      maxPyramidSize: rules.maxPyramidSize,
      currentPyramidSize,
      checks
    };
  } catch (error) {
    logger.error('Error checking pyramiding rules', {
      signal: {
        strategyId: signal?.strategyId,
        symbol: signal?.symbol
      },
      error: error.message,
      stack: error.stack
    });
    
    // Fail closed on error
    return {
      allowed: false,
      reason: 'ERROR',
      maxPyramidSize: config.rules.maxPyramidSize,
      checks: {
        error: error.message
      }
    };
  }
}

module.exports = {
  checkPyramiding,
  calculateRiskRewardRatio,
  checkPositionProfitability,
  getCurrentPyramidSize
};

