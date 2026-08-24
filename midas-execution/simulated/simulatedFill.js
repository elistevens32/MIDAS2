/**
 * Simulated Fill Tracking
 * Phase 8.2: Simulated Orders
 * 
 * Simulates fill events for simulated orders.
 * Handles full fills and partial fills.
 * Updates order status based on fill conditions.
 * 
 * ⚠️ CRITICAL: This is for testing only - never use in production
 */

const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const simulatedOrderModule = require('./simulatedOrder');
const { 
  getSimulatedOrder, 
  updateSimulatedOrder, 
  getActiveSimulatedOrders,
  getCurrentMarketPrice
} = simulatedOrderModule;
// Use simulateFill from simulatedOrder module (renamed to checkFillCondition for clarity)
const checkFillCondition = simulatedOrderModule.simulateFill;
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

// Fill tracking state
const fillTrackingIntervals = new Map(); // orderId -> intervalId
const PARTIAL_FILL_PREFIX = 'simulated:partial_fill:';

/**
 * Simulate fill for an order
 * 
 * Checks if order should fill based on current market conditions.
 * Can simulate full fill or partial fill.
 * 
 * @param {string} orderId - Simulated order ID
 * @param {Object} options - Fill options
 * @param {number} options.fillQuantity - Quantity to fill (default: full order)
 * @param {number} options.fillPrice - Fill price (default: calculated from market)
 * @returns {Promise<Object>} Fill result: { filled: boolean, fillQuantity: number, fillPrice: number, isComplete: boolean }
 */
