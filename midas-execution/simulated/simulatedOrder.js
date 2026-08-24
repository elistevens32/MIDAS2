/**
 * Simulated Order Execution
 * Phase 8.1: Simulated Orders
 * 
 * Simulates order execution for testing without real IBKR orders.
 * Simulates fills based on market conditions.
 * 
 * ⚠️ CRITICAL: This is for testing only - never use in production
 */

const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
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

// Simulated order storage (Redis)
const SIMULATED_ORDER_PREFIX = 'simulated:order:';
const SIMULATED_ORDER_TTL = 3600; // 1 hour TTL

/**
 * Get current market price (simulated)
 * 
 * For simulation, we'll use a simple approach:
 * - For limit orders: assume fill if entry price is reasonable
 * - For market orders: use entry price as fill price
 * 
 * In a real implementation, this would fetch actual market data.
 * 
 * @param {string} symbol - Trading symbol
 * @returns {Promise<number>} Current market price
 */
async function getCurrentMarketPrice(symbol) {
  try {
    // Try to get from Redis cache (if market data is available)
    const cachedPrice = await redis.get(`market:price:${symbol}`);
    if (cachedPrice) {
      return parseFloat(cachedPrice);
    }

    // Fallback: use a default price based on symbol
    // In real implementation, this would fetch from market data service
    const defaultPrices = {
      'ES': 4500.0,
      'NQ': 15000.0,
      'YM': 35000.0,
      'RTY': 2000.0,
      'MES': 4500.0,
      'MNQ': 15000.0,
      'MYM': 35000.0,
      'M2K': 2000.0
    };

    return defaultPrices[symbol] || 1000.0;
  } catch (error) {
    logger.warn('Error getting market price, using default', {
      symbol,
      error: error.message
    });
    return 1000.0; // Default fallback
  }
}

/**
 * Simulate order fill condition check
 * 
 * Determines if an order should fill based on market conditions.
 * This is a helper function used by simulatedFill.js
 * 
 * @param {Object} order - Order object (OrderIntent or simulated order)
 * @param {number} currentPrice - Current market price
 * @returns {Object} Fill simulation result: { shouldFill: boolean, fillPrice: number }
 */
function simulateFill(order, currentPrice) {
  const entry = order.entry || order.entryPrice;
  const direction = order.direction;

  // For limit orders: fill if price reaches entry
  // For long: fill if current price <= entry (can buy at or below limit)
  // For short: fill if current price >= entry (can sell at or above limit)
  
  let shouldFill = false;
  let fillPrice = entry;

  if (direction === 'long') {
    // Long limit order: fill if current price <= entry
    if (currentPrice <= entry) {
      shouldFill = true;
      fillPrice = Math.min(currentPrice, entry); // Fill at better price if available
    }
  } else {
    // Short limit order: fill if current price >= entry
    if (currentPrice >= entry) {
      shouldFill = true;
      fillPrice = Math.max(currentPrice, entry); // Fill at better price if available
    }
  }

  // Add small random slippage simulation (±0.01%)
  const slippage = (Math.random() - 0.5) * 0.0002; // ±0.01%
  fillPrice = fillPrice * (1 + slippage);

  return {
    shouldFill,
    fillPrice: Math.round(fillPrice * 100) / 100 // Round to 2 decimals
  };
}

/**
 * Place simulated order
 * 
 * Simulates order placement and execution.
 * For limit orders, simulates fill based on market conditions.
 * For market orders, fills immediately.
 * 
 * @param {Object} orderIntent - OrderIntent object from Trade Manager
 * @returns {Promise<Object>} Order placement result: { success: boolean, orderId: string, ... }
 */
