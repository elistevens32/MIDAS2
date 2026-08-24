const nodemailer = require('nodemailer');
const dotenv = require('dotenv');

// Load environment variables
dotenv.config();

/**
 * Create and configure Nodemailer transporter
 * Supports both OAuth2 (recommended for Gmail/Outlook in 2025) and password authentication (fallback)
 * Includes connection pooling, security enhancements, and TLS enforcement
 */
function createTransporter() {
  const smtpConfig = {
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT) || 587,
    secure: process.env.SMTP_SECURE === 'true', // true for 465, false for other ports
    requireTLS: true, // Enforce TLS even if secure is false
    // Connection pooling for performance
    pool: true, // Enable pooling to maintain open SMTP connections
    maxConnections: 5, // Limit simultaneous connections (adjust based on provider)
    maxMessages: Infinity, // Allow unlimited messages per connection
    connectionTimeout: 10000, // 10s timeout to prevent hangs
    // Security: Disable remote file and URL access
    disableFileAccess: true, // Prevent remote attachments via file:// URLs
    disableUrlAccess: true, // Prevent remote attachments via http:// URLs
    // Advanced logging for SMTP transactions
    logger: process.env.NODE_ENV === 'development', // Enable detailed logs in dev
    debug: process.env.NODE_ENV === 'development', // Enable debug output in dev
  };

  // Password Authentication (Preferred when SMTP_PASS is explicitly set)
  // Check for App Password first since user explicitly set it
  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    try {
      const { logger } = require('../utils/logger');
      logger.info('Using password authentication for SMTP (App Password)', {
        type: 'smtp_auth_password'
      });
    } catch (err) {
      console.log('✅ Using password authentication for SMTP (App Password)');
    }
    smtpConfig.auth = {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS, // Use app-specific password for Gmail
    };
  }
  // OAuth2 Authentication (Fallback - use only if App Password not configured)
  else if (process.env.OAUTH_CLIENT_ID && process.env.OAUTH_CLIENT_SECRET && process.env.OAUTH_REFRESH_TOKEN) {
    try {
      const { logger } = require('../utils/logger');
      logger.warn('Using password authentication for SMTP (OAuth2 recommended)', {
        type: 'smtp_auth_password',
        note: 'OAuth2 recommended for Gmail/Outlook in 2025'
      });
    } catch (err) {
      console.log('⚠️  Using password authentication for SMTP (OAuth2 recommended for Gmail/Outlook)');
    }
    smtpConfig.auth = {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS, // Use app-specific password for Gmail if not using OAuth2
    };
  } else {
    try {
      const { logger } = require('../utils/logger');
      logger.warn('No SMTP authentication configured, email sending will fail', {
        type: 'smtp_auth_missing',
        note: 'Configure either OAuth2 (OAUTH_* env vars) or password (SMTP_USER/SMTP_PASS)'
      });
    } catch (err) {
      console.warn('⚠️  No SMTP authentication configured. Email sending will fail.');
      console.warn('   Configure either OAuth2 (OAUTH_* env vars) or password (SMTP_USER/SMTP_PASS)');
    }
  }

  // DKIM Signing (Optional - for better deliverability)
  if (process.env.DKIM_DOMAIN && process.env.DKIM_KEY_SELECTOR && process.env.DKIM_PRIVATE_KEY) {
    smtpConfig.dkim = {
      domainName: process.env.DKIM_DOMAIN,
      keySelector: process.env.DKIM_KEY_SELECTOR,
      privateKey: process.env.DKIM_PRIVATE_KEY,
    };
    try {
      const { logger } = require('../utils/logger');
      logger.info('DKIM signing configured', {
        type: 'smtp_dkim_configured',
        domain: process.env.DKIM_DOMAIN
      });
    } catch (err) {
      console.log('✅ DKIM signing configured');
    }
  }

  return nodemailer.createTransport(smtpConfig);
}

// Create single transporter instance (reuse globally to optimize pooling)
let transporter = createTransporter();

// Track connection health
let lastHealthCheck = null;
let consecutiveHealthCheckFailures = 0;
const MAX_CONSECUTIVE_FAILURES = 3;

/**
 * Check connection health before sending
 * @returns {Promise<{healthy: boolean, error?: Error, poolState?: Object}>}
 */
