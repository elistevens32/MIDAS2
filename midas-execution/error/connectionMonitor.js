/**
 * Connection Monitor
 * Phase 7.3: IBKR Connection Monitoring
 * 
 * ⚠️ TIER-1 SHOWSTOPPER FIX #2: Flatten-on-disconnect is listed but no actual event listener
 * 
 * **Why:** IBKR disconnect → you are naked with no stops for hours
 * 
 * Monitors IBKR connection status and handles disconnection events:
 * - Calls emergency flatten endpoint on disconnect
 * - Sets global halt flag to prevent new trading
 * - Optionally sends alerts (Discord/Slack/SMS)
 * - Monitors for reconnection
 * 
 * ⚠️ CRITICAL: Event listener MUST be registered immediately after IBKR connection established
 * ⚠️ CRITICAL: Flatten endpoint called BEFORE setting halt flag
 * ⚠️ CRITICAL: Halt flag set with 1-hour TTL (prevents trading until manual resume)
 */

const { logger } = require('../../utils/logger');
const redis = require('../../config/redisConfig');
const { IBKREvents, IBKREVENTS } = require('@stoqey/ibkr');
const path = require('path');
const fs = require('fs');
const http = require('http');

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

// Connection monitoring state
let isMonitoring = false;
let disconnectListenerRegistered = false;
let reconnectListenerRegistered = false;
let errorListenerRegistered = false;

// Redis keys
const TRADING_HALT_KEY = 'midas:trading:halted';
const TRADING_HALT_REASON = 'IBKR_DISCONNECTED';
const TRADING_HALT_TTL_SECONDS = 3600; // 1 hour

/**
 * Get application port from environment or default
 * @returns {number} Application port
 */
function getAppPort() {
  return parseInt(process.env.PORT || '3000', 10);
}

/**
 * Get application host from environment or default
 * @returns {string} Application host
 */
function getAppHost() {
  return process.env.HOST || 'localhost';
}

/**
 * Call emergency flatten endpoint via HTTP
 * @param {Object} options - Options: { timeout, headers }
 * @returns {Promise<Object>} Response from flatten endpoint
 */
