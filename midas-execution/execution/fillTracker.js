/**
 * Fill Tracker
 * Phase 4.1: Fill Tracking
 * 
 * Tracks order fills by subscribing to IBKR fill events, updating order status
 * in database, handling fill confirmations, and returning fill details.
 * 
 * This module is specifically for the Execution Service and provides
 * comprehensive fill tracking with database persistence and Redis caching.
 */

const { IBKREvents, IBKREVENTS } = require('@stoqey/ibkr');
const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');
const path = require('path');
const fs = require('fs');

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

// Track active fill subscriptions
const activeFillTrackers = new Map(); // orderId -> { handler, orderInfo }

// Redis cache configuration
const FILL_CACHE_TTL_SECONDS = 300; // 5 minutes cache for fill data
const FILL_CACHE_KEY_PREFIX = 'execution:fill:';

/**
 * Get cache key for fill data
 * @param {string} orderId - Order ID
 * @returns {string} Cache key
 */
function getFillCacheKey(orderId) {
  return `${FILL_CACHE_KEY_PREFIX}${orderId}`;
}

/**
 * Get order from database
 * @param {string|number} orderId - Order ID
 * @returns {Promise<Object|null>} Order object or null
 */
async function getOrder(orderId) {
  try {
    const query = `
      SELECT * FROM ibkr_orders 
      WHERE order_id = $1
    `;
    
    const result = await pool.query(query, [orderId.toString()]);
    
    if (result.rows.length === 0) {
      return null;
    }
    
    return result.rows[0];
  } catch (error) {
    logger.error(`Error getting order ${orderId} from database:`, error);
    return null;
  }
}

/**
 * Update order status in database
 * @param {string|number} orderId - Order ID
 * @param {string} status - New status ('FILLED', 'PARTIALLY_FILLED', etc.)
 * @param {Object} fillData - Fill data: { filledQuantity, filledPrice, fillTime }
 * @returns {Promise<boolean>} True if updated successfully
 */
async function updateOrderStatus(orderId, status, fillData = {}) {
  try {
    const updates = ['status = $2', 'updated_at = CURRENT_TIMESTAMP'];
    const values = [orderId.toString(), status];
    let paramIndex = 3;
    
    if (fillData.filledQuantity !== undefined) {
      updates.push(`filled_quantity = $${paramIndex}`);
      values.push(fillData.filledQuantity);
      paramIndex++;
    }
    
    if (fillData.filledPrice !== undefined) {
      updates.push(`filled_price = $${paramIndex}`);
      values.push(fillData.filledPrice);
      paramIndex++;
    }
    
    const query = `
      UPDATE ibkr_orders 
      SET ${updates.join(', ')}
      WHERE order_id = $1
    `;
    
    await pool.query(query, values);
    
    logger.debug('Order status updated', {
      orderId,
      status,
      filledQuantity: fillData.filledQuantity,
      filledPrice: fillData.filledPrice,
      source: 'execution-service'
    });
    
    return true;
  } catch (error) {
    logger.error(`Error updating order status for ${orderId}:`, {
      orderId,
      status,
      error: error.message,
      source: 'execution-service'
    });
    return false;
  }
}

/**
 * Log fill to database
 * Creates a record in execution_fills table (or ibkr_orders if execution_fills doesn't exist)
 * @param {Object} fillData - Fill data
 * @returns {Promise<boolean>} True if logged successfully
 */
async function logFill(fillData) {
  try {
    const {
      orderId,
      filledQuantity,
      filledPrice,
      fillTime,
      isPartial,
      remainingQuantity,
      symbol,
      action
    } = fillData;
    
    // Check if execution_fills table exists, otherwise use ibkr_orders
    // For now, we'll update ibkr_orders and cache in Redis
    // Future: Create execution_fills table for detailed fill tracking
    
    // Cache fill data in Redis
    const cacheKey = getFillCacheKey(orderId);
    const fillRecord = {
      orderId,
      filledQuantity,
      filledPrice,
      fillTime: fillTime || Date.now(),
      isPartial: isPartial || false,
      remainingQuantity: remainingQuantity || 0,
      symbol,
      action,
      timestamp: Date.now()
    };
    
    await redis.setex(cacheKey, FILL_CACHE_TTL_SECONDS, JSON.stringify(fillRecord));
    
    logger.debug('Fill logged', {
      orderId,
      filledQuantity,
      filledPrice,
      isPartial,
      source: 'execution-service'
    });
    
    return true;
  } catch (error) {
    logger.error('Error logging fill:', {
      fillData,
      error: error.message,
      source: 'execution-service'
    });
    return false;
  }
}

/**
 * Get fill details for an order
 * @param {string|number} orderId - Order ID
 * @returns {Promise<Object|null>} Fill details or null
 */
