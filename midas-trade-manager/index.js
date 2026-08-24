/**
 * Trade Manager - Main Entry Point
 * 
 * Integrates all Trade Manager components:
 * - Signal Subscriber (Phase 1.2) - Receives signals from Signal Generator
 * - Signal Processor (Phase 1.3 + Phase 2) - Processes signals through all checks
 * - Risk Engine (Phase 2) - Global risk rules (portfolio heat, drawdown, correlation)
 * - OrderIntent Emitter (Phase 5) - Emits OrderIntent to Execution Service
 * 
 * Phase 4 (Portfolio State Management) is not yet implemented.
 * Risk checks currently use default quantity=1 until Phase 3 (position sizing) is complete.
 */

const { logger } = require('../utils/logger');
const { subscribeToSignalStream, stopSubscription } = require('./signal/signalSubscriber');
const { processSignal } = require('./signal/signalProcessor');
const {
  subscribeToDarkForestMonitor,
  unsubscribeFromDarkForestMonitor
} = require('./monitoring/darkForestIntegration');

// Phase 5: OrderIntent emission (will be implemented in Phase 5)
// For now, we'll just log that signals passed all checks
let orderIntentEmitter = null;

/**
 * Initialize OrderIntent emitter
 * Phase 5: Will emit OrderIntent to Execution Service queue
 * 
 * @returns {Promise<void>}
 */
async function initializeOrderIntentEmitter() {
  // Phase 5: Create OrderIntent emitter
  // For now, just log that we're ready
  logger.info('OrderIntent emitter will be initialized in Phase 5');
  
  // Placeholder for Phase 5 implementation
  orderIntentEmitter = {
    emit: async (orderIntent) => {
      logger.info('OrderIntent ready to emit (Phase 5 not yet implemented)', {
        strategyId: orderIntent.strategyId,
        symbol: orderIntent.symbol,
        direction: orderIntent.direction,
        quantity: orderIntent.quantity
      });
      // TODO: Phase 5 - Emit to order-intent-queue
    }
  };
}

/**
 * Handle processed signal
 * Called after signal passes all checks in Signal Processor
 * 
 * @param {Object} result - Processing result from Signal Processor
 * @returns {Promise<void>}
 */
async function handleProcessedSignal(result) {
  try {
    if (!result.allowed) {
      // Signal was blocked - log reason
      logger.debug('Signal blocked', {
        reason: result.reason,
        checks: result.checks
      });
      return;
    }
    
    // Signal passed all checks
    const { signal, fingerprint, checks } = result;
    
    logger.info('Signal passed all checks - ready for OrderIntent emission', {
      strategyId: signal.strategyId,
      symbol: signal.symbol,
      direction: signal.direction,
      fingerprint,
      portfolioHeat: checks.portfolioHeat?.portfolioHeat,
      drawdown: checks.drawdown?.drawdownPercent,
      factorExposure: checks.correlation?.factorExposure,
      processingTimeMs: result.processingTimeMs
    });
    
    // Phase 3: Position sizing will calculate quantity here
    // Phase 5: Create and emit OrderIntent
    // For now, we'll create a basic OrderIntent structure
    
    // TODO: Phase 3 - Calculate position size using positionSizer
    // TODO: Phase 5 - Create OrderIntent and emit to queue
    
    // Placeholder OrderIntent (will be replaced in Phase 5)
    const orderIntent = {
      strategyId: signal.strategyId,
      symbol: signal.symbol,
      direction: signal.direction,
      quantity: 1, // Placeholder - Phase 3 will calculate this
      entry: signal.entryPrice || signal.entry,
      stop: signal.stopPrice,
      target: signal.targetPrice || signal.target,
      riskAdjusted: false, // Will be true after Phase 3
      riskMetrics: {
        portfolioHeat: checks.portfolioHeat?.portfolioHeat || 0,
        drawdown: checks.drawdown?.drawdownPercent || 0,
        correlation: checks.correlation?.factorExposure || {},
        sectorExposure: 0, // Phase 2.4 - Sector exposure check
        volatilityMultiplier: 1, // Phase 2.5 - Volatility scaling
        kellyFraction: 0, // Phase 3.1 - Kelly sizing
        dollarRiskAtStop: checks.portfolioHeat?.dollarRisk || 0
      },
      ocaFingerprint: fingerprint,
      timestamp: Date.now()
    };
    
    // Emit OrderIntent (Phase 5)
    if (orderIntentEmitter) {
      await orderIntentEmitter.emit(orderIntent);
    }
    
  } catch (error) {
    logger.error('Error handling processed signal', {
      error: error.message,
      stack: error.stack,
      result
    });
  }
}

