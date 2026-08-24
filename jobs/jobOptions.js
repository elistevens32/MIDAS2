/**
 * MIDAS Job Options and Retry Strategies
 * 
 * This module provides advanced job options and retry strategies
 * for different types of jobs in the MIDAS system.
 */

/**
 * Retry strategies for different job types
 */
const retryStrategies = {
  // Standard retry strategy for most jobs
  standard: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000, // Start with 2 seconds
    },
  },

  // Aggressive retry for critical jobs
  aggressive: {
    attempts: 5,
    backoff: {
      type: 'exponential',
      delay: 1000, // Start with 1 second
    },
  },

  // Conservative retry for non-critical jobs
  conservative: {
    attempts: 2,
    backoff: {
      type: 'fixed',
      delay: 5000, // Fixed 5 second delay
    },
  },

  // Custom retry for data ingestion jobs
  dataIngestion: {
    attempts: 4,
    backoff: {
      type: 'exponential',
      delay: 3000, // Start with 3 seconds
    },
  },

  // Custom retry for calculation jobs
  calculation: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
  },

  // Custom retry for email jobs
  email: {
    attempts: 3,
    backoff: {
      type: 'fixed',
      delay: 10000, // 10 second delay for email services
    },
  },

  // Custom retry for health check jobs
  healthCheck: {
    attempts: 2,
    backoff: {
      type: 'fixed',
      delay: 2000,
    },
  },

  // Custom retry for external API calls
  externalApi: {
    attempts: 5,
    backoff: {
      type: 'exponential',
      delay: 1000,
    },
  },

  // Custom retry for database operations
  database: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
  },
};

/**
 * Job options for different job types
 */
const jobOptions = {
  // Basic job options
  basic: {
    priority: 5,
    timeout: 30000, // 30 seconds
    removeOnComplete: 100,
    removeOnFail: 50,
    ...retryStrategies.standard,
  },

  // Data ingestion job options
  dataIngestion: {
    priority: 3,
    timeout: 60000, // 1 minute
    removeOnComplete: 50,
    removeOnFail: 25,
    ...retryStrategies.dataIngestion,
    // Rate limiting for data ingestion
    limiter: {
      max: 10,
      duration: 1000, // 10 jobs per second
    },
  },

  // Calculation job options
  calculation: {
    priority: 2,
    timeout: 120000, // 2 minutes
    removeOnComplete: 50,
    removeOnFail: 25,
    ...retryStrategies.calculation,
    // Rate limiting for calculations
    limiter: {
      max: 5,
      duration: 1000, // 5 jobs per second
    },
  },

  // Email job options
  email: {
    priority: 4,
    timeout: 15000, // 15 seconds
    removeOnComplete: 200,
    removeOnFail: 100,
    ...retryStrategies.email,
  },

  // Health check job options
  healthCheck: {
    priority: 10, // High priority
    timeout: 10000, // 10 seconds
    removeOnComplete: 10,
    removeOnFail: 5,
    ...retryStrategies.healthCheck,
  },

  // External API job options
  externalApi: {
    priority: 6,
    timeout: 45000, // 45 seconds
    removeOnComplete: 75,
    removeOnFail: 50,
    ...retryStrategies.externalApi,
  },

  // Database operation job options
  database: {
    priority: 7,
    timeout: 30000, // 30 seconds
    removeOnComplete: 100,
    removeOnFail: 50,
    ...retryStrategies.database,
  },

  // High priority job options
  highPriority: {
    priority: 1, // Highest priority
    timeout: 60000,
    removeOnComplete: 200,
    removeOnFail: 100,
    ...retryStrategies.aggressive,
  },

  // Low priority job options
  lowPriority: {
    priority: 8,
    timeout: 30000,
    removeOnComplete: 50,
    removeOnFail: 25,
    ...retryStrategies.conservative,
  },

  // Batch job options
  batch: {
    priority: 6,
    timeout: 300000, // 5 minutes
    removeOnComplete: 25,
    removeOnFail: 10,
    ...retryStrategies.standard,
  },

  // Real-time job options
  realTime: {
    priority: 1, // Highest priority
    timeout: 10000, // 10 seconds
    removeOnComplete: 500,
    removeOnFail: 100,
    ...retryStrategies.aggressive,
  },
};

/**
 * Cron job options for different schedules
 */
