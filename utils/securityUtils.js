/**
 * Phase 4: Security Hardening - Security Utilities
 * 
 * Provides enhanced security functions including input validation,
 * secure error handling, and security monitoring.
 */

const crypto = require('crypto');
const { logger } = require('./logger');
const { validationSchemas } = require('../config/flowMiddleware');
const Joi = require('joi');

/**
 * Input sanitization and validation
 */
class SecurityUtils {
  constructor() {
    this.suspectPatterns = [
      /\b(DROP|DELETE|TRUNCATE|INSERT|UPDATE)\b/i,
      /[<>]/,
      /javascript:/i,
      /on\w+\s*=/i,
      /<script/i,
      /eval\(/i,
      /expression\(/i
    ];
  }

  /**
   * Sanitize string input to prevent injection attacks
   */
  sanitizeInput(input) {
    if (typeof input !== 'string') {
      return input;
    }

    // Remove potentially dangerous characters
    return input
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/[<>]/g, '')
      .replace(/javascript:/gi, '')
      .replace(/on\w+\s*=\s*/gi, '')
      .replace(/eval\(/gi, '')
      .replace(/expression\(/gi, '')
      .trim();
  }

  /**
   * Validate input against known attack patterns
   */
  detectSuspiciousActivity(input) {
    if (typeof input !== 'string') {
      return { suspicious: false };
    }

    for (const pattern of this.suspectPatterns) {
      if (pattern.test(input)) {
        return {
          suspicious: true,
          pattern: pattern.toString(),
          input: this.sanitizeInput(input)
        };
      }
    }

    return { suspicious: false };
  }

  /**
   * Secure error response - prevents information leakage
   */
  createSecureErrorResponse(error, isDevelopment = false) {
    // In production, hide sensitive error details
    if (!isDevelopment) {
      return {
        success: false,
        error: 'An error occurred. Please contact support if this persists.',
        timestamp: new Date().toISOString(),
        correlationId: crypto.randomBytes(16).toString('hex')
      };
    }

    // In development, show more details
    return {
      success: false,
      error: error.message,
      stack: error.stack,
      timestamp: new Date().toISOString(),
      correlationId: crypto.randomBytes(16).toString('hex')
    };
  }

  /**
   * Generate secure random token
   */
  generateSecureToken(length = 32) {
    return crypto.randomBytes(length).toString('hex');
  }

  /**
   * Secure string comparison to prevent timing attacks
   */
  secureCompare(a, b) {
    if (a.length !== b.length) {
      return false;
    }

    let result = 0;
    for (let i = 0; i < a.length; i++) {
      result |= a.charCodeAt(i) ^ b.charCodeAt(i);
    }

    return result === 0;
  }

  /**
   * Rate limit tracking by IP
   */
  trackRequest(ip, endpoint) {
    const key = `security:request:${ip}:${endpoint}`;
    const timestamp = Date.now();
    
    // Log suspicious patterns for monitoring
    logger.info('Security tracking', {
      ip,
      endpoint,
      timestamp: new Date().toISOString()
    });

    return { key, timestamp };
  }
}

/**
 * Input validation with Joi schemas
 */
const validateInput = (schema) => {
  return (req, res, next) => {
    const { error, value } = schema.validate(req.body, {
      abortEarly: false,
      stripUnknown: true,
      convert: true
    });

    if (error) {
      logger.warn('Input validation failed', {
        errors: error.details.map(d => d.message),
        path: req.path,
        ip: req.ip
      });

      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: error.details.map(d => ({
          field: d.path.join('.'),
          message: d.message
        }))
      });
    }

    req.validatedBody = value;
    next();
  };
};

/**
 * Enhanced input sanitization middleware
 */
const sanitizeMiddleware = (req, res, next) => {
  const securityUtils = new SecurityUtils();

  // Recursively sanitize request body
  const sanitizeObject = (obj) => {
    if (typeof obj === 'string') {
      return securityUtils.sanitizeInput(obj);
    } else if (Array.isArray(obj)) {
      return obj.map(sanitizeObject);
    } else if (obj && typeof obj === 'object') {
      const sanitized = {};
      for (const key in obj) {
        sanitized[securityUtils.sanitizeInput(key)] = sanitizeObject(obj[key]);
      }
      return sanitized;
    }
    return obj;
  };

  // Check for suspicious activity
  const bodyString = JSON.stringify(req.body);
  const suspicious = securityUtils.detectSuspiciousActivity(bodyString);

  if (suspicious.suspicious) {
    logger.warn('Suspicious activity detected', {
      ip: req.ip,
      path: req.path,
      pattern: suspicious.pattern,
      input: suspicious.input
    });

    return res.status(400).json({
      success: false,
      error: 'Invalid input detected'
    });
  }

  // Sanitize body
  if (req.body) {
    req.body = sanitizeObject(req.body);
  }

  // Sanitize query parameters
  if (req.query) {
    req.query = sanitizeObject(req.query);
  }

  next();
};

/**
 * Secure error handler
 */
const secureErrorHandler = (error, req, res, next) => {
  const securityUtils = new SecurityUtils();
  const isDevelopment = process.env.NODE_ENV === 'development';

  // Log error securely
  logger.error('Request error', {
    message: error.message,
    stack: error.stack,
    path: req.path,
    method: req.method,
    ip: req.ip,
    userAgent: req.get('user-agent'),
    correlationId: crypto.randomBytes(16).toString('hex')
  });

  // Determine if this is a known error or a system error
  let statusCode = 500;
  let secureError = 'An internal error occurred';

  if (error.name === 'ValidationError') {
    statusCode = 400;
    secureError = 'Validation failed';
  } else if (error.name === 'UnauthorizedError') {
    statusCode = 401;
    secureError = 'Unauthorized';
  } else if (error.name === 'RateLimitError') {
    statusCode = 429;
    secureError = 'Too many requests';
  }

  const response = securityUtils.createSecureErrorResponse(error, isDevelopment);
  response.error = secureError;

  res.status(statusCode).json(response);
};

/**
 * Content Security Policy headers
 */
const cspHeaders = {
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: https:",
    "font-src 'self' data:",
    "connect-src 'self' ws: wss:",
    "frame-ancestors 'none'"
  ].join('; '),
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-XSS-Protection': '1; mode=block',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains; preload',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=()'
};

/**
 * Apply security headers middleware
 */
const applySecurityHeaders = (req, res, next) => {
  // Apply CSP and other security headers
  Object.entries(cspHeaders).forEach(([header, value]) => {
    res.setHeader(header, value);
  });

  next();
};

module.exports = {
  SecurityUtils,
  validateInput,
  sanitizeMiddleware,
  secureErrorHandler,
  applySecurityHeaders,
  cspHeaders
};
