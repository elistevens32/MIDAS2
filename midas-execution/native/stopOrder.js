/**
 * Stop Order Placement
 * Phase 3.3: Native IBKR Stop Order Execution
 * 
 * Places stop loss orders and handles stop order modifications.
 * 
 * ⚠️ CRITICAL FIX #3: Move stop to breakeven function
 * Without this, profitable trades remain exposed to initial stop-loss level,
 * giving back all profits on reversals.
 */

const { Orders, OrderType } = require('@stoqey/ibkr');
const { logger } = require('../../utils/logger');
const { getFuturesContract } = require('../../ibkr/contracts');
const pool = require('../../config/dbConfig');
const fs = require('fs');
const path = require('path');

const ordersManager = Orders.Instance;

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

/**
 * Get order from database
 * Retrieves order details from ibkr_orders table
 * 
 * @param {string|number} orderId - Order ID
 * @returns {Promise<Object|null>} Order object or null if not found
 */
async function getOrder(orderId) {
  try {
    const result = await pool.query(
      `SELECT * FROM ibkr_orders WHERE order_id = $1`,
      [orderId.toString()]
    );

    if (result.rows.length === 0) {
      return null;
    }

    const order = result.rows[0];
    return {
      orderId: order.order_id,
      strategyId: order.strategy_id,
      symbol: order.symbol,
      direction: order.direction,
      quantity: order.quantity,
      entryPrice: order.entry_price,
      stopPrice: order.stop_price,
      targetPrice: order.target_price,
      orderType: order.order_type,
      status: order.status,
      filledQuantity: order.filled_quantity,
      filledPrice: order.filled_price
    };
  } catch (error) {
    logger.error(`Error getting order ${orderId} from database:`, {
      orderId,
      error: error.message
    });
    throw error;
  }
}

/**
 * Place stop order
 * 
 * Places a stop loss order (STP order type).
 * Used for standalone stop orders or modifying existing positions.
 * 
 * @param {Object} orderIntent - OrderIntent object from Trade Manager
 * @param {Object} options - Optional parameters
 * @param {number} options.stopPrice - Override stop price (defaults to orderIntent.stop)
 * @param {number} options.quantity - Override quantity (defaults to orderIntent.quantity)
 * @param {string} options.parentId - Parent order ID (for bracket orders)
 * @returns {Promise<Object>} Order placement result: { success: boolean, orderId: string, ... }
 */
async function placeStopOrder(orderIntent, options = {}) {
  const startTime = Date.now();

  try {
    const config = loadConfig();

    // Validate OrderIntent has required fields
    if (!orderIntent.symbol || !orderIntent.direction || !orderIntent.quantity) {
      throw new Error('OrderIntent missing required fields for stop order');
    }

    // Use override price/quantity if provided, otherwise use OrderIntent values
    const stopPrice = options.stopPrice !== undefined ? options.stopPrice : orderIntent.stop;
    const quantity = options.quantity !== undefined ? options.quantity : orderIntent.quantity;
    const parentId = options.parentId;

    if (!stopPrice || stopPrice <= 0) {
      throw new Error('Stop price is required and must be positive');
    }

    if (!quantity || quantity <= 0) {
      throw new Error('Quantity is required and must be positive');
    }

    // Resolve contract
    const contract = await getFuturesContract(orderIntent.symbol);

    // For stop orders, action is opposite of position direction
    // If direction is 'long', stop order is 'SELL' to exit
    // If direction is 'short', stop order is 'BUY' to exit
    const action = orderIntent.direction === 'long' ? 'SELL' : 'BUY';

    logger.info('Placing stop order', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: quantity,
      stopPrice: stopPrice,
      parentId: parentId || 'none'
    });

    // Create stop order
    const stopOrder = {
      orderType: OrderType.STOP, // Stop order (not market)
      action: action,
      totalQuantity: quantity,
      auxPrice: stopPrice, // Stop price
      transmit: parentId ? false : true, // If parent exists, don't transmit yet (parent will transmit)
      outsideRth: false, // No after-hours trading
      tif: 'DAY' // Day order
    };

    // Set parentId if provided (for bracket orders)
    if (parentId) {
      stopOrder.parentId = parentId;
    }

    // Place stop order
    const placedOrder = await ordersManager.placeOrder(contract, stopOrder);

    const duration = Date.now() - startTime;

    logger.info('Stop order placed successfully', {
      orderId: placedOrder.orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: quantity,
      stopPrice: stopPrice,
      parentId: parentId || 'none',
      duration
    });

    return {
      success: true,
      orderId: placedOrder.orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: quantity,
      stopPrice: stopPrice,
      orderType: 'STOP',
      status: 'PENDING',
      parentId: parentId || null,
      duration
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error placing stop order', {
      orderIntent: {
        strategyId: orderIntent?.strategyId,
        symbol: orderIntent?.symbol,
        direction: orderIntent?.direction
      },
      options,
      error: error.message,
      stack: error.stack,
      duration
    });
    throw error;
  }
}

