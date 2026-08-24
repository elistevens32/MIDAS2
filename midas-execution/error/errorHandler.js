/**
 * Error Handler
 * Phase 7.1: IBKR Error Handling
 * 
 * Handles IBKR API errors, categorizes them, and logs to database.
 * 
 * Error Categories:
 * - CONNECTION_ERROR: IBKR connection issues
 * - ORDER_REJECTED: Order rejected by IBKR
 * - INVALID_ORDER: Invalid order parameters
 * - INSUFFICIENT_FUNDS: Not enough buying power
 * - RATE_LIMIT: Too many orders too fast
 * - TIMEOUT: Request timeout
 * - SYMBOL_NOT_FOUND: Symbol/contract not found
 * - TEMPORARY_FAILURE: Temporary IBKR issues
 * - UNKNOWN_ERROR: Unclassified errors
 * 
 * ⚠️ CRITICAL: All errors must be logged to database for audit trail
 */

const { logger } = require('../../utils/logger');
const pool = require('../../config/dbConfig');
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

// Error category patterns
const ERROR_PATTERNS = {
  CONNECTION_ERROR: [
    /connection/i,
    /disconnect/i,
    /network/i,
    /socket/i,
    /timeout.*connect/i,
    /ECONNREFUSED/i,
    /ENOTFOUND/i,
    /ECONNRESET/i
  ],
  ORDER_REJECTED: [
    /order.*reject/i,
    /rejected/i,
    /not.*accept/i,
    /cannot.*place/i,
    /order.*denied/i
  ],
  INVALID_ORDER: [
    /invalid.*order/i,
    /bad.*request/i,
    /invalid.*parameter/i,
    /missing.*required/i,
    /invalid.*contract/i,
    /invalid.*price/i,
    /invalid.*quantity/i
  ],
  INSUFFICIENT_FUNDS: [
    /insufficient.*fund/i,
    /not.*enough.*buying/i,
    /buying.*power/i,
    /margin/i,
    /exceeds.*available/i
  ],
  RATE_LIMIT: [
    /rate.*limit/i,
    /too.*many.*request/i,
    /throttle/i,
    /429/i,
    /slow.*down/i
  ],
  TIMEOUT: [
    /timeout/i,
    /timed.*out/i,
    /ETIMEDOUT/i,
    /request.*timeout/i
  ],
  SYMBOL_NOT_FOUND: [
    /symbol.*not.*found/i,
    /contract.*not.*found/i,
    /invalid.*symbol/i,
    /unknown.*symbol/i,
    /no.*contract/i
  ],
  TEMPORARY_FAILURE: [
    /temporary/i,
    /try.*again/i,
    /service.*unavailable/i,
    /503/i,
    /502/i,
    /500.*error/i
  ]
};

/**
 * Categorize error based on error message and type
 * @param {Error|Object|string} error - Error object, error message, or error code
 * @returns {string} Error category
 */
function categorizeError(error) {
  if (!error) {
    return 'UNKNOWN_ERROR';
  }

  // Extract error message
  let errorMessage = '';
  let errorCode = '';

  if (typeof error === 'string') {
    errorMessage = error;
  } else if (error instanceof Error) {
    errorMessage = error.message || '';
    errorCode = error.code || '';
  } else if (typeof error === 'object') {
    errorMessage = error.message || error.error || error.msg || '';
    errorCode = error.code || error.errorCode || '';
  }

  // Combine message and code for pattern matching
  const combinedText = `${errorMessage} ${errorCode}`.toLowerCase();

  // Check each category pattern
  for (const [category, patterns] of Object.entries(ERROR_PATTERNS)) {
    for (const pattern of patterns) {
      if (pattern.test(combinedText)) {
        return category;
      }
    }
  }

  // Check for specific IBKR error codes
  if (errorCode) {
    // IBKR specific error codes
    if (errorCode === '200' || errorCode === '201') {
      return 'ORDER_REJECTED';
    }
    if (errorCode === '202') {
      return 'INVALID_ORDER';
    }
    if (errorCode === '399' || errorCode === '2103' || errorCode === '2104' || errorCode === '2105') {
      return 'CONNECTION_ERROR';
    }
    if (errorCode === '2104' || errorCode === '2106') {
      return 'SYMBOL_NOT_FOUND';
    }
  }

  return 'UNKNOWN_ERROR';
}