async function getFillDetails(orderId) {
  try {
    // Check cache first
    const cacheKey = getFillCacheKey(orderId);
    const cached = await redis.get(cacheKey);
    
    if (cached) {
      return JSON.parse(cached);
    }
    
    // Get from database
    const order = await getOrder(orderId);
    
    if (!order) {
      return null;
    }
    
    // Build fill details from order
    const fillDetails = {
      orderId: order.order_id,
      filledQuantity: order.filled_quantity || 0,
      filledPrice: order.filled_price || null,
      fillTime: order.updated_at ? new Date(order.updated_at).getTime() : null,
      isPartial: order.status === 'PARTIALLY_FILLED',
      remainingQuantity: (order.quantity || 0) - (order.filled_quantity || 0),
      symbol: order.symbol,
      status: order.status
    };
    
    // Cache for future lookups
    if (fillDetails.filledQuantity > 0) {
      await redis.setex(cacheKey, FILL_CACHE_TTL_SECONDS, JSON.stringify(fillDetails));
    }
    
    return fillDetails;
  } catch (error) {
    logger.error(`Error getting fill details for ${orderId}:`, {
      orderId,
      error: error.message,
      source: 'execution-service'
    });
    return null;
  }
}

/**
 * Track fill for a specific order
 * Subscribes to IBKR fill events for the given order ID
 * 
 * @param {string|number} orderId - Order ID to track
 * @param {Object} orderInfo - Order information (optional, for context)
 * @returns {Promise<Function>} Unsubscribe function
 */
async function trackFill(orderId, orderInfo = {}) {
  const orderIdStr = orderId.toString();
  
  // Check if already tracking this order
  if (activeFillTrackers.has(orderIdStr)) {
    logger.warn(`Already tracking fills for order ${orderIdStr}`, {
      orderId: orderIdStr,
      source: 'execution-service'
    });
    return activeFillTrackers.get(orderIdStr).unsubscribe;
  }
  
  try {
    // Get IBKR Events instance
    const ibkrEvents = IBKREvents.Instance || global.executionIbkrEvents;
    
    if (!ibkrEvents) {
      throw new Error('IBKR Events instance not available. Ensure IBKR connection is initialized.');
    }
    
    // Create fill event handler
    const fillHandler = async (trade) => {
      try {
        // Check if this fill is for our tracked order
        if (trade.orderId?.toString() !== orderIdStr) {
          return; // Not our order
        }
        
        // Check if order is filled
        if (trade.status !== 'Filled' && trade.status !== 'PartiallyFilled') {
          return; // Not a fill event
        }
        
        logger.info('Fill detected for tracked order', {
          orderId: orderIdStr,
          symbol: trade.symbol,
          quantity: trade.quantity,
          price: trade.price,
          status: trade.status,
          source: 'execution-service'
        });
        
        // Determine if partial or full fill
        const isPartial = trade.status === 'PartiallyFilled';
        
        // Use partial fill handler for partial fills
        if (isPartial) {
          const { handlePartialFill } = require('./partialFillHandler');
          const result = await handlePartialFill(orderIdStr, trade.quantity, {
            price: trade.price,
            symbol: trade.symbol,
            action: trade.action,
            timestamp: Date.now()
          });
          
          // If order is now complete, stop tracking
          if (result.isComplete) {
            logger.info(`Order ${orderIdStr} fully filled after partial fills - stopping fill tracking`, {
              orderId: orderIdStr,
              totalFills: result.fillCount,
              totalFilled: result.totalFilled,
              averagePrice: result.averagePrice,
              source: 'execution-service'
            });
            stopTrackingFill(orderIdStr);
          }
        } else {
          // Full fill - handle directly
          const order = await getOrder(orderIdStr);
          const totalQuantity = order?.quantity || trade.quantity;
          const filledQuantity = trade.quantity || 0;
          const remainingQuantity = Math.max(0, totalQuantity - filledQuantity);
          
          // Update order status
          await updateOrderStatus(orderIdStr, 'FILLED', {
            filledQuantity,
            filledPrice: trade.price
          });
          
          // Log fill
          await logFill({
            orderId: orderIdStr,
            filledQuantity,
            filledPrice: trade.price,
            fillTime: Date.now(),
            isPartial: false,
            remainingQuantity,
            symbol: trade.symbol,
            action: trade.action
          });
          
          // Send fill confirmation notification
          await sendFillConfirmation({
            orderId: orderIdStr,
            filledQuantity,
            filledPrice: trade.price,
            isPartial: false,
            remainingQuantity,
            symbol: trade.symbol,
            action: trade.action
          });
          
          // Stop tracking
          logger.info(`Order ${orderIdStr} fully filled - stopping fill tracking`, {
            orderId: orderIdStr,
            source: 'execution-service'
          });
          stopTrackingFill(orderIdStr);
        }
        
      } catch (error) {
        logger.error(`Error handling fill event for order ${orderIdStr}:`, {
          orderId: orderIdStr,
          trade,
          error: error.message,
          stack: error.stack,
          source: 'execution-service'
        });
      }
    };
    
    // Subscribe to fill events
    ibkrEvents.on(IBKREVENTS.IBKR_SAVE_TRADE, fillHandler);
    
    // Create unsubscribe function
    const unsubscribe = () => {
      ibkrEvents.removeListener(IBKREVENTS.IBKR_SAVE_TRADE, fillHandler);
      activeFillTrackers.delete(orderIdStr);
      logger.debug(`Stopped tracking fills for order ${orderIdStr}`, {
        orderId: orderIdStr,
        source: 'execution-service'
      });
    };
    
    // Store tracker info
    activeFillTrackers.set(orderIdStr, {
      handler: fillHandler,
      orderInfo,
      unsubscribe,
      startTime: Date.now()
    });
    
    logger.info(`Started tracking fills for order ${orderIdStr}`, {
      orderId: orderIdStr,
      symbol: orderInfo.symbol,
      source: 'execution-service'
    });
    
    return unsubscribe;
    
  } catch (error) {
    logger.error(`Error setting up fill tracking for order ${orderIdStr}:`, {
      orderId: orderIdStr,
      error: error.message,
      stack: error.stack,
      source: 'execution-service'
    });
    throw error;
  }
}

