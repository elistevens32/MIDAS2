/**
 * Order Placer
 * Phase 2.3: Order Placement Entry Point
 * 
 * Validates OrderIntent, checks IBKR connection, and routes to native or simulated execution.
 * This is the main entry point for order placement in the Execution Service.
 * 
 * ⚠️ CRITICAL: All orders must pass validation and connection checks before execution
 */

const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const { isConnected } = require('../../ibkr/connection');
const fs = require('fs');
const path = require('path');
const { validateOrderIntent } = require('../jobs/orderProcessor');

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
 * Check if trading is halted
 * Checks Redis for trading halt flags
 * 
 * @returns {Promise<Object>} { halted: boolean, reason: string | null }
 */
async function checkTradingHalted() {
  try {
    const haltKey = 'midas:trading:halted';
    const haltReason = await redis.get(haltKey);
    
    if (haltReason) {
      return {
        halted: true,
        reason: haltReason
      };
    }

    // Also check legacy trading:disabled flag
    const tradingDisabled = await redis.get('trading:disabled');
    if (tradingDisabled === 'true') {
      const disabledReason = await redis.get('trading:disabled:reason') || 'UNKNOWN';
      return {
        halted: true,
        reason: disabledReason
      };
    }

    return {
      halted: false,
      reason: null
    };
  } catch (error) {
    logger.error('Error checking trading halt status', {
      error: error.message
    });
    // Fail safe: assume halted if we can't check
    return {
      halted: true,
      reason: 'REDIS_ERROR'
    };
  }
}

/**
 * Check IBKR connection status
 * 
 * @returns {boolean} True if connected, false otherwise
 */
function checkIBKRConnection() {
  try {
    return isConnected();
  } catch (error) {
    logger.error('Error checking IBKR connection status', {
      error: error.message
    });
    return false;
  }
}

/**
 * Place order via native IBKR execution
 * Phase 3: Native IBKR Order Execution
 * 
 * Routes to appropriate execution mode:
 * - VWAP execution for large orders (>10 contracts)
 * - Bracket order placement for OrderIntent with entry, stop, and target
 * 
 * @param {Object} orderIntent - Validated OrderIntent object
 * @returns {Promise<Object>} Order placement result with orderId
 */
async function placeNativeOrder(orderIntent) {
  const config = loadConfig();
  const vwapConfig = config.vwapExecution || {};
  
  // Phase 8.4: Check if VWAP execution should be used
  const shouldUseVWAP = vwapConfig.enabled !== false && 
                         orderIntent.quantity > (vwapConfig.minContracts || 10);

  if (shouldUseVWAP) {
    // Phase 8.4: Use VWAP execution for large orders
    const { placeVWAPOrder } = require('./vwapExecution');
    
    logger.info('Placing native VWAP order', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: orderIntent.quantity,
      entry: orderIntent.entry,
      minContracts: vwapConfig.minContracts || 10
    });

    // Place VWAP order (splits into multiple child orders)
    const result = await placeVWAPOrder(orderIntent);

    return {
      success: result.success,
      orderId: result.parentOrderId, // Parent order ID
      parentOrderId: result.parentOrderId,
      executionMode: 'native',
      orderType: 'VWAP',
      vwap: result.vwap,
      childOrders: result.childOrders,
      numChildOrders: result.numChildOrders,
      status: 'PENDING',
      orderIntent
    };
  }

  // Phase 3.1: Use bracket order placement for OrderIntent with entry, stop, and target
  const { placeBracketOrder } = require('../native/bracketOrder');
  
  logger.info('Placing native bracket order', {
    strategyId: orderIntent.strategyId,
    symbol: orderIntent.symbol,
    direction: orderIntent.direction,
    quantity: orderIntent.quantity,
    entry: orderIntent.entry,
    stop: orderIntent.stop,
    target: orderIntent.target
  });

  // Place bracket order (parent LIMIT first, children after fill)
  const result = await placeBracketOrder(orderIntent);

  return {
    success: result.success,
    orderId: result.parentOrderId, // Parent order ID
    parentOrderId: result.parentOrderId,
    executionMode: 'native',
    orderType: 'BRACKET',
    status: result.status,
    orderIntent
  };
}

/**
 * Place order via simulated execution
 * Phase 8.1: Simulated Order Execution
 * 
 * @param {Object} orderIntent - Validated OrderIntent object
 * @returns {Promise<Object>} Order placement result with orderId
 */