async function checkConnectionHealth() {
  const startTime = Date.now();
  
  try {
    await transporter.verify();
    
    const duration = Date.now() - startTime;
    lastHealthCheck = { success: true, timestamp: new Date(), duration };
    consecutiveHealthCheckFailures = 0;
    
    // Get pool state if available
    let poolState = null;
    if (transporter && transporter.pool) {
      poolState = {
        totalConnections: transporter.pool._connections ? transporter.pool._connections.length : 0,
        activeConnections: transporter.pool._activeConnections || 0
      };
    }
    
    try {
      const { logger } = require('../utils/logger');
      logger.debug('SMTP connection health check passed', {
        type: 'smtp_health_check_success',
        duration,
        poolState
      });
    } catch (err) {
      // Logger not available, continue
    }
    
    return { healthy: true, poolState, duration };
  } catch (error) {
    const duration = Date.now() - startTime;
    consecutiveHealthCheckFailures++;
    lastHealthCheck = { success: false, timestamp: new Date(), duration, error: error.message };
    
    try {
      const { logger } = require('../utils/logger');
      logger.warn('SMTP connection health check failed', {
        type: 'smtp_health_check_failed',
        error: error.message,
        errorCode: error.code,
        responseCode: error.responseCode,
        duration,
        consecutiveFailures: consecutiveHealthCheckFailures
      });
    } catch (err) {
      // Logger not available, continue
    }
    
    return { 
      healthy: false, 
      error, 
      duration,
      consecutiveFailures: consecutiveHealthCheckFailures
    };
  }
}

/**
 * Reset connection pool (useful after failures)
 * @returns {Promise<void>}
 */
async function resetConnectionPool() {
  try {
    const { logger } = require('../utils/logger');
    logger.info('Resetting SMTP connection pool', {
      type: 'smtp_pool_reset'
    });
  } catch (err) {
    console.log('🔄 Resetting SMTP connection pool...');
  }
  
  try {
    // Close existing transporter
    if (transporter && transporter.close) {
      await transporter.close();
    }
  } catch (error) {
    // Ignore errors when closing
    try {
      const { logger } = require('../utils/logger');
      logger.warn('Error closing transporter during pool reset', {
        type: 'smtp_pool_reset_error',
        error: error.message
      });
    } catch (err) {
      // Logger not available
    }
  }
  
  // Create new transporter instance
  transporter = createTransporter();
  consecutiveHealthCheckFailures = 0;
  lastHealthCheck = null;
  
  try {
    const { logger } = require('../utils/logger');
    logger.info('SMTP connection pool reset complete', {
      type: 'smtp_pool_reset_complete'
    });
  } catch (err) {
    console.log('✅ SMTP connection pool reset complete');
  }
}

/**
 * Get connection pool state
 * @returns {Object} Pool state information
 */
function getConnectionPoolState() {
  const state = {
    lastHealthCheck,
    consecutiveHealthCheckFailures,
    poolEnabled: transporter && transporter.pool !== undefined
  };
  
  if (transporter && transporter.pool) {
    try {
      state.pool = {
        totalConnections: transporter.pool._connections ? transporter.pool._connections.length : 0,
        activeConnections: transporter.pool._activeConnections || 0
      };
    } catch (error) {
      // Pool state not accessible
      state.pool = { error: 'Unable to access pool state' };
    }
  }
  
  return state;
}

/**
 * Verify SMTP connection during application bootstrap
 * @returns {Promise<boolean>} True if connection is verified, false otherwise
 */
async function verifyEmailConnection() {
  const healthCheck = await checkConnectionHealth();
  
  if (healthCheck.healthy) {
    try {
      const { logger } = require('../utils/logger');
      logger.info('SMTP server connection verified successfully', {
        type: 'smtp_verification_success',
        host: process.env.SMTP_HOST,
        duration: healthCheck.duration,
        poolState: healthCheck.poolState
      });
    } catch (err) {
      console.log('✅ SMTP server is ready to send emails');
    }
    
    return true;
  } else {
    // Log but don't crash - allow app to continue
    // Email sending will fail gracefully later with proper error handling
    try {
      const { logger } = require('../utils/logger');
      logger.error('SMTP connection verification failed', {
        type: 'smtp_verification_failed',
        error: healthCheck.error.message,
        errorCode: healthCheck.error.code,
        responseCode: healthCheck.error.responseCode,
        host: process.env.SMTP_HOST,
        duration: healthCheck.duration,
        note: 'Application will continue, but email sending may fail'
      });
    } catch (err) {
      console.error('❌ SMTP connection verification failed:', healthCheck.error.message);
    }
    
    return false;
  }
}

// Monitor SMTP connection errors
transporter.on('error', (error) => {
  // Integrate with existing logger for alerting
  try {
    const { logger } = require('../utils/logger');
    logger.error('SMTP connection error detected', { 
      type: 'smtp_connection_error',
      error: error.message,
      errorCode: error.code,
      stack: error.stack,
      context: 'transporter_error_event'
    });
  } catch (err) {
    // Fallback to console if logger unavailable
    console.error('❌ SMTP connection error:', error.message);
    console.error('Logger unavailable:', err.message);
  }
});

// Monitor SMTP connection pool events (development only)
if (process.env.NODE_ENV === 'development') {
  transporter.on('token', (token) => {
    try {
      const { logger } = require('../utils/logger');
      logger.debug('OAuth2 token refreshed', {
        type: 'smtp_oauth_token_refresh'
      });
    } catch (err) {
      console.log('🔑 OAuth2 token refreshed');
    }
  });
}

module.exports = {
  transporter,
  verifyEmailConnection,
  checkConnectionHealth,
  resetConnectionPool,
  getConnectionPoolState
};

