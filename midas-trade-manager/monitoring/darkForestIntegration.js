/**
 * Dark Forest Monitor Integration
 * Phase 6.3: Real-Time Strategy Pause from Dark Forest Monitor
 * 
 * Subscribes to `strategy-health` pub/sub channel from midas-darkforest module.
 * Auto-pauses strategies that Dark Forest Monitor marks as decaying.
 * 
 * ⚠️ TIER-1 FIX #2: This is the real-time integration that complements
 * the strategy health check in Signal Processor (which checks Redis key).
 * 
 * Decay Conditions (same thresholds as Alpha Miner):
 * - half_life_months < 6
 * - toxicity > 0.7
 * 
 * When strategy is marked as DECAYING:
 * - Immediately block new signals (sets Redis key)
 * - Pause strategy in Strategy Registry (database + Redis flag)
 * - Log pause action
 * - Send alert
 * 
 * When strategy is marked as HEALTHY:
 * - Unblock strategy (removes Redis key)
 * - Resume strategy in Strategy Registry (if paused by Dark Forest)
 */

const redis = require('../../config/redisConfig');
const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');
const { sendAlert } = require('../../utils/alerting');
const { getDarkForestIntegrationConfig } = require('../config/configLoader');

// Redis key patterns (matching shared/constants/redisKeys.ts)
const STRATEGY_HEALTH_CHANNEL = 'strategy-health';
const getStrategyHealthKey = (strategyId) => `strategy:health:${strategyId}`;
const STRATEGY_HEALTH_TTL_SECONDS = 86400; // 24 hours

// Decay thresholds (matching Alpha Miner)
const DECAY_THRESHOLDS = {
  MIN_HALF_LIFE_MONTHS: 6,
  MAX_TOXICITY: 0.7
};

// State tracking
let isSubscribed = false;
let subscriber = null;
let blockedStrategies = new Set(); // Track strategies blocked by Dark Forest

/**
 * Parse strategy health message from Redis pub/sub
 * @param {string} jsonString - JSON string from Redis pub/sub
 * @returns {Object|null} Parsed message or null if invalid
 */
function parseStrategyHealthMessage(jsonString) {
  try {
    const parsed = JSON.parse(jsonString);
    
    // Validate required fields
    if (typeof parsed.id !== 'number' && typeof parsed.id !== 'string') {
      logger.warn('Invalid strategy health message: missing or invalid id', { parsed });
      return null;
    }
    
    if (typeof parsed.half_life_months !== 'number') {
      logger.warn('Invalid strategy health message: missing or invalid half_life_months', { parsed });
      return null;
    }
    
    if (typeof parsed.toxicity !== 'number') {
      logger.warn('Invalid strategy health message: missing or invalid toxicity', { parsed });
      return null;
    }
    
    if (parsed.status !== 'HEALTHY' && parsed.status !== 'DECAYING') {
      logger.warn('Invalid strategy health message: invalid status', { parsed });
      return null;
    }
    
    return {
      id: parsed.id.toString(), // Normalize to string
      half_life_months: parsed.half_life_months,
      toxicity: parsed.toxicity,
      status: parsed.status,
      timestamp: parsed.timestamp || Date.now()
    };
  } catch (error) {
    logger.error('Error parsing strategy health message', {
      error: error.message,
      jsonString
    });
    return null;
  }
}

/**
 * Check if strategy meets decay conditions
 * @param {Object} message - Strategy health message
 * @returns {boolean} True if strategy is decaying
 */
function isStrategyDecaying(message) {
  return message.half_life_months < DECAY_THRESHOLDS.MIN_HALF_LIFE_MONTHS ||
         message.toxicity > DECAY_THRESHOLDS.MAX_TOXICITY;
}

/**
 * Block strategy from generating new signals
 * Sets Redis key that Signal Processor checks (TIER-1 FIX #2)
 * @param {string} strategyId - Strategy ID
 * @param {Object} healthData - Health data to store
 * @returns {Promise<void>}
 */
async function blockStrategy(strategyId, healthData) {
  try {
    const healthKey = getStrategyHealthKey(strategyId);
    const healthValue = JSON.stringify({
      status: 'DECAYING',
      halfLifeMonths: healthData.half_life_months,
      toxicity: healthData.toxicity,
      timestamp: healthData.timestamp,
      blockedBy: 'DARK_FOREST_MONITOR'
    });
    
    // Set Redis key with 24-hour TTL
    await redis.setex(healthKey, STRATEGY_HEALTH_TTL_SECONDS, healthValue);
    
    // Track blocked strategy
    blockedStrategies.add(strategyId);
    
    logger.info('Strategy blocked by Dark Forest Monitor', {
      strategyId,
      halfLifeMonths: healthData.half_life_months,
      toxicity: healthData.toxicity
    });
  } catch (error) {
    logger.error('Error blocking strategy', {
      strategyId,
      error: error.message
    });
    throw error;
  }
}

