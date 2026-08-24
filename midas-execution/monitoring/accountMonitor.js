/**
 * Account & Position Monitoring Module
 * Phase 1.5: Execution Service Account & Position Monitoring
 * 
 * Functions for monitoring account equity, positions, and P&L for the Execution Service.
 * 
 * ⚠️ MUST-DO #3: Uses IBKR's official DailyPnL field
 * Includes realized + unrealized since midnight ET
 * 
 * This module is specifically for the Execution Service and provides
 * account monitoring with Redis caching for performance.
 */

const { Portfolios, AccountSummary } = require('@stoqey/ibkr');
const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');

// Cache configuration
const CACHE_TTL_SECONDS = 10; // 10 seconds cache for account data
const CACHE_KEY_PREFIX = 'execution:account:';

/**
 * Get cache key for account data
 * @param {string} dataType - Type of data ('summary', 'equity', 'positions', 'pnl')
 * @returns {string} Cache key
 */
function getCacheKey(dataType) {
  return `${CACHE_KEY_PREFIX}${dataType}`;
}

/**
 * Get live account equity (auto-updated singleton)
 * Gets account equity from AccountSummary.Instance
 * 
 * @returns {number} Total cash value
 */
const getLiveEquity = () => {
  try {
    const accountSummary = AccountSummary.Instance.accountSummary;
    const equity = accountSummary?.TotalCashValue?.value || 0;
    
    if (equity === 0) {
      logger.warn('Account equity is 0 - may indicate connection issue or empty account', {
        source: 'execution-service'
      });
    }
    
    return equity;
  } catch (error) {
    logger.error('Error getting live equity (Execution Service):', error);
    return 0;
  }
};

/**
 * Get all current positions (auto-updated singleton)
 * Gets positions from Portfolios.Instance
 * 
 * @returns {Array} Array of position objects
 */
const getPositions = () => {
  try {
    const positions = Portfolios.Instance.positions || [];
    return positions;
  } catch (error) {
    logger.error('Error getting positions (Execution Service):', error);
    return [];
  }
};

/**
 * Get today's P&L (realized + unrealized)
 * ⚠️ MUST-DO #3: Use IBKR's official DailyPnL field (already calculated by them)
 * Includes realized + unrealized since midnight ET
 * 
 * Prevents fake "safe" days when floating losses are huge but not closed.
 * Example: Floating loss -8% but dailyPnL showed -1% → account died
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
      logger.debug('DailyPnL is 0 - may be start of trading day or no positions', {
        source: 'execution-service'
      });
    }
    
    return dailyPnL;
  } catch (error) {
    logger.error('Error getting today P&L (Execution Service):', error);
    return 0;
  }
};

/**
 * Get account summary (cached in Redis for 10 seconds)
 * Gets cached account summary from AccountSummary.Instance
 * 
 * @returns {Promise<Object>} Account summary object
 */
const getAccountSummary = async () => {
  const cacheKey = getCacheKey('summary');
  
  try {
    // Check cache first
    const cached = await redis.get(cacheKey);
    
    if (cached) {
      logger.debug('Account summary cache hit', {
        source: 'execution-service'
      });
      return JSON.parse(cached);
    }
    
    // Get from singleton (auto-updated)
    const summary = AccountSummary.Instance.accountSummary;
    
    if (!summary) {
      logger.warn('Account summary is null - may indicate connection issue', {
        source: 'execution-service'
      });
      return null;
    }
    
    // Cache for 10 seconds
    await redis.setex(cacheKey, CACHE_TTL_SECONDS, JSON.stringify(summary));
    
    logger.debug('Account summary cached', {
      source: 'execution-service',
      ttl: CACHE_TTL_SECONDS
    });
    
    return summary;
  } catch (error) {
    logger.error('Error getting account summary (Execution Service):', error);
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
    logger.error('Error getting buying power (Execution Service):', error);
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
    logger.error('Error getting net liquidation value (Execution Service):', error);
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
    logger.error(`Error getting position for ${symbol} (Execution Service):`, error);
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
    logger.error('Error calculating portfolio value at risk (Execution Service):', error);
    return 0;
  }
};

/**
 * Get cached account data (equity, P&L, positions count)
 * Returns a lightweight summary of account state
 * 
 * @returns {Promise<Object>} Cached account data
 */
const getCachedAccountData = async () => {
  const cacheKey = getCacheKey('data');
  
  try {
    const cached = await redis.get(cacheKey);
    
    if (cached) {
      return JSON.parse(cached);
    }
    
    // Build account data object
    const accountData = {
      equity: getLiveEquity(),
      dailyPnL: getTodayPnL(),
      buyingPower: getBuyingPower(),
      netLiquidation: getNetLiquidationValue(),
      positionsCount: getPositions().length,
      portfolioValueAtRisk: getPortfolioValueAtRisk(),
      timestamp: Date.now()
    };
    
    // Cache for 10 seconds
    await redis.setex(cacheKey, CACHE_TTL_SECONDS, JSON.stringify(accountData));
    
    return accountData;
  } catch (error) {
    logger.error('Error getting cached account data (Execution Service):', error);
    
    // Return fallback data
    return {
      equity: getLiveEquity(),
      dailyPnL: getTodayPnL(),
      buyingPower: getBuyingPower(),
      netLiquidation: getNetLiquidationValue(),
      positionsCount: getPositions().length,
      portfolioValueAtRisk: getPortfolioValueAtRisk(),
      timestamp: Date.now(),
      cached: false
    };
  }
};

/**
 * Clear account data cache
 * Useful when account state changes significantly
 */
const clearAccountCache = async () => {
  try {
    const keys = [
      getCacheKey('summary'),
      getCacheKey('data')
    ];
    
    await redis.del(...keys);
    
    logger.info('Account cache cleared (Execution Service)', {
      source: 'execution-service',
      keysCleared: keys.length
    });
  } catch (error) {
    logger.error('Error clearing account cache (Execution Service):', error);
    // Don't throw - cache clearing failure shouldn't block operations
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
  getPortfolioValueAtRisk,
  getCachedAccountData,
  clearAccountCache
};

