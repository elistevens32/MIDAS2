/**
 * Account & Position Monitoring Module
 * Phase 1: IBKR Connection & Core Service
 * 
 * Functions for monitoring account equity, positions, and P&L
 * 
 * ⚠️ MUST-DO #3: Uses IBKR's official DailyPnL field
 * Includes realized + unrealized since midnight ET
 */

const { Portfolios, AccountSummary } = require('@stoqey/ibkr');
const redis = require('../config/redisConfig');
const { logger } = require('../utils/logger');

/**
 * Get live account equity (auto-updated singleton)
 * @returns {number} Total cash value
 */
const getLiveEquity = () => {
  try {
    const accountSummary = AccountSummary.Instance.accountSummary;
    const equity = accountSummary?.TotalCashValue?.value || 0;
    
    if (equity === 0) {
      logger.warn('Account equity is 0 - may indicate connection issue or empty account');
    }
    
    return equity;
  } catch (error) {
    logger.error('Error getting live equity:', error);
    return 0;
  }
};

/**
 * Get all current positions (auto-updated singleton)
 * @returns {Array} Array of position objects
 */
const getPositions = () => {
  try {
    const positions = Portfolios.Instance.positions || [];
    return positions;
  } catch (error) {
    logger.error('Error getting positions:', error);
    return [];
  }
};

/**
 * Get today's P&L (realized + unrealized)
 * ⚠️ MUST-DO #3: Use IBKR's official dailyPnL field (already calculated by them)
 * Includes realized + unrealized since midnight ET (2022: floating loss -8% but dailyPnL showed -1% → account died)
 * 
 * @returns {number} Today's P&L (realized + unrealized since 00:00 NY time)
 */
const getTodayPnL = () => {
  try {
    const accountSummary = AccountSummary.Instance.accountSummary;
    
    // ⚠️ CRITICAL: Use IBKR's official DailyPnL field (not calculated manually)
    // This is already calculated by IBKR and includes both realized and unrealized since midnight ET
    // Prevents fake "safe" days when floating losses are huge but not closed
    const dailyPnL = accountSummary?.DailyPnL?.value || 0;
    
    if (dailyPnL === 0 && accountSummary) {
      logger.debug('DailyPnL is 0 - may be start of trading day or no positions');
    }
    
    return dailyPnL;
  } catch (error) {
    logger.error('Error getting today P&L:', error);
    return 0;
  }
};

/**
 * Get account summary (cached in Redis for 10 seconds)
 * @returns {Promise<Object>} Account summary object
 */
const getAccountSummary = async () => {
  const cacheKey = 'ibkr:account:summary';
  
  try {
    const cached = await redis.get(cacheKey);
    
    if (cached) {
      return JSON.parse(cached);
    }
    
    // Get from singleton (auto-updated)
    const summary = AccountSummary.Instance.accountSummary;
    
    if (!summary) {
      logger.warn('Account summary is null - may indicate connection issue');
      return null;
    }
    
    // Cache for 10 seconds
    await redis.setex(cacheKey, 10, JSON.stringify(summary));
    
    return summary;
  } catch (error) {
    logger.error('Error getting account summary:', error);
    return null;
  }
};

/**
 * Get buying power
 * @returns {number} Available buying power
 */
const getBuyingPower = () => {
  try {
    const accountSummary = AccountSummary.Instance.accountSummary;
    const buyingPower = accountSummary?.BuyingPower?.value || 0;
    return buyingPower;
  } catch (error) {
    logger.error('Error getting buying power:', error);
    return 0;
  }
};

/**
 * Get net liquidation value (total account value)
 * @returns {number} Net liquidation value
 */
const getNetLiquidationValue = () => {
  try {
    const accountSummary = AccountSummary.Instance.accountSummary;
    const netLiquidation = accountSummary?.NetLiquidation?.value || 0;
    return netLiquidation;
  } catch (error) {
    logger.error('Error getting net liquidation value:', error);
    return 0;
  }
};

/**
 * Get position for a specific symbol
 * @param {string} symbol - Symbol to get position for
 * @returns {Object|null} Position object or null if not found
 */
const getPosition = (symbol) => {
  try {
    const positions = getPositions();
    const normalizedSymbol = symbol.toUpperCase();
    
    const position = positions.find(p => {
      const posSymbol = p.contract?.symbol?.toUpperCase() || '';
      return posSymbol === normalizedSymbol;
    });
    
    return position || null;
  } catch (error) {
    logger.error(`Error getting position for ${symbol}:`, error);
    return null;
  }
};

/**
 * Get total portfolio value at risk
 * Calculates sum of absolute position values
 * @returns {number} Total portfolio value at risk
 */
const getPortfolioValueAtRisk = () => {
  try {
    const positions = getPositions();
    const totalValue = positions.reduce((sum, position) => {
      const marketValue = Math.abs(position.marketValue || 0);
      return sum + marketValue;
    }, 0);
    
    return totalValue;
  } catch (error) {
    logger.error('Error calculating portfolio value at risk:', error);
    return 0;
  }
};

module.exports = {
  getLiveEquity,
  getPositions,
  getTodayPnL,
  getAccountSummary,
  getBuyingPower,
  getNetLiquidationValue,
  getPosition,
  getPortfolioValueAtRisk
};

