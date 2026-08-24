/**
 * VWAP Execution Mode
 * Phase 8.4: Order Execution Optimization
 * 
 * TIER-2 STRONGLY RECOMMENDED: VWAP execution mode for large orders (>10 contracts).
 * Splits large orders into 5-10 child limit orders around VWAP to reduce market impact and slippage.
 * 
 * ⚠️ CRITICAL: This reduces market impact for large orders
 * 
 * **Why:** Large orders need to be split to avoid market impact
 * **Solution:** Split into multiple child orders around VWAP price
 */

const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');
const { placeLimitOrder } = require('../native/limitOrder');
const fs = require('fs');
const path = require('path');

// Load execution service configuration
let executionConfig = null;
function loadConfig() {
  if (executionConfig) {
    return executionConfig;
  }

  const configPath = path.join(__dirname, '../config/config.json');
  
  if (!fs.existsSync(configPath)) {
    throw new Error(`Execution Service configuration file not found: ${configPath}`);
  }

  const configData = fs.readFileSync(configPath, 'utf8');
  executionConfig = JSON.parse(configData);
  return executionConfig;
}

// VWAP order group tracking
const VWAP_GROUP_PREFIX = 'vwap:order_group:';
const VWAP_GROUP_TTL = 86400; // 24 hours TTL

/**
 * Calculate VWAP for symbol
 * 
 * Calculates Volume-Weighted Average Price for a symbol over a timeframe.
 * Uses recent bar data from database or cache.
 * 
 * @param {string} symbol - Trading symbol (e.g., 'ES', 'NQ')
 * @param {string} timeframe - Timeframe (e.g., '5m', '15m', default: '5m')
 * @param {number} lookbackBars - Number of bars to look back (default: 20)
 * @returns {Promise<number>} VWAP price
 */
async function calculateVWAP(symbol, timeframe = '5m', lookbackBars = 20) {
  try {
    // Try to get from Redis cache first
    const cacheKey = `vwap:${symbol}:${timeframe}`;
    const cachedVWAP = await redis.get(cacheKey);
    if (cachedVWAP) {
      return parseFloat(cachedVWAP);
    }

    // Get table name based on timeframe
    const tableMap = {
      '1m': 'min1_massive_future_history',
      '5m': 'min5_massive_future_history',
      '15m': 'min15_massive_future_history',
      '1h': 'hour1_massive_future_history'
    };

    const tableName = tableMap[timeframe] || 'min5_massive_future_history';

    // Query database for recent bars with volume-weighted price
    // Note: vw column may not exist in all tables, fallback to close price
    const query = `
      SELECT 
        COALESCE(vw, close) AS volume_weighted_price,
        volume,
        close,
        timestamp
      FROM ${tableName}
      WHERE symbol = $1
        AND timestamp >= NOW() - INTERVAL '1 day'
      ORDER BY timestamp DESC
      LIMIT $2
    `;

    const result = await pool.query(query, [symbol, lookbackBars]);

    if (!result.rows || result.rows.length === 0) {
      // Fallback: use current market price
      logger.warn('No VWAP data found, using fallback price', {
        symbol,
        timeframe
      });
      const { getCurrentMarketPrice } = require('../simulated/simulatedOrder');
      const fallbackPrice = await getCurrentMarketPrice(symbol);
      
      // Cache fallback price
      await redis.setex(cacheKey, 300, fallbackPrice.toString()); // 5 minute cache
      
      return fallbackPrice;
    }

    // Calculate VWAP from bars
    let totalVolumePrice = 0;
    let totalVolume = 0;

    for (const bar of result.rows) {
      const volume = parseFloat(bar.volume) || 0;
      const price = parseFloat(bar.volume_weighted_price) || parseFloat(bar.close) || 0;

      if (volume > 0 && price > 0) {
        totalVolumePrice += price * volume;
        totalVolume += volume;
      }
    }

    if (totalVolume === 0) {
      // Fallback: use average close price
      const avgClose = result.rows.reduce((sum, bar) => {
        return sum + (parseFloat(bar.close) || 0);
      }, 0) / result.rows.length;

      logger.warn('No volume data for VWAP, using average close', {
        symbol,
        timeframe,
        avgClose
      });

      await redis.setex(cacheKey, 300, avgClose.toString());
      return avgClose;
    }

    const vwap = totalVolumePrice / totalVolume;

    // Cache VWAP for 5 minutes
    await redis.setex(cacheKey, 300, vwap.toString());

    logger.debug('VWAP calculated', {
      symbol,
      timeframe,
      lookbackBars: result.rows.length,
      vwap,
      totalVolume
    });

    return Math.round(vwap * 100) / 100; // Round to 2 decimals

  } catch (error) {
    logger.error('Error calculating VWAP', {
      symbol,
      timeframe,
      error: error.message,
      stack: error.stack
    });

    // Fallback: use current market price
    try {
      const { getCurrentMarketPrice } = require('../simulated/simulatedOrder');
      const fallbackPrice = await getCurrentMarketPrice(symbol);
      return fallbackPrice;
    } catch (fallbackError) {
      logger.error('Error getting fallback price for VWAP', {
        symbol,
        error: fallbackError.message
      });
      throw new Error(`Unable to calculate VWAP for ${symbol}: ${error.message}`);
    }
  }
}