async function callFlattenEndpoint(options = {}) {
  const host = getAppHost();
  const port = getAppPort();
  const timeout = options.timeout || 5000; // 5 second timeout
  const headers = options.headers || {};
  
  return new Promise((resolve, reject) => {
    const postData = JSON.stringify({
      reason: TRADING_HALT_REASON,
      skipConfirmation: true
    });
    
    const requestOptions = {
      hostname: host,
      port: port,
      path: '/api/v1/flatten-all',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData),
        'X-Emergency': 'true',
        ...headers
      },
      timeout: timeout
    };
    
    const req = http.request(requestOptions, (res) => {
      let data = '';
      
      res.on('data', (chunk) => {
        data += chunk;
      });
      
      res.on('end', () => {
        try {
          const response = JSON.parse(data);
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(response);
          } else {
            reject(new Error(`Flatten endpoint returned status ${res.statusCode}: ${response.message || data}`));
          }
        } catch (error) {
          reject(new Error(`Failed to parse flatten endpoint response: ${error.message}`));
        }
      });
    });
    
    req.on('error', (error) => {
      reject(new Error(`Failed to call flatten endpoint: ${error.message}`));
    });
    
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Flatten endpoint request timed out after ${timeout}ms`));
    });
    
    req.write(postData);
    req.end();
  });
}

/**
 * Set global halt flag in Redis
 * @param {string} reason - Reason for halt (default: IBKR_DISCONNECTED)
 * @param {number} ttlSeconds - TTL in seconds (default: 3600)
 * @returns {Promise<boolean>} True if set successfully
 */
async function setHaltFlag(reason = TRADING_HALT_REASON, ttlSeconds = TRADING_HALT_TTL_SECONDS) {
  try {
    await redis.setex(TRADING_HALT_KEY, ttlSeconds, reason);
    
    logger.info('Global trading halt flag set', {
      key: TRADING_HALT_KEY,
      value: reason,
      ttl: ttlSeconds,
      timestamp: new Date().toISOString(),
      source: 'execution-service-connection-monitor'
    });
    
    return true;
  } catch (error) {
    logger.error('Failed to set halt flag', {
      error: error.message,
      key: TRADING_HALT_KEY,
      source: 'execution-service-connection-monitor'
    });
    return false;
  }
}

/**
 * Send alert (Discord/Slack/SMS)
 * @param {string} message - Alert message
 * @param {Object} options - Options: { type: 'discord'|'slack'|'sms', webhookUrl }
 * @returns {Promise<boolean>} True if sent successfully
 */
async function sendAlert(message, options = {}) {
  const config = loadConfig();
  const alertConfig = config.connectionMonitor?.alerts || {};
  const alertType = options.type || alertConfig.type || 'none';
  
  if (alertType === 'none' || !alertConfig.enabled) {
    logger.debug('Alerting disabled, skipping alert', {
      message,
      source: 'execution-service-connection-monitor'
    });
    return false;
  }
  
  try {
    if (alertType === 'discord' || alertType === 'slack') {
      const webhookUrl = options.webhookUrl || alertConfig.webhookUrl;
      if (!webhookUrl) {
        logger.warn('Webhook URL not configured, skipping alert', {
          type: alertType,
          source: 'execution-service-connection-monitor'
        });
        return false;
      }
      
      // Use fetch if available (Node 18+), otherwise use http/https
      if (typeof fetch !== 'undefined') {
        await fetch(webhookUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            content: message
          })
        });
      } else {
        // Fallback for older Node versions
        const url = new URL(webhookUrl);
        const httpModule = url.protocol === 'https:' ? require('https') : require('http');
        
        const postData = JSON.stringify({ content: message });
        
        await new Promise((resolve, reject) => {
          const req = httpModule.request({
            hostname: url.hostname,
            port: url.port || (url.protocol === 'https:' ? 443 : 80),
            path: url.pathname,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(postData)
            }
          }, (res) => {
            res.on('data', () => {});
            res.on('end', resolve);
          });
          
          req.on('error', reject);
          req.write(postData);
          req.end();
        });
      }
      
      logger.info('Alert sent successfully', {
        type: alertType,
        message,
        source: 'execution-service-connection-monitor'
      });
      
      return true;
    } else if (alertType === 'sms') {
      // Use SMS service if available
      try {
        const { sendSMS } = require('../../utils/smsService');
        await sendSMS(message, { priority: 'critical' });
        logger.info('SMS alert sent successfully', {
          message,
          source: 'execution-service-connection-monitor'
        });
        return true;
      } catch (smsError) {
        logger.error('Failed to send SMS alert', {
          error: smsError.message,
          source: 'execution-service-connection-monitor'
        });
        return false;
      }
    }
    
    return false;
  } catch (error) {
    logger.error('Failed to send alert', {
      error: error.message,
      type: alertType,
      source: 'execution-service-connection-monitor'
    });
    return false;
  }
}

/**
 * Handle IBKR disconnection
 * ⚠️ CRITICAL: Flatten endpoint called BEFORE setting halt flag
 */
async function handleDisconnection() {
  const startTime = Date.now();
  
  logger.error('⚠️ IBKR DISCONNECTED → EMERGENCY FLATTEN', {
    timestamp: new Date().toISOString(),
    source: 'execution-service-connection-monitor'
  });
  
  try {
    // ⚠️ CRITICAL: Call flatten endpoint FIRST (before setting halt flag)
    // This ensures positions are flattened immediately
    logger.info('Calling emergency flatten endpoint', {
      endpoint: `http://${getAppHost()}:${getAppPort()}/api/v1/flatten-all`,
      source: 'execution-service-connection-monitor'
    });
    
    let flattenResult = null;
    try {
      flattenResult = await callFlattenEndpoint({
        timeout: 10000 // 10 second timeout for flatten
      });
      
      logger.info('Emergency flatten endpoint called successfully', {
        result: flattenResult,
        source: 'execution-service-connection-monitor'
      });
    } catch (flattenError) {
      logger.error('Failed to call flatten endpoint', {
        error: flattenError.message,
        source: 'execution-service-connection-monitor'
      });
      // Continue to set halt flag even if flatten fails
    }
    
    // ⚠️ CRITICAL: Set global halt flag AFTER flatten attempt
    // This prevents new trading until manual resume
    const haltSet = await setHaltFlag(TRADING_HALT_REASON, TRADING_HALT_TTL_SECONDS);
    
    if (!haltSet) {
      logger.error('CRITICAL: Failed to set halt flag after disconnect', {
        source: 'execution-service-connection-monitor'
      });
    }
    
    // Send alert
    const alertMessage = `IBKR DISCONNECTED → SYSTEM HALTED\nTimestamp: ${new Date().toISOString()}\nFlatten: ${flattenResult ? 'SUCCESS' : 'FAILED'}\nTrading halted for ${TRADING_HALT_TTL_SECONDS} seconds`;
    await sendAlert(alertMessage);
    
    const duration = Date.now() - startTime;
    logger.error('IBKR disconnection handled', {
      duration,
      flattenSuccess: !!flattenResult,
      haltFlagSet: haltSet,
      source: 'execution-service-connection-monitor'
    });
    
  } catch (error) {
    logger.error('Error handling IBKR disconnection', {
      error: error.message,
      stack: error.stack,
      source: 'execution-service-connection-monitor'
    });
    
    // CRITICAL: Still try to set halt flag even if everything else fails
    try {
      await setHaltFlag(`${TRADING_HALT_REASON}_ERROR`, TRADING_HALT_TTL_SECONDS);
    } catch (haltError) {
      logger.error('CRITICAL: Failed to set halt flag in error handler', {
        error: haltError.message,
        source: 'execution-service-connection-monitor'
      });
    }
  }
}

