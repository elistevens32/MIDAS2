const jwt = require('jsonwebtoken');
const Joi = require('joi');
const rateLimit = require('express-rate-limit');

/**
 * Flow-specific middleware for authentication, validation, and security
 */

/**
 * JWT Authentication middleware
 * 
 * NOTE: For most routes, use userAuth from authConfig.js instead.
 * This middleware is specifically for JWT token-based authentication
 * used in flow operations that require token validation.
 * 
 * For standard session-based authentication, use userAuth.
 * 
 * @deprecated For general use - Use userAuth from authConfig.js for standard routes
 * Only use this for JWT-specific flows that require token validation
 */
// JWT Authentication middleware with stricter production rules
const authenticateToken = (req, res, next) => {
  // First try JWT token from Authorization header
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  // Enhanced demo token handling (development only)
  if (process.env.NODE_ENV !== 'production' && token === 'demo-token') {
    req.user = {
      userId: 'demo-user',
      role: 'admin',
      username: 'demo-user',
      isDemo: true
    };
    return next();
  }

  if (token && token !== 'demo-token') {
    // Valid JWT token provided
    jwt.verify(token, process.env.JWT_SECRET || 'midas-jwt-secret', (err, user) => {
      if (err) {
        return res.status(403).json({ 
          success: false, 
          error: 'Invalid or expired token' 
        });
      }
      req.user = user;
      next();
    });
  } else if (req.isAuthenticated && req.isAuthenticated()) {
    // Use session-based authentication fallback (works in all environments)
    req.user = {
      userId: req.user?.id || req.user?.username || 'session-user',
      role: req.user?.admin ? 'admin' : 'user',
      username: req.user?.username || 'session-user'
    };
    return next();
  } else {
    // No token and not authenticated
    return res.status(401).json({ 
      success: false, 
      error: 'Authentication required' 
    });
  }
};

// Role-based authorization middleware
// Phase 2.1 (Security Updates): Standardize error codes - 401 for unauthenticated, 403 for unauthorized
const authorizeRole = (roles) => {
  return (req, res, next) => {
    // Phase 2.1: First check authentication status
    // Return 401 if user is not authenticated
    if (!req.isAuthenticated || !req.isAuthenticated()) {
      console.log('❌ User not authenticated');
      return res.status(401).json({ 
        success: false, 
        error: 'Authentication required'
      });
    }
    
    // Phase 2.1: Check if user object exists
    if (!req.user) {
      console.log('❌ No user object found in request');
      return res.status(401).json({ 
        success: false, 
        error: 'Authentication required'
      });
    }

    // Phase 2.1: Now check authorization (user is authenticated but may lack required role)
    // Enhanced role checking with debugging
    const userRole = req.user.role || (req.user.admin ? 'admin' : 'user');
    const userPermissions = req.user.permissions || [userRole];
    
    console.log(`🔍 Role check: User role '${userRole}', Required roles:`, roles);
    
    const hasPermission = roles.some(role => 
      userPermissions.includes(role) || 
      userRole === role ||
      (userRole === 'admin' && role !== 'super-admin')
    );

    // Phase 2.1: Return 403 only if authenticated but lacks required role
    if (!hasPermission) {
      console.log(`❌ Permission denied: User role '${userRole}' not in required roles:`, roles);
      return res.status(403).json({ 
        success: false, 
        error: 'Insufficient permissions',
        details: {
          userRole,
          requiredRoles: roles,
          userPermissions
        }
      });
    }

    console.log(`✅ Permission granted for user role '${userRole}'`);
    next();
  };
};

// Input validation middleware
const validateInput = (schema) => {
  return (req, res, next) => {
    const { error } = schema.validate(req.body);
    if (error) {
      return res.status(400).json({
        success: false,
        error: 'Validation error',
        details: error.details.map(detail => detail.message)
      });
    }
    next();
  };
};

// Flow-specific validation schemas
const validationSchemas = {
  createFlowFromTemplate: Joi.object({
    templateId: Joi.string().min(1).required(),
    parameters: Joi.object().default({}),
    flowName: Joi.string().optional()
  }),

  createBulkFlow: Joi.object({
    flowName: Joi.string().min(1).required(),
    totalJobs: Joi.number().integer().min(1).max(100000).required(),
    chunkSize: Joi.number().integer().min(50).max(1000).default(500),
    parameters: Joi.object().default({})
  }),

  updateFlow: Joi.object({
    action: Joi.string().valid('pause', 'resume', 'retry', 'cancel').required(),
    parameters: Joi.object().default({})
  }),

  getFlowTree: Joi.object({
    depth: Joi.number().integer().min(1).max(10).default(3),
    maxChildren: Joi.number().integer().min(10).max(1000).default(100)
  })
};

// Flow-specific rate limiting
const flowRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
  message: { 
    success: false, 
    error: 'Too many flow requests, please try again later' 
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Bulk flow creation rate limiting (more restrictive)
const bulkFlowRateLimit = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10, // limit each IP to 10 bulk flows per hour
  message: { 
    success: false, 
    error: 'Too many bulk flow requests, please try again later' 
  },
  standardHeaders: true,
  legacyHeaders: false,
});

// Security middleware for flow endpoints
const flowSecurity = (req, res, next) => {
  // Sanitize flow parameters to prevent injection
  if (req.body.parameters) {
    // Remove potentially dangerous properties
    const sanitizedParams = {};
    const allowedKeys = ['source', 'date', 'symbols', 'dataSource', 'dateRange'];
    
    for (const key of allowedKeys) {
      if (req.body.parameters[key] !== undefined) {
        sanitizedParams[key] = req.body.parameters[key];
      }
    }
    
    req.body.parameters = sanitizedParams;
  }

  // Add security headers
  res.setHeader('X-Flow-API-Version', '2.0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  
  next();
};

// Error handling middleware for flow operations
const flowErrorHandler = (error, req, res, next) => {
  console.error('Flow operation error:', error);

  if (error.name === 'ValidationError') {
    return res.status(400).json({
      success: false,
      error: 'Validation error',
      details: error.details || error.message
    });
  }

  if (error.name === 'UnauthorizedError') {
    return res.status(401).json({
      success: false,
      error: 'Authentication required'
    });
  }

  if (error.message.includes('Flow not found')) {
    return res.status(404).json({
      success: false,
      error: 'Flow not found'
    });
  }

  if (error.message.includes('Redis')) {
    return res.status(503).json({
      success: false,
      error: 'Service temporarily unavailable',
      details: 'Please try again in a few moments'
    });
  }

  // Default error response
  res.status(500).json({
    success: false,
    error: 'Internal server error',
    details: process.env.NODE_ENV === 'development' ? error.message : 'An unexpected error occurred'
  });
};

module.exports = {
  authenticateToken,
  authorizeRole,
  validateInput,
  validationSchemas,
  flowRateLimit,
  bulkFlowRateLimit,
  flowSecurity,
  flowErrorHandler
};