/**
 * Determine if error is retryable
 * @param {string} errorCategory - Error category
 * @returns {boolean} True if error is retryable
 */
function isRetryableError(errorCategory) {
  const config = loadConfig();
  const retryConfig = config.retry || {};
  const retryableErrors = retryConfig.retryableErrors || [
    'CONNECTION_ERROR',
    'TIMEOUT',
    'RATE_LIMIT',
    'TEMPORARY_FAILURE'
  ];

  return retryableErrors.includes(errorCategory);
}

/**
 * Determine error severity
 * @param {string} errorCategory - Error category
 * @param {Object} context - Error context
 * @returns {string} Severity level: 'critical', 'error', 'warning', 'info'
 */
function determineSeverity(errorCategory, context = {}) {
  // Critical errors that require immediate attention
  if (errorCategory === 'CONNECTION_ERROR' && context.isTradingActive) {
    return 'critical';
  }

  // Errors that block order placement
  if (['ORDER_REJECTED', 'INVALID_ORDER', 'INSUFFICIENT_FUNDS'].includes(errorCategory)) {
    return 'error';
  }

  // Warnings for recoverable issues
  if (['RATE_LIMIT', 'TIMEOUT', 'TEMPORARY_FAILURE'].includes(errorCategory)) {
    return 'warning';
  }

  // Default to error
  return 'error';
}

/**
 * Log error to database
 * @param {Object} errorData - Error data to log
 * @returns {Promise<number|null>} Error log ID or null if logging failed
 */
async function logErrorToDatabase(errorData) {
  try {
    const {
      errorType,
      errorMessage,
      errorStack,
      contextData,
      correlationId,
      severity
    } = errorData;

    const query = `
      INSERT INTO error_logs (
        error_type,
        error_message,
        error_stack,
        context_data,
        correlation_id,
        severity,
        created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, NOW())
      RETURNING id
    `;

    const result = await pool.query(query, [
      errorType,
      errorMessage,
      errorStack || null,
      contextData ? JSON.stringify(contextData) : null,
      correlationId || null,
      severity || 'error'
    ]);

    const errorLogId = result.rows[0]?.id;

    logger.debug('Error logged to database', {
      errorLogId,
      errorType,
      severity,
      source: 'execution-service-error-handler'
    });

    return errorLogId;
  } catch (error) {
    // Don't throw - logging failure shouldn't block error handling
    logger.error('Failed to log error to database', {
      error: error.message,
      originalError: errorData.errorMessage,
      source: 'execution-service-error-handler'
    });
    return null;
  }
}

/**
 * Handle connection error
 * @param {Error|Object|string} error - Connection error
 * @param {Object} context - Error context
 * @returns {Promise<Object>} Error handling result
 */
async function handleConnectionError(error, context = {}) {
  const errorCategory = 'CONNECTION_ERROR';
  const errorMessage = typeof error === 'string' ? error : (error?.message || 'Connection error');
  const errorStack = error?.stack || null;

  // Log to database
  const errorLogId = await logErrorToDatabase({
    errorType: errorCategory,
    errorMessage,
    errorStack,
    contextData: {
      ...context,
      isConnectionError: true
    },
    correlationId: context.correlationId,
    severity: determineSeverity(errorCategory, context)
  });

  // Set Redis flag for connection issues
  try {
    await redis.setex('execution:connection:error', 300, JSON.stringify({
      error: errorMessage,
      timestamp: Date.now(),
      context
    }));
  } catch (redisError) {
    logger.warn('Failed to set connection error flag in Redis', {
      error: redisError.message,
      source: 'execution-service-error-handler'
    });
  }

  logger.error('Connection error handled', {
    errorCategory,
    errorMessage,
    errorLogId,
    context,
    source: 'execution-service-error-handler'
  });

  return {
    category: errorCategory,
    message: errorMessage,
    retryable: isRetryableError(errorCategory),
    severity: determineSeverity(errorCategory, context),
    errorLogId,
    handled: true
  };
}

