/**
 * OrderIntent Processor
 * Phase 2.2: OrderIntent Subscriber
 * 
 * Subscribes to order-intent-queue from Trade Manager and processes OrderIntent objects.
 * Validates OrderIntent format and routes to order placer for execution.
 * 
 * ⚠️ CRITICAL: This is the Execution Service entry point
 * All OrderIntents must pass validation before execution
 */

const { Worker } = require('bullmq');
const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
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
 * Validate OrderIntent format
 * Ensures OrderIntent matches the expected structure from Trade Manager
 * 
 * @param {Object} orderIntent - OrderIntent object to validate
 * @returns {Object} Validation result: { valid: boolean, errors: string[] }
 */
function validateOrderIntent(orderIntent) {
  const errors = [];

  // Required fields
  const requiredFields = ['strategyId', 'symbol', 'direction', 'quantity', 'entry', 'stop'];
  for (const field of requiredFields) {
    if (!orderIntent[field]) {
      errors.push(`Missing required field: ${field}`);
    }
  }

  // Validate direction
  if (orderIntent.direction && !['long', 'short'].includes(orderIntent.direction)) {
    errors.push(`Invalid direction: ${orderIntent.direction}. Must be 'long' or 'short'`);
  }

  // Validate quantity
  if (orderIntent.quantity !== undefined) {
    if (!Number.isFinite(orderIntent.quantity) || orderIntent.quantity <= 0) {
      errors.push(`Invalid quantity: ${orderIntent.quantity}. Must be a positive number`);
    }
  }

  // Validate prices
  if (orderIntent.entry !== undefined) {
    if (!Number.isFinite(orderIntent.entry) || orderIntent.entry <= 0) {
      errors.push(`Invalid entry price: ${orderIntent.entry}`);
    }
  }

  if (orderIntent.stop !== undefined) {
    if (!Number.isFinite(orderIntent.stop) || orderIntent.stop <= 0) {
      errors.push(`Invalid stop price: ${orderIntent.stop}`);
    }
  }

  // Validate target (optional but should be positive if provided)
  if (orderIntent.target !== undefined && orderIntent.target !== null) {
    if (!Number.isFinite(orderIntent.target) || orderIntent.target <= 0) {
      errors.push(`Invalid target price: ${orderIntent.target}`);
    }
  }

  // Validate riskMetrics structure
  if (!orderIntent.riskMetrics || typeof orderIntent.riskMetrics !== 'object') {
    errors.push('OrderIntent missing riskMetrics object');
  } else {
    const requiredRiskMetrics = ['portfolioHeat', 'drawdown', 'factorExposure', 'dollarRiskAtStop'];
    for (const field of requiredRiskMetrics) {
      if (field === 'factorExposure') {
        if (!orderIntent.riskMetrics.factorExposure || typeof orderIntent.riskMetrics.factorExposure !== 'object') {
          errors.push(`OrderIntent missing required riskMetrics.factorExposure object`);
        } else {
          const requiredFactors = ['momentum', 'meanReversion', 'carry'];
          for (const factor of requiredFactors) {
            if (!Number.isFinite(orderIntent.riskMetrics.factorExposure[factor])) {
              errors.push(`OrderIntent missing required riskMetrics.factorExposure.${factor}`);
            }
          }
        }
      } else {
        if (!Number.isFinite(orderIntent.riskMetrics[field])) {
          errors.push(`OrderIntent missing required riskMetrics.${field}`);
        }
      }
    }
  }

  // Validate ocaFingerprint
  if (!orderIntent.ocaFingerprint || typeof orderIntent.ocaFingerprint !== 'string') {
    errors.push('OrderIntent missing ocaFingerprint');
  }

  // Validate timestamp
  if (orderIntent.timestamp !== undefined) {
    if (!Number.isFinite(orderIntent.timestamp) || orderIntent.timestamp <= 0) {
      errors.push(`Invalid timestamp: ${orderIntent.timestamp}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

/**
 * Route OrderIntent to order placer
 * Phase 2.3: Routes to order placer for execution
 * 
 * @param {Object} orderIntent - Validated OrderIntent object
 * @returns {Promise<Object>} Order placement result
 */
async function routeToOrderPlacer(orderIntent) {
  // Import order placer
  const { placeOrder } = require('../execution/orderPlacer');
  
  // Place order via order placer
  return await placeOrder(orderIntent);
}

/**
 * Process OrderIntent from queue
 * Validates format and routes to order placer
 * 
 * @param {Object} orderIntent - OrderIntent object from queue
 * @returns {Promise<Object>} Processing result
 */
async function processOrderIntent(orderIntent) {
  const startTime = Date.now();

  try {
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

    logger.debug('OrderIntent validated successfully', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      quantity: orderIntent.quantity,
      entry: orderIntent.entry,
      stop: orderIntent.stop,
      target: orderIntent.target,
      ocaFingerprint: orderIntent.ocaFingerprint,
      riskAdjusted: orderIntent.riskAdjusted
    });

    // Route to order placer
    const result = await routeToOrderPlacer(orderIntent);

    const duration = Date.now() - startTime;
    logger.info('OrderIntent processed successfully', {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol,
      direction: orderIntent.direction,
      duration,
      validated: true
    });

    return {
      ...result,
      validated: true,
      duration
    };
  } catch (error) {
    const duration = Date.now() - startTime;
    logger.error('Error processing OrderIntent', {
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

/**
 * Subscribe to order-intent-queue
 * Creates BullMQ Worker to process OrderIntent jobs from Trade Manager
 * 
 * @param {Object} options - Worker options
 * @param {number} options.concurrency - Number of concurrent jobs (default: 2)
 * @returns {Worker} BullMQ Worker instance
 */
function subscribeToOrderIntentQueue(options = {}) {
  const config = loadConfig();
  const concurrency = options.concurrency || 2;

  logger.info('Initializing OrderIntent subscriber', {
    queue: 'order-intent-queue',
    concurrency,
    configLoaded: !!config
  });

  // Create BullMQ Worker to process OrderIntent jobs
  const worker = new Worker('order-intent-queue', async (job) => {
    const orderIntent = job.data; // OrderIntent object from Trade Manager
    
    try {
      logger.info('Processing OrderIntent from queue', {
        queue: 'order-intent-queue',
        jobId: job.id,
        strategyId: orderIntent?.strategyId,
        symbol: orderIntent?.symbol,
        direction: orderIntent?.direction,
        quantity: orderIntent?.quantity
      });

      await job.updateProgress(10);

      // Process OrderIntent (validate and route to placer)
      const result = await processOrderIntent(orderIntent);

      await job.updateProgress(100);

      logger.info('OrderIntent job completed', {
        queue: 'order-intent-queue',
        jobId: job.id,
        strategyId: orderIntent.strategyId,
        symbol: orderIntent.symbol,
        validated: result.validated
      });

      return result;
    } catch (error) {
      logger.error(`OrderIntent job ${job.id} failed`, {
        error: error.message,
        stack: error.stack,
        jobId: job.id,
        attemptsMade: job.attemptsMade || 0,
        orderIntent: {
          strategyId: orderIntent?.strategyId,
          symbol: orderIntent?.symbol,
          direction: orderIntent?.direction
        }
      });
      throw error; // Re-throw to trigger retry mechanism
    }
  }, {
    connection: redis,
    concurrency,
    lockDuration: 60000, // 60 seconds lock duration for order processing
    maxStalledCount: 1, // Retry stalled jobs once
    stalledInterval: 15000, // Check for stalled jobs every 15s
    removeOnComplete: {
      count: 500, // Keep last 500 completed jobs (audit trail)
      age: 86400 // Remove completed jobs older than 24 hours
    },
    removeOnFail: {
      count: 200 // Keep last 200 failed jobs for debugging
    },
    maxRetriesPerRequest: null, // Required for workers - no limit
    enableOfflineQueue: true // Buffer jobs during Redis disconnects
  });

  // Worker event handlers
  worker.on('completed', (job, result) => {
    logger.debug('OrderIntent job completed', {
      jobId: job.id,
      queue: 'order-intent-queue',
      strategyId: result?.orderIntent?.strategyId,
      symbol: result?.orderIntent?.symbol
    });
  });

  worker.on('failed', async (job, err) => {
    logger.error(`OrderIntent job ${job.id} failed after ${job.attemptsMade} attempts`, {
      error: err.message,
      stack: err.stack,
      queue: 'order-intent-queue',
      jobId: job.id,
      attemptsMade: job.attemptsMade,
      orderIntent: {
        strategyId: job.data?.strategyId,
        symbol: job.data?.symbol,
        direction: job.data?.direction
      }
    });
  });

  worker.on('progress', (job, progress) => {
    logger.debug(`OrderIntent job ${job.id} progress ${progress}%`, {
      jobId: job.id,
      queue: 'order-intent-queue',
      progress
    });
  });

  worker.on('drained', () => {
    logger.info('OrderIntent queue drained', {
      queue: 'order-intent-queue'
    });
  });

  logger.info('OrderIntent subscriber initialized', {
    queue: 'order-intent-queue',
    concurrency
  });

  return worker;
}

module.exports = {
  subscribeToOrderIntentQueue,
  validateOrderIntent,
  processOrderIntent,
  routeToOrderPlacer
};

