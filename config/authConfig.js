/**
 * Authentication Configuration for MIDAS
 * 
 * This module centralizes authentication settings and provides
 * internal API key management for system-to-system communication.
 * 
 * Phase 3.6.1: Password hashing functions using bcryptjs for secure password storage.
 * Note: Using bcryptjs (pure JS) instead of bcrypt (native) for better cross-platform compatibility.
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');

// Internal API Key for system-to-system communication
// Production Security: INTERNAL_API_KEY is REQUIRED in production
const isProduction = process.env.NODE_ENV === 'production';

if (isProduction && !process.env.INTERNAL_API_KEY) {
  console.error('❌ CRITICAL: INTERNAL_API_KEY environment variable is REQUIRED in production');
  console.error('❌ Application cannot start without a secure internal API key');
  console.error('💡 Set INTERNAL_API_KEY in your .env file or environment variables');
  console.error('💡 Generate a secure key: node -e "console.log(require(\'crypto\').randomBytes(32).toString(\'hex\'))"');
  throw new Error('INTERNAL_API_KEY environment variable is required in production');
}

// Use environment variable or fallback to dev key (development only)
const INTERNAL_API_KEY = process.env.INTERNAL_API_KEY || 'midas-internal-2025-dev-key';

if (!process.env.INTERNAL_API_KEY && !isProduction) {
  console.warn('⚠️ INTERNAL_API_KEY not set; using default dev key. Set INTERNAL_API_KEY in environment for production.');
}

// Authentication levels
const AUTH_LEVELS = {
  INTERNAL: 'internal',    // System-to-system communication
  ADMIN: 'admin',         // Administrative access
  USER: 'user'           // Regular user access
};

/**
 * Enhanced Authentication Middleware
 * Supports multiple authentication methods and levels
 */
function createAuthMiddleware(requiredLevel = AUTH_LEVELS.USER) {
  return function(req, res, next) {
    // Check for internal API key first (highest priority)
    // Phase 3.3: REMOVED - Query parameter support (security risk)
    // Remove support by December 31, 2025 - update all internal API calls before this date
    const internalKey = req.headers['x-internal-key'];
    
    // Log warning if query parameter is used (for migration)
    if (req.query.internal_key) {
      console.warn('⚠️ [AUTH] Query parameter authentication deprecated. Use x-internal-key header instead:', req.path);
      // Optionally, still allow during migration period (remove by Dec 31, 2025):
      // const internalKey = req.headers['x-internal-key'] || req.query.internal_key;
    }
    if (internalKey === INTERNAL_API_KEY) {
      req.authLevel = AUTH_LEVELS.INTERNAL;
      return next();
    }
    
    // Check for session authentication
    if (req.isAuthenticated()) {
      // Determine user level
      if (req.user && req.user.admin) {
        req.authLevel = AUTH_LEVELS.ADMIN;
      } else {
        req.authLevel = AUTH_LEVELS.USER;
      }
      
      // Check if user level meets required level
      if (requiredLevel === AUTH_LEVELS.ADMIN && req.authLevel !== AUTH_LEVELS.ADMIN) {
        if (req.path.startsWith('/api/')) {
          return res.status(403).json({
            success: false,
            error: 'Admin access required'
          });
        }
        req.flash('error_msg', 'Admin access required');
        return res.redirect('/');
      }
      
      return next();
    }
    
    // For API calls, return JSON error
    if (req.path.startsWith('/api/')) {
      return res.status(401).json({
        success: false,
        error: 'Authentication required'
      });
    }
    
    // For page requests, redirect to login
    res.redirect('/login');
  };
}

/**
 * Internal Authentication Middleware
 * Allows internal system calls without user authentication
 */
function internalAuth(req, res, next) {
  // Phase 3.3: REMOVED - Query parameter support
  // Check for internal API key (header only)
  const internalKey = req.headers['x-internal-key'];
  
  // Log warning if query parameter is used (for migration)
  if (req.query.internal_key) {
    console.warn('⚠️ [AUTH] Query parameter authentication deprecated. Use x-internal-key header instead:', req.path);
  }
  if (internalKey === INTERNAL_API_KEY) {
    req.authLevel = AUTH_LEVELS.INTERNAL;
    return next();
  }
  
  // For API calls, return JSON error
  if (req.path.startsWith('/api/')) {
    return res.status(401).json({
      success: false,
      error: 'Internal authentication required'
    });
  }
  
  // For page requests, redirect to login
  res.redirect('/login');
}

