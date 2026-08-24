/**
 * Signal Subscriber
 * Phase 1.2: Subscribes to signal stream from Signal Generator
 * 
 * Subscribes to Redis Stream 'signal-stream' and forwards signals to processor.
 * Uses Redis Stream consumer groups for reliable message processing.
 * 
 * Signal Format: { strategyId, symbol, direction, confidence, entry, stopPrice, target, timestamp }
 * 
 * ⚠️ CRITICAL: Signal MUST include stopPrice (TIER-1 FIX #3)
 */

const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');
const os = require('os');

// Configuration
// Stream name matches SIGNAL_STREAM constant from shared/constants/redisKeys.ts
const STREAM_KEY = 'signal-stream';
const CONSUMER_GROUP = 'trade-manager';
const CONSUMER_NAME = `worker-${os.hostname()}-${process.pid}`;
const BLOCK_TIME_MS = 1000; // Block for 1 second waiting for new messages
const BATCH_SIZE = 10; // Process up to 10 signals at a time

// State
let isSubscribing = false;
let subscriptionInterval = null;
let lastProcessedId = '0'; // Start from beginning of stream
let signalProcessor = null;

/**
 * Initialize consumer group if it doesn't exist
 * @returns {Promise<void>}
 */
async function initializeConsumerGroup() {
  try {
    // Try to create consumer group, starting from '0' (beginning of stream)
    // If group already exists, this will fail gracefully
    await redis.xgroup('CREATE', STREAM_KEY, CONSUMER_GROUP, '0', 'MKSTREAM');
    logger.info('Created Redis Stream consumer group', {
      stream: STREAM_KEY,
      group: CONSUMER_GROUP
    });
  } catch (error) {
    // Consumer group already exists - this is fine
    if (error.message && error.message.includes('BUSYGROUP')) {
      logger.debug('Consumer group already exists', {
        stream: STREAM_KEY,
        group: CONSUMER_GROUP
      });
    } else {
      // Unexpected error
      logger.error('Failed to create consumer group', {
        stream: STREAM_KEY,
        group: CONSUMER_GROUP,
        error: error.message
      });
      throw error;
    }
  }
}

/**
 * Parse signal from Redis Stream message
 * @param {Array} fields - Redis Stream fields array [field1, value1, field2, value2, ...]
 * @returns {Object|null} Parsed signal object or null if invalid
 */
function parseSignal(fields) {
  try {
    // Fields array format: ['signal', '{"strategyId":"123",...}', ...]
    // Find the 'signal' field and parse its JSON value
    let signalJson = null;
    
    for (let i = 0; i < fields.length; i += 2) {
      if (fields[i] === 'signal') {
        signalJson = fields[i + 1];
        break;
      }
    }
    
    if (!signalJson) {
      logger.warn('Signal message missing "signal" field', { fields });
      return null;
    }
    
    const signal = JSON.parse(signalJson);
    
    // Validate required fields
    if (!signal.strategyId || !signal.symbol || !signal.direction) {
      logger.warn('Signal missing required fields', { signal });
      return null;
    }
    
    // ⚠️ TIER-1 FIX #3: Validate stopPrice is present
    if (!signal.stopPrice && !signal.stopTicks) {
      logger.error('Signal missing stopPrice/stopTicks (TIER-1 FIX #3)', {
        signal,
        strategyId: signal.strategyId,
        symbol: signal.symbol
      });
      return null;
    }
    
    return signal;
  } catch (error) {
    logger.error('Failed to parse signal from stream', {
      error: error.message,
      fields
    });
    return null;
  }
}

/**
 * Process signals from Redis Stream
 * @param {Function} processor - Signal processor function to call for each signal
 * @returns {Promise<void>}
 */
async function processSignals(processor) {
  try {
    // Read messages from consumer group
    // Format: xreadgroup GROUP group consumer COUNT count BLOCK block STREAMS stream id
    const messages = await redis.xreadgroup(
      'GROUP', CONSUMER_GROUP, CONSUMER_NAME,
      'COUNT', BATCH_SIZE,
      'BLOCK', BLOCK_TIME_MS,
      'STREAMS', STREAM_KEY, '>' // '>' means read new messages
    );
    
    // If no messages, messages will be null or empty array
    if (!messages || messages.length === 0) {
      return;
    }
    
    // Process each stream (should only be one: signal-stream)
    for (const [streamName, streamMessages] of messages) {
      if (streamName !== STREAM_KEY) {
        logger.warn('Received message from unexpected stream', { streamName });
        continue;
      }
      
      // Process each message in the stream
      for (const [messageId, fields] of streamMessages) {
        try {
          const signal = parseSignal(fields);
          
          if (!signal) {
            // Invalid signal - acknowledge to remove from pending list
            await redis.xack(STREAM_KEY, CONSUMER_GROUP, messageId);
            continue;
          }
          
          // Forward signal to processor
          await processor(signal);
          
          // Acknowledge message after successful processing
          await redis.xack(STREAM_KEY, CONSUMER_GROUP, messageId);
          
          logger.debug('Signal processed and acknowledged', {
            messageId,
            strategyId: signal.strategyId,
            symbol: signal.symbol,
            direction: signal.direction
          });
          
        } catch (error) {
          logger.error('Error processing signal', {
            messageId,
            error: error.message,
            stack: error.stack
          });
          
          // Don't acknowledge on error - message will be retried
          // After max retries, message will be moved to dead letter queue
        }
      }
    }
  } catch (error) {
    // Handle Redis errors
    if (error.message && error.message.includes('NOGROUP')) {
      // Consumer group doesn't exist - recreate it
      logger.warn('Consumer group not found, recreating...', {
        group: CONSUMER_GROUP,
        stream: STREAM_KEY
      });
      await initializeConsumerGroup();
    } else {
      logger.error('Error reading from signal stream', {
        error: error.message,
        stream: STREAM_KEY,
        group: CONSUMER_GROUP
      });
    }
  }
}

