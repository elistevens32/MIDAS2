/**
 * Fill Timeout Handler
 * Phase 4.3: Fill Timeout Monitoring
 * 
 * Monitors orders for fill timeout, cancels unfilled orders after timeout,
 * and logs timeout events.
 * 
 * This module provides periodic monitoring of orders to ensure they don't
 * remain unfilled indefinitely.
 */

const { Orders } = require('@stoqey/ibkr');
const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const pool = require('../../config/dbConfig');
const path = require('path');
const fs = require('fs');

// Import order cancellation function
const { cancelOrder } = require('../../ibkr/orderManager');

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

// Timeout monitoring state
let timeoutMonitorInterval = null;
let isMonitoring = false;

// Redis cache for timeout tracking
const TIMEOUT_CHECK_KEY_PREFIX = 'execution:timeout-check:';
const TIMEOUT_CHECK_TTL_SECONDS = 60; // 1 minute lock to prevent duplicate checks

/**
 * Get timeout for order type
 * @param {string} orderType - Order type ('LIMIT', 'MARKET', 'BRACKET', etc.)
 * @returns {number} Timeout in seconds
 */
function getTimeoutForOrderType(orderType) {
  const config = loadConfig();
  const timeoutConfig = config.fillTimeout || {};
  
  if (!timeoutConfig.enabled) {
    return null; // Timeout checking disabled
  }
  
  const orderTypeUpper = (orderType || '').toUpperCase();
  
  // Map order types to timeout settings
  if (orderTypeUpper.includes('BRACKET')) {
    return timeoutConfig.bracketOrderTimeoutSeconds || 900; // 15 minutes default
  } else if (orderTypeUpper.includes('MARKET')) {
    return timeoutConfig.marketOrderTimeoutSeconds || 60; // 1 minute default
  } else if (orderTypeUpper.includes('LIMIT')) {
    return timeoutConfig.limitOrderTimeoutSeconds || 600; // 10 minutes default
  } else {
    return timeoutConfig.defaultTimeoutSeconds || 300; // 5 minutes default
  }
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
 * Check if order has timed out
 * @param {string|number} orderId - Order ID
 * @returns {Promise<Object>} { timedOut: boolean, timeoutSeconds: number, ageSeconds: number }
 */
async function checkFillTimeout(orderId) {
  const orderIdStr = orderId.toString();
  
  try {
    // Get order from database
    const order = await getOrder(orderIdStr);
    
    if (!order) {
      logger.warn(`Order ${orderIdStr} not found for timeout check`, {
        orderId: orderIdStr,
        source: 'execution-service'
      });
      return {
        timedOut: false,
        timeoutSeconds: null,
        ageSeconds: null,
        reason: 'ORDER_NOT_FOUND'
      };
    }
    
    // Skip if order is already filled, cancelled, or rejected
    const finalStatuses = ['FILLED', 'CANCELLED', 'REJECTED', 'FAILED'];
    if (finalStatuses.includes(order.status)) {
      return {
        timedOut: false,
        timeoutSeconds: null,
        ageSeconds: null,
        reason: `ORDER_${order.status}`
      };
    }
    
    // Get timeout for order type
    const timeoutSeconds = getTimeoutForOrderType(order.order_type);
    
    if (!timeoutSeconds) {
      return {
        timedOut: false,
        timeoutSeconds: null,
        ageSeconds: null,
        reason: 'TIMEOUT_DISABLED'
      };
    }
    
    // Calculate order age
    const createdAt = order.created_at ? new Date(order.created_at).getTime() : Date.now();
    const ageSeconds = Math.floor((Date.now() - createdAt) / 1000);
    
    // Check if timed out
    const timedOut = ageSeconds >= timeoutSeconds;
    
    logger.debug('Fill timeout check', {
      orderId: orderIdStr,
      symbol: order.symbol,
      orderType: order.order_type,
      status: order.status,
      timeoutSeconds,
      ageSeconds,
      timedOut,
      source: 'execution-service'
    });
    
    return {
      timedOut,
      timeoutSeconds,
      ageSeconds,
      orderType: order.order_type,
      status: order.status,
      symbol: order.symbol
    };
    
  } catch (error) {
    logger.error(`Error checking fill timeout for order ${orderIdStr}:`, {
      orderId: orderIdStr,
      error: error.message,
      stack: error.stack,
      source: 'execution-service'
    });
    return {
      timedOut: false,
      timeoutSeconds: null,
      ageSeconds: null,
      error: error.message
    };
  }
}

/**
 * Cancel timed-out order
 * @param {string|number} orderId - Order ID
 * @param {Object} timeoutInfo - Timeout information
 * @returns {Promise<boolean>} True if cancelled successfully
 */
async function cancelTimedOutOrder(orderId, timeoutInfo) {
  const orderIdStr = orderId.toString();
  
  try {
    logger.warn(`Cancelling timed-out order ${orderIdStr}`, {
      orderId: orderIdStr,
      symbol: timeoutInfo.symbol,
      orderType: timeoutInfo.orderType,
      ageSeconds: timeoutInfo.ageSeconds,
      timeoutSeconds: timeoutInfo.timeoutSeconds,
      source: 'execution-service'
    });
    
    // Cancel order via IBKR (this also updates database status)
    await cancelOrder(orderIdStr);
    
    // Log timeout event
    await logTimeoutEvent({
      orderId: orderIdStr,
      symbol: timeoutInfo.symbol,
      orderType: timeoutInfo.orderType,
      ageSeconds: timeoutInfo.ageSeconds,
      timeoutSeconds: timeoutInfo.timeoutSeconds,
      reason: 'FILL_TIMEOUT'
    });
    
    // Send alert
    await sendTimeoutAlert({
      orderId: orderIdStr,
      symbol: timeoutInfo.symbol,
      orderType: timeoutInfo.orderType,
      ageSeconds: timeoutInfo.ageSeconds,
      timeoutSeconds: timeoutInfo.timeoutSeconds
    });
    
    logger.info(`Timed-out order ${orderIdStr} cancelled successfully`, {
      orderId: orderIdStr,
      source: 'execution-service'
    });
    
    return true;
    
  } catch (error) {
    logger.error(`Error cancelling timed-out order ${orderIdStr}:`, {
      orderId: orderIdStr,
      error: error.message,
      stack: error.stack,
      source: 'execution-service'
    });
    
    // Still update database status even if IBKR cancellation fails
    // This ensures we don't keep checking the same timed-out order
    try {
      await pool.query(
        `UPDATE ibkr_orders 
         SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP 
         WHERE order_id = $1`,
        [orderIdStr]
      );
      
      logger.info(`Updated order ${orderIdStr} status to CANCELLED after cancellation failure`, {
        orderId: orderIdStr,
        source: 'execution-service'
      });
    } catch (dbError) {
      logger.error(`Error updating order status after cancellation failure:`, {
        orderId: orderIdStr,
        error: dbError.message,
        source: 'execution-service'
      });
    }
    
    return false;
  }
}

/**
 * Log timeout event
 * @param {Object} timeoutData - Timeout event data
 */
async function logTimeoutEvent(timeoutData) {
  try {
    const {
      orderId,
      symbol,
      orderType,
      ageSeconds,
      timeoutSeconds,
      reason
    } = timeoutData;
    
    // Log to database (if execution_errors table exists, or use ibkr_orders notes)
    // For now, we'll log to Redis and database notes
    const timeoutLog = {
      orderId,
      symbol,
      orderType,
      ageSeconds,
      timeoutSeconds,
      reason,
      timestamp: Date.now()
    };
    
    // Cache timeout log in Redis
    const cacheKey = `execution:timeout-log:${orderId}`;
    await redis.setex(cacheKey, 86400, JSON.stringify(timeoutLog)); // 24 hour cache
    
    logger.warn('Fill timeout event logged', {
      orderId,
      symbol,
      orderType,
      ageSeconds,
      timeoutSeconds,
      reason,
      source: 'execution-service'
    });
    
  } catch (error) {
    logger.error('Error logging timeout event:', {
      timeoutData,
      error: error.message,
      source: 'execution-service'
    });
  }
}

/**
 * Send timeout alert
 * @param {Object} timeoutData - Timeout data
 */
async function sendTimeoutAlert(timeoutData) {
  try {
    const {
      orderId,
      symbol,
      orderType,
      ageSeconds,
      timeoutSeconds
    } = timeoutData;
    
    const timeoutMessage = `ORDER TIMEOUT: ${symbol} ${orderType} order ${orderId} cancelled after ${ageSeconds}s (timeout: ${timeoutSeconds}s)`;
    
    // Send email alert
    try {
      const { sendAlert } = require('../../utils/alerting');
      await sendAlert({
        type: 'order-timeout',
        category: 'trading',
        severity: 'warning',
        title: 'Order Fill Timeout',
        message: timeoutMessage,
        source: 'execution-service-fill-timeout',
        context_data: {
          orderId,
          symbol,
          orderType,
          ageSeconds,
          timeoutSeconds
        }
      });
    } catch (error) {
      logger.warn('Failed to send timeout email alert:', {
        orderId,
        error: error.message,
        source: 'execution-service'
      });
    }
    
    logger.warn('Timeout alert sent', {
      orderId,
      symbol,
      source: 'execution-service'
    });
    
  } catch (error) {
    logger.error('Error sending timeout alert:', {
      timeoutData,
      error: error.message,
      source: 'execution-service'
    });
  }
}

/**
 * Check all pending orders for timeout
 * Scans database for pending/partially filled orders and checks for timeout
 * @returns {Promise<Object>} Check results: { checked: number, timedOut: number, cancelled: number }
 */
async function checkAllPendingOrders() {
  try {
    const config = loadConfig();
    const timeoutConfig = config.fillTimeout || {};
    
    if (!timeoutConfig.enabled) {
      return {
        checked: 0,
        timedOut: 0,
        cancelled: 0,
        reason: 'TIMEOUT_DISABLED'
      };
    }
    
    // Get lock to prevent concurrent checks
    const lockKey = `${TIMEOUT_CHECK_KEY_PREFIX}checking`;
    const lockAcquired = await redis.set(lockKey, '1', 'NX', 'EX', TIMEOUT_CHECK_TTL_SECONDS);
    
    if (!lockAcquired) {
      logger.debug('Timeout check already in progress, skipping', {
        source: 'execution-service'
      });
      return {
        checked: 0,
        timedOut: 0,
        cancelled: 0,
        reason: 'CHECK_IN_PROGRESS'
      };
    }
    
    try {
      // Get all pending/partially filled orders
      const query = `
        SELECT order_id, symbol, order_type, status, created_at, filled_quantity, quantity
        FROM ibkr_orders
        WHERE status IN ('PENDING', 'PARTIALLY_FILLED')
        AND created_at IS NOT NULL
        ORDER BY created_at ASC
      `;
      
      const result = await pool.query(query);
      const orders = result.rows;
      
      logger.debug(`Checking ${orders.length} pending orders for timeout`, {
        orderCount: orders.length,
        source: 'execution-service'
      });
      
      let checked = 0;
      let timedOut = 0;
      let cancelled = 0;
      
      // Check each order
      for (const order of orders) {
        checked++;
        
        const timeoutCheck = await checkFillTimeout(order.order_id);
        
        if (timeoutCheck.timedOut) {
          timedOut++;
          
          // Cancel timed-out order
          const cancelledSuccessfully = await cancelTimedOutOrder(order.order_id, timeoutCheck);
          
          if (cancelledSuccessfully) {
            cancelled++;
          }
        }
      }
      
      logger.info('Timeout check completed', {
        checked,
        timedOut,
        cancelled,
        source: 'execution-service'
      });
      
      return {
        checked,
        timedOut,
        cancelled,
        timestamp: Date.now()
      };
      
    } finally {
      // Release lock
      await redis.del(lockKey);
    }
    
  } catch (error) {
    logger.error('Error checking all pending orders for timeout:', {
      error: error.message,
      stack: error.stack,
      source: 'execution-service'
    });
    
    return {
      checked: 0,
      timedOut: 0,
      cancelled: 0,
      error: error.message
    };
  }
}

/**
 * Start periodic timeout monitoring
 * Runs timeout checks at configured interval
 */
function startTimeoutMonitoring() {
  if (isMonitoring) {
    logger.warn('Timeout monitoring already started', {
      source: 'execution-service'
    });
    return;
  }
  
  const config = loadConfig();
  const timeoutConfig = config.fillTimeout || {};
  
  if (!timeoutConfig.enabled) {
    logger.info('Fill timeout monitoring disabled in configuration', {
      source: 'execution-service'
    });
    return;
  }
  
  const checkInterval = timeoutConfig.checkIntervalSeconds || 30;
  const checkIntervalMs = checkInterval * 1000;
  
  logger.info(`Starting fill timeout monitoring (check interval: ${checkInterval}s)`, {
    checkIntervalSeconds: checkInterval,
    source: 'execution-service'
  });
  
  // Run initial check
  checkAllPendingOrders().catch(error => {
    logger.error('Error in initial timeout check:', {
      error: error.message,
      source: 'execution-service'
    });
  });
  
  // Set up periodic checks
  timeoutMonitorInterval = setInterval(() => {
    checkAllPendingOrders().catch(error => {
      logger.error('Error in periodic timeout check:', {
        error: error.message,
        source: 'execution-service'
      });
    });
  }, checkIntervalMs);
  
  isMonitoring = true;
  
  logger.info('Fill timeout monitoring started', {
    checkIntervalSeconds: checkInterval,
    source: 'execution-service'
  });
}

/**
 * Stop periodic timeout monitoring
 */
function stopTimeoutMonitoring() {
  if (!isMonitoring) {
    return;
  }
  
  if (timeoutMonitorInterval) {
    clearInterval(timeoutMonitorInterval);
    timeoutMonitorInterval = null;
  }
  
  isMonitoring = false;
  
  logger.info('Fill timeout monitoring stopped', {
    source: 'execution-service'
  });
}

/**
 * Get timeout monitoring status
 * @returns {Object} Monitoring status
 */
function getMonitoringStatus() {
  return {
    isMonitoring,
    checkIntervalSeconds: isMonitoring ? (loadConfig().fillTimeout?.checkIntervalSeconds || 30) : null
  };
}

module.exports = {
  checkFillTimeout,
  cancelTimedOutOrder,
  checkAllPendingOrders,
  startTimeoutMonitoring,
  stopTimeoutMonitoring,
  getMonitoringStatus,
  logTimeoutEvent,
  sendTimeoutAlert,
  getTimeoutForOrderType
};