async function placeSimulatedOrder(orderIntent) {
  const startTime = Date.now();

  try {
    const config = loadConfig();

    // Validate OrderIntent
    if (!orderIntent.symbol || !orderIntent.direction || !orderIntent.quantity) {
      throw new Error('OrderIntent missing required fields for simulated order');
    }

    // Generate simulated order ID
    const orderId = `simulated-${orderIntent.strategyId || 'unknown'}-${orderIntent.symbol}-${Date.now()}`;

    logger.info('Placing simulated order', {
      orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: orderIntent.quantity,
      entry: orderIntent.entry
    });

    // Get current market price
    const currentPrice = await getCurrentMarketPrice(orderIntent.symbol);

    // Simulate fill based on market conditions
    const fillSimulation = simulateFill(orderIntent, currentPrice);

    // Create simulated order record
    const simulatedOrder = {
      orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: orderIntent.quantity,
      entry: orderIntent.entry,
      stop: orderIntent.stop,
      target: orderIntent.target,
      orderType: 'LIMIT', // Simulated orders are limit orders
      status: fillSimulation.shouldFill ? 'FILLED' : 'PENDING',
      fillPrice: fillSimulation.shouldFill ? fillSimulation.fillPrice : null,
      filledQuantity: fillSimulation.shouldFill ? orderIntent.quantity : 0,
      placedAt: new Date().toISOString(),
      filledAt: fillSimulation.shouldFill ? new Date().toISOString() : null,
      currentPrice,
      simulated: true
    };

    // Store simulated order in Redis
    const orderKey = `${SIMULATED_ORDER_PREFIX}${orderId}`;
    await redis.setex(orderKey, SIMULATED_ORDER_TTL, JSON.stringify(simulatedOrder));

    // Also store in a set for quick lookup
    await redis.sadd('simulated:orders:active', orderId);
    await redis.expire('simulated:orders:active', SIMULATED_ORDER_TTL);

    const duration = Date.now() - startTime;

    logger.info('Simulated order placed', {
      orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      status: simulatedOrder.status,
      fillPrice: simulatedOrder.fillPrice,
      duration
    });

    return {
      success: true,
      orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: orderIntent.quantity,
      entry: orderIntent.entry,
      stop: orderIntent.stop,
      target: orderIntent.target,
      orderType: 'LIMIT',
      status: simulatedOrder.status,
      fillPrice: simulatedOrder.fillPrice,
      filledQuantity: simulatedOrder.filledQuantity,
      executionMode: 'simulated',
      simulated: true,
      duration
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error placing simulated order', {
      orderIntent: {
        strategyId: orderIntent?.strategyId,
        symbol: orderIntent?.symbol,
        direction: orderIntent?.direction
      },
      error: error.message,
      stack: error.stack,
      duration
    });
    throw error;
  }
}

/**
 * Get simulated order
 * 
 * Retrieves a simulated order by ID.
 * 
 * @param {string} orderId - Simulated order ID
 * @returns {Promise<Object|null>} Simulated order object or null if not found
 */
async function getSimulatedOrder(orderId) {
  try {
    const orderKey = `${SIMULATED_ORDER_PREFIX}${orderId}`;
    const orderData = await redis.get(orderKey);

    if (!orderData) {
      return null;
    }

    return JSON.parse(orderData);
  } catch (error) {
    logger.error('Error getting simulated order', {
      orderId,
      error: error.message
    });
    return null;
  }
}

/**
 * Update simulated order status
 * 
 * Updates a simulated order's status (e.g., when fill conditions are met).
 * 
 * @param {string} orderId - Simulated order ID
 * @param {Object} updates - Updates to apply
 * @returns {Promise<boolean>} True if updated successfully
 */
async function updateSimulatedOrder(orderId, updates) {
  try {
    const order = await getSimulatedOrder(orderId);
    if (!order) {
      throw new Error(`Simulated order ${orderId} not found`);
    }

    // Merge updates
    const updatedOrder = {
      ...order,
      ...updates,
      updatedAt: new Date().toISOString()
    };

    // Update in Redis
    const orderKey = `${SIMULATED_ORDER_PREFIX}${orderId}`;
    await redis.setex(orderKey, SIMULATED_ORDER_TTL, JSON.stringify(updatedOrder));

    // Update active set if status changed
    if (updates.status === 'FILLED' || updates.status === 'CANCELLED') {
      await redis.srem('simulated:orders:active', orderId);
    }

    logger.info('Simulated order updated', {
      orderId,
      updates
    });

    return true;
  } catch (error) {
    logger.error('Error updating simulated order', {
      orderId,
      updates,
      error: error.message
    });
    return false;
  }
}

/**
 * Get all active simulated orders
 * 
 * Returns all currently active simulated orders.
 * 
 * @returns {Promise<Array>} Array of simulated order objects
 */
async function getActiveSimulatedOrders() {
  try {
    const orderIds = await redis.smembers('simulated:orders:active');
    const orders = [];

    for (const orderId of orderIds) {
      const order = await getSimulatedOrder(orderId);
      if (order) {
        orders.push(order);
      }
    }

    return orders;
  } catch (error) {
    logger.error('Error getting active simulated orders', {
      error: error.message
    });
    return [];
  }
}

/**
 * Cancel simulated order
 * 
 * Cancels a simulated order.
 * 
 * @param {string} orderId - Simulated order ID
 * @returns {Promise<boolean>} True if cancelled successfully
 */
async function cancelSimulatedOrder(orderId) {
  try {
    return await updateSimulatedOrder(orderId, {
      status: 'CANCELLED',
      cancelledAt: new Date().toISOString()
    });
  } catch (error) {
    logger.error('Error cancelling simulated order', {
      orderId,
      error: error.message
    });
    return false;
  }
}

module.exports = {
  placeSimulatedOrder,
  getSimulatedOrder,
  updateSimulatedOrder,
  getActiveSimulatedOrders,
  cancelSimulatedOrder,
  getCurrentMarketPrice,
  simulateFill
};

