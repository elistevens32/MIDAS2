const { Queue } = require('bullmq');

const DEFAULT_JOB_OPTIONS = Object.freeze({
  removeOnComplete: 100,
  removeOnFail: 50,
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 2000
  },
  timeout: 60000,
  priority: 3
});

const DEFAULT_QUEUE_SETTINGS = Object.freeze({
  stalledInterval: 30000,
  maxStalledCount: 1
});

const DEFAULT_QUEUE_LIMITER = Object.freeze({
  max: 100,
  duration: 60 * 1000
});

function mergeOptions(base = {}, overrides = {}) {
  const result = { ...base };

  for (const [key, value] of Object.entries(overrides)) {
    const baseValue = result[key];
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      !(value instanceof Date)
    ) {
      const seed =
        baseValue &&
        typeof baseValue === 'object' &&
        !Array.isArray(baseValue) &&
        !(baseValue instanceof Date)
          ? baseValue
          : {};

      result[key] = mergeOptions(seed, value);
    } else {
      result[key] = value;
    }
  }

  return result;
}

function createQueue(name, overrides = {}, sharedConnection) {
  if (!name || typeof name !== 'string') {
    throw new Error('Queue name must be a non-empty string');
  }

  if (!sharedConnection) {
    throw new Error(`Shared Redis connection is required for queue "${name}"`);
  }

  const baseOptions = {
    connection: sharedConnection,
    defaultJobOptions: {
      ...DEFAULT_JOB_OPTIONS,
      backoff: { ...DEFAULT_JOB_OPTIONS.backoff }
    },
    settings: { ...DEFAULT_QUEUE_SETTINGS },
    limiter: { ...DEFAULT_QUEUE_LIMITER }
  };

  const mergedOptions = mergeOptions(baseOptions, overrides);

  if (
    mergedOptions.limiter === null ||
    mergedOptions.limiter === false ||
    (typeof mergedOptions.limiter === 'object' &&
      Object.keys(mergedOptions.limiter).length === 0)
  ) {
    delete mergedOptions.limiter;
  }

  return new Queue(name, mergedOptions);
}

module.exports = {
  createQueue,
  mergeOptions,
  DEFAULT_JOB_OPTIONS,
  DEFAULT_QUEUE_SETTINGS,
  DEFAULT_QUEUE_LIMITER
};


