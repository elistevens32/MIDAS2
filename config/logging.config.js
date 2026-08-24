/**
 * Logging Configuration for MIDAS
 * Phase 6: Monitoring and Observability
 * 
 * Centralized logging configuration for all MIDAS modules
 */

module.exports = {
  // Log levels: 'error', 'warn', 'info', 'debug'
  // Production: 'info' (default)
  // Development: 'debug'
  level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
  
  // Log destinations
  destinations: {
    // Console logging (always enabled)
    console: {
      enabled: true,
      format: process.env.NODE_ENV === 'production' ? 'json' : 'human', // 'json' or 'human'
      colorize: process.env.NODE_ENV !== 'production'
    },
    
    // File logging
    file: {
      enabled: process.env.LOG_TO_FILE === 'true',
      directory: process.env.LOG_DIR || 'logs',
      filename: 'app-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      maxSize: '20m',
      maxFiles: '30d', // Keep logs for 30 days
      format: 'json' // Always JSON for file logs
    },
    
    // CloudWatch (AWS)
    cloudwatch: {
      enabled: process.env.LOG_TO_CLOUDWATCH === 'true',
      logGroupName: process.env.CLOUDWATCH_LOG_GROUP || 'midas',
      logStreamName: process.env.CLOUDWATCH_LOG_STREAM || 'app',
      region: process.env.AWS_REGION || 'us-east-1',
      format: 'json'
    }
  },
  
  // Log categories and their levels
  categories: {
    // Signal Generation
    'signal-gen': {
      level: process.env.LOG_LEVEL_SIGNAL_GEN || 'info',
      sampleRate: process.env.NODE_ENV === 'production' ? 0.1 : 1.0 // Sample 10% in production
    },
    
    // Trade Manager
    'trade-manager': {
      level: process.env.LOG_LEVEL_TRADE_MANAGER || 'info',
      sampleRate: 1.0
    },
    
    // Execution Service
    'execution': {
      level: process.env.LOG_LEVEL_EXECUTION || 'info',
      sampleRate: 1.0
    },
    
    // Position Tracker
    'position-tracker': {
      level: process.env.LOG_LEVEL_POSITION_TRACKER || 'info',
      sampleRate: 1.0
    },
    
    // Risk Checks
    'risk': {
      level: process.env.LOG_LEVEL_RISK || 'info',
      sampleRate: 1.0
    },
    
    // Database
    'database': {
      level: process.env.LOG_LEVEL_DATABASE || 'warn', // Only log warnings and errors
      sampleRate: 1.0
    },
    
    // Redis
    'redis': {
      level: process.env.LOG_LEVEL_REDIS || 'warn',
      sampleRate: 1.0
    },
    
    // IBKR
    'ibkr': {
      level: process.env.LOG_LEVEL_IBKR || 'info',
      sampleRate: 1.0
    },
    
    // Dark Forest Monitor
    'dark-forest': {
      level: process.env.LOG_LEVEL_DARK_FOREST || 'info',
      sampleRate: 1.0
    }
  },
  
  // Structured logging fields
  structured: {
    enabled: true,
    includeTimestamp: true,
    includeLevel: true,
    includeService: true,
    includeVersion: true,
    includeEnvironment: true,
    includeCorrelationId: true,
    includeStack: true // Include stack traces for errors
  },
  
  // Log filtering
  filters: {
    // Filter out sensitive data
    sensitiveFields: ['password', 'secret', 'token', 'api_key', 'apiKey'],
    
    // Filter out health check logs in production
    filterHealthChecks: process.env.NODE_ENV === 'production'
  },
  
  // Performance logging
  performance: {
    enabled: process.env.LOG_PERFORMANCE === 'true',
    threshold: 1000, // Log operations taking > 1000ms
    includeMetrics: true // Include CPU, memory metrics
  }
};

