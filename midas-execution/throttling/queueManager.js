/**
 * Queue Manager
 * Phase 6.2: Order Throttling
 * 
 * Manages order queue when rate limit is exceeded.
 * Processes orders at rate limit and handles queue overflow.
 * 
 * ⚠️ CRITICAL: This prevents order loss when rate limits are hit
 */

const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');
const { checkRateLimit } = require('./rateLimiter');
const { placeOrder } = require('../execution/orderPlacer');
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

// Queue processing state
let isProcessing = false;
let processingInterval = null;

/**
 * Queue order
 * 
 * Queues an order when rate limit is exceeded.
 * Orders are processed FIFO (or by priority if enabled).
 * 
 * @param {Object} orderIntent - OrderIntent object to queue
 * @param {Object} options - Queue options
 * @param {number} options.priority - Priority (higher = processed first, default: 0)
 * @returns {Promise<Object>} Queue result: { queued: boolean, queueSize: number, position: number }
 */
async function queueOrder(orderIntent, options = {}) {
  try {
    const config = loadConfig();
    const queueConfig = config.orderQueue || {};
    const redisConfig = config.redis || {};

    // Check if queue is enabled
    if (queueConfig.enabled === false) {
      throw new Error('Order queue is disabled');
    }

    const maxQueueSize = queueConfig.maxQueueSize || 1000;
    const priorityQueue = queueConfig.priorityQueue !== false; // Default: true
    const queueKey = redisConfig.orderQueueKey || 'execution:order_queue';

    // Validate OrderIntent
    if (!orderIntent || !orderIntent.symbol || !orderIntent.direction || !orderIntent.quantity) {
      throw new Error('Invalid OrderIntent: missing required fields');
    }

    // Check current queue size
    const queueSize = await redis.llen(queueKey);

    // Handle queue overflow
    if (queueSize >= maxQueueSize) {
      if (priorityQueue) {
        // Priority queue: remove lowest priority order (oldest if same priority)
        const oldestOrder = await redis.lindex(queueKey, -1); // Get last (oldest) order
        if (oldestOrder) {
          await redis.rpop(queueKey); // Remove oldest
          logger.warn('Order queue overflow - removed oldest order', {
            queueSize,
            maxQueueSize,
            removedOrder: JSON.parse(oldestOrder)
          });
        }
      } else {
        // FIFO queue: reject new order
        logger.error('Order queue overflow - rejecting order', {
          queueSize,
          maxQueueSize,
          orderIntent: {
            strategyId: orderIntent.strategyId,
            symbol: orderIntent.symbol
          }
        });
        throw new Error(`Order queue overflow: ${queueSize} orders queued (max: ${maxQueueSize})`);
      }
    }

    // Prepare order data with priority and timestamp
    const priority = options.priority || 0;
    const timestamp = Date.now();
    const queuedOrder = {
      orderIntent,
      priority,
      timestamp,
      queuedAt: new Date().toISOString()
    };

    // Add to queue
    if (priorityQueue) {
      // Use sorted set for priority queue
      // Score: higher priority = higher score, then FIFO within same priority
      const score = priority * 1000000 + (999999 - (timestamp % 1000000));
      await redis.zadd(queueKey, score, JSON.stringify(queuedOrder));
    } else {
      // Simple FIFO queue (Redis LIST)
      await redis.lpush(queueKey, JSON.stringify(queuedOrder));
    }

    // Get queue size
    const newQueueSize = priorityQueue 
      ? await redis.zcard(queueKey)
      : await redis.llen(queueKey);

    logger.info('Order queued', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      queueSize: newQueueSize,
      priority,
      position: newQueueSize
    });

    // Start processing if not already running
    if (!isProcessing) {
      startQueueProcessor();
    }

    return {
      queued: true,
      queueSize: newQueueSize,
      position: newQueueSize,
      priority
    };

  } catch (error) {
    logger.error('Error queueing order', {
      orderIntent: {
        strategyId: orderIntent?.strategyId,
        symbol: orderIntent?.symbol
      },
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Process queued orders
 * 
 * Processes orders from queue respecting rate limits.
 * Called automatically when orders are queued.
 * 
 * @returns {Promise<number>} Number of orders processed
 */
async function processQueuedOrders() {
  try {
    const config = loadConfig();
    const queueConfig = config.orderQueue || {};
    const redisConfig = config.redis || {};
    const queueKey = redisConfig.orderQueueKey || 'execution:order_queue';
    const priorityQueue = queueConfig.priorityQueue !== false;

    // Check rate limit before processing
    const rateLimitCheck = await checkRateLimit();
    if (!rateLimitCheck.allowed) {
      // Rate limit exceeded, wait and retry later
      return 0;
    }

    // Get next order from queue
    let queuedOrderData = null;

    if (priorityQueue) {
      // Get highest priority order from sorted set (highest score = last element)
      const orderData = await redis.zrange(queueKey, -1, -1);
      
      if (orderData && orderData.length > 0) {
        queuedOrderData = orderData[0];
        // Remove from sorted set
        await redis.zrem(queueKey, queuedOrderData);
      }
    } else {
      // Get oldest order from list (FIFO - right pop)
      queuedOrderData = await redis.rpop(queueKey);
    }

    if (!queuedOrderData) {
      // Queue is empty
      return 0;
    }

    // Parse queued order
    const queuedOrder = JSON.parse(queuedOrderData);
    const { orderIntent, priority, timestamp, queuedAt } = queuedOrder;

    logger.info('Processing queued order', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      priority,
      queuedAt,
      waitTime: Date.now() - timestamp
    });

    try {
      // Place order
      const result = await placeOrder(orderIntent);

      logger.info('Queued order placed successfully', {
        strategyId: orderIntent.strategyId,
        symbol: orderIntent.symbol,
        orderId: result.orderId,
        waitTime: Date.now() - timestamp
      });

      return 1; // Successfully processed 1 order

    } catch (error) {
      logger.error('Error placing queued order', {
        strategyId: orderIntent.strategyId,
        symbol: orderIntent.symbol,
        error: error.message,
        stack: error.stack
      });

      // Optionally re-queue with lower priority or drop
      // For now, we drop failed orders to prevent infinite retry loops
      // The order-intent-queue already has retry logic
      return 0;
    }

  } catch (error) {
    logger.error('Error processing queued orders', {
      error: error.message,
      stack: error.stack
    });
    return 0;
  }
}

/**
 * Start queue processor
 * 
 * Starts background processing of queued orders.
 * Processes orders at rate limit intervals.
 */
function startQueueProcessor() {
  if (isProcessing) {
    return; // Already processing
  }

  isProcessing = true;

  logger.info('Starting order queue processor');

  // Process queue periodically
  processingInterval = setInterval(async () => {
    try {
      const processed = await processQueuedOrders();
      
      if (processed === 0) {
        // No orders processed, check if queue is empty
        const config = loadConfig();
        const queueConfig = config.orderQueue || {};
        const redisConfig = config.redis || {};
        const queueKey = redisConfig.orderQueueKey || 'execution:order_queue';
        const priorityQueue = queueConfig.priorityQueue !== false;
        
        const queueSize = priorityQueue
          ? await redis.zcard(queueKey)
          : await redis.llen(queueKey);

        if (queueSize === 0) {
          // Queue is empty, stop processing
          stopQueueProcessor();
        }
      }
    } catch (error) {
      logger.error('Error in queue processor interval', {
        error: error.message
      });
    }
  }, 250); // Check every 250ms (4x per second, faster than rate limit)

  // Also process immediately
  processQueuedOrders().catch(error => {
    logger.error('Error in initial queue processing', {
      error: error.message
    });
  });
}

/**
 * Stop queue processor
 * 
 * Stops background processing of queued orders.
 */
function stopQueueProcessor() {
  if (!isProcessing) {
    return;
  }

  isProcessing = false;

  if (processingInterval) {
    clearInterval(processingInterval);
    processingInterval = null;
  }

  logger.info('Stopped order queue processor');
}

/**
 * Get queue status
 * 
 * Returns current queue status and statistics.
 * 
 * @returns {Promise<Object>} Queue status
 */
async function getQueueStatus() {
  try {
    const config = loadConfig();
    const queueConfig = config.orderQueue || {};
    const redisConfig = config.redis || {};
    const queueKey = redisConfig.orderQueueKey || 'execution:order_queue';
    const priorityQueue = queueConfig.priorityQueue !== false;
    const maxQueueSize = queueConfig.maxQueueSize || 1000;

    // Try to get queue size (handle both list and sorted set)
    let queueSize = 0;
    try {
      if (priorityQueue) {
        queueSize = await redis.zcard(queueKey);
      } else {
        queueSize = await redis.llen(queueKey);
      }
    } catch (error) {
      // Key might not exist or be wrong type
      if (error.message.includes('WRONGTYPE')) {
        // Wrong type - try the other type
        try {
          if (priorityQueue) {
            queueSize = await redis.llen(queueKey);
          } else {
            queueSize = await redis.zcard(queueKey);
          }
        } catch (e) {
          // Key doesn't exist or other error
          queueSize = 0;
        }
      } else {
        // Key doesn't exist
        queueSize = 0;
      }
    }

    // Get oldest and newest orders for stats
    let oldestOrder = null;
    let newestOrder = null;

    if (queueSize > 0) {
      try {
        if (priorityQueue) {
          // For sorted set: oldest = lowest score (first), newest = highest score (last)
          const oldestData = await redis.zrange(queueKey, 0, 0);
          const newestData = await redis.zrange(queueKey, -1, -1);
          
          if (oldestData && oldestData.length > 0) {
            try {
              oldestOrder = JSON.parse(oldestData[0]);
            } catch (e) {
              // Ignore parse errors
            }
          }
          
          if (newestData && newestData.length > 0) {
            try {
              newestOrder = JSON.parse(newestData[0]);
            } catch (e) {
              // Ignore parse errors
            }
          }
        } else {
          // For list: oldest = last (right), newest = first (left)
          const oldestData = await redis.lindex(queueKey, -1);
          const newestData = await redis.lindex(queueKey, 0);

          if (oldestData) {
            try {
              oldestOrder = JSON.parse(oldestData);
            } catch (e) {
              // Ignore parse errors
            }
          }

          if (newestData) {
            try {
              newestOrder = JSON.parse(newestData);
            } catch (e) {
              // Ignore parse errors
            }
          }
        }
      } catch (error) {
        // Ignore errors getting order details
      }
    }

    const oldestWaitTime = oldestOrder ? (Date.now() - oldestOrder.timestamp) : null;

    return {
      enabled: queueConfig.enabled !== false,
      queueSize,
      maxQueueSize,
      priorityQueue,
      isProcessing,
      oldestWaitTime,
      oldestOrder: oldestOrder ? {
        strategyId: oldestOrder.orderIntent?.strategyId,
        symbol: oldestOrder.orderIntent?.symbol,
        queuedAt: oldestOrder.queuedAt
      } : null,
      newestOrder: newestOrder ? {
        strategyId: newestOrder.orderIntent?.strategyId,
        symbol: newestOrder.orderIntent?.symbol,
        queuedAt: newestOrder.queuedAt
      } : null
    };
  } catch (error) {
    logger.error('Error getting queue status', {
      error: error.message
    });
    return {
      enabled: false,
      error: error.message
    };
  }
}

/**
 * Clear queue
 * 
 * Clears all orders from queue (useful for testing or emergency).
 * 
 * @returns {Promise<number>} Number of orders cleared
 */
async function clearQueue() {
  try {
    const config = loadConfig();
    const redisConfig = config.redis || {};
    const queueKey = redisConfig.orderQueueKey || 'execution:order_queue';

    // Try to get queue size (may fail if key doesn't exist or wrong type)
    let queueSize = 0;
    try {
      // Try sorted set first (priority queue)
      queueSize = await redis.zcard(queueKey);
    } catch (error) {
      if (error.message.includes('WRONGTYPE')) {
        // Wrong type, try list
        try {
          queueSize = await redis.llen(queueKey);
        } catch (e) {
          // Key might not exist, that's okay
          queueSize = 0;
        }
      } else {
        // Key doesn't exist
        queueSize = 0;
      }
    }
    
    // Clear queue (works for both list and sorted set)
    // Always delete regardless of type
    await redis.del(queueKey);

    logger.warn('Order queue cleared', {
      queueSize,
      queueKey
    });

    return queueSize;
  } catch (error) {
    logger.error('Error clearing queue', {
      error: error.message
    });
    throw error;
  }
}

module.exports = {
  queueOrder,
  processQueuedOrders,
  startQueueProcessor,
  stopQueueProcessor,
  getQueueStatus,
  clearQueue
};

