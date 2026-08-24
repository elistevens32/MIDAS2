/**
 * Phase 4: Structured Logging System
 * 
 * This module provides structured logging with correlation IDs for better
 * traceability and debugging across the MIDAS application.
 */

const { v4: uuidv4 } = require('uuid');

class Logger {
  constructor() {
    this.correlationId = null;
    this.serviceName = 'midas-app';
    this.version = process.env.MIDAS_VERSION || '1.0';
    this.environment = process.env.NODE_ENV || 'development';
    // Phase 3: file logging with daily rotation (best-effort, console fallback)
    this.enableFileLogging = process.env.LOG_TO_FILE === 'true';
    this.logDir = process.env.LOG_DIR || 'logs';
    this.fileStream = null;
    this.currentDateStr = null;
    if (this.enableFileLogging) {
      try {
        const fs = require('fs');
        const path = require('path');
        if (!fs.existsSync(this.logDir)) {
          fs.mkdirSync(this.logDir, { recursive: true });
        }
        this.currentDateStr = new Date().toISOString().slice(0, 10);
        const filePath = path.join(this.logDir, `app-${this.currentDateStr}.log`);
        this.fileStream = fs.createWriteStream(filePath, { flags: 'a' });
      } catch (err) {
        // Fallback to console-only if file logging fails
        this.enableFileLogging = false;
      }
    }
  }

  /**
   * Set correlation ID for current request/operation
   */
  setCorrelationId(id) {
    this.correlationId = id;
  }

  /**
   * Generate a new correlation ID
   */
  generateCorrelationId() {
    return `req_${Date.now()}_${uuidv4().substring(0, 8)}`;
  }

  /**
   * Get current correlation ID
   */
  getCorrelationId() {
    return this.correlationId;
  }

  /**
   * Create structured log entry
   */
  createLogEntry(level, message, meta = {}) {
    const logEntry = {
      timestamp: new Date().toISOString(),
      level: level.toUpperCase(),
      service: this.serviceName,
      version: this.version,
      environment: this.environment,
      correlationId: this.correlationId,
      message,
      ...meta
    };

    // Add process information for error logs
    if (level === 'error' || level === 'fatal') {
      logEntry.process = {
        pid: process.pid,
        uptime: process.uptime(),
        memory: process.memoryUsage(),
        cpu: process.cpuUsage()
      };
    }

    return logEntry;
  }

  /**
   * Log with specified level
   */
  log(level, message, meta = {}) {
    const logEntry = this.createLogEntry(level, message, meta);
    
    // Output to console with appropriate method
    const logMethod = this.getLogMethod(level);
    const line = JSON.stringify(logEntry, null, this.environment === 'development' ? 2 : 0);
    logMethod(line);

    // Phase 3: also write to rotating file if enabled
    if (this.enableFileLogging && this.fileStream) {
      try {
        const today = new Date().toISOString().slice(0, 10);
        if (today !== this.currentDateStr) {
          // rotate to new file
          this.rotateLogFile();
        }
        this.fileStream.write(line + '\n');
      } catch (_) {
        // Ignore file logging errors; console already has it
      }
    }
  }

  /**
   * Get appropriate console method for log level
   */
  getLogMethod(level) {
    switch (level.toLowerCase()) {
      case 'error':
      case 'fatal':
        return console.error;
      case 'warn':
        return console.warn;
      case 'debug':
        return console.debug;
      case 'info':
      default:
        return console.log;
    }
  }

  /**
   * Info level logging
   */
  info(message, meta = {}) {
    this.log('info', message, meta);
  }

  /**
   * Error level logging
   */
  error(message, meta = {}) {
    this.log('error', message, meta);
  }

  /**
   * Warning level logging
   */
  warn(message, meta = {}) {
    this.log('warn', message, meta);
  }

  /**
   * Debug level logging
   */
  debug(message, meta = {}) {
    if (this.environment === 'development') {
      this.log('debug', message, meta);
    }
  }

  /**
   * Fatal level logging
   */
  fatal(message, meta = {}) {
    this.log('fatal', message, meta);
  }

  /**
   * Log HTTP request
   */
  logRequest(req, res, responseTime) {
    const meta = {
      type: 'http_request',
      method: req.method,
      url: req.url,
      userAgent: req.get('User-Agent'),
      ip: req.ip || req.connection.remoteAddress,
      responseTime: `${responseTime}ms`,
      statusCode: res.statusCode,
      contentLength: res.get('Content-Length') || 0
    };

    const level = res.statusCode >= 400 ? 'warn' : 'info';
    this.log(level, `${req.method} ${req.url} ${res.statusCode}`, meta);
  }