/**
 * Unblock strategy (allows new signals)
 * Removes Redis key that Signal Processor checks
 * @param {string} strategyId - Strategy ID
 * @returns {Promise<void>}
 */
async function unblockStrategy(strategyId) {
  try {
    const healthKey = getStrategyHealthKey(strategyId);
    await redis.del(healthKey);
    
    // Remove from blocked set
    blockedStrategies.delete(strategyId);
    
    logger.info('Strategy unblocked by Dark Forest Monitor', {
      strategyId
    });
  } catch (error) {
    logger.error('Error unblocking strategy', {
      strategyId,
      error: error.message
    });
    throw error;
  }
}

/**
 * Pause strategy in Strategy Registry
 * Updates database and sets Redis flag
 * @param {string} strategyId - Strategy ID
 * @param {string} reason - Reason for pause (default: 'DARK_FOREST_DECAY')
 * @returns {Promise<void>}
 */
async function pauseStrategy(strategyId, reason = 'DARK_FOREST_DECAY') {
  try {
    // Find all deployments for this strategy
    const deploymentsResult = await pool.query(
      `SELECT id FROM strategy_deployments 
       WHERE strategy_id = $1 AND status = 'active'`,
      [strategyId]
    );
    
    const deployments = deploymentsResult.rows;
    
    if (deployments.length === 0) {
      logger.debug('No active deployments found for strategy', { strategyId });
      return;
    }
    
    // Pause each deployment
    for (const deployment of deployments) {
      await pool.query(
        `UPDATE strategy_deployments 
         SET status = 'paused', 
             paused_at = CURRENT_TIMESTAMP, 
             updated_at = CURRENT_TIMESTAMP,
             pause_reason = $1
         WHERE id = $2`,
        [reason, deployment.id]
      );
      
      // Set Redis flag (used by Signal Generator)
      await redis.set(`deployment:${deployment.id}:paused`, 'true');
      await redis.set(`deployment:${deployment.id}:pause_reason`, reason);
    }
    
    logger.info('Strategy paused in Strategy Registry', {
      strategyId,
      deploymentCount: deployments.length,
      reason
    });
  } catch (error) {
    logger.error('Error pausing strategy in Strategy Registry', {
      strategyId,
      error: error.message
    });
    throw error;
  }
}

/**
 * Resume strategy in Strategy Registry
 * Only resumes if paused by Dark Forest Monitor
 * @param {string} strategyId - Strategy ID
 * @returns {Promise<void>}
 */
async function resumeStrategy(strategyId) {
  try {
    // Find all deployments paused by Dark Forest Monitor
    const deploymentsResult = await pool.query(
      `SELECT id FROM strategy_deployments 
       WHERE strategy_id = $1 
         AND status = 'paused' 
         AND pause_reason = 'DARK_FOREST_DECAY'`,
      [strategyId]
    );
    
    const deployments = deploymentsResult.rows;
    
    if (deployments.length === 0) {
      logger.debug('No Dark Forest paused deployments found for strategy', { strategyId });
      return;
    }
    
    // Resume each deployment
    for (const deployment of deployments) {
      await pool.query(
        `UPDATE strategy_deployments 
         SET status = 'active', 
             paused_at = NULL, 
             updated_at = CURRENT_TIMESTAMP,
             pause_reason = NULL
         WHERE id = $2`,
        [deployment.id]
      );
      
      // Remove Redis flags
      await redis.del(`deployment:${deployment.id}:paused`);
      await redis.del(`deployment:${deployment.id}:pause_reason`);
    }
    
    logger.info('Strategy resumed in Strategy Registry', {
      strategyId,
      deploymentCount: deployments.length
    });
  } catch (error) {
    logger.error('Error resuming strategy in Strategy Registry', {
      strategyId,
      error: error.message
    });
    throw error;
  }
}

/**
 * Log strategy pause action
 * @param {string} strategyId - Strategy ID
 * @param {string} reason - Reason for pause
 * @param {Object} context - Additional context
 * @returns {Promise<void>}
 */