/**
 * Modify stop order
 * 
 * Modifies an existing stop order (e.g., change stop price).
 * 
 * @param {string} orderId - Order ID to modify
 * @param {Object} modifications - Modifications to apply
 * @param {number} modifications.stopPrice - New stop price (required)
 * @param {string} modifications.symbol - Symbol (required for contract resolution)
 * @returns {Promise<Object>} Modification result
 */
async function modifyStopOrder(orderId, modifications) {
  const startTime = Date.now();

  try {
    if (!orderId) {
      throw new Error('Order ID is required for modification');
    }

    if (!modifications || !modifications.stopPrice) {
      throw new Error('Stop price modification is required');
    }

    if (!modifications.symbol) {
      throw new Error('Symbol is required for contract resolution');
    }

    // Resolve contract
    const contract = await getFuturesContract(modifications.symbol);

    logger.info('Modifying stop order', {
      orderId,
      symbol: modifications.symbol,
      newStopPrice: modifications.stopPrice
    });

    // Get existing order to determine action and quantity
    const existingOrder = await getOrder(orderId);
    if (!existingOrder) {
      throw new Error(`Order ${orderId} not found`);
    }

    // Build modified order object
    const modifiedOrder = {
      orderId: orderId,
      orderType: OrderType.STOP, // Ensure it's still a stop order
      action: existingOrder.direction === 'long' ? 'SELL' : 'BUY', // Opposite of position direction
      totalQuantity: modifications.quantity || existingOrder.quantity,
      auxPrice: modifications.stopPrice, // New stop price
      transmit: true // Transmit modification immediately
    };

    // Modify order via IBKR API
    const result = await ordersManager.modifyOrder(contract, modifiedOrder);

    // Update order in database
    await pool.query(
      `UPDATE ibkr_orders 
       SET stop_price = $1, updated_at = CURRENT_TIMESTAMP 
       WHERE order_id = $2`,
      [modifications.stopPrice, orderId.toString()]
    );

    const duration = Date.now() - startTime;

    logger.info('Stop order modified successfully', {
      orderId,
      symbol: modifications.symbol,
      oldStopPrice: existingOrder.stopPrice,
      newStopPrice: modifications.stopPrice,
      duration
    });

    return {
      success: true,
      orderId: result.orderId || orderId,
      oldStopPrice: existingOrder.stopPrice,
      newStopPrice: modifications.stopPrice,
      duration
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error modifying stop order', {
      orderId,
      modifications,
      error: error.message,
      stack: error.stack,
      duration
    });
    throw error;
  }
}

/**
 * Move stop to breakeven
 * TIER-1 SHOWSTOPPER FIX #3
 * 
 * Modifies existing Stop (STP) order to breakeven price when position is profitable.
 * Prevents giving back profits on reversals.
 * 
 * **Why:** Without this, profitable trades remain exposed to initial stop-loss level,
 * giving back all profits on reversals.
 * 
 * @param {string|number} orderId - Stop order ID to modify
 * @param {number} triggerPrice - Current market price (trigger for breakeven move)
 * @returns {Promise<Object>} Modification result
 */