async function placeSimulatedOrder(orderIntent) {
  // Phase 8.1: Use simulated order placement module
  const { placeSimulatedOrder: placeSimulated } = require('../simulated/simulatedOrder');
  
  logger.info('Placing simulated order', {
    strategyId: orderIntent.strategyId,
    symbol: orderIntent.symbol,
    direction: orderIntent.direction,
    quantity: orderIntent.quantity,
    entry: orderIntent.entry,
    stop: orderIntent.stop,
    target: orderIntent.target
  });

  // Place simulated order
  const result = await placeSimulated(orderIntent);

  return {
    success: result.success,
    orderId: result.orderId,
    executionMode: 'simulated',
    status: result.status,
    fillPrice: result.fillPrice,
    filledQuantity: result.filledQuantity,
    simulated: true,
    orderIntent
  };
}

/**
 * Place order
 * Main entry point for order placement
 * 
 * Validates OrderIntent, checks IBKR connection and trading halt status,
 * then routes to native or simulated execution based on configuration.
 * 
 * @param {Object} orderIntent - OrderIntent object from Trade Manager
 * @returns {Promise<Object>} Order placement result: { success: boolean, orderId: string, ... }
 */
async function placeOrder(orderIntent) {
  const startTime = Date.now();
  let result = null; // Initialize result for error handling
  let actualExecutionMode = null; // Initialize for error handling

  try {
    // Load configuration
    const config = loadConfig();

    // Validate OrderIntent format
    const validation = validateOrderIntent(orderIntent);
    if (!validation.valid) {
      const errorMessage = `OrderIntent validation failed: ${validation.errors.join(', ')}`;
      logger.error(errorMessage, {
        orderIntent: {
          strategyId: orderIntent?.strategyId,
          symbol: orderIntent?.symbol,
          direction: orderIntent?.direction
        },
        errors: validation.errors
      });
      throw new Error(errorMessage);
    }

    logger.debug('OrderIntent validated', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: orderIntent.quantity
    });

    // Check if trading is halted
    const haltStatus = await checkTradingHalted();
    if (haltStatus.halted) {
      const errorMessage = `Trading is halted: ${haltStatus.reason}`;
      logger.warn(errorMessage, {
        strategyId: orderIntent.strategyId,
        symbol: orderIntent.symbol,
        reason: haltStatus.reason
      });
      throw new Error(errorMessage);
    }

    // Determine execution mode
    const executionMode = config.executionMode?.default || 'native';
    const nativeEnabled = config.executionMode?.options?.native?.enabled !== false;
    const simulatedEnabled = config.executionMode?.options?.simulated?.enabled !== false;

    // Check IBKR connection status
    const ibkrConnected = checkIBKRConnection();
    
    // Route to appropriate execution mode
    actualExecutionMode = executionMode;

    if (executionMode === 'simulated' && simulatedEnabled) {
      // Simulated mode requested and enabled
      result = await placeSimulatedOrder(orderIntent);
      actualExecutionMode = 'simulated';
    } else if (executionMode === 'native' && nativeEnabled) {
      // Native mode requested and enabled - check connection
      if (!ibkrConnected) {
        // IBKR not connected - check if simulated fallback is allowed
        if (simulatedEnabled) {
          logger.warn('IBKR not connected, falling back to simulated execution', {
            strategyId: orderIntent.strategyId,
            symbol: orderIntent.symbol,
            requestedMode: 'native'
          });
          result = await placeSimulatedOrder(orderIntent);
          actualExecutionMode = 'simulated';
        } else {
          const errorMessage = 'IBKR connection not available for native order execution and simulated fallback is disabled';
          logger.error(errorMessage, {
            strategyId: orderIntent.strategyId,
            symbol: orderIntent.symbol
          });
          throw new Error(errorMessage);
        }
      } else {
        // IBKR connected - proceed with native execution
        result = await placeNativeOrder(orderIntent);
        actualExecutionMode = 'native';
      }
    } else {
      // Fallback: use available mode
      if (nativeEnabled && ibkrConnected) {
        logger.warn('Using native execution as fallback', {
          strategyId: orderIntent.strategyId,
          symbol: orderIntent.symbol,
          requestedMode: executionMode
        });
        result = await placeNativeOrder(orderIntent);
        actualExecutionMode = 'native';
      } else if (simulatedEnabled) {
        logger.warn('Using simulated execution as fallback', {
          strategyId: orderIntent.strategyId,
          symbol: orderIntent.symbol,
          requestedMode: executionMode,
          ibkrConnected
        });
        result = await placeSimulatedOrder(orderIntent);
        actualExecutionMode = 'simulated';
      } else {
        throw new Error('No execution mode available (both native and simulated are disabled or IBKR not connected)');
      }
    }

    const duration = Date.now() - startTime;
    logger.info('Order placed successfully', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      orderId: result.orderId,
      executionMode: result.executionMode,
      duration
    });

    return {
      ...result,
      duration,
      validated: true,
      ibkrConnected,
      tradingHalted: haltStatus.halted,
      actualExecutionMode
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    
    // Phase 7.1: Use error handler to categorize and log error
    try {
      const { handleError } = require('../error/errorHandler');
      
      const errorResult = await handleError(error, orderIntent, {
        orderId: result?.orderId,
        duration,
        ibkrConnected,
        tradingHalted: haltStatus.halted,
        executionMode: actualExecutionMode,
        correlationId: orderIntent?.strategyId
      });
      
      logger.error('Error placing order (handled)', {
        orderIntent: {
          strategyId: orderIntent?.strategyId,
          symbol: orderIntent?.symbol,
          direction: orderIntent?.direction
        },
        errorCategory: errorResult.category,
        errorMessage: errorResult.message,
        retryable: errorResult.retryable,
        severity: errorResult.severity,
        errorLogId: errorResult.errorLogId,
        duration
      });
      
      // Phase 7.2: Attempt retry if error is retryable
      if (errorResult.retryable) {
        try {
          const { retryOrder } = require('../error/retryLogic');
          
          logger.info('Attempting to retry order', {
            strategyId: orderIntent?.strategyId,
            symbol: orderIntent?.symbol,
            errorCategory: errorResult.category,
            source: 'execution-service-order-placer'
          });
          
          const retryResult = await retryOrder(orderIntent, error, {
            maxRetries: config.retry?.maxRetries || 3,
            backoffConfig: config.retry?.backoff
          });
          
          if (retryResult.success) {
            // Retry succeeded!
            logger.info('Order retry succeeded', {
              strategyId: orderIntent?.strategyId,
              symbol: orderIntent?.symbol,
              attempts: retryResult.attempts,
              orderId: retryResult.result?.orderId,
              source: 'execution-service-order-placer'
            });
            
            return {
              ...retryResult.result,
              duration: retryResult.duration || duration,
              validated: true,
              ibkrConnected,
              tradingHalted: haltStatus.halted,
              actualExecutionMode,
              retried: true,
              retryAttempts: retryResult.attempts
            };
          } else {
            // Retry failed - log and throw
            logger.error('Order retry failed', {
              strategyId: orderIntent?.strategyId,
              symbol: orderIntent?.symbol,
              attempts: retryResult.attempts,
              reason: retryResult.reason,
              finalError: retryResult.finalError?.message,
              source: 'execution-service-order-placer'
            });
            
            // Re-throw with retry context
            const enhancedError = new Error(retryResult.finalError?.message || errorResult.message);
            enhancedError.category = errorResult.category;
            enhancedError.retryable = false; // No more retries
            enhancedError.severity = errorResult.severity;
            enhancedError.errorLogId = errorResult.errorLogId;
            enhancedError.retryAttempts = retryResult.attempts;
            enhancedError.retryReason = retryResult.reason;
            throw enhancedError;
          }
        } catch (retryError) {
          // Retry logic itself failed - log and throw original error
          logger.error('Retry logic failed', {
            strategyId: orderIntent?.strategyId,
            symbol: orderIntent?.symbol,
            retryError: retryError.message,
            originalError: errorResult.message,
            source: 'execution-service-order-placer'
          });
          
          // Re-throw original error
          const enhancedError = new Error(errorResult.message);
          enhancedError.category = errorResult.category;
          enhancedError.retryable = errorResult.retryable;
          enhancedError.severity = errorResult.severity;
          enhancedError.errorLogId = errorResult.errorLogId;
          throw enhancedError;
        }
      } else {
        // Error is not retryable - re-throw with context
        const enhancedError = new Error(errorResult.message);
        enhancedError.category = errorResult.category;
        enhancedError.retryable = false;
        enhancedError.severity = errorResult.severity;
        enhancedError.errorLogId = errorResult.errorLogId;
        throw enhancedError;
      }
    } catch (handlingError) {
      // If error handling fails, fall back to basic logging
      logger.error('Error placing order (error handler failed)', {
        orderIntent: {
          strategyId: orderIntent?.strategyId,
          symbol: orderIntent?.symbol,
          direction: orderIntent?.direction
        },
        error: error.message,
        handlingError: handlingError.message,
        stack: error.stack,
        duration
      });
      throw error;
    }
  }
}

module.exports = {
  placeOrder,
  checkIBKRConnection,
  checkTradingHalted,
  placeNativeOrder,
  placeSimulatedOrder
};