/**
 * Signal processor wrapper
 * Wraps Signal Processor to handle results and route to OrderIntent emitter
 * 
 * @param {Object} signal - Signal from Signal Generator
 * @returns {Promise<void>}
 */
async function processSignalWrapper(signal) {
  try {
    // Process signal through all checks
    // Note: quantity is null for now - Phase 3 will calculate proper quantity
    // Risk checks use default quantity=1 until Phase 3 is complete
    const result = await processSignal(signal, null);
    
    // Handle result
    await handleProcessedSignal(result);
    
  } catch (error) {
    logger.error('Error in signal processor wrapper', {
      signal: signal?.strategyId,
      error: error.message,
      stack: error.stack
    });
  }
}

/**
 * Start Trade Manager
 * Initializes all components and starts signal subscription
 * 
 * @returns {Promise<void>}
 */
async function startTradeManager() {
  try {
    logger.info('Starting Trade Manager...');
    
    // Initialize OrderIntent emitter (Phase 5 placeholder)
    await initializeOrderIntentEmitter();
    
    // Phase 6.3: Subscribe to Dark Forest Monitor
    await subscribeToDarkForestMonitor();
    
    // Start signal subscription
    // Signal Subscriber will call processSignalWrapper for each signal
    await subscribeToSignalStream(processSignalWrapper);
    
    logger.info('Trade Manager started successfully', {
      components: {
        signalSubscriber: 'active',
        signalProcessor: 'ready',
        riskEngine: 'ready',
        darkForestIntegration: 'active',
        orderIntentEmitter: 'placeholder (Phase 5)',
        portfolioStateManager: 'not implemented (Phase 4)'
      }
    });
    
  } catch (error) {
    logger.error('Failed to start Trade Manager', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Stop Trade Manager
 * Gracefully shuts down all components
 * 
 * @returns {Promise<void>}
 */
async function stopTradeManager() {
  try {
    logger.info('Stopping Trade Manager...');
    
    // Phase 6.3: Unsubscribe from Dark Forest Monitor
    await unsubscribeFromDarkForestMonitor();
    
    // Stop signal subscription
    await stopSubscription();
    
    logger.info('Trade Manager stopped successfully');
    
  } catch (error) {
    logger.error('Error stopping Trade Manager', {
      error: error.message,
      stack: error.stack
    });
    throw error;
  }
}

/**
 * Get Trade Manager status
 * @returns {Object} Status information
 */
function getStatus() {
  const subscriber = require('./signal/signalSubscriber');
  const subscriberStatus = subscriber.getSubscriptionStatus();
  const darkForest = require('./monitoring/darkForestIntegration');
  const darkForestStatus = darkForest.getSubscriptionStatus();
  
  return {
    running: subscriberStatus.isSubscribing,
    components: {
      signalSubscriber: {
        active: subscriberStatus.isSubscribing,
        stream: subscriberStatus.stream,
        consumerGroup: subscriberStatus.consumerGroup,
        consumerName: subscriberStatus.consumerName
      },
      signalProcessor: {
        ready: true,
        version: 1
      },
      riskEngine: {
        ready: true,
        checks: ['portfolioHeat', 'drawdown', 'correlation']
      },
      darkForestIntegration: {
        active: darkForestStatus.isSubscribed,
        channel: darkForestStatus.channel,
        blockedStrategiesCount: darkForestStatus.blockedStrategiesCount,
        blockedStrategies: darkForestStatus.blockedStrategies
      },
      orderIntentEmitter: {
        ready: orderIntentEmitter !== null,
        phase: 'Phase 5 (placeholder)'
      },
      portfolioStateManager: {
        ready: false,
        phase: 'Phase 4 (not implemented)'
      }
    }
  };
}

// Handle graceful shutdown
if (require.main === module) {
  // If run directly, start Trade Manager
  startTradeManager().catch(error => {
    logger.error('Fatal error starting Trade Manager', {
      error: error.message,
      stack: error.stack
    });
    process.exit(1);
  });
  
  // Handle shutdown signals
  process.on('SIGTERM', async () => {
    logger.info('SIGTERM received, shutting down Trade Manager...');
    await stopTradeManager();
    process.exit(0);
  });
  
  process.on('SIGINT', async () => {
    logger.info('SIGINT received, shutting down Trade Manager...');
    await stopTradeManager();
    process.exit(0);
  });
}

module.exports = {
  startTradeManager,
  stopTradeManager,
  getStatus,
  processSignalWrapper,
  handleProcessedSignal
};

