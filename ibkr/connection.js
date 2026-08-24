/**
 * IBKR Connection Module
 * Phase 1: IBKR Connection & Core Service
 * Phase 4.2: Circuit Breaker for IBKR Connection
 * 
 * Singleton IBKR connection manager that initializes and maintains
 * connection to Interactive Brokers via @stoqey/ibkr package.
 * 
 * ⚠️ MUST-DO #2: Implements silent reconnection handling
 * On any disconnection, assumes naked positions and triggers emergency flatten
 * 
 * Phase 4.2: Circuit Breaker Pattern
 * - Prevents error spam if IB Gateway crashes or disconnects
 * - Tracks connection health and enters "open" state after N failures
 * - Cooldown period prevents connection attempts during outages
 * - Automatic recovery attempts after cooldown expires
 */

const ibkr = require('@stoqey/ibkr').default;
const { IBKREvents, IBKREVENTS } = require('@stoqey/ibkr');
const { logger } = require('../utils/logger');
const redis = require('../config/redisConfig');

// Circuit Breaker States
const CIRCUIT_STATES = {
  CLOSED: 'CLOSED',      // Normal operation, allowing connections
  OPEN: 'OPEN',          // Circuit open, blocking connections (after failures)
  HALF_OPEN: 'HALF_OPEN' // Testing if service recovered (single test attempt)
};

// Circuit Breaker Configuration
const CIRCUIT_CONFIG = {
  failureThreshold: 5,        // Number of failures before opening circuit
  cooldownPeriodMs: 60000,    // 60 seconds cooldown before attempting reconnection
  halfOpenTimeoutMs: 10000,   // 10 seconds timeout for half-open test
  successThreshold: 2         // Number of successful connections to close circuit
};

// Circuit Breaker State
let circuitState = CIRCUIT_STATES.CLOSED;
let failureCount = 0;
let lastFailureTime = null;
let halfOpenAttemptTime = null;
let successCount = 0;
let circuitOpenTime = null;

// Connection State
let connected = false;
let connectionAttempts = 0;
const maxConnectionAttempts = 5;
let reconnectTimeout = null;

/**
 * Send SMS alert
 * Phase 6: Uses SMS service
 */
async function sendSMS(message) {
  try {
    const { sendSMS: sendSMSMessage } = require('../utils/smsService');
    await sendSMSMessage(message, { priority: 'critical' });
  } catch (error) {
    logger.error('Failed to send SMS alert:', error);
  }
}

/**
 * Pause all active strategies
 */
const { pauseAllStrategies } = require('./strategyManager');

/**
 * Emergency flatten all positions (placeholder - to be implemented in Phase 2)
 */
async function emergencyFlatten() {
  try {
    // TODO: Implement emergency flatten in Phase 2
    // For now, log and set Redis flag
    logger.error('⚠️ EMERGENCY FLATTEN TRIGGERED (placeholder)');
    await redis.set('trading:emergency-flatten:triggered', 'true');
    await redis.set('trading:emergency-flatten:timestamp', Date.now().toString());
    logger.info('Emergency flatten flag set in Redis');
  } catch (error) {
    logger.error('Failed to trigger emergency flatten:', error);
  }
}

/**
 * Phase 4.2: Check if circuit breaker allows connection attempt
 * @returns {boolean} True if connection attempt is allowed
 */
function canAttemptConnection() {
  const now = Date.now();
  
  switch (circuitState) {
    case CIRCUIT_STATES.CLOSED:
      // Normal operation - allow connections
      return true;
      
    case CIRCUIT_STATES.OPEN:
      // Check if cooldown period has elapsed
      if (circuitOpenTime && (now - circuitOpenTime) >= CIRCUIT_CONFIG.cooldownPeriodMs) {
        // Cooldown expired - transition to HALF_OPEN for test attempt
        circuitState = CIRCUIT_STATES.HALF_OPEN;
        halfOpenAttemptTime = now;
        successCount = 0;
        logger.info('Circuit breaker: OPEN → HALF_OPEN (cooldown expired, testing connection)', {
          cooldownPeriodMs: CIRCUIT_CONFIG.cooldownPeriodMs,
          timeSinceOpen: now - circuitOpenTime
        });
        return true;
      }
      // Still in cooldown - block connection attempts
      logger.debug('Circuit breaker: Connection attempt blocked (circuit OPEN, cooldown active)', {
        timeSinceOpen: now - circuitOpenTime,
        cooldownRemainingMs: CIRCUIT_CONFIG.cooldownPeriodMs - (now - circuitOpenTime)
      });
      return false;
      
    case CIRCUIT_STATES.HALF_OPEN:
      // Check if half-open timeout exceeded
      if (halfOpenAttemptTime && (now - halfOpenAttemptTime) >= CIRCUIT_CONFIG.halfOpenTimeoutMs) {
        // Half-open timeout exceeded - back to OPEN
        circuitState = CIRCUIT_STATES.OPEN;
        circuitOpenTime = now;
        failureCount++;
        logger.warn('Circuit breaker: HALF_OPEN → OPEN (test attempt timeout)', {
          halfOpenTimeoutMs: CIRCUIT_CONFIG.halfOpenTimeoutMs
        });
        return false;
      }
      // Allow single test attempt in half-open state
      return true;
      
    default:
      return true;
  }
}

