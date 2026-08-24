/**
 * Bracket Order Placement
 * Phase 3.1: Native IBKR Bracket Order Execution
 * 
 * Implements MUST-DO #1 pattern for bracket order placement:
 * - Place parent LIMIT order FIRST (no children)
 * - Wait for ORDER_FILLED event
 * - Place STP + LMT children immediately after fill
 * 
 * ⚠️ CRITICAL: NEVER place bracket as parent+children at the same time
 * This is the #1 killer - parent never fills, children never attach (IBKR bug 2023-2025)
 * 
 * ⚠️ TIER-1 SHOWSTOPPER FIX #1: Redis lock prevents duplicate child orders on fast fills
 */

const { Orders, OrderType, IBKREvents, IBKREVENTS } = require('@stoqey/ibkr');
const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const { getFuturesContract } = require('../../ibkr/contracts');
const fs = require('fs');
const path = require('path');

const ordersManager = Orders.Instance;
const ibkrEvents = IBKREvents.Instance;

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
 * Place bracket order
 * 
 * Implements MUST-DO #1 pattern:
 * 1. Place parent LIMIT order FIRST (no children attached)
 * 2. Wait for ORDER_FILLED event
 * 3. Place STP + LMT children immediately after fill (with Redis lock)
 * 
 * @param {Object} orderIntent - OrderIntent object from Trade Manager
 * @returns {Promise<Object>} Order placement result: { success: boolean, parentOrderId: string, ... }
 */
