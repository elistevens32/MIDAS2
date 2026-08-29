'use strict';

/**
 * Logger module - Phase 1
 *
 * Thin wrapper over Winston with daily rotation.
 *
 * Log level conventions:
 * - ERROR: Human must act immediately
 * - WARN: Something abnormal that resolved itself
 * - INFO: Normal operation
 * - DEBUG: Development only (never enabled in production builds)
 *
 * Every log line carries a correlation identifier for tracing.
 */

const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

let loggerInstance = null;
let correlationId = null;

/**
 * Generate a new correlation ID.
 * @returns {string} 8-character hex correlation ID
 */
function generateCorrelationId() {
  return crypto.randomBytes(4).toString('hex');
}

/**
 * Get the current correlation ID.
 * @returns {string} Current correlation ID
 */
function getCorrelationId() {
  if (!correlationId) {
    correlationId = generateCorrelationId();
  }
  return correlationId;
}

/**
 * Set a new correlation ID (e.g., at start of a request or tick).
 * @param {string} [id] - Optional specific ID, or generates new one
 * @returns {string} The correlation ID
 */
function setCorrelationId(id) {
  correlationId = id || generateCorrelationId();
  return correlationId;
}

/**
 * Custom format that includes correlation ID.
 */
const correlationFormat = winston.format((info) => {
  info.correlationId = getCorrelationId();
  return info;
});

/**
 * Initialize the logger.
 *
 * @param {Object} options - Logger configuration
 * @param {string} options.level - Log level (error, warn, info, debug)
 * @param {string} options.directory - Log file directory
 * @param {string} [options.maxFiles='14d'] - Maximum log files to retain
 * @param {string} [options.maxSize='20m'] - Maximum size per log file
 * @param {boolean} [options.console=true] - Also log to console
 * @returns {Object} Logger instance
 */
function initLogger(options) {
  const {
    level = 'info',
    directory,
    maxFiles = '14d',
    maxSize = '20m',
    console: logToConsole = true
  } = options;

  if (!directory) {
    throw new Error('[LOGGER ERROR] Log directory is required');
  }

  // Ensure log directory exists
  if (!fs.existsSync(directory)) {
    fs.mkdirSync(directory, { recursive: true });
  }

  const transports = [];

  // Daily rotate file transport
  const fileTransport = new DailyRotateFile({
    dirname: directory,
    filename: 'midas-%DATE%.log',
    datePattern: 'YYYY-MM-DD',
    maxFiles: maxFiles,
    maxSize: maxSize,
    level: level,
    format: winston.format.combine(
      winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
      correlationFormat(),
      winston.format.printf(({ timestamp, level, message, correlationId, ...meta }) => {
        const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
        return `${timestamp} [${correlationId}] ${level.toUpperCase().padEnd(5)} ${message}${metaStr}`;
      })
    )
  });
  transports.push(fileTransport);

  // Console transport
  if (logToConsole) {
    const consoleTransport = new winston.transports.Console({
      level: level,
      format: winston.format.combine(
        winston.format.timestamp({ format: 'HH:mm:ss.SSS' }),
        correlationFormat(),
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, correlationId, ...meta }) => {
          const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
          return `${timestamp} [${correlationId}] ${level} ${message}${metaStr}`;
        })
      )
    });
    transports.push(consoleTransport);
  }

  loggerInstance = winston.createLogger({
    level: level,
    transports: transports,
    exitOnError: false
  });

  return loggerInstance;
}

/**
 * Get the logger instance.
 * @returns {Object|null} Logger instance
 */
function getLogger() {
  return loggerInstance;
}

/**
 * Log at error level - human must act.
 * @param {string} message - Log message
 * @param {Object} [meta] - Additional metadata
 */
function error(message, meta = {}) {
  if (loggerInstance) {
    loggerInstance.error(message, meta);
  }
}

/**
 * Log at warn level - something abnormal that resolved itself.
 * @param {string} message - Log message
 * @param {Object} [meta] - Additional metadata
 */
function warn(message, meta = {}) {
  if (loggerInstance) {
    loggerInstance.warn(message, meta);
  }
}

/**
 * Log at info level - normal operation.
 * @param {string} message - Log message
 * @param {Object} [meta] - Additional metadata
 */
function info(message, meta = {}) {
  if (loggerInstance) {
    loggerInstance.info(message, meta);
  }
}

/**
 * Log at debug level - development only.
 * @param {string} message - Log message
 * @param {Object} [meta] - Additional metadata
 */
function debug(message, meta = {}) {
  if (loggerInstance) {
    loggerInstance.debug(message, meta);
  }
}

/**
 * Create a child logger with additional context.
 * @param {Object} meta - Default metadata for all logs from this child
 * @returns {Object} Child logger with bound metadata
 */
function child(meta) {
  return {
    error: (msg, m = {}) => error(msg, { ...meta, ...m }),
    warn: (msg, m = {}) => warn(msg, { ...meta, ...m }),
    info: (msg, m = {}) => info(msg, { ...meta, ...m }),
    debug: (msg, m = {}) => debug(msg, { ...meta, ...m })
  };
}

/**
 * Close the logger and flush all transports.
 * @returns {Promise<void>}
 */
async function closeLogger() {
  if (loggerInstance) {
    await new Promise((resolve) => {
      loggerInstance.on('finish', resolve);
      loggerInstance.end();
    });
    loggerInstance = null;
  }
}

module.exports = {
  initLogger,
  getLogger,
  error,
  warn,
  info,
  debug,
  child,
  closeLogger,
  getCorrelationId,
  setCorrelationId,
  generateCorrelationId
};
