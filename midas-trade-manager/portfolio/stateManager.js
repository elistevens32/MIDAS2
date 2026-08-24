/**
 * Portfolio State Manager
 * Phase 4.1: Portfolio State Management
 * 
 * Tracks portfolio state including:
 * - All open positions
 * - Current equity
 * - Daily P&L
 * - Peak equity (30-day rolling)
 * 
 * Caches portfolio state in Redis with 5-second TTL for fast lookups.
 */

const { logger } = require('../../utils/logger');
const { getLiveEquity, getTodayPnL } = require('../../ibkr/monitoring');
const { getOpenPositions } = require('../risk/portfolioHeat');
const { getPeakEquity } = require('../risk/drawdownHalt');
const { getPortfolioStateConfig } = require('../config/configLoader');
const redis = require('../../config/redisConfig');

// Redis key for portfolio state cache
const PORTFOLIO_STATE_KEY = 'midas:portfolio:state';

/**
 * Get portfolio state
 * 
 * Retrieves current portfolio state including:
 * - All open positions from database
 * - Current equity from IBKR
 * - Daily P&L from IBKR
 * - Peak equity from equity curve (30-day rolling)
 * 
 * Results are cached in Redis with 5-second TTL for performance.
 * 
 * @param {boolean} [forceRefresh=false] - Force refresh from source (skip cache)
 * @returns {Promise<Object>} Portfolio state object:
 *   {
 *     positions: Array<Object>,  // Open positions
 *     equity: number,            // Current account equity
 *     dailyPnL: number,         // Daily P&L (realized + unrealized)
 *     peakEquity: number,        // Peak equity (30-day rolling)
 *     timestamp: number,         // When state was retrieved
 *     cached: boolean           // Whether result came from cache
 *   }
 */
async function getPortfolioState(forceRefresh = false) {
  try {
    const config = getPortfolioStateConfig();
    const cacheEnabled = config.cache?.enabled !== false; // Default to enabled
    const cacheTTL = config.cache?.ttlSeconds || 5; // Default 5 seconds
    
    // Check cache first (unless force refresh)
    if (cacheEnabled && !forceRefresh) {
      const cached = await redis.get(PORTFOLIO_STATE_KEY);
      if (cached) {
        try {
          const cachedState = JSON.parse(cached);
          logger.debug('Portfolio state retrieved from cache', {
            timestamp: cachedState.timestamp,
            positionsCount: cachedState.positions?.length || 0
          });
          return {
            ...cachedState,
            cached: true
          };
        } catch (parseError) {
          logger.warn('Error parsing cached portfolio state', {
            error: parseError.message
          });
          // Continue to fetch fresh data
        }
      }
    }
    
    // Fetch fresh data from all sources
    const [positions, equity, dailyPnL, peakEquity] = await Promise.all([
      getOpenPositions(),
      Promise.resolve(getLiveEquity()),
      Promise.resolve(getTodayPnL()),
      getPeakEquity(30) // 30-day lookback
    ]);
    
    // Build portfolio state object
    const portfolioState = {
      positions: positions || [],
      equity: equity || 0,
      dailyPnL: dailyPnL || 0,
      peakEquity: peakEquity || equity || 0, // Fallback to current equity if no peak
      timestamp: Date.now()
    };
    
    // Cache the result (if caching enabled)
    if (cacheEnabled) {
      try {
        await redis.setex(
          PORTFOLIO_STATE_KEY,
          cacheTTL,
          JSON.stringify(portfolioState)
        );
        logger.debug('Portfolio state cached', {
          ttl: cacheTTL,
          positionsCount: portfolioState.positions.length
        });
      } catch (cacheError) {
        logger.warn('Error caching portfolio state', {
          error: cacheError.message
        });
        // Don't fail if caching fails - state is still valid
      }
    }
    
    return {
      ...portfolioState,
      cached: false
    };
    
  } catch (error) {
    logger.error('Error getting portfolio state', {
      error: error.message,
      stack: error.stack
    });
    
    // Return minimal state on error (fail-safe)
    return {
      positions: [],
      equity: 0,
      dailyPnL: 0,
      peakEquity: 0,
      timestamp: Date.now(),
      cached: false,
      error: error.message
    };
  }
}

/**
 * Invalidate portfolio state cache
 * Forces next call to getPortfolioState() to fetch fresh data
 * 
 * @returns {Promise<void>}
 */
async function invalidateCache() {
  try {
    await redis.del(PORTFOLIO_STATE_KEY);
    logger.debug('Portfolio state cache invalidated');
  } catch (error) {
    logger.warn('Error invalidating portfolio state cache', {
      error: error.message
    });
  }
}

/**
 * Get portfolio state summary (lightweight version)
 * Returns key metrics without full position details
 * 
 * @returns {Promise<Object>} Portfolio summary:
 *   {
 *     equity: number,
 *     dailyPnL: number,
 *     peakEquity: number,
 *     positionCount: number,
 *     totalContracts: number
 *   }
 */
async function getPortfolioSummary() {
  try {
    const state = await getPortfolioState();
    
    const totalContracts = state.positions.reduce((sum, pos) => sum + Math.abs(pos.quantity || 0), 0);
    
    return {
      equity: state.equity,
      dailyPnL: state.dailyPnL,
      peakEquity: state.peakEquity,
      positionCount: state.positions.length,
      totalContracts,
      timestamp: state.timestamp
    };
  } catch (error) {
    logger.error('Error getting portfolio summary', {
      error: error.message
    });
    
    return {
      equity: 0,
      dailyPnL: 0,
      peakEquity: 0,
      positionCount: 0,
      totalContracts: 0,
      timestamp: Date.now()
    };
  }
}

/**
 * Get positions by symbol
 * 
 * @param {string} symbol - Symbol to filter by
 * @returns {Promise<Array>} Array of positions for the symbol
 */
async function getPositionsBySymbol(symbol) {
  try {
    const state = await getPortfolioState();
    const symbolUpper = symbol.toUpperCase();
    
    return state.positions.filter(pos => pos.symbol?.toUpperCase() === symbolUpper);
  } catch (error) {
    logger.error('Error getting positions by symbol', {
      symbol,
      error: error.message
    });
    return [];
  }
}

/**
 * Get total dollar risk across all positions
 * Uses dollar risk at stop calculation
 * 
 * @returns {Promise<number>} Total dollar risk
 */
async function getTotalDollarRisk() {
  try {
    const { calculatePositionDollarRisk } = require('../risk/portfolioHeat');
    const state = await getPortfolioState();
    
    let totalRisk = 0;
    for (const position of state.positions) {
      const risk = calculatePositionDollarRisk(position);
      totalRisk += risk;
    }
    
    return totalRisk;
  } catch (error) {
    logger.error('Error calculating total dollar risk', {
      error: error.message
    });
    return 0;
  }
}

/**
 * Get portfolio heat percentage
 * Calculates portfolio heat = total dollar risk / equity
 * 
 * @returns {Promise<number>} Portfolio heat as decimal (e.g., 0.04 = 4%)
 */
async function getPortfolioHeat() {
  try {
    const state = await getPortfolioState();
    const totalRisk = await getTotalDollarRisk();
    
    if (!state.equity || state.equity <= 0) {
      return 0;
    }
    
    return totalRisk / state.equity;
  } catch (error) {
    logger.error('Error calculating portfolio heat', {
      error: error.message
    });
    return 0;
  }
}

module.exports = {
  getPortfolioState,
  invalidateCache,
  getPortfolioSummary,
  getPositionsBySymbol,
  getTotalDollarRisk,
  getPortfolioHeat
};