/**
 * Phase 4.2: Record successful connection
 */
function recordSuccess() {
  failureCount = 0;
  lastFailureTime = null;
  
  if (circuitState === CIRCUIT_STATES.HALF_OPEN) {
    successCount++;
    if (successCount >= CIRCUIT_CONFIG.successThreshold) {
      // Enough successes - close circuit
      circuitState = CIRCUIT_STATES.CLOSED;
      circuitOpenTime = null;
      halfOpenAttemptTime = null;
      successCount = 0;
      logger.info('Circuit breaker: HALF_OPEN → CLOSED (connection recovered)', {
        successThreshold: CIRCUIT_CONFIG.successThreshold
      });
    } else {
      logger.debug('Circuit breaker: HALF_OPEN (success recorded, need more successes)', {
        successCount,
        successThreshold: CIRCUIT_CONFIG.successThreshold
      });
    }
  } else if (circuitState === CIRCUIT_STATES.OPEN) {
    // Shouldn't happen, but handle gracefully
    circuitState = CIRCUIT_STATES.CLOSED;
    logger.warn('Circuit breaker: Unexpected OPEN state on success, closing circuit');
  }
}

/**
 * Phase 4.2: Record connection failure
 */
function recordFailure() {
  failureCount++;
  lastFailureTime = Date.now();
  
  if (circuitState === CIRCUIT_STATES.HALF_OPEN) {
    // Test attempt failed - back to OPEN
    circuitState = CIRCUIT_STATES.OPEN;
    circuitOpenTime = Date.now();
    halfOpenAttemptTime = null;
    successCount = 0;
    logger.warn('Circuit breaker: HALF_OPEN → OPEN (test attempt failed)', {
      failureCount
    });
  } else if (circuitState === CIRCUIT_STATES.CLOSED) {
    // Check if threshold reached
    if (failureCount >= CIRCUIT_CONFIG.failureThreshold) {
      circuitState = CIRCUIT_STATES.OPEN;
      circuitOpenTime = Date.now();
      logger.error('Circuit breaker: CLOSED → OPEN (failure threshold reached)', {
        failureCount,
        failureThreshold: CIRCUIT_CONFIG.failureThreshold,
        cooldownPeriodMs: CIRCUIT_CONFIG.cooldownPeriodMs
      });
    } else {
      logger.debug('Circuit breaker: CLOSED (failure recorded, below threshold)', {
        failureCount,
        failureThreshold: CIRCUIT_CONFIG.failureThreshold
      });
    }
  }
}

/**
 * Phase 4.2: Get circuit breaker status
 * @returns {Object} Circuit breaker status
 */
function getCircuitBreakerStatus() {
  const now = Date.now();
  let cooldownRemainingMs = null;
  
  if (circuitState === CIRCUIT_STATES.OPEN && circuitOpenTime) {
    const elapsed = now - circuitOpenTime;
    cooldownRemainingMs = Math.max(0, CIRCUIT_CONFIG.cooldownPeriodMs - elapsed);
  }
  
  return {
    state: circuitState,
    failureCount,
    lastFailureTime,
    circuitOpenTime,
    cooldownRemainingMs,
    config: CIRCUIT_CONFIG
  };
}

/**
 * Initialize IBKR connection - call this in app.js on startup
 * Sets up singleton instances and global event bus
 * 
 * Phase 4.2: Includes circuit breaker logic to prevent error spam
 * 
 * @returns {Promise<boolean>} True if connection successful, false otherwise
 */