async function simulateFill(orderId, options = {}) {
  try {
    // Get order
    const order = await getSimulatedOrder(orderId);
    if (!order) {
      throw new Error(`Simulated order ${orderId} not found`);
    }

    // Check if order is already filled or cancelled
    if (order.status === 'FILLED' || order.status === 'CANCELLED') {
      return {
        filled: false,
        reason: `Order already ${order.status.toLowerCase()}`,
        orderId
      };
    }

    // Get current market price
    const currentPrice = await getCurrentMarketPrice(order.symbol);

    // Check fill condition
    const fillCondition = checkFillCondition(order, currentPrice);

    if (!fillCondition.shouldFill) {
      return {
        filled: false,
        reason: 'Fill condition not met',
        currentPrice,
        entryPrice: order.entry,
        orderId
      };
    }

    // Determine fill quantity
    const totalQuantity = order.quantity;
    const alreadyFilled = order.filledQuantity || 0;
    const remainingQuantity = totalQuantity - alreadyFilled;

    // Use provided fill quantity or fill remaining
    const requestedFillQuantity = options.fillQuantity || remainingQuantity;
    const fillQuantity = Math.min(requestedFillQuantity, remainingQuantity);

    if (fillQuantity <= 0) {
      return {
        filled: false,
        reason: 'No remaining quantity to fill',
        orderId
      };
    }

    // Use provided fill price or calculated price
    const fillPrice = options.fillPrice || fillCondition.fillPrice;

    // Get partial fill history
    const fillHistory = await getPartialFillHistory(orderId);
    
    // Add this fill to history
    await addFillToHistory(orderId, {
      quantity: fillQuantity,
      price: fillPrice,
      timestamp: Date.now()
    });

    // Calculate totals
    const updatedHistory = await getPartialFillHistory(orderId);
    const totalFilled = calculateTotalFilledQuantity(updatedHistory);
    const remainingAfterFill = totalQuantity - totalFilled;

    // Check if order is complete
    const config = loadConfig();
    const partialFillConfig = config.partialFills || {};
    const completionThreshold = partialFillConfig.completionThreshold || 0.99;
    const fillPercentage = totalQuantity > 0 ? totalFilled / totalQuantity : 0;
    const isComplete = fillPercentage >= completionThreshold || remainingAfterFill <= 0;

    // Calculate weighted average fill price
    const averageFillPrice = calculateWeightedAveragePrice(updatedHistory);

    // Update order status
    const newStatus = isComplete ? 'FILLED' : 'PARTIALLY_FILLED';
    await updateSimulatedOrder(orderId, {
      status: newStatus,
      fillPrice: averageFillPrice,
      filledQuantity: totalFilled,
      filledAt: isComplete ? new Date().toISOString() : order.filledAt,
      lastFillAt: new Date().toISOString(),
      fillCount: updatedHistory.length
    });

    logger.info('Simulated fill executed', {
      orderId,
      symbol: order.symbol,
      fillQuantity,
      fillPrice,
      totalFilled,
      remainingAfterFill,
      fillPercentage: (fillPercentage * 100).toFixed(2) + '%',
      isComplete,
      fillCount: updatedHistory.length
    });

    return {
      filled: true,
      fillQuantity,
      fillPrice,
      totalFilled,
      remainingAfterFill,
      averageFillPrice,
      isComplete,
      fillPercentage: fillPercentage * 100,
      fillCount: updatedHistory.length,
      orderId
    };

  } catch (error) {
    logger.error('Error simulating fill', {
      orderId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Start fill tracking for an order
 * 
 * Monitors order and simulates fills when conditions are met.
 * Can simulate partial fills over time.
 * 
 * @param {string} orderId - Simulated order ID
 * @param {Object} options - Tracking options
 * @param {number} options.checkIntervalMs - How often to check fill conditions (default: 1000ms)
 * @param {boolean} options.simulatePartialFills - Whether to simulate partial fills (default: true)
 * @param {number} options.partialFillChance - Chance of partial fill vs full fill (0-1, default: 0.3)
 * @returns {Promise<boolean>} True if tracking started
 */
async function startFillTracking(orderId, options = {}) {
  try {
    // Check if already tracking
    if (fillTrackingIntervals.has(orderId)) {
      logger.warn('Fill tracking already started for order', { orderId });
      return false;
    }

    const order = await getSimulatedOrder(orderId);
    if (!order) {
      throw new Error(`Simulated order ${orderId} not found`);
    }

    if (order.status === 'FILLED' || order.status === 'CANCELLED') {
      logger.warn('Cannot track fill for completed order', {
        orderId,
        status: order.status
      });
      return false;
    }

    const checkIntervalMs = options.checkIntervalMs || 1000; // Check every second
    const simulatePartialFills = options.simulatePartialFills !== false; // Default: true
    const partialFillChance = options.partialFillChance || 0.3; // 30% chance of partial fill

    logger.info('Starting fill tracking for simulated order', {
      orderId,
      symbol: order.symbol,
      checkIntervalMs,
      simulatePartialFills,
      partialFillChance
    });

    // Start interval to check fill conditions
    const intervalId = setInterval(async () => {
      try {
        const order = await getSimulatedOrder(orderId);
        if (!order) {
          // Order deleted, stop tracking
          stopFillTracking(orderId);
          return;
        }

        // Skip if already filled or cancelled
        if (order.status === 'FILLED' || order.status === 'CANCELLED') {
          stopFillTracking(orderId);
          return;
        }

        // Check fill condition
        const currentPrice = await getCurrentMarketPrice(order.symbol);
        const fillCondition = checkFillCondition(order, currentPrice);

        if (fillCondition.shouldFill) {
          // Determine fill quantity
          const totalQuantity = order.quantity;
          const alreadyFilled = order.filledQuantity || 0;
          const remainingQuantity = totalQuantity - alreadyFilled;

          if (remainingQuantity <= 0) {
            // Already fully filled, stop tracking
            stopFillTracking(orderId);
            return;
          }

          // Decide on fill quantity
          let fillQuantity = remainingQuantity; // Default: full fill

          if (simulatePartialFills && remainingQuantity > 1 && Math.random() < partialFillChance) {
            // Simulate partial fill (fill 30-70% of remaining)
            const partialFillPercentage = 0.3 + Math.random() * 0.4; // 30-70%
            fillQuantity = Math.max(1, Math.floor(remainingQuantity * partialFillPercentage));
          }

          // Execute fill
          const fillResult = await simulateFill(orderId, {
            fillQuantity,
            fillPrice: fillCondition.fillPrice
          });

          if (fillResult.filled && fillResult.isComplete) {
            // Order complete, stop tracking
            stopFillTracking(orderId);
          }
        }
      } catch (error) {
        logger.error('Error in fill tracking interval', {
          orderId,
          error: error.message
        });
      }
    }, checkIntervalMs);

    fillTrackingIntervals.set(orderId, intervalId);

    return true;

  } catch (error) {
    logger.error('Error starting fill tracking', {
      orderId,
      error: error.message
    });
    return false;
  }
}

/**
 * Stop fill tracking for an order
 * 
 * @param {string} orderId - Simulated order ID
 * @returns {boolean} True if tracking stopped
 */
function stopFillTracking(orderId) {
  try {
    const intervalId = fillTrackingIntervals.get(orderId);
    if (intervalId) {
      clearInterval(intervalId);
      fillTrackingIntervals.delete(orderId);
      logger.info('Stopped fill tracking for simulated order', { orderId });
      return true;
    }
    return false;
  } catch (error) {
    logger.error('Error stopping fill tracking', {
      orderId,
      error: error.message
    });
    return false;
  }
}

/**
 * Get partial fill history for an order
 * 
 * @param {string} orderId - Simulated order ID
 * @returns {Promise<Array>} Array of fill objects: [{ quantity, price, timestamp }, ...]
 */
async function getPartialFillHistory(orderId) {
  try {
    const historyKey = `${PARTIAL_FILL_PREFIX}${orderId}`;
    const historyData = await redis.get(historyKey);
    
    if (!historyData) {
      return [];
    }

    return JSON.parse(historyData);
  } catch (error) {
    logger.error('Error getting partial fill history', {
      orderId,
      error: error.message
    });
    return [];
  }
}

/**
 * Add fill to history
 * 
 * @param {string} orderId - Simulated order ID
 * @param {Object} fill - Fill object: { quantity, price, timestamp }
 * @returns {Promise<boolean>} True if added successfully
 */
async function addFillToHistory(orderId, fill) {
  try {
    const history = await getPartialFillHistory(orderId);
    history.push({
      quantity: fill.quantity,
      price: fill.price,
      timestamp: fill.timestamp || Date.now()
    });

    const historyKey = `${PARTIAL_FILL_PREFIX}${orderId}`;
    await redis.setex(historyKey, 3600, JSON.stringify(history)); // 1 hour TTL

    return true;
  } catch (error) {
    logger.error('Error adding fill to history', {
      orderId,
      fill,
      error: error.message
    });
    return false;
  }
}

/**
 * Calculate total filled quantity from fill history
 * 
 * @param {Array} fillHistory - Array of fill objects
 * @returns {number} Total filled quantity
 */
function calculateTotalFilledQuantity(fillHistory) {
  if (!fillHistory || fillHistory.length === 0) {
    return 0;
  }

  return fillHistory.reduce((sum, fill) => {
    return sum + (fill.quantity || 0);
  }, 0);
}

/**
 * Calculate weighted average fill price from fill history
 * 
 * @param {Array} fillHistory - Array of fill objects
 * @returns {number} Weighted average fill price
 */
function calculateWeightedAveragePrice(fillHistory) {
  if (!fillHistory || fillHistory.length === 0) {
    return 0;
  }

  let totalValue = 0;
  let totalQuantity = 0;

  for (const fill of fillHistory) {
    const quantity = fill.quantity || 0;
    const price = fill.price || 0;
    totalValue += quantity * price;
    totalQuantity += quantity;
  }

  if (totalQuantity === 0) {
    return 0;
  }

  return Math.round((totalValue / totalQuantity) * 100) / 100; // Round to 2 decimals
}

/**
 * Clear partial fill history for an order
 * 
 * @param {string} orderId - Simulated order ID
 * @returns {Promise<boolean>} True if cleared successfully
 */
async function clearPartialFillHistory(orderId) {
  try {
    const historyKey = `${PARTIAL_FILL_PREFIX}${orderId}`;
    await redis.del(historyKey);
    return true;
  } catch (error) {
    logger.error('Error clearing partial fill history', {
      orderId,
      error: error.message
    });
    return false;
  }
}

/**
 * Process all pending orders
 * 
 * Checks all pending simulated orders and simulates fills if conditions are met.
 * 
 * @returns {Promise<number>} Number of orders processed
 */
async function processPendingOrders() {
  try {
    const activeOrders = await getActiveSimulatedOrders();
    const pendingOrders = activeOrders.filter(order => order.status === 'PENDING');

    let processedCount = 0;

    for (const order of pendingOrders) {
      try {
        const fillResult = await simulateFill(order.orderId);
        if (fillResult.filled) {
          processedCount++;
        }
      } catch (error) {
        logger.error('Error processing pending order', {
          orderId: order.orderId,
          error: error.message
        });
      }
    }

    return processedCount;
  } catch (error) {
    logger.error('Error processing pending orders', {
      error: error.message
    });
    return 0;
  }
}

module.exports = {
  simulateFill,
  startFillTracking,
  stopFillTracking,
  getPartialFillHistory,
  addFillToHistory,
  calculateTotalFilledQuantity,
  calculateWeightedAveragePrice,
  clearPartialFillHistory,
  processPendingOrders
};

