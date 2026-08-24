/**
 * Partial Fill Handler
 * Phase 4.2: Partial Fill Handling
 * 
 * Handles partial fills by tracking multiple fills, updating remaining quantity,
 * calculating weighted average fill price, and completing orders when fully filled.
 * 
 * This module works in conjunction with fillTracker.js to provide comprehensive
 * partial fill handling for the Execution Service.
 */

const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');
const path = require('path');
const fs = require('fs');

// Import fill tracker functions
const { getOrder, updateOrderStatus, logFill, sendFillConfirmation } = require('./fillTracker');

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

// Track partial fill history for orders
const partialFillHistory = new Map(); // orderId -> Array of fill records

// Redis cache configuration
const PARTIAL_FILL_CACHE_TTL_SECONDS = 3600; // 1 hour cache for partial fill history
const PARTIAL_FILL_CACHE_KEY_PREFIX = 'execution:partial-fills:';

/**
 * Get cache key for partial fill history
 * @param {string} orderId - Order ID
 * @returns {string} Cache key
 */
function getPartialFillCacheKey(orderId) {
  return `${PARTIAL_FILL_CACHE_KEY_PREFIX}${orderId}`;
}

/**
 * Get partial fill history for an order
 * @param {string|number} orderId - Order ID
 * @returns {Promise<Array>} Array of fill records
 */
async function getPartialFillHistory(orderId) {
  const orderIdStr = orderId.toString();
  
  try {
    // Check in-memory cache first
    if (partialFillHistory.has(orderIdStr)) {
      return partialFillHistory.get(orderIdStr);
    }
    
    // Check Redis cache
    const cacheKey = getPartialFillCacheKey(orderIdStr);
    const cached = await redis.get(cacheKey);
    
    if (cached) {
      const history = JSON.parse(cached);
      partialFillHistory.set(orderIdStr, history);
      return history;
    }
    
    // Return empty array if no history found
    return [];
  } catch (error) {
    logger.error(`Error getting partial fill history for ${orderIdStr}:`, {
      orderId: orderIdStr,
      error: error.message,
      source: 'execution-service'
    });
    return [];
  }
}

/**
 * Save partial fill history for an order
 * @param {string|number} orderId - Order ID
 * @param {Array} history - Array of fill records
 */
async function savePartialFillHistory(orderId, history) {
  const orderIdStr = orderId.toString();
  
  try {
    // Update in-memory cache
    partialFillHistory.set(orderIdStr, history);
    
    // Update Redis cache
    const cacheKey = getPartialFillCacheKey(orderIdStr);
    await redis.setex(cacheKey, PARTIAL_FILL_CACHE_TTL_SECONDS, JSON.stringify(history));
  } catch (error) {
    logger.error(`Error saving partial fill history for ${orderIdStr}:`, {
      orderId: orderIdStr,
      error: error.message,
      source: 'execution-service'
    });
  }
}

/**
 * Add a fill record to history
 * @param {string|number} orderId - Order ID
 * @param {Object} fillRecord - Fill record: { quantity, price, timestamp }
 */
async function addFillToHistory(orderId, fillRecord) {
  const history = await getPartialFillHistory(orderId);
  history.push({
    ...fillRecord,
    timestamp: fillRecord.timestamp || Date.now()
  });
  await savePartialFillHistory(orderId, history);
}

/**
 * Calculate weighted average fill price
 * @param {Array} fillHistory - Array of fill records: [{ quantity, price }, ...]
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
  
  return totalValue / totalQuantity;
}

/**
 * Calculate total filled quantity from history
 * @param {Array} fillHistory - Array of fill records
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
 * Handle partial fill for an order
 * Tracks partial fills, updates remaining quantity, handles multiple partial fills,
 * and completes order when fully filled.
 * 
 * @param {string|number} orderId - Order ID
 * @param {number} filledQuantity - Quantity filled in this partial fill
 * @param {Object} fillData - Additional fill data: { price, symbol, action, timestamp }
 * @returns {Promise<Object>} Fill handling result: { isComplete, totalFilled, remainingQuantity, averagePrice }
 */