  /**
   * Log database operation
   */
  logDatabase(operation, query, duration, success = true, error = null) {
    const meta = {
      type: 'database_operation',
      operation,
      query: this.sanitizeQuery(query),
      duration: `${duration}ms`,
      success,
      error: error ? error.message : null
    };

    const level = success ? 'debug' : 'error';
    this.log(level, `Database ${operation}`, meta);
  }

  /**
   * Log job execution
   */
  logJob(jobId, jobType, status, duration, error = null) {
    const meta = {
      type: 'job_execution',
      jobId,
      jobType,
      status,
      duration: `${duration}ms`,
      error: error ? error.message : null
    };

    const level = status === 'completed' ? 'info' : 
                 status === 'failed' ? 'error' : 'warn';
    this.log(level, `Job ${jobType} ${status}`, meta);
  }

  /**
   * Log performance metrics
   */
  logPerformance(component, metrics) {
    const meta = {
      type: 'performance_metrics',
      component,
      metrics
    };

    this.info(`Performance metrics for ${component}`, meta);
  }

  /**
   * Log security event
   */
  logSecurity(event, details = {}) {
    const meta = {
      type: 'security_event',
      event,
      ...details
    };

    this.warn(`Security event: ${event}`, meta);
  }

  /**
   * Log business event
   */
  logBusiness(event, details = {}) {
    const meta = {
      type: 'business_event',
      event,
      ...details
    };

    this.info(`Business event: ${event}`, meta);
  }

  /**
   * Sanitize SQL query for logging
   */
  sanitizeQuery(query) {
    if (typeof query !== 'string') {
      return '[Non-string query]';
    }

    // Remove sensitive data patterns
    return query
      .replace(/password\s*=\s*'[^']*'/gi, "password='***'")
      .replace(/token\s*=\s*'[^']*'/gi, "token='***'")
      .replace(/secret\s*=\s*'[^']*'/gi, "secret='***'")
      .replace(/\$[0-9]+/g, '?') // Replace parameter placeholders
      .substring(0, 500); // Limit length
  }

  /**
   * Create child logger with additional context
   */
  child(context = {}) {
    const childLogger = new Logger();
    childLogger.correlationId = this.correlationId;
    childLogger.context = { ...this.context, ...context };
    return childLogger;
  }

  /**
   * Phase 3: Rotate log file daily (simple time-based rotation)
   */
  rotateLogFile() {
    try {
      const fs = require('fs');
      const path = require('path');
      if (this.fileStream) {
        this.fileStream.end();
      }
      this.currentDateStr = new Date().toISOString().slice(0, 10);
      const filePath = path.join(this.logDir, `app-${this.currentDateStr}.log`);
      this.fileStream = fs.createWriteStream(filePath, { flags: 'a' });
    } catch (_) {
      // If rotation fails, keep console logging working
      this.enableFileLogging = false;
    }
  }
}

/**
 * Express middleware for correlation IDs
 */
function correlationMiddleware(req, res, next) {
  const correlationId = req.headers['x-correlation-id'] || logger.generateCorrelationId();
  
  // Set correlation ID in logger
  logger.setCorrelationId(correlationId);
  
  // Add to request object
  req.correlationId = correlationId;
  
  // Add to response headers
  res.setHeader('x-correlation-id', correlationId);
  
  next();
}

/**
 * Express middleware for request logging
 */
function requestLoggingMiddleware(req, res, next) {
  const startTime = Date.now();
  
  // Override res.end to capture response time
  const originalEnd = res.end;
  res.end = function(...args) {
    const responseTime = Date.now() - startTime;
    logger.logRequest(req, res, responseTime);
    originalEnd.apply(this, args);
  };
  
  next();
}

/**
 * Error logging middleware
 */
function errorLoggingMiddleware(err, req, res, next) {
  logger.error('Unhandled error', {
    type: 'unhandled_error',
    error: {
      message: err.message,
      stack: err.stack,
      name: err.name
    },
    request: {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: req.body
    }
  });
  
  next(err);
}

// Create singleton logger instance
const logger = new Logger();

module.exports = {
  Logger,
  logger,
  auditLogger: logger, // Export logger as auditLogger for compatibility
  correlationMiddleware,
  requestLoggingMiddleware,
  errorLoggingMiddleware
};
