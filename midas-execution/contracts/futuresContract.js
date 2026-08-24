/**
 * Futures Contract Helper
 * Phase 1.4: Execution Service Futures Contract Resolution
 * 
 * Helper functions for resolving futures contracts via IBKR MarketDataManager.
 * Includes Redis caching for common contracts to reduce API calls.
 * 
 * This module is specifically for the Execution Service and provides
 * contract resolution with caching for order placement.
 */

const { MarketDataManager } = require('@stoqey/ibkr');
const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');

const mkd = MarketDataManager.Instance;

// Cache configuration
const CACHE_TTL_SECONDS = 3600; // 1 hour cache for contracts
const CACHE_KEY_PREFIX = 'execution:contract:';

// Common futures symbols mapping
const COMMON_SYMBOLS = {
  'ES': 'ES',   // E-mini S&P 500
  'NQ': 'NQ',   // E-mini Nasdaq
  'YM': 'YM',   // E-mini Dow
  'RTY': 'RTY', // E-mini Russell 2000
  'MES': 'MES', // Micro E-mini S&P 500
  'MNQ': 'MNQ', // Micro E-mini Nasdaq
  'MYM': 'MYM', // Micro E-mini Dow
  'M2K': 'M2K'  // Micro E-mini Russell 2000
};

/**
 * Get cache key for contract
 * @param {string} symbol - Symbol
 * @param {string} expiry - Expiry in YYYYMM format
 * @returns {string} Cache key
 */
function getCacheKey(symbol, expiry) {
  return `${CACHE_KEY_PREFIX}${symbol.toUpperCase()}:${expiry}`;
}

/**
 * Get cached contract from Redis
 * @param {string} symbol - Symbol
 * @param {string} expiry - Expiry in YYYYMM format
 * @returns {Promise<Object|null>} Cached contract or null
 */
async function getCachedContract(symbol, expiry) {
  try {
    const cacheKey = getCacheKey(symbol, expiry);
    const cached = await redis.get(cacheKey);
    
    if (cached) {
      const contract = JSON.parse(cached);
      logger.debug(`Contract cache hit: ${symbol} ${expiry}`, {
        symbol,
        expiry,
        contractId: contract?.conId
      });
      return contract;
    }
    
    return null;
  } catch (error) {
    logger.warn('Error reading contract cache:', error);
    return null;
  }
}

/**
 * Cache contract in Redis
 * @param {string} symbol - Symbol
 * @param {string} expiry - Expiry in YYYYMM format
 * @param {Object} contract - Contract object
 */
async function cacheContract(symbol, expiry, contract) {
  try {
    const cacheKey = getCacheKey(symbol, expiry);
    await redis.set(cacheKey, JSON.stringify(contract), 'EX', CACHE_TTL_SECONDS);
    
    logger.debug(`Contract cached: ${symbol} ${expiry}`, {
      symbol,
      expiry,
      contractId: contract?.conId,
      ttl: CACHE_TTL_SECONDS
    });
  } catch (error) {
    logger.warn('Error caching contract:', error);
    // Don't throw - caching failure shouldn't block contract resolution
  }
}

/**
 * Get next contract month (front month)
 * Calculates the front month contract expiry based on current date.
 * 
 * Futures typically expire on the 3rd Friday of the contract month.
 * This implementation returns the next month as the front month.
 * 
 * @param {string} symbol - Symbol (ES, NQ, YM, etc.)
 * @returns {string} Expiry in YYYYMM format
 */
function getNextContractMonth(symbol) {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1; // 1-12
  
  // Futures typically expire on 3rd Friday, so front month is usually current or next
  // For simplicity, return current month + 1
  // In production, you'd want to check actual expiration dates
  const nextMonth = month + 1;
  if (nextMonth > 12) {
    return `${year + 1}01`; // Next year, January
  }
  return `${year}${String(nextMonth).padStart(2, '0')}`;
}

/**
 * Get futures contract details
 * Resolves futures contracts via MarketDataManager with Redis caching.
 * 
 * @param {string} symbol - Symbol (ES, NQ, YM, RTY, MES, MNQ, MYM, M2K, etc.)
 * @param {string} expiry - Expiry in YYYYMM format (e.g., '202512' for Dec 2025). If null, uses front month.
 * @returns {Promise<Object>} Contract object for order placement
 */