/**
 * Stop tracking fills for an order
 * @param {string|number} orderId - Order ID
 */
function stopTrackingFill(orderId) {
  const orderIdStr = orderId.toString();
  const tracker = activeFillTrackers.get(orderIdStr);
  
  if (tracker) {
    tracker.unsubscribe();
  }
}

/**
 * Send fill confirmation notification
 * Sends SMS and email alerts for fills
 * 
 * @param {Object} fillData - Fill data
 */
async function sendFillConfirmation(fillData) {
  try {
    const config = loadConfig();
    const loggingConfig = config.logging || {};
    
    if (!loggingConfig.logFills) {
      return; // Fill logging disabled
    }
    
    const {
      orderId,
      filledQuantity,
      filledPrice,
      isPartial,
      remainingQuantity,
      symbol,
      action
    } = fillData;
    
    const fillType = isPartial ? 'PARTIAL FILL' : 'FILL';
    const fillMessage = `${fillType}: ${symbol} ${action} ${filledQuantity} @ ${filledPrice}${isPartial ? ` (${remainingQuantity} remaining)` : ''}`;
    
    // Send SMS alert (STRONG RECOMMENDATION #8: Send SMS on every fill)
    try {
      const { sendSMS } = require('../../utils/smsService');
      await sendSMS(fillMessage, { priority: 'normal' });
    } catch (error) {
      logger.warn('Failed to send SMS fill notification:', {
        orderId,
        error: error.message,
        source: 'execution-service'
      });
    }
    
    // Send email alert
    try {
      const { sendAlert } = require('../../utils/alerting');
      await sendAlert({
        type: 'order-filled',
        category: 'trading',
        severity: isPartial ? 'info' : 'success',
        title: `Order ${isPartial ? 'Partially ' : ''}Filled`,
        message: fillMessage,
        source: 'execution-service-fill-tracker',
        context_data: {
          orderId,
          symbol,
          action,
          filledQuantity,
          filledPrice,
          isPartial,
          remainingQuantity
        }
      });
    } catch (error) {
      logger.warn('Failed to send email fill notification:', {
        orderId,
        error: error.message,
        source: 'execution-service'
      });
    }
    
    logger.info('Fill confirmation sent', {
      orderId,
      fillType,
      symbol,
      source: 'execution-service'
    });
    
  } catch (error) {
    logger.error('Error sending fill confirmation:', {
      fillData,
      error: error.message,
      source: 'execution-service'
    });
  }
}

/**
 * Get all active fill trackers
 * @returns {Array} Array of tracked order IDs
 */
function getActiveTrackers() {
  return Array.from(activeFillTrackers.keys());
}

/**
 * Stop tracking all fills
 * Useful for cleanup or shutdown
 */
function stopAllTracking() {
  const orderIds = Array.from(activeFillTrackers.keys());
  
  for (const orderId of orderIds) {
    stopTrackingFill(orderId);
  }
  
  logger.info(`Stopped tracking ${orderIds.length} orders`, {
    source: 'execution-service'
  });
}

module.exports = {
  trackFill,
  stopTrackingFill,
  getFillDetails,
  getOrder,
  updateOrderStatus,
  logFill,
  sendFillConfirmation,
  getActiveTrackers,
  stopAllTracking
};

