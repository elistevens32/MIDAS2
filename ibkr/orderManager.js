/**
 * Order Manager Module
 * Phase 3: Signal Worker & Order Execution
 * 
 * Manages order operations: cancellation, status tracking, history storage
 */

const { Orders, IBKREvents, IBKREVENTS } = require('@stoqey/ibkr');
const { logger } = require('../utils/logger');
const pool = require('../config/dbConfig');
const redis = require('../config/redisConfig');

const ordersManager = Orders.Instance;

/**
 * Cancel a specific order
 * @param {string|number} orderId - Order ID to cancel
 * @returns {Promise<boolean>} True if cancellation successful
 */
const cancelOrder = async (orderId) => {
  try {
    await ordersManager.cancelOrder(orderId);
    logger.info('Order cancelled', { orderId });
    
    // Update order status in database
    await updateOrderStatus(orderId, 'CANCELLED');
    
    return true;
  } catch (error) {
    logger.error('Error cancelling order', { orderId, error: error.message });
    throw error;
  }
};

/**
 * Cancel all orders
 * @returns {Promise<boolean>} True if cancellation successful
 */
const cancelAllOrders = async () => {
  try {
    await ordersManager.cancelAllOrders();
    logger.info('All orders cancelled');
    
    // Update all pending orders in database
    await pool.query(`
      UPDATE ibkr_orders 
      SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP 
      WHERE status = 'PENDING'
    `);
    
    return true;
  } catch (error) {
    logger.error('Error cancelling all orders', { error: error.message });
    throw error;
  }
};

/**
 * Get order status
 * @param {string|number} orderId - Order ID
 * @returns {Promise<Object|null>} Order object or null if not found
 */
const getOrderStatus = async (orderId) => {
  try {
    const orders = ordersManager.orders || [];
    const order = orders.find(o => o.orderId === orderId);
    return order || null;
  } catch (error) {
    logger.error('Error getting order status', { orderId, error: error.message });
    return null;
  }
};

/**
 * Get all orders
 * @returns {Array} Array of all orders
 */
const getAllOrders = () => {
  try {
    return ordersManager.orders || [];
  } catch (error) {
    logger.error('Error getting all orders', { error: error.message });
    return [];
  }
};

/**
 * Log order placement to database
 * @param {Object} orderData - Order data to log
 */
const logOrderPlacement = async (orderData) => {
  try {
    const query = `
      INSERT INTO ibkr_orders (
        order_id, strategy_id, run_id, signal_id, symbol, direction, 
        quantity, entry_price, stop_price, target_price, order_type, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
      ON CONFLICT (order_id) DO UPDATE SET
        status = EXCLUDED.status,
        updated_at = CURRENT_TIMESTAMP
    `;
    
    await pool.query(query, [
      orderData.orderId.toString(),
      orderData.strategyId || null,
      orderData.runId || null,
      orderData.signalId || null,
      orderData.symbol,
      orderData.direction,
      orderData.quantity,
      orderData.entryPrice || null,
      orderData.stopPrice || null,
      orderData.targetPrice || null,
      orderData.orderType,
      orderData.status
    ]);
  } catch (error) {
    logger.error('Error logging order placement', {
      orderId: orderData.orderId,
      error: error.message
    });
    // Don't throw - logging failure shouldn't block order placement
  }
};

/**
 * Update order status in database
 * @param {string|number} orderId - Order ID
 * @param {string} status - New status
 * @param {Object} updateData - Additional data to update (filledQuantity, filledPrice, etc.)
 */
const updateOrderStatus = async (orderId, status, updateData = {}) => {
  try {
    const updates = ['status = $2', 'updated_at = CURRENT_TIMESTAMP'];
    const values = [orderId.toString(), status];
    let paramIndex = 3;
    
    if (updateData.filledQuantity !== undefined) {
      updates.push(`filled_quantity = $${paramIndex}`);
      values.push(updateData.filledQuantity);
      paramIndex++;
    }
    
    if (updateData.filledPrice !== undefined) {
      updates.push(`filled_price = $${paramIndex}`);
      values.push(updateData.filledPrice);
      paramIndex++;
    }
    
    const query = `
      UPDATE ibkr_orders 
      SET ${updates.join(', ')}
      WHERE order_id = $1
    `;
    
    await pool.query(query, values);
  } catch (error) {
    logger.error('Error updating order status', {
      orderId,
      status,
      error: error.message
    });
  }
};

/**
 * Setup order event listeners
 * Subscribes to IBKR order events and updates database
 */
const setupOrderEventListeners = () => {
  try {
    const ibkrEvents = IBKREvents.Instance;
    
    // Listen for order fills
    ibkrEvents.on(IBKREVENTS.IBKR_SAVE_TRADE, async (trade) => {
      try {
        logger.info('Order filled', {
          orderId: trade.orderId,
          symbol: trade.symbol,
          quantity: trade.quantity,
          price: trade.price,
          status: trade.status
        });
        
        // Update order status in database
        await updateOrderStatus(trade.orderId, 'FILLED', {
          filledQuantity: trade.quantity,
          filledPrice: trade.price
        });
        
        // Cache filled order in Redis (TTL: 1 hour)
        await redis.setex(
          `ibkr:order:${trade.orderId}`,
          3600,
          JSON.stringify(trade)
        );
        
        // STRONG RECOMMENDATION #8: Send SMS on every fill
        // Most pros do this - you sleep better knowing exactly when you got filled
        const { sendSMS } = require('../utils/smsService');
        const fillMessage = `FILL: ${trade.symbol} ${trade.action} ${trade.quantity} @ ${trade.price}`;
        await sendSMS(fillMessage, { priority: 'normal' });
        
        // Also send email alert
        const { sendAlert } = require('../utils/alerting');
        await sendAlert({
          type: 'order-filled',
          category: 'trading',
          severity: 'info',
          title: 'Order Filled',
          message: fillMessage,
          source: 'order-manager',
          context_data: {
            orderId: trade.orderId,
            symbol: trade.symbol,
            quantity: trade.quantity,
            price: trade.price
          }
        });
        
      } catch (error) {
        logger.error('Error handling order fill event', {
          orderId: trade.orderId,
          error: error.message
        });
      }
    });
    
    // Listen for order cancellations
    ibkrEvents.on(IBKREVENTS.ORDER_CANCELLED, async (order) => {
      try {
        logger.info('Order cancelled', {
          orderId: order.orderId,
          symbol: order.symbol
        });
        
        await updateOrderStatus(order.orderId, 'CANCELLED');
      } catch (error) {
        logger.error('Error handling order cancellation event', {
          orderId: order.orderId,
          error: error.message
        });
      }
    });
    
    logger.info('Order event listeners setup complete');
  } catch (error) {
    logger.error('Error setting up order event listeners', { error: error.message });
  }
};

module.exports = {
  cancelOrder,
  cancelAllOrders,
  getOrderStatus,
  getAllOrders,
  logOrderPlacement,
  updateOrderStatus,
  setupOrderEventListeners
};