const getFuturesContract = async (symbol = 'ES', expiry = null) => {
  // Normalize symbol
  const normalizedSymbol = symbol.toUpperCase();
  
  // If no expiry provided, get next contract month (front month)
  if (!expiry) {
    expiry = getNextContractMonth(normalizedSymbol);
  }
  
  // Check cache first
  const cachedContract = await getCachedContract(normalizedSymbol, expiry);
  if (cachedContract) {
    return cachedContract;
  }
  
  try {
    // Resolve contract via MarketDataManager
    const contract = await mkd.getContract({
      symbol: normalizedSymbol,
      secType: 'FUT',
      exchange: 'GLOBEX',
      currency: 'USD',
      lastTradeDateOrContractMonth: expiry, // YYYYMM format
    });
    
    // Cache the contract
    await cacheContract(normalizedSymbol, expiry, contract);
    
    logger.info(`Futures contract resolved: ${normalizedSymbol} ${expiry}`, {
      symbol: normalizedSymbol,
      expiry,
      contractId: contract?.conId,
      exchange: contract?.exchange,
      currency: contract?.currency
    });
    
    return contract;
  } catch (error) {
    logger.error(`Failed to resolve contract for ${normalizedSymbol} ${expiry}`, {
      symbol: normalizedSymbol,
      expiry,
      error: error.message || error
    });
    throw error;
  }
};

/**
 * Get contract details for common futures symbols
 * Caches common contracts for faster access.
 * 
 * @param {string} symbol - Symbol (ES, NQ, YM, RTY, MES, MNQ, MYM, M2K)
 * @returns {Promise<Object>} Contract object
 */
const getCommonFuturesContract = async (symbol) => {
  const normalizedSymbol = symbol.toUpperCase();
  
  if (!COMMON_SYMBOLS[normalizedSymbol]) {
    throw new Error(`Unknown futures symbol: ${symbol}. Supported symbols: ${Object.keys(COMMON_SYMBOLS).join(', ')}`);
  }
  
  // Use front month for common contracts
  return await getFuturesContract(normalizedSymbol);
};

/**
 * Get dollars per point for a symbol
 * Used for position sizing calculations
 * 
 * @param {string} symbol - Symbol (ES, NQ, YM, etc.)
 * @returns {number} Dollars per point
 */
const getDollarsPerPoint = (symbol) => {
  const symbolUpper = symbol.toUpperCase();
  const pointValues = {
    'ES': 50,   // E-mini S&P 500: $50 per point
    'NQ': 20,   // E-mini Nasdaq: $20 per point
    'YM': 5,    // E-mini Dow: $5 per point
    'RTY': 50,  // E-mini Russell 2000: $50 per point
    'MES': 5,   // Micro E-mini S&P 500: $5 per point
    'MNQ': 2,   // Micro E-mini Nasdaq: $2 per point
    'MYM': 0.5, // Micro E-mini Dow: $0.50 per point
    'M2K': 5    // Micro E-mini Russell 2000: $5 per point
  };
  
  return pointValues[symbolUpper] || 50; // Default to $50 if unknown
};

/**
 * Clear contract cache for a symbol/expiry
 * Useful when contracts roll over or expire
 * 
 * @param {string} symbol - Symbol
 * @param {string} expiry - Expiry in YYYYMM format (optional, clears all expiries if not provided)
 */
async function clearContractCache(symbol, expiry = null) {
  try {
    const normalizedSymbol = symbol.toUpperCase();
    
    if (expiry) {
      // Clear specific expiry
      const cacheKey = getCacheKey(normalizedSymbol, expiry);
      await redis.del(cacheKey);
      logger.info(`Contract cache cleared: ${normalizedSymbol} ${expiry}`);
    } else {
      // Clear all expiries for symbol (using pattern matching)
      const pattern = `${CACHE_KEY_PREFIX}${normalizedSymbol}:*`;
      const keys = await redis.keys(pattern);
      
      if (keys.length > 0) {
        await redis.del(...keys);
        logger.info(`Contract cache cleared for all expiries: ${normalizedSymbol} (${keys.length} keys)`);
      }
    }
  } catch (error) {
    logger.error('Error clearing contract cache:', error);
    // Don't throw - cache clearing failure shouldn't block operations
  }
}

/**
 * Warm up cache for common contracts
 * Pre-loads common contracts into cache for faster access
 * 
 * @param {string[]} symbols - Array of symbols to warm up (defaults to all common symbols)
 */
async function warmupCache(symbols = null) {
  const symbolsToWarm = symbols || Object.keys(COMMON_SYMBOLS);
  
  logger.info(`Warming up contract cache for ${symbolsToWarm.length} symbols`, {
    symbols: symbolsToWarm
  });
  
  const results = await Promise.allSettled(
    symbolsToWarm.map(symbol => getCommonFuturesContract(symbol))
  );
  
  const successful = results.filter(r => r.status === 'fulfilled').length;
  const failed = results.filter(r => r.status === 'rejected').length;
  
  logger.info(`Contract cache warmup complete: ${successful} successful, ${failed} failed`, {
    successful,
    failed,
    symbols: symbolsToWarm
  });
}

module.exports = {
  getFuturesContract,
  getNextContractMonth,
  getCommonFuturesContract,
  getDollarsPerPoint,
  clearContractCache,
  warmupCache
};

