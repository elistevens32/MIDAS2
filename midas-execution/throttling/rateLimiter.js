/**
 * Rate Limiter
 * Phase 6.1: Order Throttling
 * 
 * Limits order placement to 5 orders/second using Redis-based rate limiting.
 * Prevents Knight-Capital-style loops by enforcing strict order throttling.
 * 
 * ⚠️ CRITICAL: This is a safety mechanism to prevent runaway order placement
 */

const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');
const fs = require('fs');
const path = require('path');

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
 * Check rate limit
 * 
 * Checks if order placement is allowed based on rate limiting configuration.
 * Uses Redis sliding window algorithm to track order placement rate.
 * 
 * @returns {Promise<Object>} Rate limit result: { allowed: boolean, waitTime: number }
 */
async function checkRateLimit() {
  try {
    const config = loadConfig();
    const throttlingConfig = config.orderThrottling || {};

    // Check if throttling is enabled
    if (throttlingConfig.enabled === false) {
      return {
        allowed: true,
        waitTime: 0
      };
    }

    const maxOrdersPerSecond = throttlingConfig.maxOrdersPerSecond || 5;
    const minIntervalMs = throttlingConfig.minIntervalMs || 200;
    const redisConfig = config.redis || {};
    const keyPrefix = redisConfig.rateLimitKeyPrefix || 'execution:rate_limit';

    // Use sliding window: track orders in last 1 second
    const windowSeconds = 1;
    const now = Date.now();
    const windowStart = now - (windowSeconds * 1000);

    // Redis key for rate limiting
    const rateLimitKey = `${keyPrefix}:orders`;

    try {
      // Get current count in window using Redis sorted set
      // Use timestamp as score to track orders in sliding window
      
      // Step 1: Remove old entries (outside window) and count current entries
      const pipeline = redis.pipeline();
      pipeline.zremrangebyscore(rateLimitKey, 0, windowStart);
      pipeline.zcard(rateLimitKey);
      const results = await pipeline.exec();

      // results: [[null, removedCount], [null, currentCount]]
      const currentCount = results?.[1]?.[1] || 0;

      // Step 2: Check if rate limit exceeded BEFORE adding new entry
      if (currentCount >= maxOrdersPerSecond) {
        // Calculate wait time (time until oldest order in window expires)
        const oldestTimestamp = await redis.zrange(rateLimitKey, 0, 0, 'WITHSCORES');
        let waitTime = 0;

        if (oldestTimestamp && oldestTimestamp.length > 0) {
          const oldestTime = parseInt(oldestTimestamp[1] || oldestTimestamp[0]);
          const timeUntilOldestExpires = (oldestTime + (windowSeconds * 1000)) - now;
          waitTime = Math.max(0, timeUntilOldestExpires);
        } else {
          // Fallback: use minimum interval
          waitTime = minIntervalMs;
        }

        logger.warn('Order rate limit exceeded', {
          currentCount,
          maxOrdersPerSecond,
          waitTime
        });

        return {
          allowed: false,
          waitTime: Math.ceil(waitTime)
        };
      }

      // Step 3: Rate limit not exceeded, add current order and set expiration
      const addPipeline = redis.pipeline();
      addPipeline.zadd(rateLimitKey, now, now.toString());
      addPipeline.pexpire(rateLimitKey, windowSeconds * 2000);
      await addPipeline.exec();

      // Also check minimum interval (additional safety check)
      const lastOrderKey = `${keyPrefix}:last_order_time`;
      const lastOrderTime = await redis.get(lastOrderKey);
      
      if (lastOrderTime) {
        const timeSinceLastOrder = now - parseInt(lastOrderTime);
        if (timeSinceLastOrder < minIntervalMs) {
          const waitTime = minIntervalMs - timeSinceLastOrder;
          
          logger.warn('Order minimum interval not met', {
            timeSinceLastOrder,
            minIntervalMs,
            waitTime
          });

          return {
            allowed: false,
            waitTime: Math.ceil(waitTime)
          };
        }
      }

      // Update last order time
      await redis.set(lastOrderKey, now.toString(), 'PX', windowSeconds * 2000);

      return {
        allowed: true,
        waitTime: 0
      };

    } catch (error) {
      // On Redis errors, fail open (allow order) but log error
      logger.error('Error checking rate limit, allowing order (fail open)', {
        error: error.message,
        stack: error.stack
      });
      
      return {
        allowed: true,
        waitTime: 0,
        error: 'Redis error - rate limit check failed'
      };
    }

  } catch (error) {
    logger.error('Error in rate limit check', {
      error: error.message,
      stack: error.stack
    });
    
    // Fail open on configuration errors
    return {
      allowed: true,
      waitTime: 0,
      error: 'Configuration error - rate limit check failed'
    };
  }
}

/**
 * Reset rate limit
 * 
 * Clears rate limit tracking (useful for testing or manual override).
 * 
 * @returns {Promise<boolean>} True if reset successful
 */
async function resetRateLimit() {
  try {
    const config = loadConfig();
    const redisConfig = config.redis || {};
    const keyPrefix = redisConfig.rateLimitKeyPrefix || 'execution:rate_limit';

    const rateLimitKey = `${keyPrefix}:orders`;
    const lastOrderKey = `${keyPrefix}:last_order_time`;

    await redis.del(rateLimitKey);
    await redis.del(lastOrderKey);

    logger.info('Rate limit reset', {
      rateLimitKey,
      lastOrderKey
    });

    return true;
  } catch (error) {
    logger.error('Error resetting rate limit', {
      error: error.message
    });
    return false;
  }
}

/**
 * Get rate limit status
 * 
 * Returns current rate limit status without incrementing counter.
 * Useful for monitoring and debugging.
 * 
 * @returns {Promise<Object>} Rate limit status
 */
async function getRateLimitStatus() {
  try {
    const config = loadConfig();
    const throttlingConfig = config.orderThrottling || {};
    const redisConfig = config.redis || {};
    const keyPrefix = redisConfig.rateLimitKeyPrefix || 'execution:rate_limit';

    const maxOrdersPerSecond = throttlingConfig.maxOrdersPerSecond || 5;
    const minIntervalMs = throttlingConfig.minIntervalMs || 200;

    const rateLimitKey = `${keyPrefix}:orders`;
    const lastOrderKey = `${keyPrefix}:last_order_time`;

    const windowSeconds = 1;
    const now = Date.now();
    const windowStart = now - (windowSeconds * 1000);

    // Get current count
    await redis.zremrangebyscore(rateLimitKey, 0, windowStart);
    const currentCount = await redis.zcard(rateLimitKey);

    // Get last order time
    const lastOrderTime = await redis.get(lastOrderKey);
    const timeSinceLastOrder = lastOrderTime ? (now - parseInt(lastOrderTime)) : null;

    return {
      enabled: throttlingConfig.enabled !== false,
      maxOrdersPerSecond,
      minIntervalMs,
      currentCount,
      remaining: Math.max(0, maxOrdersPerSecond - currentCount),
      lastOrderTime: lastOrderTime ? parseInt(lastOrderTime) : null,
      timeSinceLastOrder,
      canPlaceOrder: currentCount < maxOrdersPerSecond && 
                    (!lastOrderTime || (timeSinceLastOrder >= minIntervalMs))
    };
  } catch (error) {
    logger.error('Error getting rate limit status', {
      error: error.message
    });
    return {
      enabled: false,
      error: error.message
    };
  }
}

module.exports = {
  checkRateLimit,
  resetRateLimit,
  getRateLimitStatus
};