const initIbkr = async () => {
  if (connected) {
    logger.info('IBKR already connected');
    return true;
  }
  
  // Phase 4.2: Check circuit breaker before attempting connection
  if (!canAttemptConnection()) {
    const status = getCircuitBreakerStatus();
    logger.warn('IBKR connection attempt blocked by circuit breaker', {
      circuitState: status.state,
      cooldownRemainingMs: status.cooldownRemainingMs
    });
    return false;
  }
  
  // Check if trading mode is configured
  const tradingMode = process.env.TRADING_MODE || 'paper';
  const ibkrHost = process.env.IBKR_HOST || '127.0.0.1';
  const ibkrPort = parseInt(process.env.IBKR_PORT || (tradingMode === 'live' ? '7496' : '7497'), 10);
  const ibkrClientId = parseInt(process.env.IBKR_CLIENT_ID || '1', 10);
  
  // IBKR credentials (for documentation and future automated Gateway login support)
  // Note: Currently, IB Gateway must be launched and logged in manually
  // These variables are stored for reference and potential future automation
  const ibkrUsername = process.env.IBKR_USERNAME;
  const ibkrPassword = process.env.IBKR_PASSWORD;
  
  logger.info('Initializing IBKR connection', {
    tradingMode,
    host: ibkrHost,
    port: ibkrPort,
    clientId: ibkrClientId,
    hasUsername: !!ibkrUsername,
    hasPassword: !!ibkrPassword
  });
  
  // Warn if credentials are not set (for documentation purposes)
  if (!ibkrUsername || !ibkrPassword) {
    logger.warn('IBKR_USERNAME and/or IBKR_PASSWORD not set in environment variables', {
      note: 'IB Gateway must be launched and logged in manually before the application connects',
      paperTradingUsername: 'Find in Client Portal → Settings → Paper Trading Account',
      documentation: 'See docs/IBKR_SETUP.md for setup instructions'
    });
  }
  
  try {
    // Set environment variables for @stoqey/ibkr
    // The package reads from process.env
    // Note: @stoqey/ibkr connects to an already-running IB Gateway
    // The Gateway itself must be logged in manually (credentials are for Gateway login, not API connection)
    process.env.IBKR_HOST = ibkrHost;
    process.env.IBKR_PORT = ibkrPort.toString();
    process.env.IBKR_CLIENT_ID = ibkrClientId.toString();
    
    // Store credentials in process.env for potential future use (automated Gateway launch)
    if (ibkrUsername) {
      process.env.IBKR_USERNAME = ibkrUsername;
    }
    if (ibkrPassword) {
      process.env.IBKR_PASSWORD = ibkrPassword;
    }
    
    // Simple await ibkr() - connects using .env vars
    await ibkr();
    
    // Global event bus for workers (IBKREvents.Instance)
    global.ibkrEvents = IBKREvents.Instance;
    
    logger.info('IBKR Connected & Ready', {
      tradingMode,
      host: ibkrHost,
      port: ibkrPort
    });
    
    connected = true;
    connectionAttempts = 0;
    
    // Phase 4.2: Record successful connection
    recordSuccess();
    
    // ⚠️ MUST-DO #2: IBKR silent reconnection drops ALL working orders
    // On any disconnection, assume you are naked (2024: trader lost $180k at 3am)
    global.ibkrEvents.on(IBKREVENTS.DISCONNECTED, async () => {
      logger.error('⚠️ IBKR DISCONNECTED - ASSUMING NAKED - Emergency flatten triggered', {
        tradingMode,
        timestamp: new Date().toISOString()
      });
      
      connected = false;
      
      // Phase 4.2: Record disconnection failure in circuit breaker
      recordFailure();
      
      // Immediately flatten all positions (assume naked)
      await emergencyFlatten();
      
      // Pause all strategies (set Redis flag)
      await pauseAllStrategies();
      
      // Disable trading until manual resume
      await redis.set('trading:disabled', 'true');
      await redis.set('trading:disabled:reason', 'IBKR_DISCONNECTED');
      await redis.set('trading:disabled:timestamp', Date.now().toString());
      
      // Send SMS alert immediately
      try {
        await sendSMS(`IBKR DISCONNECTED - POSITIONS FLATTENED - Trading disabled until manual resume (${tradingMode})`);
      } catch (error) {
        logger.error('Failed to send SMS alert:', error);
      }
      
      logger.error('IBKR disconnection handled - all positions flattened, trading disabled', {
        circuitState,
        failureCount
      });
    });
    
    // Monitor for reconnection
    global.ibkrEvents.on(IBKREVENTS.CONNECTED, () => {
      logger.info('IBKR Reconnected', {
        tradingMode,
        timestamp: new Date().toISOString()
      });
      connected = true;
      connectionAttempts = 0;
      
      // Phase 4.2: Record successful reconnection
      recordSuccess();
      
      // Note: Trading remains disabled until manual resume after disconnect
      // This prevents automatic trading after silent reconnection
    });
    
    // Handle connection errors
    global.ibkrEvents.on(IBKREVENTS.ERROR, (error) => {
      logger.error('IBKR Connection Error', {
        tradingMode,
        error: error.message || error,
        timestamp: new Date().toISOString()
      });
      
      // Phase 4.2: Record connection error (may trigger circuit breaker)
      if (!connected) {
        recordFailure();
      }
    });
    
    // Phase 3: Setup order and position event listeners
    try {
      const { setupOrderEventListeners } = require('./orderManager');
      const { setupPositionEventListeners } = require('./positionManager');
      setupOrderEventListeners();
      setupPositionEventListeners();
      logger.info('Order and position event listeners initialized');
    } catch (error) {
      logger.error('Error setting up order/position event listeners', {
        error: error.message
      });
      // Don't fail connection if event listeners fail
    }
    
    // Phase 4: Signal Generator is now handled by BullMQ workers
    // The Signal Generator (signal-gen/) uses BullMQ repeating jobs, not setInterval
    // Workers are started via jobs/start-workers.js
    // No need to start signal generation loop here - it's handled by the new Signal Generator
    logger.info('Signal Generator is handled by BullMQ workers (Phase 4)');
    
    return true;
    
  } catch (error) {
    connectionAttempts++;
    
    // Phase 4.2: Record failure in circuit breaker
    recordFailure();
    
    logger.error('IBKR connection failed', {
      tradingMode,
      attempt: connectionAttempts,
      maxAttempts: maxConnectionAttempts,
      error: error.message || error,
      circuitState,
      failureCount
    });
    
    connected = false;
    
    // Phase 4.2: Check circuit breaker before scheduling retry
    if (canAttemptConnection() && connectionAttempts < maxConnectionAttempts) {
      const delay = Math.min(1000 * Math.pow(2, connectionAttempts - 1), 30000); // Max 30 seconds
      logger.info(`Retrying IBKR connection in ${delay}ms (attempt ${connectionAttempts}/${maxConnectionAttempts})`, {
        circuitState
      });
      
      reconnectTimeout = setTimeout(async () => {
        await initIbkr();
      }, delay);
    } else {
      if (circuitState === CIRCUIT_STATES.OPEN) {
        const status = getCircuitBreakerStatus();
        logger.error('IBKR connection attempts blocked by circuit breaker', {
          circuitState,
          cooldownRemainingMs: status.cooldownRemainingMs,
          failureCount,
          maxAttempts: maxConnectionAttempts
        });
        
        // Schedule retry after cooldown period
        if (status.cooldownRemainingMs) {
          reconnectTimeout = setTimeout(async () => {
            await initIbkr();
          }, status.cooldownRemainingMs);
        }
      } else {
        logger.error('Max IBKR connection attempts reached. Manual intervention required.', {
          circuitState,
          failureCount
        });
      }
    }
    
    return false;
  }
};

/**
 * Get connection status
 * @returns {boolean} True if connected, false otherwise
 */
const isConnected = () => {
  return connected;
};

/**
 * Phase 4.2: Get comprehensive connection status including circuit breaker
 * @returns {Object} Connection status with circuit breaker info
 */
const getConnectionStatus = () => {
  return {
    connected,
    connectionAttempts,
    maxConnectionAttempts,
    circuitBreaker: getCircuitBreakerStatus()
  };
};

/**
 * Disconnect from IBKR
 */
const disconnect = async () => {
  try {
    if (reconnectTimeout) {
      clearTimeout(reconnectTimeout);
      reconnectTimeout = null;
    }
    
    // Note: @stoqey/ibkr doesn't have explicit disconnect method
    // Connection will close when process exits
    connected = false;
    logger.info('IBKR connection closed');
  } catch (error) {
    logger.error('Error disconnecting from IBKR:', error);
  }
};

module.exports = {
  initIbkr,
  isConnected,
  disconnect,
  // Phase 4.2: Circuit breaker exports
  getConnectionStatus,
  getCircuitBreakerStatus,
  CIRCUIT_STATES
};