/**
 * Handle IBKR reconnection
 */
async function handleReconnection() {
  logger.info('IBKR RECONNECTED', {
    timestamp: new Date().toISOString(),
    source: 'execution-service-connection-monitor'
  });
  
  // Note: Trading remains halted until manual resume after disconnect
  // This is intentional - reconnection doesn't automatically resume trading
  logger.info('Trading remains halted until manual resume', {
    source: 'execution-service-connection-monitor'
  });
}

/**
 * Handle IBKR connection errors
 */
async function handleConnectionError(error) {
  logger.error('IBKR connection error', {
    error: error?.message || String(error),
    timestamp: new Date().toISOString(),
    source: 'execution-service-connection-monitor'
  });
  
  // Connection errors may indicate disconnection
  // Monitor will handle disconnection event separately
}

/**
 * Initialize connection monitoring
 * ⚠️ CRITICAL: Event listeners MUST be registered immediately after IBKR connection established
 * 
 * @param {Object} options - Options: { ibkrEvents, skipFlatten, skipAlert }
 * @returns {Promise<boolean>} True if monitoring initialized successfully
 */
async function initializeConnectionMonitoring(options = {}) {
  if (isMonitoring) {
    logger.warn('Connection monitoring already initialized', {
      source: 'execution-service-connection-monitor'
    });
    return true;
  }
  
  try {
    // Get IBKR Events instance
    const ibkrEvents = options.ibkrEvents || IBKREvents.Instance || global.executionIbkrEvents;
    
    if (!ibkrEvents) {
      throw new Error('IBKR Events instance not available. Ensure IBKR connection is initialized first.');
    }
    
    logger.info('Initializing IBKR connection monitoring', {
      source: 'execution-service-connection-monitor'
    });
    
    // ⚠️ CRITICAL: Register disconnect listener immediately
    if (!disconnectListenerRegistered) {
      ibkrEvents.on(IBKREVENTS.DISCONNECTED, async () => {
        await handleDisconnection();
      });
      disconnectListenerRegistered = true;
      logger.info('Disconnect event listener registered', {
        source: 'execution-service-connection-monitor'
      });
    }
    
    // Register reconnect listener
    if (!reconnectListenerRegistered) {
      ibkrEvents.on(IBKREVENTS.CONNECTED, async () => {
        await handleReconnection();
      });
      reconnectListenerRegistered = true;
      logger.info('Reconnect event listener registered', {
        source: 'execution-service-connection-monitor'
      });
    }
    
    // Register error listener
    if (!errorListenerRegistered) {
      ibkrEvents.on(IBKREVENTS.ERROR, async (error) => {
        await handleConnectionError(error);
      });
      errorListenerRegistered = true;
      logger.info('Error event listener registered', {
        source: 'execution-service-connection-monitor'
      });
    }
    
    isMonitoring = true;
    
    logger.info('✅ Connection monitoring initialized successfully', {
      source: 'execution-service-connection-monitor'
    });
    
    return true;
  } catch (error) {
    logger.error('Failed to initialize connection monitoring', {
      error: error.message,
      stack: error.stack,
      source: 'execution-service-connection-monitor'
    });
    return false;
  }
}

/**
 * Stop connection monitoring
 */
function stopConnectionMonitoring() {
  if (!isMonitoring) {
    return;
  }
  
  try {
    const ibkrEvents = IBKREvents.Instance || global.executionIbkrEvents;
    
    if (ibkrEvents) {
      // Remove listeners (if supported)
      // Note: @stoqey/ibkr may not support removeListener, so we track state instead
      logger.info('Stopping connection monitoring', {
        source: 'execution-service-connection-monitor'
      });
    }
    
    isMonitoring = false;
    disconnectListenerRegistered = false;
    reconnectListenerRegistered = false;
    errorListenerRegistered = false;
    
    logger.info('Connection monitoring stopped', {
      source: 'execution-service-connection-monitor'
    });
  } catch (error) {
    logger.error('Error stopping connection monitoring', {
      error: error.message,
      source: 'execution-service-connection-monitor'
    });
  }
}

/**
 * Get connection monitoring status
 * @returns {Object} Monitoring status
 */
function getMonitoringStatus() {
  return {
    isMonitoring,
    disconnectListenerRegistered,
    reconnectListenerRegistered,
    errorListenerRegistered
  };
}

module.exports = {
  initializeConnectionMonitoring,
  stopConnectionMonitoring,
  getMonitoringStatus,
  handleDisconnection,
  handleReconnection,
  handleConnectionError,
  callFlattenEndpoint,
  setHaltFlag,
  sendAlert
};