/**
 * Admin Authentication Middleware
 * Requires admin privileges
 */
function adminAuth(req, res, next) {
  return createAuthMiddleware(AUTH_LEVELS.ADMIN)(req, res, next);
}

/**
 * User Authentication Middleware
 * Requires any authenticated user
 */
function userAuth(req, res, next) {
  return createAuthMiddleware(AUTH_LEVELS.USER)(req, res, next);
}

/**
 * Optional Authentication Middleware
 * 
 * WARNING: This middleware allows unauthenticated access.
 * Use only for truly public endpoints that need to know auth status.
 * 
 * For protected endpoints, use userAuth instead.
 * 
 * @deprecated Consider using userAuth with explicit public route list instead
 */
// Phase 2.1: Track usage frequency to help determine if still needed
let optionalAuthUsageCount = 0;
const optionalAuthUsageLog = {};

function optionalAuth(req, res, next) {
  // Phase 2.1: Track usage for deprecation analysis
  optionalAuthUsageCount++;
  const path = req.path;
  optionalAuthUsageLog[path] = (optionalAuthUsageLog[path] || 0) + 1;
  
  // Log usage frequency weekly summary
  if (optionalAuthUsageCount % 100 === 0) {
    console.warn('⚠️ [AUTH] optionalAuth usage count:', optionalAuthUsageCount, 'Usage by path:', optionalAuthUsageLog);
  }
  
  // Add warning log in production
  if (process.env.NODE_ENV === 'production') {
    console.warn('⚠️ [AUTH] optionalAuth used in production:', req.path);
  }
  
  // Phase 3.3: REMOVED - Query parameter support
  // Check for internal API key (header only)
  const internalKey = req.headers['x-internal-key'];
  
  // Log warning if query parameter is used (for migration)
  if (req.query.internal_key) {
    console.warn('⚠️ [AUTH] Query parameter authentication deprecated. Use x-internal-key header instead:', req.path);
  }
  if (internalKey === INTERNAL_API_KEY) {
    req.authLevel = AUTH_LEVELS.INTERNAL;
    return next();
  }
  
  // Check for session authentication
  if (req.isAuthenticated()) {
    if (req.user && req.user.admin) {
      req.authLevel = AUTH_LEVELS.ADMIN;
    } else {
      req.authLevel = AUTH_LEVELS.USER;
    }
  } else {
    req.authLevel = 'none';
  }
  
  return next();
}

/**
 * Phase 3.6.1: Password Hashing Functions
 * 
 * Centralized password hashing and verification using bcryptjs.
 * These functions should be used throughout the application for password management.
 * Note: bcryptjs is compatible with bcrypt hashes, so existing passwords will continue to work.
 */

/**
 * Hash password using bcryptjs
 * Security: Uses bcryptjs for password hashing with salt rounds (compatible with bcrypt)
 * 
 * @param {string} password - Plain text password to hash
 * @param {number} saltRounds - Number of salt rounds (default: 10)
 * @returns {Promise<string>} Hashed password
 */
async function hashPassword(password, saltRounds = 10) {
  if (!password) {
    throw new Error('Password is required');
  }
  return await bcrypt.hash(password, saltRounds);
}

/**
 * Verify password hash
 * Security: Uses bcryptjs for password verification (compatible with bcrypt)
 * 
 * @param {string} password - Plain text password to verify
 * @param {string} hash - Hashed password to compare against
 * @returns {Promise<boolean>} True if password matches hash, false otherwise
 */
async function verifyPasswordHash(password, hash) {
  if (!password || !hash) {
    return false;
  }
  return await bcrypt.compare(password, hash);
}

module.exports = {
  INTERNAL_API_KEY,
  AUTH_LEVELS,
  createAuthMiddleware,
  internalAuth,
  adminAuth,
  userAuth,
  optionalAuth,
  // Phase 3.6.1: Password hashing functions
  hashPassword,
  verifyPasswordHash
}; 