async function logStrategyPause(strategyId, reason, context) {
  try {
    // Log to database (if strategy_pause_logs table exists)
    // For now, just log to application logs
    logger.info('Strategy pause logged', {
      strategyId,
      reason,
      context,
      timestamp: Date.now()
    });
    
    // TODO: Phase 6.3 - Add database logging if table exists
    // await pool.query(
    //   'INSERT INTO strategy_pause_logs (strategy_id, reason, context_data, created_at) VALUES ($1, $2, $3, NOW())',
    //   [strategyId, reason, JSON.stringify(context)]
    // );
  } catch (error) {
    logger.warn('Error logging strategy pause', {
      strategyId,
      error: error.message
    });
    // Don't throw - logging failures shouldn't break the flow
  }
}

/**
 * Handle strategy health message from Dark Forest Monitor
 * @param {Object} message - Parsed strategy health message
 * @returns {Promise<void>}
 */
async function handleStrategyHealthMessage(message) {
  try {
    const { id: strategyId, half_life_months, toxicity, status, timestamp } = message;
    
    // Check if strategy meets decay conditions
    const isDecaying = isStrategyDecaying(message);
    
    if (status === 'DECAYING' || isDecaying) {
      // Strategy is decaying - block and pause
      logger.warn('Dark Forest Monitor detected strategy decay', {
        strategyId,
        halfLifeMonths: half_life_months,
        toxicity,
        status,
        timestamp
      });
      
      // Immediately block new signals from this strategyId
      await blockStrategy(strategyId, {
        half_life_months,
        toxicity,
        timestamp
      });
      
      // Pause strategy in Strategy Registry
      await pauseStrategy(strategyId, 'DARK_FOREST_DECAY');
      
      // Log pause action
      await logStrategyPause(strategyId, 'DARK_FOREST_DECAY', {
        halfLifeMonths: half_life_months,
        toxicity,
        timestamp
      });
      
      // Send alert
      await sendAlert({
        type: 'strategy-decay-detected',
        category: 'risk',
        severity: 'warning',
        title: 'Strategy Decay Detected',
        message: `Strategy ${strategyId} marked as decaying by Dark Forest Monitor - auto-paused. Half-life: ${half_life_months.toFixed(2)} months, Toxicity: ${(toxicity * 100).toFixed(2)}%`,
        context_data: {
          strategyId,
          halfLifeMonths: half_life_months,
          toxicity,
          status,
          timestamp,
          thresholdHalfLife: DECAY_THRESHOLDS.MIN_HALF_LIFE_MONTHS,
          thresholdToxicity: DECAY_THRESHOLDS.MAX_TOXICITY
        },
        source: 'dark-forest-integration'
      });
      
    } else if (status === 'HEALTHY') {
      // Strategy recovered - unblock and resume
      logger.info('Dark Forest Monitor reports strategy recovery', {
        strategyId,
        halfLifeMonths: half_life_months,
        toxicity,
        status,
        timestamp
      });
      
      // Unblock strategy (removes Redis key)
      await unblockStrategy(strategyId);
      
      // Resume strategy in Strategy Registry (only if paused by Dark Forest)
      await resumeStrategy(strategyId);
      
      // Send recovery alert
      await sendAlert({
        type: 'strategy-recovery-detected',
        category: 'risk',
        severity: 'info',
        title: 'Strategy Recovery Detected',
        message: `Strategy ${strategyId} recovered and marked as healthy by Dark Forest Monitor - auto-resumed. Half-life: ${half_life_months.toFixed(2)} months, Toxicity: ${(toxicity * 100).toFixed(2)}%`,
        context_data: {
          strategyId,
          halfLifeMonths: half_life_months,
          toxicity,
          status,
          timestamp
        },
        source: 'dark-forest-integration'
      });
    }
    
  } catch (error) {
    logger.error('Error handling strategy health message', {
      message,
      error: error.message,
      stack: error.stack
    });
  }
}

/**
 * Subscribe to strategy-health pub/sub channel
 * @returns {Promise<void>}
 */
