/**
 * Retry Logic
 * Phase 7.2: Order Retry Logic with Exponential Backoff
 * 
 * Retries failed orders with exponential backoff.
 * Only retries retryable errors (connection issues, timeouts, rate limits).
 * Skips retry for non-retryable errors (invalid orders, insufficient funds).
 * 
 * ⚠️ CRITICAL: Only retries retryable errors. Non-retryable errors are not retried.
 * 
 * Retry Strategy:
 * - Max retries: 3 (configurable)
 * - Exponential backoff: initialDelay * multiplier^attempt
 * - Max delay: capped at maxDelayMs
 * - Only retries: CONNECTION_ERROR, TIMEOUT, RATE_LIMIT, TEMPORARY_FAILURE
 * - Skips retry: ORDER_REJECTED, INVALID_ORDER, INSUFFICIENT_FUNDS, SYMBOL_NOT_FOUND
 */

const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const path = require('path');
const fs = require('fs');
const { handleError, categorizeError, isRetryableError } = require('./errorHandler');
const { placeOrder } = require('../execution/orderPlacer');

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

// Redis keys for retry tracking
const RETRY_COUNT_KEY_PREFIX = 'execution:retry:count:';
const RETRY_LAST_ATTEMPT_KEY_PREFIX = 'execution:retry:last_attempt:';
const RETRY_LOCK_KEY_PREFIX = 'execution:retry:lock:';

/**
 * Calculate exponential backoff delay
 * @param {number} attempt - Current retry attempt (1-based)
 * @param {Object} backoffConfig - Backoff configuration
 * @returns {number} Delay in milliseconds
 */
function calculateBackoffDelay(attempt, backoffConfig) {
  const {
    initialDelayMs = 1000,
    maxDelayMs = 10000,
    multiplier = 2
  } = backoffConfig;

  // Exponential backoff: initialDelay * multiplier^(attempt - 1)
  // Attempt 1: initialDelay * multiplier^0 = initialDelay
  // Attempt 2: initialDelay * multiplier^1 = initialDelay * multiplier
  // Attempt 3: initialDelay * multiplier^2 = initialDelay * multiplier^2
  const delay = initialDelayMs * Math.pow(multiplier, attempt - 1);
  
  // Cap at max delay
  return Math.min(delay, maxDelayMs);
}

/**
 * Get retry count for an order
 * @param {string} orderId - Order ID or correlation ID
 * @returns {Promise<number>} Current retry count
 */
async function getRetryCount(orderId) {
  try {
    const key = `${RETRY_COUNT_KEY_PREFIX}${orderId}`;
    const count = await redis.get(key);
    return count ? parseInt(count, 10) : 0;
  } catch (error) {
    logger.warn('Error getting retry count from Redis', {
      orderId,
      error: error.message,
      source: 'execution-service-retry-logic'
    });
    return 0;
  }
}

/**
 * Increment retry count for an order
 * @param {string} orderId - Order ID or correlation ID
 * @returns {Promise<number>} New retry count
 */
async function incrementRetryCount(orderId) {
  try {
    const key = `${RETRY_COUNT_KEY_PREFIX}${orderId}`;
    const count = await redis.incr(key);
    
    // Set TTL to expire after 24 hours
    await redis.expire(key, 86400);
    
    return count;
  } catch (error) {
    logger.warn('Error incrementing retry count in Redis', {
      orderId,
      error: error.message,
      source: 'execution-service-retry-logic'
    });
    return 0;
  }
}

/**
 * Reset retry count for an order
 * @param {string} orderId - Order ID or correlation ID
 * @returns {Promise<boolean>} True if reset successfully
 */
async function resetRetryCount(orderId) {
  try {
    const key = `${RETRY_COUNT_KEY_PREFIX}${orderId}`;
    await redis.del(key);
    
    // Also clear last attempt timestamp
    const lastAttemptKey = `${RETRY_LAST_ATTEMPT_KEY_PREFIX}${orderId}`;
    await redis.del(lastAttemptKey);
    
    return true;
  } catch (error) {
    logger.warn('Error resetting retry count in Redis', {
      orderId,
      error: error.message,
      source: 'execution-service-retry-logic'
    });
    return false;
  }
}

/**
 * Check if order is currently being retried (lock check)
 * @param {string} orderId - Order ID or correlation ID
 * @returns {Promise<boolean>} True if locked (retry in progress)
 */
async function isRetryLocked(orderId) {
  try {
    const lockKey = `${RETRY_LOCK_KEY_PREFIX}${orderId}`;
    const locked = await redis.get(lockKey);
    return locked === '1';
  } catch (error) {
    logger.warn('Error checking retry lock', {
      orderId,
      error: error.message,
      source: 'execution-service-retry-logic'
    });
    return false;
  }
}

/**
 * Set retry lock
 * @param {string} orderId - Order ID or correlation ID
 * @param {number} ttlSeconds - Lock TTL in seconds (default: 60)
 * @returns {Promise<boolean>} True if lock acquired
 */
