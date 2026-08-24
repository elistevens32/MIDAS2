/**
 * Simulated Stops for Targets
 * Phase 8.3: Simulated Orders
 * 
 * TIER-2 STRONGLY RECOMMENDED: Use simulated stops for targets instead of native limit orders.
 * Prevents exchange from seeing target prices by monitoring price and executing market orders when target hit.
 * 
 * ⚠️ CRITICAL: This prevents target price leakage to the exchange
 * 
 * **Why:** Native take-profit orders leak your target to the exchange
 * **Solution:** Monitor price internally and execute market order when target hit
 */

const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const { getCurrentMarketPrice } = require('./simulatedOrder');
const { placeLimitOrder } = require('../native/limitOrder');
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

// Active target monitors (orderId -> intervalId)
const activeMonitors = new Map();
const SIMULATED_TARGET_PREFIX = 'simulated:target:';
const SIMULATED_TARGET_TTL = 86400; // 24 hours TTL

/**
 * Place simulated target
 * 
 * Sets up price monitoring for a target price.
 * When target is hit, executes a market order to close the position.
 * 
 * @param {Object} orderIntent - OrderIntent object with target price
 * @param {string} parentOrderId - Parent order ID (entry order)
 * @param {number} filledEntryPrice - Price at which entry order was filled
 * @returns {Promise<Object>} Target monitor result: { monitorId: string, targetPrice: number }
 */
