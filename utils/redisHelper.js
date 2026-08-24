/**
 * Redis Connection Helper Utilities
 * Phase 4: Connection State Safeguards
 * 
 * Provides safe wrappers for Redis operations with connection state checks
 * and automatic retry on transient errors.
 * 
 * Uses existing retryHelper utility for consistent retry logic across codebase.
 */

const redis = require('../config/redisConfig');
const { executeWithRetry } = require('./retryHelper');

/**
 * Check if Redis connection is ready for operations
 * @returns {boolean}
 */
function isRedisReady() {
  // ioredis states: 'end', 'close', 'wait', 'connecting', 'ready', 'reconnecting'
  return redis.status === 'ready' || redis.status === 'connecting' || redis.status === 'reconnecting';
}

/**
 * Safely close Redis connection
 * @returns {Promise<{success: boolean, message: string, skipped?: boolean}>}
 */
async function safeRedisQuit() {
  try {
    if (isRedisReady()) {
      await redis.quit();
      return { success: true, message: 'Redis connection closed' };
    } else {
      return { success: true, message: 'Redis connection already closed', skipped: true };
    }
  } catch (error) {
    // Connection may already be closed
    if (error.message.includes('Connection is closed') || 
        error.message.includes('closed') ||
        error.message.includes('The client is closed')) {
      return { success: true, message: 'Redis connection already closed', skipped: true };
    }
    throw error;
  }
}

/**
 * Safely execute Redis command with retry on transient errors
 * @param {Function} command - Redis command function (e.g., redis.get)
 * @param {Array} args - Command arguments
 * @param {Object} options - Retry options (optional)
 * @returns {Promise<any>}
 */
async function safeRedisCommand(command, ...args) {
  if (!isRedisReady()) {
    throw new Error(`Redis connection is not ready (status: ${redis.status})`);
  }
  
  // Extract options if last arg is an object with retry config
  const lastArg = args[args.length - 1];
  const hasRetryOptions = lastArg && typeof lastArg === 'object' && 
                          (lastArg.retries !== undefined || lastArg.minTimeout !== undefined);
  
  if (hasRetryOptions) {
    const retryOptions = args.pop();
    return executeWithRetry(
      () => command.apply(redis, args),
      {
        maxRetries: retryOptions.retries || 3,
        initialDelay: retryOptions.minTimeout || 100,
        maxDelay: retryOptions.maxTimeout || 1000,
        multiplier: retryOptions.factor || 2,
        shouldRetry: (error) => {
          // Only retry on transient errors
          return error.code === 'ECONNRESET' || 
                 error.code === 'ETIMEDOUT' ||
                 error.message.includes('Connection is closed');
        },
        operationName: 'redis_command',
        context: { command: command.name || 'unknown' }
      }
    );
  }
  
  return command.apply(redis, args);
}

/**
 * Get Redis connection status
 * @returns {string}
 */
function getRedisStatus() {
  return redis.status || 'unknown';
}

module.exports = {
  isRedisReady,
  safeRedisQuit,
  safeRedisCommand,
  getRedisStatus,
  redis // Export redis instance for direct use when needed
};