const cronJobOptions = {
  // Daily jobs
  daily: {
    priority: 3,
    timeout: 300000, // 5 minutes
    removeOnComplete: 30,
    removeOnFail: 10,
    ...retryStrategies.standard,
  },

  // Hourly jobs
  hourly: {
    priority: 4,
    timeout: 120000, // 2 minutes
    removeOnComplete: 50,
    removeOnFail: 20,
    ...retryStrategies.standard,
  },

  // Frequent jobs (every 15 minutes or less)
  frequent: {
    priority: 5,
    timeout: 60000, // 1 minute
    removeOnComplete: 100,
    removeOnFail: 50,
    ...retryStrategies.standard,
  },

  // Weekly jobs
  weekly: {
    priority: 2,
    timeout: 600000, // 10 minutes
    removeOnComplete: 10,
    removeOnFail: 5,
    ...retryStrategies.standard,
  },

  // Monthly jobs
  monthly: {
    priority: 1,
    timeout: 1800000, // 30 minutes
    removeOnComplete: 5,
    removeOnFail: 3,
    ...retryStrategies.standard,
  },
};

/**
 * Flow job options for parent and child jobs
 */
const flowJobOptions = {
  // Parent job options
  parent: {
    priority: 1,
    timeout: 600000, // 10 minutes
    removeOnComplete: 50,
    removeOnFail: 25,
    ...retryStrategies.standard,
  },

  // Child job options
  child: {
    priority: 2,
    timeout: 300000, // 5 minutes
    removeOnComplete: 100,
    removeOnFail: 50,
    ...retryStrategies.standard,
  },

  // Critical child job options
  criticalChild: {
    priority: 1,
    timeout: 300000,
    removeOnComplete: 100,
    removeOnFail: 50,
    ...retryStrategies.aggressive,
  },

  // Optional child job options
  optionalChild: {
    priority: 5,
    timeout: 300000,
    removeOnComplete: 100,
    removeOnFail: 50,
    ...retryStrategies.conservative,
  },
};

/**
 * Get job options for a specific job type
 */
function getJobOptions(jobType, customOptions = {}) {
  const baseOptions = jobOptions[jobType] || jobOptions.basic;
  return {
    ...baseOptions,
    ...customOptions,
  };
}

/**
 * Get retry strategy for a specific job type
 */
function getRetryStrategy(jobType, customStrategy = {}) {
  const baseStrategy = retryStrategies[jobType] || retryStrategies.standard;
  return {
    ...baseStrategy,
    ...customStrategy,
  };
}

/**
 * Get cron job options for a specific schedule
 */
function getCronJobOptions(schedule, customOptions = {}) {
  const baseOptions = cronJobOptions[schedule] || cronJobOptions.daily;
  return {
    ...baseOptions,
    ...customOptions,
  };
}

/**
 * Get flow job options for parent or child jobs
 */
function getFlowJobOptions(jobRole, customOptions = {}) {
  const baseOptions = flowJobOptions[jobRole] || flowJobOptions.child;
  return {
    ...baseOptions,
    ...customOptions,
  };
}

/**
 * Create custom job options with validation
 */
function createCustomJobOptions(options) {
  const defaultOptions = {
    priority: 5,
    timeout: 30000,
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
    removeOnComplete: 100,
    removeOnFail: 50,
  };

  // Validate and merge options
  const mergedOptions = { ...defaultOptions, ...options };

  // Validate priority (1-10, where 1 is highest)
  if (mergedOptions.priority < 1 || mergedOptions.priority > 10) {
    console.warn('Invalid priority, using default (5)');
    mergedOptions.priority = 5;
  }

  // Validate timeout (minimum 5 seconds)
  if (mergedOptions.timeout < 5000) {
    console.warn('Timeout too low, using minimum (5 seconds)');
    mergedOptions.timeout = 5000;
  }

  // Validate attempts (minimum 1)
  if (mergedOptions.attempts < 1) {
    console.warn('Invalid attempts, using minimum (1)');
    mergedOptions.attempts = 1;
  }

  return mergedOptions;
}

/**
 * Get job options summary for monitoring
 */
function getJobOptionsSummary() {
  return {
    retryStrategies: Object.keys(retryStrategies),
    jobOptions: Object.keys(jobOptions),
    cronJobOptions: Object.keys(cronJobOptions),
    flowJobOptions: Object.keys(flowJobOptions),
  };
}

module.exports = {
  retryStrategies,
  jobOptions,
  cronJobOptions,
  flowJobOptions,
  getJobOptions,
  getRetryStrategy,
  getCronJobOptions,
  getFlowJobOptions,
  createCustomJobOptions,
  getJobOptionsSummary,
};