async function setRetryLock(orderId, ttlSeconds = 60) {
  try {
    const lockKey = `${RETRY_LOCK_KEY_PREFIX}${orderId}`;
    const result = await redis.set(lockKey, '1', 'NX', 'EX', ttlSeconds);
    return result === 'OK' || result === 1;
  } catch (error) {
    logger.warn('Error setting retry lock', {
      orderId,
      error: error.message,
      source: 'execution-service-retry-logic'
    });
    return false;
  }
}

/**
 * Release retry lock
 * @param {string} orderId - Order ID or correlation ID
 * @returns {Promise<boolean>} True if released successfully
 */
async function releaseRetryLock(orderId) {
  try {
    const lockKey = `${RETRY_LOCK_KEY_PREFIX}${orderId}`;
    await redis.del(lockKey);
    return true;
  } catch (error) {
    logger.warn('Error releasing retry lock', {
      orderId,
      error: error.message,
      source: 'execution-service-retry-logic'
    });
    return false;
  }
}

/**
 * Retry order
 * Main retry function that retries failed orders with exponential backoff
 * 
 * @param {Object} orderIntent - OrderIntent to retry
 * @param {Error|Object|string} error - Original error that caused the failure
 * @param {Object} options - Retry options: { maxRetries, backoffConfig, skipRetryCheck }
 * @returns {Promise<Object>} Retry result: { success: boolean, result: Object, attempts: number, finalError: Error }
 */