/**
 * Place VWAP order
 * 
 * Places a large order using VWAP execution mode.
 * Splits order into 5-10 child limit orders around VWAP price.
 * 
 * @param {Object} orderIntent - OrderIntent object from Trade Manager
 * @returns {Promise<Object>} VWAP order result: { parentOrderId: string, childOrders: Array, vwap: number }
 */
async function placeVWAPOrder(orderIntent) {
  const startTime = Date.now();

  try {
    const config = loadConfig();
    const vwapConfig = config.vwapExecution || {};

    // Check if VWAP execution is enabled
    if (vwapConfig.enabled === false) {
      logger.info('VWAP execution disabled, using normal limit order', {
        symbol: orderIntent.symbol,
        quantity: orderIntent.quantity
      });
      return await placeLimitOrder(orderIntent);
    }

    const minContracts = vwapConfig.minContracts || 10;
    const vwapTimeframe = vwapConfig.vwapTimeframe || '5m';
    const numChildOrdersConfig = vwapConfig.numChildOrders || { min: 5, max: 10 };
    const priceSpread = vwapConfig.priceSpread || 0.25;

    // Check if order qualifies for VWAP execution
    if (orderIntent.quantity <= minContracts) {
      // Use normal limit order for small orders
      logger.debug('Order quantity below VWAP threshold, using normal limit order', {
        symbol: orderIntent.symbol,
        quantity: orderIntent.quantity,
        minContracts
      });
      return await placeLimitOrder(orderIntent);
    }

    logger.info('Placing VWAP order', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: orderIntent.quantity,
      entry: orderIntent.entry,
      minContracts,
      vwapTimeframe
    });

    // Calculate VWAP for symbol
    const vwap = await calculateVWAP(orderIntent.symbol, vwapTimeframe);

    // Determine number of child orders (5-10, based on order size)
    const numChildOrders = Math.min(
      numChildOrdersConfig.max,
      Math.max(
        numChildOrdersConfig.min,
        Math.floor(orderIntent.quantity / 2) // Roughly 1 order per 2 contracts
      )
    );

    // Calculate quantity per child order
    const quantityPerOrder = Math.floor(orderIntent.quantity / numChildOrders);
    const remainingQuantity = orderIntent.quantity % numChildOrders;

    // Calculate price spread direction
    // For long: spread prices below VWAP (buy cheaper)
    // For short: spread prices above VWAP (sell higher)
    const spreadDirection = orderIntent.direction === 'long' ? -1 : 1;
    const baseSpread = priceSpread * spreadDirection;

    // Place child orders at prices around VWAP
    const childOrders = [];
    const parentOrderId = `vwap-${orderIntent.strategyId || 'unknown'}-${orderIntent.symbol}-${Date.now()}`;

    for (let i = 0; i < numChildOrders; i++) {
      // Calculate price offset (centered around VWAP)
      const offsetIndex = i - (numChildOrders - 1) / 2; // Center around 0
      const offset = offsetIndex * baseSpread;
      const childPrice = Math.round((vwap + offset) * 100) / 100; // Round to 2 decimals

      // Calculate quantity for this child order
      const childQuantity = i === numChildOrders - 1
        ? quantityPerOrder + remainingQuantity // Last order gets remainder
        : quantityPerOrder;

      // Create child order intent
      const childOrderIntent = {
        ...orderIntent,
        entry: childPrice,
        quantity: childQuantity
      };

      try {
        // Place child limit order
        const childOrder = await placeLimitOrder(childOrderIntent, {
          limitPrice: childPrice,
          quantity: childQuantity
        });

        childOrders.push({
          orderId: childOrder.orderId,
          price: childPrice,
          quantity: childQuantity,
          offset: offset.toFixed(2)
        });

        logger.debug('VWAP child order placed', {
          parentOrderId,
          childOrderId: childOrder.orderId,
          childIndex: i + 1,
          totalChildren: numChildOrders,
          price: childPrice,
          quantity: childQuantity,
          offset: offset.toFixed(2)
        });

      } catch (error) {
        logger.error('Error placing VWAP child order', {
          parentOrderId,
          childIndex: i + 1,
          price: childPrice,
          quantity: childQuantity,
          error: error.message
        });
        // Continue placing other child orders even if one fails
      }
    }

    // Track parent order group in Redis
    const groupData = {
      parentOrderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      childOrderIds: childOrders.map(o => o.orderId),
      totalQuantity: orderIntent.quantity,
      vwap: vwap,
      numChildOrders: childOrders.length,
      createdAt: new Date().toISOString()
    };

    const groupKey = `${VWAP_GROUP_PREFIX}${parentOrderId}`;
    await redis.setex(groupKey, VWAP_GROUP_TTL, JSON.stringify(groupData));

    // Add to active groups set
    await redis.sadd('vwap:order_groups:active', parentOrderId);
    await redis.expire('vwap:order_groups:active', VWAP_GROUP_TTL);

    const duration = Date.now() - startTime;

    logger.info('VWAP order placed successfully', {
      parentOrderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      totalQuantity: orderIntent.quantity,
      vwap,
      numChildOrders: childOrders.length,
      childOrderIds: childOrders.map(o => o.orderId),
      duration
    });

    return {
      success: true,
      parentOrderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      totalQuantity: orderIntent.quantity,
      vwap,
      childOrders,
      numChildOrders: childOrders.length,
      executionMode: 'VWAP',
      duration
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error placing VWAP order', {
      orderIntent: {
        strategyId: orderIntent?.strategyId,
        symbol: orderIntent?.symbol,
        direction: orderIntent?.direction,
        quantity: orderIntent?.quantity
      },
      error: error.message,
      stack: error.stack,
      duration
    });
    throw error;
  }
}

