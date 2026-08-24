/**
 * IBKR Connection Module
 * Phase 1.3: Execution Service IBKR Connection
 * 
 * Singleton IBKR connection manager for the Execution Service that initializes
 * and maintains connection to Interactive Brokers via @stoqey/ibkr package.
 * 
 * ⚠️ MUST-DO #2: Implements emergency flatten on disconnection
 * On any disconnection, assumes naked positions and triggers emergency flatten
 * 
 * This module is specifically for the Execution Service and integrates with
 * the existing IBKR infrastructure while providing execution-specific functionality.
 */

const ibkr = require('@stoqey/ibkr').default;
const { IBKREvents, IBKREVENTS } = require('@stoqey/ibkr');
const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const path = require('path');
const fs = require('fs');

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

// Connection state
let connected = false;
let connectionAttempts = 0;
const maxConnectionAttempts = 5;
let reconnectTimeout = null;
let ibkrEvents = null;

/**
 * Send SMS alert
 * Uses SMS service for critical alerts
 */
async function sendSMS(message) {
  try {
    const { sendSMS: sendSMSMessage } = require('../../utils/smsService');
    await sendSMSMessage(message, { priority: 'critical' });
  } catch (error) {
    logger.error('Failed to send SMS alert:', error);
  }
}

/**
 * Pause all active strategies
 * Uses existing strategy manager to pause all strategies
 */
const { pauseAllStrategies } = require('../../ibkr/strategyManager');

/**
 * Emergency flatten all positions
 * MUST-DO #2: Flatten all positions on IBKR disconnection
 * Uses the existing emergency flatten implementation
 */
async function emergencyFlatten() {
  try {
    // Use the existing emergency flatten function from ibkr/emergencyFlatten.js
    const { emergencyFlatten: flattenPositions } = require('../../ibkr/emergencyFlatten');
    const result = await flattenPositions('IBKR_DISCONNECTED');
    
    logger.error('⚠️ EMERGENCY FLATTEN COMPLETED', {
      positionsFlattened: result.positionsFlattened,
      totalPnL: result.totalPnL,
      timestamp: new Date().toISOString()
    });
    
    return result;
  } catch (error) {
    logger.error('Failed to execute emergency flatten:', error);
    
    // Even if flatten fails, set flags to prevent trading
    await redis.set('trading:emergency-flatten:failed', 'true');
    await redis.set('trading:emergency-flatten:error', error.message);
    
    throw error;
  }
}

/**
 * Initialize IBKR connection for Execution Service
 * Sets up singleton instances and global event bus
 * 
 * @returns {Promise<boolean>} True if connection successful, false otherwise
 */
