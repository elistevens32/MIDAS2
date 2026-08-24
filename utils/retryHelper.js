/**
 * Retry Helper Utility
 * Phase 2 Step 2: Retry Logic Implementation
 * 
 * Provides generic retry functionality with exponential backoff
 * for critical operations like database queries and email sending.
 */

const { logger } = require('./logger');

/**
 * Execute an async operation with retry logic and exponential backoff
 * 
 * @param {Function} operation - Async function to execute
 * @param {Object} options - Retry configuration options
 * @param {number} options.maxRetries - Maximum number of retry attempts (default: 3)
 * @param {number} options.initialDelay - Initial delay in milliseconds (default: 1000)
 * @param {number} options.maxDelay - Maximum delay in milliseconds (default: 16000)
 * @param {number} options.multiplier - Exponential backoff multiplier (default: 2)
 * @param {Function} options.shouldRetry - Function to determine if error should be retried (default: retry all errors)
 * @param {string} options.operationName - Name of operation for logging (default: 'operation')
 * @param {Object} options.context - Additional context for logging
 * @returns {Promise} Result from the operation
 */
async function executeWithRetry(operation, options = {}) {
  const {
    maxRetries = 3,
    initialDelay = 1000,
    maxDelay = 16000,
    multiplier = 2,
    shouldRetry = () => true, // Default: retry all errors
    operationName = 'operation',
    context = {}
  } = options;

  let lastError;
  let attempt = 0;

  while (attempt <= maxRetries) {
    try {
      const result = await operation();
      
      // Log success if there were previous retries
      if (attempt > 0) {
        logger.info(`Operation succeeded after ${attempt} retry attempt(s)`, {
          type: 'retry_success',
          operationName,
          attempt,
          totalAttempts: attempt + 1,
          ...context
        });
      }
      
      return result;
      
    } catch (error) {
      lastError = error;
      attempt++;
      
      // Check if we should retry this error
      const shouldRetryError = shouldRetry(error);
      
      // Log the error
      logger.warn(`Operation failed (attempt ${attempt}/${maxRetries + 1})`, {
        type: 'retry_attempt_failed',
        operationName,
        attempt,
        maxRetries: maxRetries + 1,
        error: error.message,
        errorCode: error.code,
        shouldRetry: shouldRetryError,
        ...context
      });
      
      // If we've exhausted retries or shouldn't retry this error, throw
      if (attempt > maxRetries || !shouldRetryError) {
        logger.error(`Operation failed after ${attempt} attempt(s)`, {
          type: 'retry_exhausted',
          operationName,
          totalAttempts: attempt,
          finalError: error.message,
          errorCode: error.code,
          ...context
        });
        
        throw lastError;
      }
      
      // Calculate exponential backoff delay
      // Pattern: 1s, 2s, 4s (for initialDelay=1000, multiplier=2)
      const delay = Math.min(
        initialDelay * Math.pow(multiplier, attempt - 1),
        maxDelay
      );
      
      logger.info(`Retrying operation in ${delay}ms (exponential backoff)`, {
        type: 'retry_backoff',
        operationName,
        attempt,
        nextAttempt: attempt + 1,
        delay,
        ...context
      });
      
      // Wait before retrying
      await new Promise(resolve => setTimeout(resolve, delay));
    }
  }
  
  // Should never reach here, but just in case
  throw lastError;
}

/**
 * Default retry configuration for database operations
 */
const databaseRetryConfig = {
  maxRetries: 3,
  initialDelay: 1000, // 1 second
  multiplier: 2, // Exponential: 1s, 2s, 4s
  maxDelay: 16000,
  operationName: 'database_operation',
  shouldRetry: (error) => {
    // Retry connection errors, timeouts, and temporary failures
    const retryableCodes = [
      'ECONNREFUSED',
      'ETIMEDOUT',
      'ENOTFOUND',
      'ECONNRESET',
      'EAI_AGAIN'
    ];
    
    // Retry if error code matches retryable codes
    if (error.code && retryableCodes.includes(error.code)) {
      return true;
    }
    
    // Retry on database connection errors
    if (error.message && error.message.includes('connection')) {
      return true;
    }
    
    // Don't retry on syntax errors or validation errors
    if (error.code && error.code.startsWith('23')) { // PostgreSQL constraint violations
      return false;
    }
    
    // Default: retry (will be filtered by specific error types)
    return true;
  }
};

/**
 * Default retry configuration for email operations
 */
const emailRetryConfig = {
  maxRetries: 3,
  initialDelay: 1000, // 1 second
  multiplier: 2, // Exponential: 1s, 2s, 4s
  maxDelay: 16000,
  operationName: 'email_operation',
  shouldRetry: (error) => {
    // Retry connection errors and rate limits
    const retryableCodes = [
      'ECONNREFUSED',
      'ETIMEDOUT',
      'ENOTFOUND',
      'ECONNRESET'
    ];
    
    // Retry if error code matches retryable codes
    if (error.code && retryableCodes.includes(error.code)) {
      return true;
    }
    
    // Retry on rate limit errors (responseCode 421, 450)
    if (error.responseCode === 421 || error.responseCode === 450) {
      return true;
    }
    
    // Don't retry authentication errors (permanent failure)
    if (error.responseCode === 535 || error.responseCode === 534 || error.code === 'EAUTH') {
      return false;
    }
    
    // Retry on SMTP connection errors
    if (error.message && (error.message.includes('connection') || error.message.includes('timeout'))) {
      return true;
    }
    
    // Default: retry (will be filtered by specific error types)
    return true;
  }
};

/**
 * Execute a database operation with retry logic
 * 
 * @param {Function} operation - Async database operation
 * @param {Object} context - Additional context for logging
 * @returns {Promise} Result from the operation
 */
async function executeDatabaseWithRetry(operation, context = {}) {
  return executeWithRetry(operation, {
    ...databaseRetryConfig,
    context
  });
}

/**
 * Execute an email operation with retry logic
 * 
 * @param {Function} operation - Async email operation
 * @param {Object} context - Additional context for logging
 * @returns {Promise} Result from the operation
 */
async function executeEmailWithRetry(operation, context = {}) {
  return executeWithRetry(operation, {
    ...emailRetryConfig,
    context
  });
}

module.exports = {
  executeWithRetry,
  executeDatabaseWithRetry,
  executeEmailWithRetry,
  databaseRetryConfig,
  emailRetryConfig
};