async function retryOrder(orderIntent, error, options = {}) {
  const startTime = Date.now();
  const config = loadConfig();
  const retryConfig = config.retry || {};
  
  // Check if retry is enabled
  if (retryConfig.enabled === false) {
    logger.debug('Retry logic is disabled in configuration', {
      strategyId: orderIntent?.strategyId,
      source: 'execution-service-retry-logic'
    });
    return {
      success: false,
      result: null,
      attempts: 0,
      finalError: error,
      reason: 'RETRY_DISABLED'
    };
  }
  
  // Get retry configuration
  const maxRetries = options.maxRetries || retryConfig.maxRetries || 3;
  const backoffConfig = options.backoffConfig || retryConfig.backoff || {
    strategy: 'exponential',
    initialDelayMs: 1000,
    maxDelayMs: 10000,
    multiplier: 2
  };
  
  // Categorize error
  const errorCategory = categorizeError(error);
  const correlationId = orderIntent?.strategyId || `order-${Date.now()}`;
  
  // Check if error is retryable
  if (!isRetryableError(errorCategory)) {
    logger.info('Error is not retryable, skipping retry', {
      errorCategory,
      strategyId: orderIntent?.strategyId,
      symbol: orderIntent?.symbol,
      source: 'execution-service-retry-logic'
    });
    return {
      success: false,
      result: null,
      attempts: 0,
      finalError: error,
      reason: 'NOT_RETRYABLE',
      errorCategory
    };
  }
  
  // Check if already retrying (lock check)
  const isLocked = await isRetryLocked(correlationId);
  if (isLocked) {
    logger.warn('Order is already being retried, skipping duplicate retry', {
      correlationId,
      strategyId: orderIntent?.strategyId,
      source: 'execution-service-retry-logic'
    });
    return {
      success: false,
      result: null,
      attempts: 0,
      finalError: error,
      reason: 'ALREADY_RETRYING'
    };
  }
  
  // Get current retry count
  let currentRetryCount = await getRetryCount(correlationId);
  
  // Check if max retries already reached
  if (currentRetryCount >= maxRetries) {
    logger.warn('Max retries already reached, skipping retry', {
      correlationId,
      currentRetryCount,
      maxRetries,
      strategyId: orderIntent?.strategyId,
      source: 'execution-service-retry-logic'
    });
    return {
      success: false,
      result: null,
      attempts: currentRetryCount,
      finalError: error,
      reason: 'MAX_RETRIES_EXCEEDED'
    };
  }
  
  // Set retry lock
  const lockAcquired = await setRetryLock(correlationId, 300); // 5 minute lock
  if (!lockAcquired) {
    logger.warn('Failed to acquire retry lock', {
      correlationId,
      source: 'execution-service-retry-logic'
    });
    return {
      success: false,
      result: null,
      attempts: currentRetryCount,
      finalError: error,
      reason: 'LOCK_FAILED'
    };
  }
  
  try {
    logger.info('Starting order retry', {
      correlationId,
      strategyId: orderIntent?.strategyId,
      symbol: orderIntent?.symbol,
      currentRetryCount,
      maxRetries,
      errorCategory,
      source: 'execution-service-retry-logic'
    });
    
    let lastError = error;
    let attempt = currentRetryCount + 1;
    
    // Retry loop
    while (attempt <= maxRetries) {
      try {
        // Calculate backoff delay (skip delay on first retry attempt)
        if (attempt > 1) {
          const delay = calculateBackoffDelay(attempt - 1, backoffConfig);
          logger.info(`Waiting ${delay}ms before retry attempt ${attempt}/${maxRetries}`, {
            correlationId,
            attempt,
            maxRetries,
            delay,
            backoffStrategy: backoffConfig.strategy,
            source: 'execution-service-retry-logic'
          });
          
          await new Promise(resolve => setTimeout(resolve, delay));
        }
        
        // Increment retry count
        await incrementRetryCount(correlationId);
        
        // Update last attempt timestamp
        const lastAttemptKey = `${RETRY_LAST_ATTEMPT_KEY_PREFIX}${correlationId}`;
        await redis.setex(lastAttemptKey, 86400, Date.now().toString());
        
        // Attempt to place order again
        logger.info(`Retry attempt ${attempt}/${maxRetries}`, {
          correlationId,
          strategyId: orderIntent?.strategyId,
          symbol: orderIntent?.symbol,
          attempt,
          maxRetries,
          source: 'execution-service-retry-logic'
        });
        
        const result = await placeOrder(orderIntent);
        
        // Success! Reset retry count and return
        await resetRetryCount(correlationId);
        await releaseRetryLock(correlationId);
        
        const duration = Date.now() - startTime;
        logger.info('Order retry succeeded', {
          correlationId,
          strategyId: orderIntent?.strategyId,
          symbol: orderIntent?.symbol,
          attempt,
          totalAttempts: attempt + 1, // +1 for original attempt
          duration,
          orderId: result.orderId,
          source: 'execution-service-retry-logic'
        });
        
        return {
          success: true,
          result,
          attempts: attempt,
          finalError: null,
          duration
        };
        
      } catch (retryError) {
        lastError = retryError;
        attempt++;
        
        // Categorize retry error
        const retryErrorCategory = categorizeError(retryError);
        
        // Handle the retry error
        await handleError(retryError, orderIntent, {
          correlationId,
          retryAttempt: attempt - 1,
          maxRetries,
          isRetry: true
        });
        
        // Check if retry error is still retryable
        if (!isRetryableError(retryErrorCategory)) {
          logger.warn('Retry error is not retryable, stopping retries', {
            correlationId,
            attempt: attempt - 1,
            retryErrorCategory,
            strategyId: orderIntent?.strategyId,
            source: 'execution-service-retry-logic'
          });
          
          await releaseRetryLock(correlationId);
          
          return {
            success: false,
            result: null,
            attempts: attempt - 1,
            finalError: retryError,
            reason: 'RETRY_ERROR_NOT_RETRYABLE',
            errorCategory: retryErrorCategory
          };
        }
        
        // If we've exhausted retries, stop
        if (attempt > maxRetries) {
          logger.error('Order retry exhausted all attempts', {
            correlationId,
            totalAttempts: attempt,
            maxRetries,
            finalError: retryError.message,
            strategyId: orderIntent?.strategyId,
            source: 'execution-service-retry-logic'
          });
          
          await releaseRetryLock(correlationId);
          
          return {
            success: false,
            result: null,
            attempts: attempt - 1,
            finalError: retryError,
            reason: 'MAX_RETRIES_EXCEEDED',
            errorCategory: retryErrorCategory
          };
        }
        
        // Continue to next retry attempt
        logger.warn(`Retry attempt ${attempt - 1} failed, will retry again`, {
          correlationId,
          attempt: attempt - 1,
          maxRetries,
          retryError: retryError.message,
          retryErrorCategory,
          strategyId: orderIntent?.strategyId,
          source: 'execution-service-retry-logic'
        });
      }
    }
    
    // Should never reach here, but handle it
    await releaseRetryLock(correlationId);
    
    return {
      success: false,
      result: null,
      attempts: attempt - 1,
      finalError: lastError,
      reason: 'RETRY_LOOP_EXHAUSTED'
    };
    
  } catch (retryLogicError) {
    // Error in retry logic itself
    await releaseRetryLock(correlationId);
    
    logger.error('Error in retry logic', {
      correlationId,
      error: retryLogicError.message,
      stack: retryLogicError.stack,
      source: 'execution-service-retry-logic'
    });
    
    return {
      success: false,
      result: null,
      attempts: currentRetryCount,
      finalError: retryLogicError,
      reason: 'RETRY_LOGIC_ERROR'
    };
  }
}

/**
 * Get retry statistics for an order
 * @param {string} orderId - Order ID or correlation ID
 * @returns {Promise<Object>} Retry statistics
 */
async function getRetryStats(orderId) {
  try {
    const retryCount = await getRetryCount(orderId);
    const lastAttemptKey = `${RETRY_LAST_ATTEMPT_KEY_PREFIX}${orderId}`;
    const lastAttemptTimestamp = await redis.get(lastAttemptKey);
    
    return {
      retryCount,
      lastAttemptTimestamp: lastAttemptTimestamp ? parseInt(lastAttemptTimestamp, 10) : null,
      isLocked: await isRetryLocked(orderId)
    };
  } catch (error) {
    logger.error('Error getting retry stats', {
      orderId,
      error: error.message,
      source: 'execution-service-retry-logic'
    });
    return {
      retryCount: 0,
      lastAttemptTimestamp: null,
      isLocked: false
    };
  }
}

module.exports = {
  retryOrder,
  getRetryCount,
  incrementRetryCount,
  resetRetryCount,
  getRetryStats,
  calculateBackoffDelay,
  isRetryLocked,
  setRetryLock,
  releaseRetryLock
};