async function subscribeToDarkForestMonitor() {
  if (isSubscribed) {
    logger.warn('Already subscribed to Dark Forest Monitor');
    return;
  }
  
  try {
    const config = getDarkForestIntegrationConfig();
    
    if (!config.enabled) {
      logger.info('Dark Forest integration disabled in config');
      return;
    }
    
    // Create a separate Redis connection for pub/sub (required by ioredis)
    // Note: ioredis requires separate connections for pub/sub and regular commands
    // We'll create a duplicate connection using the same config as the main redis connection
    const Redis = require('ioredis');
    const os = require('os');
    
    // Determine environment (same logic as redisConfig.js)
    const getEnvironment = () => {
      const hostname = os.hostname();
      if (process.env.NODE_ENV) return process.env.NODE_ENV;
      if (process.env.HOSTNAME === 'production') return 'production';
      if (process.env.HOSTNAME === 'development') return 'development';
      if (hostname.includes('ip-')) return 'production';
      if (hostname.includes('localhost')) return 'development';
      return 'development';
    };
    
    const environment = getEnvironment();
    
    // Get Redis config based on environment
    const redisOptions = environment === 'production' ? {
      host: process.env.REDIS_HOST_AWS || '127.0.0.1',
      port: parseInt(process.env.REDIS_PORT_AWS, 10) || 6379,
      password: (process.env.REDIS_PASSWORD_AWS && process.env.REDIS_PASSWORD_AWS.trim() !== '') 
        ? process.env.REDIS_PASSWORD_AWS 
        : undefined,
      maxRetriesPerRequest: null
    } : {
      host: process.env.REDIS_HOST_LOCAL || '127.0.0.1',
      port: parseInt(process.env.REDIS_PORT_LOCAL, 10) || 6379,
      password: (process.env.REDIS_PASSWORD_LOCAL && process.env.REDIS_PASSWORD_LOCAL.trim() !== '') 
        ? process.env.REDIS_PASSWORD_LOCAL 
        : undefined,
      maxRetriesPerRequest: null
    };
    
    subscriber = new Redis(redisOptions);
    
    // Subscribe to strategy-health channel
    await subscriber.subscribe(STRATEGY_HEALTH_CHANNEL);
    
    logger.info('Subscribed to Dark Forest Monitor', {
      channel: STRATEGY_HEALTH_CHANNEL,
      decayThresholds: DECAY_THRESHOLDS
    });
    
    // Handle messages
    subscriber.on('message', async (channel, message) => {
      if (channel !== STRATEGY_HEALTH_CHANNEL) {
        return;
      }
      
      try {
        const parsedMessage = parseStrategyHealthMessage(message);
        if (parsedMessage) {
          await handleStrategyHealthMessage(parsedMessage);
        }
      } catch (error) {
        logger.error('Error processing strategy health message', {
          channel,
          message,
          error: error.message
        });
      }
    });
    
    // Handle errors
    subscriber.on('error', (error) => {
      logger.error('Dark Forest Monitor subscriber error', {
        error: error.message,
        stack: error.stack
      });
    });
    
    isSubscribed = true;
    
  } catch (error) {
    logger.error('Error subscribing to Dark Forest Monitor', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Unsubscribe from Dark Forest Monitor
 * @returns {Promise<void>}
 */
async function unsubscribeFromDarkForestMonitor() {
  if (!isSubscribed || !subscriber) {
    return;
  }
  
  try {
    await subscriber.unsubscribe(STRATEGY_HEALTH_CHANNEL);
    await subscriber.quit();
    subscriber = null;
    isSubscribed = false;
    
    logger.info('Unsubscribed from Dark Forest Monitor');
  } catch (error) {
    logger.error('Error unsubscribing from Dark Forest Monitor', {
      error: error.message
    });
  }
}

/**
 * Get subscription status
 * @returns {Object} Status information
 */
function getSubscriptionStatus() {
  return {
    isSubscribed,
    channel: STRATEGY_HEALTH_CHANNEL,
    blockedStrategiesCount: blockedStrategies.size,
    blockedStrategies: Array.from(blockedStrategies),
    decayThresholds: DECAY_THRESHOLDS
  };
}

/**
 * Get blocked strategies
 * @returns {Array<string>} Array of blocked strategy IDs
 */
function getBlockedStrategies() {
  return Array.from(blockedStrategies);
}

/**
 * Check if strategy is blocked
 * @param {string} strategyId - Strategy ID
 * @returns {boolean} True if strategy is blocked
 */
function isStrategyBlocked(strategyId) {
  return blockedStrategies.has(strategyId);
}

// Handle graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, unsubscribing from Dark Forest Monitor...');
  await unsubscribeFromDarkForestMonitor();
});

process.on('SIGINT', async () => {
  logger.info('SIGINT received, unsubscribing from Dark Forest Monitor...');
  await unsubscribeFromDarkForestMonitor();
});

module.exports = {
  subscribeToDarkForestMonitor,
  unsubscribeFromDarkForestMonitor,
  getSubscriptionStatus,
  getBlockedStrategies,
  isStrategyBlocked,
  blockStrategy,
  unblockStrategy,
  pauseStrategy,
  resumeStrategy,
  handleStrategyHealthMessage,
  parseStrategyHealthMessage,
  isStrategyDecaying
};