async function handlePartialFill(orderId, filledQuantity, fillData = {}) {
  const orderIdStr = orderId.toString();
  
  try {
    // Get order from database
    const order = await getOrder(orderIdStr);
    
    if (!order) {
      throw new Error(`Order ${orderIdStr} not found`);
    }
    
    const totalQuantity = order.quantity || 0;
    const currentFilledQuantity = order.filled_quantity || 0;
    
    // Add this fill to history
    await addFillToHistory(orderIdStr, {
      quantity: filledQuantity,
      price: fillData.price || order.filled_price || 0,
      timestamp: fillData.timestamp || Date.now()
    });
    
    // Get updated fill history
    const fillHistory = await getPartialFillHistory(orderIdStr);
    
    // Calculate totals
    const totalFilled = calculateTotalFilledQuantity(fillHistory);
    const remainingQuantity = Math.max(0, totalQuantity - totalFilled);
    const averagePrice = calculateWeightedAveragePrice(fillHistory);
    
    // Get configuration
    const config = loadConfig();
    const partialFillConfig = config.partialFills || {};
    const completionThreshold = partialFillConfig.completionThreshold || 0.99; // 99% by default
    
    // Check if order is complete (99%+ filled)
    const fillPercentage = totalQuantity > 0 ? totalFilled / totalQuantity : 0;
    const isComplete = fillPercentage >= completionThreshold;
    
    logger.info('Partial fill handled', {
      orderId: orderIdStr,
      symbol: fillData.symbol || order.symbol,
      filledQuantity,
      totalFilled,
      remainingQuantity,
      fillPercentage: (fillPercentage * 100).toFixed(2) + '%',
      averagePrice,
      isComplete,
      source: 'execution-service'
    });
    
    // Update order status in database
    const newStatus = isComplete ? 'FILLED' : 'PARTIALLY_FILLED';
    await updateOrderStatus(orderIdStr, newStatus, {
      filledQuantity: totalFilled,
      filledPrice: averagePrice
    });
    
    // Log fill
    await logFill({
      orderId: orderIdStr,
      filledQuantity: totalFilled,
      filledPrice: averagePrice,
      fillTime: Date.now(),
      isPartial: !isComplete,
      remainingQuantity,
      symbol: fillData.symbol || order.symbol,
      action: fillData.action
    });
    
    // Send fill confirmation notification
    await sendFillConfirmation({
      orderId: orderIdStr,
      filledQuantity: totalFilled,
      filledPrice: averagePrice,
      isPartial: !isComplete,
      remainingQuantity,
      symbol: fillData.symbol || order.symbol,
      action: fillData.action,
      fillNumber: fillHistory.length,
      fillPercentage: fillPercentage * 100
    });
    
    // If complete, clean up partial fill history
    if (isComplete) {
      logger.info(`Order ${orderIdStr} completed after ${fillHistory.length} partial fill(s)`, {
        orderId: orderIdStr,
        totalFills: fillHistory.length,
        totalFilled,
        averagePrice,
        source: 'execution-service'
      });
      
      // Clean up history cache
      await clearPartialFillHistory(orderIdStr);
    }
    
    return {
      isComplete,
      totalFilled,
      remainingQuantity,
      averagePrice,
      fillPercentage: fillPercentage * 100,
      fillCount: fillHistory.length,
      orderId: orderIdStr
    };
    
  } catch (error) {
    logger.error(`Error handling partial fill for order ${orderIdStr}:`, {
      orderId: orderIdStr,
      filledQuantity,
      fillData,
      error: error.message,
      stack: error.stack,
      source: 'execution-service'
    });
    throw error;
  }
}

/**
 * Get partial fill summary for an order
 * @param {string|number} orderId - Order ID
 * @returns {Promise<Object|null>} Partial fill summary or null
 */