async function moveStopToBreakeven(orderId, triggerPrice) {
  const startTime = Date.now();

  try {
    if (!orderId) {
      throw new Error('Order ID is required');
    }

    if (!triggerPrice || triggerPrice <= 0) {
      throw new Error('Trigger price is required and must be positive');
    }

    // Get order details from database
    const order = await getOrder(orderId);
    if (!order) {
      throw new Error(`Order ${orderId} not found`);
    }

    if (order.orderType !== 'STOP' && order.orderType !== 'STP') {
      throw new Error(`Order ${orderId} is not a stop order (type: ${order.orderType})`);
    }

    // Calculate breakeven price (entry price for both long and short)
    // For long: breakeven = entry price (exit at entry = no loss)
    // For short: breakeven = entry price (exit at entry = no loss)
    // If entry price not stored in stop order, try to get from parent order or position
    let breakevenPrice = order.entryPrice;

    // If stop order doesn't have entry price (e.g., child order), try to get from filled price
    // or from position entry price
    if (!breakevenPrice || breakevenPrice <= 0) {
      // Try to get from filled price if available (for child orders)
      if (order.filledPrice && order.filledPrice > 0) {
        breakevenPrice = order.filledPrice;
      } else {
        // Try to get from position entry price via database
        try {
          const positionResult = await pool.query(
            `SELECT entry_price FROM positions 
             WHERE symbol = $1 AND direction = $2 AND status = 'OPEN'
             ORDER BY created_at DESC LIMIT 1`,
            [order.symbol, order.direction]
          );
          if (positionResult.rows.length > 0 && positionResult.rows[0].entry_price) {
            breakevenPrice = parseFloat(positionResult.rows[0].entry_price);
          }
        } catch (error) {
          logger.warn('Could not get entry price from position', { orderId, error: error.message });
        }
      }
    }

    if (!breakevenPrice || breakevenPrice <= 0) {
      throw new Error(`Order ${orderId} missing entry price for breakeven calculation. Entry price must be available from order, filled price, or position.`);
    }

    // Resolve contract
    const contract = await getFuturesContract(order.symbol);

    logger.info('Moving stop to breakeven', {
      orderId,
      symbol: order.symbol,
      direction: order.direction,
      oldStopPrice: order.stopPrice,
      breakevenPrice,
      triggerPrice
    });

    // Modify existing Stop (STP) order to breakeven price
    const modifiedOrder = {
      orderId: orderId,
      orderType: OrderType.STOP,
      action: order.direction === 'long' ? 'SELL' : 'BUY',
      totalQuantity: order.quantity,
      auxPrice: breakevenPrice, // Stop price = breakeven
      transmit: true
    };

    // Place modified order via IBKR API
    const result = await ordersManager.modifyOrder(contract, modifiedOrder);

    // Update order in database
    await pool.query(
      `UPDATE ibkr_orders 
       SET stop_price = $1, updated_at = CURRENT_TIMESTAMP 
       WHERE order_id = $2`,
      [breakevenPrice, orderId.toString()]
    );

    const duration = Date.now() - startTime;

    logger.info('Stop moved to breakeven successfully', {
      orderId,
      symbol: order.symbol,
      oldStopPrice: order.stopPrice,
      newStopPrice: breakevenPrice,
      triggerPrice,
      duration
    });

    return {
      success: true,
      orderId: result.orderId || orderId,
      oldStopPrice: order.stopPrice,
      newStopPrice: breakevenPrice,
      triggerPrice,
      modificationReason: 'BREAKEVEN',
      duration
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error moving stop to breakeven', {
      orderId,
      triggerPrice,
      error: error.message,
      stack: error.stack,
      duration
    });
    throw error;
  }
}

/**
 * Cancel stop order
 * 
 * Cancels an existing stop order.
 * 
 * @param {string} orderId - Order ID to cancel
 * @param {string} symbol - Symbol (required for contract resolution)
 * @returns {Promise<Object>} Cancellation result
 */
async function cancelStopOrder(orderId, symbol) {
  const startTime = Date.now();

  try {
    if (!orderId) {
      throw new Error('Order ID is required for cancellation');
    }

    if (!symbol) {
      throw new Error('Symbol is required for contract resolution');
    }

    logger.info('Cancelling stop order', {
      orderId,
      symbol
    });

    // Cancel order via IBKR API
    await ordersManager.cancelOrder(orderId);

    // Update order status in database
    await pool.query(
      `UPDATE ibkr_orders 
       SET status = 'CANCELLED', updated_at = CURRENT_TIMESTAMP 
       WHERE order_id = $1`,
      [orderId.toString()]
    );

    const duration = Date.now() - startTime;

    logger.info('Stop order cancelled successfully', {
      orderId,
      symbol,
      duration
    });

    return {
      success: true,
      orderId,
      symbol,
      cancelled: true,
      duration
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error cancelling stop order', {
      orderId,
      symbol,
      error: error.message,
      stack: error.stack,
      duration
    });
    throw error;
  }
}

module.exports = {
  placeStopOrder,
  modifyStopOrder,
  moveStopToBreakeven,
  cancelStopOrder,
  getOrder
};