/**
 * Handle order rejection error
 * @param {Error|Object|string} error - Order rejection error
 * @param {Object} orderIntent - OrderIntent that was rejected
 * @param {Object} context - Error context
 * @returns {Promise<Object>} Error handling result
 */
async function handleOrderRejectionError(error, orderIntent = {}, context = {}) {
  const errorCategory = 'ORDER_REJECTED';
  const errorMessage = typeof error === 'string' ? error : (error?.message || 'Order rejected');
  const errorStack = error?.stack || null;

  // Log to database
  const errorLogId = await logErrorToDatabase({
    errorType: errorCategory,
    errorMessage,
    errorStack,
    contextData: {
      ...context,
      orderIntent: {
        strategyId: orderIntent.strategyId,
        symbol: orderIntent.symbol,
        direction: orderIntent.direction,
        quantity: orderIntent.quantity,
        entry: orderIntent.entry,
        stop: orderIntent.stop,
        target: orderIntent.target
      },
      isOrderRejection: true
    },
    correlationId: context.correlationId || orderIntent.strategyId,
    severity: determineSeverity(errorCategory, context)
  });

  // Update order status in database if orderId exists
  if (context.orderId) {
    try {
      await pool.query(
        `UPDATE ibkr_orders SET status = 'REJECTED', updated_at = CURRENT_TIMESTAMP WHERE order_id = $1`,
        [context.orderId.toString()]
      );
    } catch (dbError) {
      logger.warn('Failed to update order status to REJECTED', {
        orderId: context.orderId,
        error: dbError.message,
        source: 'execution-service-error-handler'
      });
    }
  }

  logger.error('Order rejection error handled', {
    errorCategory,
    errorMessage,
    errorLogId,
    orderIntent: {
      strategyId: orderIntent.strategyId,
      symbol: orderIntent.symbol
    },
    context,
    source: 'execution-service-error-handler'
  });

  return {
    category: errorCategory,
    message: errorMessage,
    retryable: isRetryableError(errorCategory),
    severity: determineSeverity(errorCategory, context),
    errorLogId,
    handled: true
  };
}

/**
 * Handle error
 * Main error handling function that categorizes and handles IBKR errors
 * 
 * @param {Error|Object|string} error - Error to handle
 * @param {Object} orderIntent - OrderIntent (optional, for order-related errors)
 * @param {Object} context - Additional context: { orderId, correlationId, isTradingActive, etc. }
 * @returns {Promise<Object>} Error handling result: { category, message, retryable, severity, errorLogId, handled }
 */