async function placeSimulatedTarget(orderIntent, parentOrderId, filledEntryPrice) {
  try {
    const config = loadConfig();
    const simulatedTargetsConfig = config.executionMode?.simulatedTargets || {};

    // Check if simulated targets are enabled
    if (simulatedTargetsConfig.enabled === false) {
      logger.warn('Simulated targets disabled, skipping', {
        parentOrderId,
        symbol: orderIntent.symbol
      });
      return {
        enabled: false,
        reason: 'Simulated targets disabled in configuration'
      };
    }

    if (!orderIntent.target || orderIntent.target <= 0) {
      throw new Error('Target price is required for simulated target');
    }

    if (!parentOrderId) {
      throw new Error('Parent order ID is required');
    }

    const targetPrice = orderIntent.target;
    const direction = orderIntent.direction;
    const symbol = orderIntent.symbol;
    const quantity = orderIntent.quantity;
    const checkIntervalMs = 100; // Check every 100ms (as per plan)

    logger.info('Placing simulated target monitor', {
      parentOrderId,
      symbol,
      direction,
      targetPrice,
      filledEntryPrice,
      quantity
    });

    // Create monitor ID
    const monitorId = `${parentOrderId}:target`;

    // Set up price monitor
    const priceMonitor = setInterval(async () => {
      try {
        const currentPrice = await getCurrentMarketPrice(symbol);

        let targetHit = false;

        if (direction === 'long' && currentPrice >= targetPrice) {
          // Long position: target hit when price >= target
          targetHit = true;
        } else if (direction === 'short' && currentPrice <= targetPrice) {
          // Short position: target hit when price <= target
          targetHit = true;
        }

        if (targetHit) {
          logger.info('Simulated target HIT - executing market order', {
            parentOrderId,
            monitorId,
            symbol,
            direction,
            targetPrice,
            currentPrice,
            quantity
          });

          // Stop monitoring
          clearInterval(priceMonitor);
          activeMonitors.delete(monitorId);

          // Execute market order to close position
          // Use limit order at current market price (safer than true market order, executes immediately)
          const closeOrderIntent = {
            strategyId: orderIntent.strategyId,
            symbol: symbol,
            direction: direction === 'long' ? 'short' : 'long', // Opposite direction to close
            quantity: quantity,
            entry: currentPrice, // Use current price as limit (effectively market order)
            stop: null,
            target: null,
            riskAdjusted: orderIntent.riskAdjusted,
            riskMetrics: orderIntent.riskMetrics,
            ocaFingerprint: orderIntent.ocaFingerprint,
            timestamp: Date.now()
          };

          try {
            // Check execution mode - use appropriate order placement
            const config = loadConfig();
            const executionMode = config.executionMode?.default || 'native';
            const simulatedEnabled = config.executionMode?.options?.simulated?.enabled !== false;

            let closeResult;

            if (executionMode === 'simulated' && simulatedEnabled) {
              // Use simulated order placement
              const { placeSimulatedOrder } = require('./simulatedOrder');
              closeResult = await placeSimulatedOrder(closeOrderIntent);
            } else {
              // Use native limit order at current price (executes immediately, like market order)
              const { placeLimitOrder } = require('../native/limitOrder');
              closeResult = await placeLimitOrder(closeOrderIntent, {
                limitPrice: currentPrice
              });
            }

            logger.info('Simulated target executed - position closed', {
              parentOrderId,
              monitorId,
              symbol,
              targetPrice,
              currentPrice,
              closeOrderId: closeResult.orderId
            });

            // Update monitor status in Redis
            await updateMonitorStatus(monitorId, {
              status: 'EXECUTED',
              executedAt: new Date().toISOString(),
              executedPrice: currentPrice,
              closeOrderId: closeResult.orderId
            });

            // Clean up monitor
            await removeMonitor(monitorId);

          } catch (error) {
            logger.error('Error executing simulated target order', {
              parentOrderId,
              monitorId,
              symbol,
              targetPrice,
              currentPrice,
              error: error.message,
              stack: error.stack
            });

            // Update monitor status to ERROR
            await updateMonitorStatus(monitorId, {
              status: 'ERROR',
              error: error.message,
              errorAt: new Date().toISOString()
            });
          }
        }
      } catch (error) {
        logger.error('Error in simulated target price monitor', {
          monitorId,
          symbol,
          error: error.message
        });
      }
    }, checkIntervalMs);

    // Store monitor reference
    activeMonitors.set(monitorId, priceMonitor);

    // Store monitor metadata in Redis
    const monitorData = {
      parentOrderId,
      monitorId,
      symbol,
      direction,
      targetPrice,
      filledEntryPrice,
      quantity,
      strategyId: orderIntent.strategyId,
      createdAt: new Date().toISOString(),
      status: 'ACTIVE',
      checkIntervalMs
    };

    const monitorKey = `${SIMULATED_TARGET_PREFIX}${monitorId}`;
    await redis.setex(monitorKey, SIMULATED_TARGET_TTL, JSON.stringify(monitorData));

    // Add to active monitors set
    await redis.sadd('simulated:targets:active', monitorId);
    await redis.expire('simulated:targets:active', SIMULATED_TARGET_TTL);

    logger.info('Simulated target monitor started', {
      monitorId,
      parentOrderId,
      symbol,
      targetPrice,
      checkIntervalMs
    });

    return {
      success: true,
      monitorId,
      targetPrice,
      parentOrderId,
      symbol,
      direction,
      checkIntervalMs
    };

  } catch (error) {
    logger.error('Error placing simulated target', {
      orderIntent: {
        strategyId: orderIntent?.strategyId,
        symbol: orderIntent?.symbol,
        target: orderIntent?.target
      },
      parentOrderId,
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Get simulated target monitor
 * 
 * Retrieves monitor information by monitor ID.
 * 
 * @param {string} monitorId - Monitor ID
 * @returns {Promise<Object|null>} Monitor object or null if not found
 */
async function getSimulatedTarget(monitorId) {
  try {
    const monitorKey = `${SIMULATED_TARGET_PREFIX}${monitorId}`;
    const monitorData = await redis.get(monitorKey);

    if (!monitorData) {
      return null;
    }

    return JSON.parse(monitorData);
  } catch (error) {
    logger.error('Error getting simulated target', {
      monitorId,
      error: error.message
    });
    return null;
  }
}

/**
 * Update monitor status
 * 
 * Updates monitor status in Redis.
 * 
 * @param {string} monitorId - Monitor ID
 * @param {Object} updates - Status updates
 * @returns {Promise<boolean>} True if updated successfully
 */
async function updateMonitorStatus(monitorId, updates) {
  try {
    const monitor = await getSimulatedTarget(monitorId);
    if (!monitor) {
      return false;
    }

    const updatedMonitor = {
      ...monitor,
      ...updates,
      updatedAt: new Date().toISOString()
    };

    const monitorKey = `${SIMULATED_TARGET_PREFIX}${monitorId}`;
    await redis.setex(monitorKey, SIMULATED_TARGET_TTL, JSON.stringify(updatedMonitor));

    return true;
  } catch (error) {
    logger.error('Error updating monitor status', {
      monitorId,
      updates,
      error: error.message
    });
    return false;
  }
}

/**
 * Remove simulated target monitor
 * 
 * Stops monitoring and removes monitor from Redis.
 * 
 * @param {string} monitorId - Monitor ID
 * @returns {Promise<boolean>} True if removed successfully
 */
async function removeMonitor(monitorId) {
  try {
    // Stop interval if active
    const intervalId = activeMonitors.get(monitorId);
    if (intervalId) {
      clearInterval(intervalId);
      activeMonitors.delete(monitorId);
    }

    // Remove from Redis
    const monitorKey = `${SIMULATED_TARGET_PREFIX}${monitorId}`;
    await redis.del(monitorKey);

    // Remove from active set
    await redis.srem('simulated:targets:active', monitorId);

    logger.info('Simulated target monitor removed', {
      monitorId
    });

    return true;
  } catch (error) {
    logger.error('Error removing simulated target monitor', {
      monitorId,
      error: error.message
    });
    return false;
  }
}

/**
 * Remove simulated target by parent order ID
 * 
 * Convenience function to remove monitor by parent order ID.
 * 
 * @param {string} parentOrderId - Parent order ID
 * @returns {Promise<boolean>} True if removed successfully
 */
async function removeMonitorByParentOrder(parentOrderId) {
  try {
    const monitorId = `${parentOrderId}:target`;
    return await removeMonitor(monitorId);
  } catch (error) {
    logger.error('Error removing monitor by parent order', {
      parentOrderId,
      error: error.message
    });
    return false;
  }
}

/**
 * Get all active simulated targets
 * 
 * Returns all currently active target monitors.
 * 
 * @returns {Promise<Array>} Array of monitor objects
 */
async function getActiveSimulatedTargets() {
  try {
    const monitorIds = await redis.smembers('simulated:targets:active');
    const monitors = [];

    for (const monitorId of monitorIds) {
      const monitor = await getSimulatedTarget(monitorId);
      if (monitor) {
        monitors.push(monitor);
      }
    }

    return monitors;
  } catch (error) {
    logger.error('Error getting active simulated targets', {
      error: error.message
    });
    return [];
  }
}

/**
 * Clean up all monitors
 * 
 * Removes all active monitors (useful for testing or emergency).
 * 
 * @returns {Promise<number>} Number of monitors removed
 */
async function cleanupAllMonitors() {
  try {
    const activeTargets = await getActiveSimulatedTargets();
    let removedCount = 0;

    for (const monitor of activeTargets) {
      const removed = await removeMonitor(monitor.monitorId);
      if (removed) {
        removedCount++;
      }
    }

    logger.warn('All simulated target monitors cleaned up', {
      removedCount
    });

    return removedCount;
  } catch (error) {
    logger.error('Error cleaning up all monitors', {
      error: error.message
    });
    return 0;
  }
}

/**
 * Check if simulated targets are enabled
 * 
 * @returns {boolean} True if simulated targets are enabled
 */
function isSimulatedTargetsEnabled() {
  try {
    const config = loadConfig();
    const simulatedTargetsConfig = config.executionMode?.simulatedTargets || {};
    return simulatedTargetsConfig.enabled !== false; // Default: enabled
  } catch (error) {
    logger.error('Error checking simulated targets config', {
      error: error.message
    });
    return true; // Default: enabled
  }
}

module.exports = {
  placeSimulatedTarget,
  getSimulatedTarget,
  updateMonitorStatus,
  removeMonitor,
  removeMonitorByParentOrder,
  getActiveSimulatedTargets,
  cleanupAllMonitors,
  isSimulatedTargetsEnabled
};

