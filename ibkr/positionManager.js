/**
 * Position Manager Module
 * Phase 3: Signal Worker & Order Execution
 * 
 * Manages position tracking and monitoring
 */

const { Portfolios, IBKREvents, IBKREVENTS } = require('@stoqey/ibkr');
const { logger } = require('../utils/logger');
const redis = require('../config/redisConfig');
const pool = require('../config/dbConfig');

/**
 * Get all current positions
 * @returns {Array} Array of position objects
 */
const getPositions = () => {
  try {
    return Portfolios.Instance.positions || [];
  } catch (error) {
    logger.error('Error getting positions', { error: error.message });
    return [];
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
    logger.error(`Error getting position for ${symbol}`, { error: error.message });
    return null;
  }
};

/**
 * Calculate position P&L
 * @param {Object} position - Position object
 * @returns {Object} P&L data
 */
const calculatePositionPnL = (position) => {
  try {
    const quantity = position.position || 0;
    const avgCost = position.avgCost || 0;
    const marketPrice = position.marketPrice || 0;
    const marketValue = position.marketValue || 0;
    
    const unrealizedPnL = marketValue - (quantity * avgCost);
    const realizedPnL = position.realizedPnL || 0;
    
    return {
      quantity,
      avgCost,
      marketPrice,
      marketValue,
      unrealizedPnL,
      realizedPnL,
      totalPnL: unrealizedPnL + realizedPnL
    };
  } catch (error) {
    logger.error('Error calculating position P&L', { error: error.message });
    return null;
  }
};

/**
 * Store position data in Redis (TTL: 5 seconds)
 * @param {Object} position - Position object
 */
const cachePosition = async (position) => {
  try {
    const symbol = position.contract?.symbol?.toUpperCase();
    if (!symbol) return;
    
    const cacheKey = `ibkr:position:${symbol}`;
    await redis.setex(cacheKey, 5, JSON.stringify(position));
  } catch (error) {
    logger.error('Error caching position', { error: error.message });
  }
};

/**
 * Store position data in database
 * @param {Object} position - Position object
 */
const storePosition = async (position) => {
  try {
    const symbol = position.contract?.symbol?.toUpperCase();
    if (!symbol) return;
    
    const pnl = calculatePositionPnL(position);
    if (!pnl) return;
    
    const query = `
      INSERT INTO ibkr_positions (
        symbol, quantity, average_price, current_price, 
        market_value, unrealized_pnl, realized_pnl
      ) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (symbol) DO UPDATE SET
        quantity = EXCLUDED.quantity,
        average_price = EXCLUDED.average_price,
        current_price = EXCLUDED.current_price,
        market_value = EXCLUDED.market_value,
        unrealized_pnl = EXCLUDED.unrealized_pnl,
        realized_pnl = EXCLUDED.realized_pnl,
        updated_at = CURRENT_TIMESTAMP
    `;
    
    await pool.query(query, [
      symbol,
      pnl.quantity,
      pnl.avgCost,
      pnl.marketPrice,
      pnl.marketValue,
      pnl.unrealizedPnL,
      pnl.realizedPnL
    ]);
  } catch (error) {
    logger.error('Error storing position', {
      symbol: position.contract?.symbol,
      error: error.message
    });
  }
};

/**
 * Setup position event listeners
 * Monitors position changes and updates cache/database
 */
const setupPositionEventListeners = () => {
  try {
    const ibkrEvents = IBKREvents.Instance;
    
    // Listen for position updates
    ibkrEvents.on(IBKREVENTS.IBKR_POSITION, async (position) => {
      try {
        const symbol = position.contract?.symbol;
        logger.debug('Position updated', {
          symbol,
          quantity: position.position,
          marketValue: position.marketValue
        });
        
        // Cache position in Redis
        await cachePosition(position);
        
        // Store position in database
        await storePosition(position);
        
      } catch (error) {
        logger.error('Error handling position update event', {
          symbol: position.contract?.symbol,
          error: error.message
        });
      }
    });
    
    // Periodically sync all positions to database (every 30 seconds)
    setInterval(async () => {
      try {
        const positions = getPositions();
        for (const position of positions) {
          await storePosition(position);
        }
      } catch (error) {
        logger.error('Error syncing positions to database', { error: error.message });
      }
    }, 30000); // 30 seconds
    
    logger.info('Position event listeners setup complete');
  } catch (error) {
    logger.error('Error setting up position event listeners', { error: error.message });
  }
};

module.exports = {
  getPositions,
  getPosition,
  calculatePositionPnL,
  cachePosition,
  storePosition,
  setupPositionEventListeners
};

