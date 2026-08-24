/**
 * Safe Order Placement Module
 * Phase 3: Signal Worker & Order Execution
 * 
 * Wrapper functions for placing orders with ALL safeguards
 * 
 * ⚠️ MUST-DO #1: Implements bracket order placement pattern
 * Parent order first, children orders only after parent fills
 */

const { Orders, OrderType, IBKREvents, IBKREVENTS } = require('@stoqey/ibkr');
const { RiskEngine } = require('./riskEngine');
const { logger } = require('../utils/logger');
const { getFuturesContract } = require('./contracts');
const { logOrderPlacement } = require('./orderManager');

const ordersManager = Orders.Instance;

/**
 * Place safe bracket order with ALL safeguards
 * 
 * ⚠️ MUST-DO #1: NEVER place bracket as parent+children at the same time
 * This is the #1 killer - parent never fills, children never attach (IBKR bug 2023-2025)
 * Solution: Place parent LMT only → on ORDER_FILLED event → immediately place STP + LMT children
 * 
 * @param {Object} signal - Trade signal: { strategyId, symbol, entry, stop, target, direction, quantity, runId, signalId }
 * @returns {Promise<Object>} Placed order result
 */
const placeSafeBracketOrder = async (signal) => {
  const startTime = Date.now();
  
  try {
    // ⚠️ MANDATORY: Risk Engine check (NO EXCEPTIONS)
    const riskCheck = await RiskEngine.canPlaceOrder(signal);
    if (!riskCheck.allow) {
      logger.warn('Order blocked by Risk Engine', {
        signalId: signal.signalId,
        symbol: signal.symbol,
        reason: riskCheck.reason
      });
      throw new Error(`Order blocked by Risk Engine: ${riskCheck.reason}`);
    }
    
    // Resolve contract
    const contract = await getFuturesContract(signal.symbol);
    
    const action = signal.direction === 'long' ? 'BUY' : 'SELL';
    const quantity = riskCheck.adjustedQty; // Use adjusted quantity from Risk Engine
    
    // ⚠️ TIER-2 #6: Never use market orders - always LMT for entry, STP for stop
    // ⚠️ MUST-DO #1: NEVER place bracket as parent+children at the same time
    
    // Parent order (entry limit order) - NO CHILDREN YET
    const parentOrder = {
      orderType: OrderType.LIMIT, // Never MARKET - always LIMIT
      action: action,
      totalQuantity: quantity,
      lmtPrice: signal.entry,
      transmit: true, // ⚠️ CRITICAL: Parent transmits immediately, no children attached
      outsideRth: false, // No after-hours trading
      tif: 'DAY' // Day order
    };
    
    // Place parent order FIRST (without any children)
    const placedParentOrder = await ordersManager.placeOrder(contract, parentOrder);
    
    logger.info('Parent order placed (no children yet)', {
      orderId: placedParentOrder.orderId,
      signalId: signal.signalId,
      symbol: signal.symbol,
      quantity: quantity,
      entry: signal.entry,
      direction: signal.direction
    });
    
    // Log parent order placement
    await logOrderPlacement({
      orderId: placedParentOrder.orderId,
      signalId: signal.signalId,
      strategyId: signal.strategyId,
      runId: signal.runId,
      symbol: signal.symbol,
      direction: signal.direction,
      quantity: quantity,
      entryPrice: signal.entry,
      stopPrice: signal.stop,
      targetPrice: signal.target,
      orderType: 'LIMIT',
      status: 'PENDING',
      isParent: true
    });
    
    // ⚠️ CRITICAL: Wait for parent to fill, THEN place children
    // Set up ORDER_FILLED event handler
    const ibkrEvents = IBKREvents.Instance;
    let childrenPlaced = false;
    let timeout = null;
    
    const placeChildrenOrders = async (filledOrder) => {
      // Check if this is our parent order that just filled
      if (filledOrder.orderId === placedParentOrder.orderId && filledOrder.status === 'Filled') {
        if (childrenPlaced) {
          return; // Already placed children
        }
        childrenPlaced = true;
        
        // Clear timeout since parent filled
        if (timeout) {
          clearTimeout(timeout);
          timeout = null;
        }
        
        logger.info('Parent order FILLED - placing children immediately', {
          parentOrderId: placedParentOrder.orderId,
          signalId: signal.signalId,
          symbol: signal.symbol,
          filledPrice: filledOrder.price
        });
        
        try {
          // NOW create children orders with correct parentId
          const takeProfitOrder = {
            orderType: OrderType.LIMIT, // Never MARKET
            action: action === 'BUY' ? 'SELL' : 'BUY', // Opposite of entry
            totalQuantity: quantity,
            lmtPrice: signal.target,
            parentId: placedParentOrder.orderId, // ⚠️ CRITICAL: Set parentId to filled parent
            transmit: false // Don't send yet
          };
          
          const stopLossOrder = {
            orderType: OrderType.STOP, // Stop order (not market)
            action: action === 'BUY' ? 'SELL' : 'BUY', // Opposite of entry
            totalQuantity: quantity,
            auxPrice: signal.stop, // Stop price
            parentId: placedParentOrder.orderId, // ⚠️ CRITICAL: Set parentId to filled parent
            transmit: true // This transmits both children
          };
          
          // Place children orders immediately after parent fills
          const placedTakeProfit = await ordersManager.placeOrder(contract, takeProfitOrder);
          const placedStopLoss = await ordersManager.placeOrder(contract, stopLossOrder);
          
          logger.info('Children orders placed after parent fill', {
            parentOrderId: placedParentOrder.orderId,
            signalId: signal.signalId,
            takeProfitOrderId: placedTakeProfit.orderId,
            stopLossOrderId: placedStopLoss.orderId,
            stopPrice: signal.stop,
            targetPrice: signal.target
          });
          
          // Log children orders
          await logOrderPlacement({
            orderId: placedTakeProfit.orderId,
            signalId: signal.signalId,
            strategyId: signal.strategyId,
            runId: signal.runId,
            symbol: signal.symbol,
            direction: signal.direction === 'long' ? 'short' : 'long',
            quantity: quantity,
            entryPrice: signal.target,
            orderType: 'LIMIT',
            status: 'PENDING',
            isParent: false,
            parentOrderId: placedParentOrder.orderId
          });
          
          await logOrderPlacement({
            orderId: placedStopLoss.orderId,
            signalId: signal.signalId,
            strategyId: signal.strategyId,
            runId: signal.runId,
            symbol: signal.symbol,
            direction: signal.direction === 'long' ? 'short' : 'long',
            quantity: quantity,
            entryPrice: signal.stop,
            orderType: 'STOP',
            status: 'PENDING',
            isParent: false,
            parentOrderId: placedParentOrder.orderId
          });
          
          // Remove event listener
          ibkrEvents.off(IBKREVENTS.IBKR_SAVE_TRADE, placeChildrenOrders);
          
        } catch (error) {
          logger.error('Error placing children orders after parent fill', {
            parentOrderId: placedParentOrder.orderId,
            signalId: signal.signalId,
            error: error.message
          });
          // Remove event listener even on error
          ibkrEvents.off(IBKREVENTS.IBKR_SAVE_TRADE, placeChildrenOrders);
          throw error;
        }
      }
    };
    
    // Listen for order fills (one-time handler)
    ibkrEvents.on(IBKREVENTS.IBKR_SAVE_TRADE, placeChildrenOrders);
    
    // Set timeout to remove handler if parent doesn't fill within reasonable time
    // (e.g., end of trading day)
    timeout = setTimeout(() => {
      if (!childrenPlaced) {
        logger.warn('Parent order fill timeout - removing event handler', {
          parentOrderId: placedParentOrder.orderId,
          signalId: signal.signalId
        });
        ibkrEvents.off(IBKREVENTS.IBKR_SAVE_TRADE, placeChildrenOrders);
      }
    }, 6 * 60 * 60 * 1000); // 6 hours timeout (end of trading day)
    
    return {
      success: true,
      parentOrder: placedParentOrder,
      signalId: signal.signalId,
      duration: Date.now() - startTime
    };
    
  } catch (error) {
    logger.error('Error placing safe bracket order', {
      signalId: signal.signalId,
      symbol: signal.symbol,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
};

module.exports = { placeSafeBracketOrder };

