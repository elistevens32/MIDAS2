/**
 * Limit Order Placement
 * Phase 3.2: Native IBKR Limit Order Execution
 * 
 * Places simple limit orders (not bracket orders).
 * Handles order modifications and cancellations.
 * 
 * ⚠️ CRITICAL: Never use market orders - always LIMIT orders
 */

const { Orders, OrderType } = require('@stoqey/ibkr');
const { logger } = require('../../utils/logger');
const { getFuturesContract } = require('../../ibkr/contracts');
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
 * Place limit order
 * 
 * Places a simple limit order (no children, no bracket).
 * Used for simple entry or exit orders.
 * 
 * @param {Object} orderIntent - OrderIntent object from Trade Manager
 * @param {Object} options - Optional parameters
 * @param {number} options.limitPrice - Override limit price (defaults to orderIntent.entry)
 * @param {number} options.quantity - Override quantity (defaults to orderIntent.quantity)
 * @returns {Promise<Object>} Order placement result: { success: boolean, orderId: string, ... }
 */
async function placeLimitOrder(orderIntent, options = {}) {
  const startTime = Date.now();

  try {
    const config = loadConfig();

    // Validate OrderIntent has required fields
    if (!orderIntent.symbol || !orderIntent.direction || !orderIntent.quantity) {
      throw new Error('OrderIntent missing required fields for limit order');
    }

    // Use override price/quantity if provided, otherwise use OrderIntent values
    const limitPrice = options.limitPrice !== undefined ? options.limitPrice : orderIntent.entry;
    const quantity = options.quantity !== undefined ? options.quantity : orderIntent.quantity;

    if (!limitPrice || limitPrice <= 0) {
      throw new Error('Limit price is required and must be positive');
    }

    if (!quantity || quantity <= 0) {
      throw new Error('Quantity is required and must be positive');
    }

    // Resolve contract
    const contract = await getFuturesContract(orderIntent.symbol);

    const action = orderIntent.direction === 'long' ? 'BUY' : 'SELL';

    logger.info('Placing limit order', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: quantity,
      limitPrice: limitPrice
    });

    // Create limit order
    const limitOrder = {
      orderType: OrderType.LIMIT, // Never MARKET - always LIMIT
      action: action,
      totalQuantity: quantity,
      lmtPrice: limitPrice,
      transmit: true, // Transmit immediately
      outsideRth: false, // No after-hours trading
      tif: 'DAY' // Day order
    };

    // Place limit order
    const placedOrder = await ordersManager.placeOrder(contract, limitOrder);

    const duration = Date.now() - startTime;

    logger.info('Limit order placed successfully', {
      orderId: placedOrder.orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: quantity,
      limitPrice: limitPrice,
      duration
    });

    return {
      success: true,
      orderId: placedOrder.orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: quantity,
      limitPrice: limitPrice,
      orderType: 'LIMIT',
      status: 'PENDING',
      duration
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error placing limit order', {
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
 * Modify limit order
 * 
 * Modifies an existing limit order (e.g., change price or quantity).
 * 
 * @param {string} orderId - Order ID to modify
 * @param {Object} modifications - Modifications to apply
 * @param {number} modifications.limitPrice - New limit price (optional)
 * @param {number} modifications.quantity - New quantity (optional)
 * @param {string} modifications.symbol - Symbol (required for contract resolution)
 * @returns {Promise<Object>} Modification result
 */
async function modifyLimitOrder(orderId, modifications) {
  const startTime = Date.now();

  try {
    if (!orderId) {
      throw new Error('Order ID is required for modification');
    }

    if (!modifications || (!modifications.limitPrice && !modifications.quantity)) {
      throw new Error('At least one modification (limitPrice or quantity) is required');
    }

    if (!modifications.symbol) {
      throw new Error('Symbol is required for contract resolution');
    }

    // Resolve contract
    const contract = await getFuturesContract(modifications.symbol);

    logger.info('Modifying limit order', {
      orderId,
      symbol: modifications.symbol,
      modifications
    });

    // Build modified order object
    const modifiedOrder = {
      orderId: orderId
    };

    if (modifications.limitPrice !== undefined) {
      modifiedOrder.lmtPrice = modifications.limitPrice;
      modifiedOrder.orderType = OrderType.LIMIT; // Ensure it's still a limit order
    }

    if (modifications.quantity !== undefined) {
      modifiedOrder.totalQuantity = modifications.quantity;
    }

    modifiedOrder.transmit = true; // Transmit modification immediately

    // Modify order via IBKR API
    const result = await ordersManager.modifyOrder(contract, modifiedOrder);

    const duration = Date.now() - startTime;

    logger.info('Limit order modified successfully', {
      orderId,
      symbol: modifications.symbol,
      modifications,
      duration
    });

    return {
      success: true,
      orderId: result.orderId || orderId,
      modifications,
      duration
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error modifying limit order', {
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
 * Cancel limit order
 * 
 * Cancels an existing limit order.
 * 
 * @param {string} orderId - Order ID to cancel
 * @param {string} symbol - Symbol (required for contract resolution)
 * @returns {Promise<Object>} Cancellation result
 */
async function cancelLimitOrder(orderId, symbol) {
  const startTime = Date.now();

  try {
    if (!orderId) {
      throw new Error('Order ID is required for cancellation');
    }

    if (!symbol) {
      throw new Error('Symbol is required for contract resolution');
    }

    // Resolve contract
    const contract = await getFuturesContract(symbol);

    logger.info('Cancelling limit order', {
      orderId,
      symbol
    });

    // Cancel order via IBKR API
    // Note: @stoqey/ibkr cancelOrder may only need orderId, but contract is safer
    await ordersManager.cancelOrder(orderId);

    const duration = Date.now() - startTime;

    logger.info('Limit order cancelled successfully', {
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
    logger.error('Error cancelling limit order', {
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
  placeLimitOrder,
  modifyLimitOrder,
  cancelLimitOrder
};