async function placeBracketOrder(orderIntent) {
  const startTime = Date.now();

  try {
    const config = loadConfig();
    const bracketConfig = config.bracketOrders || {};
    const lockConfig = bracketConfig.raceConditionLock || {};

    // Validate OrderIntent has required fields
    if (!orderIntent.symbol || !orderIntent.direction || !orderIntent.quantity || 
        !orderIntent.entry || !orderIntent.stop) {
      throw new Error('OrderIntent missing required fields for bracket order');
    }

    // Resolve contract
    const contract = await getFuturesContract(orderIntent.symbol);

    const action = orderIntent.direction === 'long' ? 'BUY' : 'SELL';
    const quantity = orderIntent.quantity;

    logger.info('Placing bracket order - parent first (no children)', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: quantity,
      entry: orderIntent.entry,
      stop: orderIntent.stop,
      target: orderIntent.target
    });

    // ⚠️ MUST-DO #1: Parent order (entry limit order) - NO CHILDREN YET
    const parentOrder = {
      orderType: OrderType.LIMIT, // Never MARKET - always LIMIT
      action: action,
      totalQuantity: quantity,
      lmtPrice: orderIntent.entry,
      transmit: true, // ⚠️ CRITICAL: Parent transmits immediately, no children attached
      outsideRth: false, // No after-hours trading
      tif: 'DAY' // Day order
    };

    // Place parent order FIRST (without any children)
    const placedParentOrder = await ordersManager.placeOrder(contract, parentOrder);

    logger.info('Parent order placed (no children yet)', {
      parentOrderId: placedParentOrder.orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      quantity: quantity,
      entry: orderIntent.entry,
      direction: orderIntent.direction
    });

    // ⚠️ CRITICAL: Wait for parent to fill, THEN place children
    // Set up ORDER_FILLED event handler
    let childrenPlaced = false;
    let timeout = null;
    let eventHandler = null;

    const placeChildrenOrders = async (trade) => {
      // Check if this is our parent order that just filled
      if (trade.orderId === placedParentOrder.orderId && trade.status === 'Filled') {
        // ⚠️ TIER-1 SHOWSTOPPER FIX #1: Redis lock for bracket children (EXACT CODE)
        // **Why:** Without it you will place child orders 2–5x on fast fills
        const lockKeyPrefix = lockConfig.lockKeyPrefix || 'order';
        const lockTTL = lockConfig.lockTTLSeconds || 10;
        const lockKey = `${lockKeyPrefix}:${placedParentOrder.orderId}:children`;
        
        try {
          // Try to acquire lock (NX = only if not exists, EX = expire after TTL seconds)
          const lock = await redis.set(lockKey, '1', 'NX', 'EX', lockTTL);
          
          if (!lock) {
            logger.warn(`Children already placed for parent order ${placedParentOrder.orderId}`, {
              parentOrderId: placedParentOrder.orderId,
              strategyId: orderIntent.strategyId,
              symbol: orderIntent.symbol
            });
            return; // Already placed by another event handler
          }

          // Double-check flag to prevent duplicate execution
          if (childrenPlaced) {
            logger.warn(`Children already placed flag set for ${placedParentOrder.orderId}`, {
              parentOrderId: placedParentOrder.orderId
            });
            await redis.del(lockKey); // Release lock
            return;
          }
          childrenPlaced = true;

          // Clear timeout since parent filled
          if (timeout) {
            clearTimeout(timeout);
            timeout = null;
          }

          logger.info('Parent order FILLED - placing children immediately', {
            parentOrderId: placedParentOrder.orderId,
            strategyId: orderIntent.strategyId,
            symbol: orderIntent.symbol,
            filledPrice: trade.price,
            filledQuantity: trade.quantity
          });

          // PLACE CHILDREN SAFELY (only if lock acquired)
          try {
            // Place stop loss order (STP) - always native
            const stopLossOrder = {
              orderType: OrderType.STOP, // Stop order
              action: action === 'BUY' ? 'SELL' : 'BUY', // Opposite of entry
              totalQuantity: quantity,
              auxPrice: orderIntent.stop, // Stop price
              parentId: placedParentOrder.orderId, // ⚠️ CRITICAL: Set parentId to filled parent
              transmit: false // Don't send yet
            };

            // Place stop loss order
            const placedStopLoss = await ordersManager.placeOrder(contract, stopLossOrder);

            // Check if simulated targets are enabled
            const simulatedTargetsConfig = config.executionMode?.simulatedTargets || {};
            const useSimulatedTarget = simulatedTargetsConfig.enabled !== false && orderIntent.target;

            let placedTakeProfit = null;
            let simulatedTargetResult = null;

            if (useSimulatedTarget) {
              // TIER-2 STRONGLY RECOMMENDED: Use simulated target instead of native limit order
              // Prevents exchange from seeing target prices
              const { placeSimulatedTarget } = require('../simulated/simulatedTarget');
              
              logger.info('Using simulated target instead of native limit order', {
                parentOrderId: placedParentOrder.orderId,
                strategyId: orderIntent.strategyId,
                targetPrice: orderIntent.target,
                reason: 'Prevents target price leakage to exchange'
              });

              // Place simulated target monitor
              simulatedTargetResult = await placeSimulatedTarget(
                orderIntent,
                placedParentOrder.orderId,
                trade.price // Filled entry price
              );

              // Transmit stop loss order (no take profit order to transmit)
              await ordersManager.modifyOrder(contract, {
                orderId: placedStopLoss.orderId,
                transmit: true
              });

            } else {
              // Place take profit order (LMT) - native limit order
              const takeProfitOrder = {
                orderType: OrderType.LIMIT, // Never MARKET
                action: action === 'BUY' ? 'SELL' : 'BUY', // Opposite of entry
                totalQuantity: quantity,
                lmtPrice: orderIntent.target || orderIntent.entry + (orderIntent.entry - orderIntent.stop), // Target or default
                parentId: placedParentOrder.orderId, // ⚠️ CRITICAL: Set parentId to filled parent
                transmit: true // Last child transmits (sends both children)
              };

              // Place take profit order
              placedTakeProfit = await ordersManager.placeOrder(contract, takeProfitOrder);
            }

            logger.info('Children orders placed after parent fill', {
              parentOrderId: placedParentOrder.orderId,
              strategyId: orderIntent.strategyId,
              stopLossOrderId: placedStopLoss.orderId,
              takeProfitOrderId: placedTakeProfit?.orderId || 'simulated',
              simulatedTargetId: simulatedTargetResult?.monitorId || null,
              stopPrice: orderIntent.stop,
              targetPrice: orderIntent.target,
              useSimulatedTarget
            });

            // Release lock on success
            await redis.del(lockKey);

            // Remove event listener after successful placement
            if (eventHandler) {
              ibkrEvents.off(IBKREVENTS.IBKR_SAVE_TRADE, eventHandler);
              eventHandler = null;
            }

          } catch (error) {
            // Release lock on error
            await redis.del(lockKey);
            childrenPlaced = false; // Reset flag for retry
            logger.error('Error placing children orders after parent fill', {
              parentOrderId: placedParentOrder.orderId,
              strategyId: orderIntent.strategyId,
              symbol: orderIntent.symbol,
              error: error.message,
              stack: error.stack
            });
            throw error;
          }
        } catch (error) {
          // Handle Redis errors
          logger.error('Error acquiring lock for children orders', {
            parentOrderId: placedParentOrder.orderId,
            error: error.message
          });
          // Don't throw - let it retry on next fill event if lock fails
        }
      }
    };

    // Store handler reference for cleanup
    eventHandler = placeChildrenOrders;

    // Listen for order fills (one-time handler)
    ibkrEvents.on(IBKREVENTS.IBKR_SAVE_TRADE, eventHandler);

    // Set timeout to remove handler if parent doesn't fill within reasonable time
    // Use fill timeout from config (default: 15 minutes for bracket orders)
    const fillTimeoutConfig = config.fillTimeout || {};
    const bracketTimeoutSeconds = fillTimeoutConfig.bracketOrderTimeoutSeconds || 900; // 15 minutes default
    
    timeout = setTimeout(() => {
      if (!childrenPlaced) {
        logger.warn('Parent order fill timeout - removing event handler', {
          parentOrderId: placedParentOrder.orderId,
          strategyId: orderIntent.strategyId,
          symbol: orderIntent.symbol,
          timeoutSeconds: bracketTimeoutSeconds
        });
        if (eventHandler) {
          ibkrEvents.off(IBKREVENTS.IBKR_SAVE_TRADE, eventHandler);
          eventHandler = null;
        }
      }
    }, bracketTimeoutSeconds * 1000);

    const duration = Date.now() - startTime;

    logger.info('Bracket order placement initiated', {
      parentOrderId: placedParentOrder.orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: quantity,
      entry: orderIntent.entry,
      stop: orderIntent.stop,
      target: orderIntent.target,
      duration
    });

    return {
      success: true,
      parentOrderId: placedParentOrder.orderId,
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: quantity,
      entry: orderIntent.entry,
      stop: orderIntent.stop,
      target: orderIntent.target,
      status: 'PENDING',
      childrenPlaced: false, // Will be updated when children are placed
      duration
    };

  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error placing bracket order', {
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

module.exports = {
  placeBracketOrder
};