async function getPartialFillSummary(orderId) {
  const orderIdStr = orderId.toString();
  
  try {
    const order = await getOrder(orderIdStr);
    
    if (!order) {
      return null;
    }
    
    const fillHistory = await getPartialFillHistory(orderIdStr);
    const totalQuantity = order.quantity || 0;
    const totalFilled = calculateTotalFilledQuantity(fillHistory);
    const remainingQuantity = Math.max(0, totalQuantity - totalFilled);
    const averagePrice = calculateWeightedAveragePrice(fillHistory);
    const fillPercentage = totalQuantity > 0 ? (totalFilled / totalQuantity) * 100 : 0;
    
    return {
      orderId: orderIdStr,
      symbol: order.symbol,
      totalQuantity,
      totalFilled,
      remainingQuantity,
      averagePrice,
      fillPercentage,
      fillCount: fillHistory.length,
      fillHistory: fillHistory.map(fill => ({
        quantity: fill.quantity,
        price: fill.price,
        timestamp: fill.timestamp
      })),
      status: order.status,
      isComplete: fillPercentage >= 99
    };
  } catch (error) {
    logger.error(`Error getting partial fill summary for ${orderIdStr}:`, {
      orderId: orderIdStr,
      error: error.message,
      source: 'execution-service'
    });
    return null;
  }
}

/**
 * Clear partial fill history for an order
 * @param {string|number} orderId - Order ID
 */
async function clearPartialFillHistory(orderId) {
  const orderIdStr = orderId.toString();
  
  try {
    // Clear in-memory cache
    partialFillHistory.delete(orderIdStr);
    
    // Clear Redis cache
    const cacheKey = getPartialFillCacheKey(orderIdStr);
    await redis.del(cacheKey);
    
    logger.debug(`Cleared partial fill history for order ${orderIdStr}`, {
      orderId: orderIdStr,
      source: 'execution-service'
    });
  } catch (error) {
    logger.error(`Error clearing partial fill history for ${orderIdStr}:`, {
      orderId: orderIdStr,
      error: error.message,
      source: 'execution-service'
    });
  }
}

/**
 * Handle multiple partial fills
 * Processes an array of partial fills for an order
 * 
 * @param {string|number} orderId - Order ID
 * @param {Array} fills - Array of fill objects: [{ quantity, price, timestamp }, ...]
 * @returns {Promise<Object>} Combined fill handling result
 */
async function handleMultiplePartialFills(orderId, fills) {
  const orderIdStr = orderId.toString();
  
  try {
    if (!fills || fills.length === 0) {
      throw new Error('No fills provided');
    }
    
    logger.info(`Handling ${fills.length} partial fill(s) for order ${orderIdStr}`, {
      orderId: orderIdStr,
      fillCount: fills.length,
      source: 'execution-service'
    });
    
    // Process each fill sequentially
    let lastResult = null;
    for (const fill of fills) {
      lastResult = await handlePartialFill(orderIdStr, fill.quantity, {
        price: fill.price,
        symbol: fill.symbol,
        action: fill.action,
        timestamp: fill.timestamp
      });
    }
    
    return lastResult;
    
  } catch (error) {
    logger.error(`Error handling multiple partial fills for order ${orderIdStr}:`, {
      orderId: orderIdStr,
      fills,
      error: error.message,
      stack: error.stack,
      source: 'execution-service'
    });
    throw error;
  }
}

/**
 * Check if order is fully filled based on completion threshold
 * @param {string|number} orderId - Order ID
 * @returns {Promise<boolean>} True if order is complete
 */
async function isOrderComplete(orderId) {
  const orderIdStr = orderId.toString();
  
  try {
    const order = await getOrder(orderIdStr);
    
    if (!order) {
      return false;
    }
    
    const fillHistory = await getPartialFillHistory(orderIdStr);
    const totalQuantity = order.quantity || 0;
    const totalFilled = calculateTotalFilledQuantity(fillHistory);
    
    if (totalQuantity === 0) {
      return false;
    }
    
    const config = loadConfig();
    const partialFillConfig = config.partialFills || {};
    const completionThreshold = partialFillConfig.completionThreshold || 0.99;
    
    const fillPercentage = totalFilled / totalQuantity;
    return fillPercentage >= completionThreshold;
  } catch (error) {
    logger.error(`Error checking if order ${orderIdStr} is complete:`, {
      orderId: orderIdStr,
      error: error.message,
      source: 'execution-service'
    });
    return false;
  }
}

module.exports = {
  handlePartialFill,
  handleMultiplePartialFills,
  getPartialFillSummary,
  getPartialFillHistory,
  calculateWeightedAveragePrice,
  calculateTotalFilledQuantity,
  clearPartialFillHistory,
  isOrderComplete
};