/**
 * Subscribe to signal stream
 * Continuously reads signals from Redis Stream and forwards them to processor
 * 
 * @param {Function} processor - Signal processor function: async (signal) => void
 * @returns {Promise<void>}
 */
async function subscribeToSignalStream(processor) {
  if (!processor || typeof processor !== 'function') {
    throw new Error('Signal processor function is required');
  }
  
  if (isSubscribing) {
    logger.warn('Signal subscriber already running');
    return;
  }
  
  signalProcessor = processor;
  isSubscribing = true;
  
  logger.info('Starting signal subscriber', {
    stream: STREAM_KEY,
    consumerGroup: CONSUMER_GROUP,
    consumerName: CONSUMER_NAME,
    blockTimeMs: BLOCK_TIME_MS,
    batchSize: BATCH_SIZE
  });
  
  // Initialize consumer group
  await initializeConsumerGroup();
  
  // Start subscription loop
  const subscriptionLoop = async () => {
    while (isSubscribing) {
      try {
        await processSignals(signalProcessor);
      } catch (error) {
        logger.error('Error in subscription loop', {
          error: error.message,
          stack: error.stack
        });
        
        // Wait before retrying to avoid tight error loop
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
  };
  
  // Start the loop (non-blocking)
  subscriptionLoop().catch(error => {
    logger.error('Fatal error in signal subscription loop', {
      error: error.message,
      stack: error.stack
    });
    isSubscribing = false;
  });
  
  logger.info('Signal subscriber started', {
    stream: STREAM_KEY,
    consumerGroup: CONSUMER_GROUP,
    consumerName: CONSUMER_NAME
  });
}

/**
 * Stop subscribing to signal stream
 * @returns {Promise<void>}
 */
async function stopSubscription() {
  if (!isSubscribing) {
    return;
  }
  
  logger.info('Stopping signal subscriber', {
    stream: STREAM_KEY,
    consumerGroup: CONSUMER_GROUP,
    consumerName: CONSUMER_NAME
  });
  
  isSubscribing = false;
  
  // Clear any intervals
  if (subscriptionInterval) {
    clearInterval(subscriptionInterval);
    subscriptionInterval = null;
  }
  
  logger.info('Signal subscriber stopped');
}

/**
 * Get subscription status
 * @returns {Object} Subscription status
 */
function getSubscriptionStatus() {
  return {
    isSubscribing,
    stream: STREAM_KEY,
    consumerGroup: CONSUMER_GROUP,
    consumerName: CONSUMER_NAME,
    lastProcessedId
  };
}

/**
 * Claim pending messages for this consumer
 * Useful for recovering messages that were not acknowledged
 * @returns {Promise<number>} Number of messages claimed
 */
async function claimPendingMessages() {
  try {
    // Get pending messages for this consumer
    const pending = await redis.xpending(STREAM_KEY, CONSUMER_GROUP, '-', '+', 100, CONSUMER_NAME);
    
    if (!pending || pending.length === 0) {
      return 0;
    }
    
    // Claim messages that are idle for more than 60 seconds
    const minIdleTime = 60000; // 60 seconds
    const messageIds = pending.map(msg => msg[0]);
    
    if (messageIds.length === 0) {
      return 0;
    }
    
    const claimed = await redis.xclaim(
      STREAM_KEY,
      CONSUMER_GROUP,
      CONSUMER_NAME,
      minIdleTime,
      ...messageIds
    );
    
    logger.info('Claimed pending messages', {
      claimed: claimed.length,
      totalPending: pending.length
    });
    
    // Process claimed messages
    for (const [messageId, fields] of claimed) {
      try {
        const signal = parseSignal(fields);
        if (signal && signalProcessor) {
          await signalProcessor(signal);
          await redis.xack(STREAM_KEY, CONSUMER_GROUP, messageId);
        }
      } catch (error) {
        logger.error('Error processing claimed message', {
          messageId,
          error: error.message
        });
      }
    }
    
    return claimed.length;
  } catch (error) {
    logger.error('Error claiming pending messages', {
      error: error.message
    });
    return 0;
  }
}

module.exports = {
  subscribeToSignalStream,
  stopSubscription,
  getSubscriptionStatus,
  claimPendingMessages
};