/**
 * Get VWAP order group
 * 
 * Retrieves VWAP order group information by parent order ID.
 * 
 * @param {string} parentOrderId - Parent order ID
 * @returns {Promise<Object|null>} Order group object or null if not found
 */
async function getVWAPOrderGroup(parentOrderId) {
  try {
    const groupKey = `${VWAP_GROUP_PREFIX}${parentOrderId}`;
    const groupData = await redis.get(groupKey);

    if (!groupData) {
      return null;
    }

    return JSON.parse(groupData);
  } catch (error) {
    logger.error('Error getting VWAP order group', {
      parentOrderId,
      error: error.message
    });
    return null;
  }
}

/**
 * Get all active VWAP order groups
 * 
 * Returns all currently active VWAP order groups.
 * 
 * @returns {Promise<Array>} Array of order group objects
 */
async function getActiveVWAPGroups() {
  try {
    const groupIds = await redis.smembers('vwap:order_groups:active');
    const groups = [];

    for (const groupId of groupIds) {
      const group = await getVWAPOrderGroup(groupId);
      if (group) {
        groups.push(group);
      }
    }

    return groups;
  } catch (error) {
    logger.error('Error getting active VWAP groups', {
      error: error.message
    });
    return [];
  }
}

/**
 * Check if order should use VWAP execution
 * 
 * Determines if an order qualifies for VWAP execution based on quantity and configuration.
 * 
 * @param {Object} orderIntent - OrderIntent object
 * @returns {boolean} True if order should use VWAP execution
 */
function shouldUseVWAPExecution(orderIntent) {
  try {
    const config = loadConfig();
    const vwapConfig = config.vwapExecution || {};

    if (vwapConfig.enabled === false) {
      return false;
    }

    const minContracts = vwapConfig.minContracts || 10;
    return orderIntent.quantity > minContracts;
  } catch (error) {
    logger.error('Error checking VWAP execution eligibility', {
      error: error.message
    });
    return false;
  }
}

module.exports = {
  placeVWAPOrder,
  calculateVWAP,
  getVWAPOrderGroup,
  getActiveVWAPGroups,
  shouldUseVWAPExecution
};