async function handleError(error, orderIntent = {}, context = {}) {
  const startTime = Date.now();

  try {
    // Categorize error
    const errorCategory = categorizeError(error);
    const errorMessage = typeof error === 'string' 
      ? error 
      : (error?.message || error?.error || 'Unknown error');
    const errorStack = error?.stack || null;

    logger.info('Handling error', {
      errorCategory,
      errorMessage: errorMessage.substring(0, 200), // Truncate long messages
      hasOrderIntent: !!orderIntent.strategyId,
      context,
      source: 'execution-service-error-handler'
    });

    // Route to specific handler based on category
    let result;

    if (errorCategory === 'CONNECTION_ERROR') {
      result = await handleConnectionError(error, {
        ...context,
        isTradingActive: context.isTradingActive !== false
      });
    } else if (errorCategory === 'ORDER_REJECTED') {
      result = await handleOrderRejectionError(error, orderIntent, context);
    } else {
      // Generic error handling for other categories
      const severity = determineSeverity(errorCategory, context);
      const errorLogId = await logErrorToDatabase({
        errorType: errorCategory,
        errorMessage,
        errorStack,
        contextData: {
          ...context,
          orderIntent: orderIntent.strategyId ? {
            strategyId: orderIntent.strategyId,
            symbol: orderIntent.symbol,
            direction: orderIntent.direction
          } : null
        },
        correlationId: context.correlationId || orderIntent.strategyId,
        severity
      });

      result = {
        category: errorCategory,
        message: errorMessage,
        retryable: isRetryableError(errorCategory),
        severity,
        errorLogId,
        handled: true
      };

      logger.error('Error handled', {
        errorCategory,
        errorMessage: errorMessage.substring(0, 200),
        retryable: result.retryable,
        severity: result.severity,
        errorLogId: result.errorLogId,
        context,
        source: 'execution-service-error-handler'
      });
    }

    const duration = Date.now() - startTime;

    // Send alert for critical errors
    if (result.severity === 'critical') {
      try {
        const { sendAlert } = require('../../utils/alerting');
        await sendAlert({
          type: 'execution-error',
          category: 'trading',
          severity: 'critical',
          title: `Execution Service Error: ${errorCategory}`,
          message: errorMessage,
          source: 'execution-service-error-handler',
          context_data: {
            errorCategory,
            errorMessage,
            retryable: result.retryable,
            context
          }
        });
      } catch (alertError) {
        logger.warn('Failed to send alert for critical error', {
          error: alertError.message,
          source: 'execution-service-error-handler'
        });
      }
    }

    return {
      ...result,
      duration
    };

  } catch (handlingError) {
    // If error handling itself fails, log and return basic result
    logger.error('Error in error handler', {
      originalError: error?.message || error,
      handlingError: handlingError.message,
      stack: handlingError.stack,
      source: 'execution-service-error-handler'
    });

    return {
      category: 'UNKNOWN_ERROR',
      message: handlingError.message || 'Error handling failed',
      retryable: false,
      severity: 'critical',
      errorLogId: null,
      handled: false,
      duration: Date.now() - startTime
    };
  }
}

/**
 * Get error statistics
 * @param {Object} options - Query options: { startDate, endDate, errorType, severity }
 * @returns {Promise<Object>} Error statistics
 */
async function getErrorStatistics(options = {}) {
  try {
    const { startDate, endDate, errorType, severity } = options;
    
    let query = 'SELECT error_type, severity, COUNT(*) as count FROM error_logs';
    const conditions = [];
    const values = [];
    let paramIndex = 1;

    if (startDate) {
      conditions.push(`created_at >= $${paramIndex}`);
      values.push(startDate);
      paramIndex++;
    }

    if (endDate) {
      conditions.push(`created_at <= $${paramIndex}`);
      values.push(endDate);
      paramIndex++;
    }

    if (errorType) {
      conditions.push(`error_type = $${paramIndex}`);
      values.push(errorType);
      paramIndex++;
    }

    if (severity) {
      conditions.push(`severity = $${paramIndex}`);
      values.push(severity);
      paramIndex++;
    }

    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }

    query += ' GROUP BY error_type, severity ORDER BY count DESC';

    const result = await pool.query(query, values);

    return {
      statistics: result.rows,
      total: result.rows.reduce((sum, row) => sum + parseInt(row.count, 10), 0)
    };
  } catch (error) {
    logger.error('Error getting error statistics', {
      error: error.message,
      source: 'execution-service-error-handler'
    });
    return {
      statistics: [],
      total: 0
    };
  }
}

module.exports = {
  handleError,
  handleConnectionError,
  handleOrderRejectionError,
  categorizeError,
  isRetryableError,
  determineSeverity,
  logErrorToDatabase,
  getErrorStatistics
};