const initIbkr = async () => {
  if (connected) {
    logger.info('IBKR already connected (Execution Service)');
    return true;
  }
  
  const config = loadConfig();
  const connectionConfig = config.connectionMonitor || {};
  
  // Check if trading mode is configured
  const tradingMode = process.env.TRADING_MODE || 'paper';
  const ibkrHost = process.env.IBKR_HOST || '127.0.0.1';
  const ibkrPort = parseInt(process.env.IBKR_PORT || (tradingMode === 'live' ? '7496' : '7497'), 10);
  const ibkrClientId = parseInt(process.env.IBKR_CLIENT_ID || '100', 10);
  
  // IBKR credentials (for documentation and future automated Gateway login support)
  const ibkrUsername = process.env.IBKR_USERNAME;
  const ibkrPassword = process.env.IBKR_PASSWORD;
  
  logger.info('Initializing IBKR connection (Execution Service)', {
    tradingMode,
    host: ibkrHost,
    port: ibkrPort,
    clientId: ibkrClientId,
    hasUsername: !!ibkrUsername,
    hasPassword: !!ibkrPassword
  });
  
  // Warn if credentials are not set
  if (!ibkrUsername || !ibkrPassword) {
    logger.warn('IBKR_USERNAME and/or IBKR_PASSWORD not set in environment variables', {
      note: 'IB Gateway must be launched and logged in manually before the application connects',
      documentation: 'See docs/IBKR_SETUP.md for setup instructions'
    });
  }
  
  try {
    // Set environment variables for @stoqey/ibkr
    process.env.IBKR_HOST = ibkrHost;
    process.env.IBKR_PORT = ibkrPort.toString();
    process.env.IBKR_CLIENT_ID = ibkrClientId.toString();
    
    // Store credentials in process.env for potential future use
    if (ibkrUsername) {
      process.env.IBKR_USERNAME = ibkrUsername;
    }
    if (ibkrPassword) {
      process.env.IBKR_PASSWORD = ibkrPassword;
    }
    
    // Initialize IBKR connection using await ibkr()
    await ibkr();
    
    // Set up global event bus (IBKREvents.Instance)
    ibkrEvents = IBKREvents.Instance;
    
    // Make event bus globally accessible for execution service
    global.executionIbkrEvents = ibkrEvents;
    
    logger.info('IBKR Connected & Ready (Execution Service)', {
      tradingMode,
      host: ibkrHost,
      port: ibkrPort
    });
    
    connected = true;
    connectionAttempts = 0;
    
    // ⚠️ MUST-DO #2: Handle disconnection events
    // On disconnect: Emergency flatten all positions, pause strategies, disable trading, send SMS alert
    ibkrEvents.on(IBKREVENTS.DISCONNECTED, async () => {
      logger.error('⚠️ IBKR DISCONNECTED (Execution Service) - ASSUMING NAKED - Emergency flatten triggered', {
        tradingMode,
        timestamp: new Date().toISOString()
      });
      
      connected = false;
      
      try {
        // Immediately flatten all positions (assume naked)
        await emergencyFlatten();
        
        // Pause all strategies
        await pauseAllStrategies();
        
        // Disable trading until manual resume
        const haltKey = connectionConfig.disconnectFlatten?.haltKey || 'midas:trading:halted';
        const haltTTL = connectionConfig.disconnectFlatten?.haltKeyTTLSeconds || 3600;
        await redis.set(haltKey, 'IBKR_DISCONNECTED', 'EX', haltTTL);
        await redis.set('trading:disabled', 'true');
        await redis.set('trading:disabled:reason', 'IBKR_DISCONNECTED');
        await redis.set('trading:disabled:timestamp', Date.now().toString());
        
        // Send SMS alert immediately
        await sendSMS(`IBKR DISCONNECTED (Execution Service) - POSITIONS FLATTENED - Trading disabled until manual resume (${tradingMode})`);
        
        logger.error('IBKR disconnection handled (Execution Service) - all positions flattened, trading disabled');
      } catch (error) {
        logger.error('Error handling IBKR disconnection:', error);
        
        // Still disable trading even if flatten fails
        await redis.set('trading:disabled', 'true');
        await redis.set('trading:disabled:reason', 'IBKR_DISCONNECTED_FLATTEN_FAILED');
        await redis.set('trading:disabled:timestamp', Date.now().toString());
      }
    });
    
    // Monitor for reconnection
    ibkrEvents.on(IBKREVENTS.CONNECTED, () => {
      logger.info('IBKR Reconnected (Execution Service)', {
        tradingMode,
        timestamp: new Date().toISOString()
      });
      
      connected = true;
      connectionAttempts = 0;
      
      // Note: Trading remains disabled until manual resume after disconnect
      // This prevents automatic trading after silent reconnection
      logger.warn('IBKR reconnected but trading remains disabled until manual resume', {
        tradingMode,
        note: 'Check Redis key "midas:trading:halted" and manually resume trading if safe'
      });
    });
    
    // Handle connection errors
    ibkrEvents.on(IBKREVENTS.ERROR, (error) => {
      logger.error('IBKR Connection Error (Execution Service)', {
        tradingMode,
        error: error.message || error,
        timestamp: new Date().toISOString()
      });
    });
    
    return true;
    
  } catch (error) {
    connectionAttempts++;
    logger.error('IBKR connection failed (Execution Service)', {
      tradingMode,
      attempt: connectionAttempts,
      maxAttempts: maxConnectionAttempts,
      error: error.message || error
    });
    
    // Auto-reconnect with exponential backoff
    if (connectionAttempts < maxConnectionAttempts) {
      const reconnectConfig = connectionConfig.reconnectBackoff || {};
      const initialDelay = reconnectConfig.initialDelayMs || 1000;
      const maxDelay = reconnectConfig.maxDelayMs || 30000;
      const multiplier = reconnectConfig.multiplier || 2;
      
      const delay = Math.min(initialDelay * Math.pow(multiplier, connectionAttempts - 1), maxDelay);
      
      logger.info(`Retrying IBKR connection in ${delay}ms (attempt ${connectionAttempts}/${maxConnectionAttempts})`, {
        tradingMode
      });
      
      reconnectTimeout = setTimeout(async () => {
        await initIbkr();
      }, delay);
    } else {
      logger.error('Max IBKR connection attempts reached (Execution Service). Manual intervention required.', {
        tradingMode,
        maxAttempts: maxConnectionAttempts
      });
      connected = false;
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
 * Get IBKR Events instance
 * @returns {IBKREvents} IBKR Events instance
 */
const getIbkrEvents = () => {
  return ibkrEvents || IBKREvents.Instance;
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
    logger.info('IBKR connection closed (Execution Service)');
  } catch (error) {
    logger.error('Error disconnecting from IBKR (Execution Service):', error);
  }
};

module.exports = {
  initIbkr,
  isConnected,
  getIbkrEvents,
  disconnect
};

