/**
 * Reset Redis Queues Provider
 * Queue: health-check-queue
 *
 * Sequentially pauses, drains, and cleans BullMQ queues after the
 * Redis summary email has been delivered. Supports dry-run mode to
 * preview the planned actions without mutating queue state.
 */

const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');
const {
  healthCheckQueue
} = require('../../queues');

const {
  helpers: { QUEUE_TARGETS }
} = require('./redis-summary-jobs-email');

const CLEAN_LIMIT = 10_000;

async function safeCall(queue, method, ...args) {
  if (typeof queue[method] !== 'function') {
    return null;
  }

  return queue[method](...args);
}

async function removeRepeatables(queue) {
  const repeatableJobs = await safeCall(queue, 'getRepeatableJobs');
  if (!repeatableJobs || repeatableJobs.length === 0) {
    return 0;
  }

  let removed = 0;
  for (const job of repeatableJobs) {
    if (job.key) {
      await queue.removeRepeatableByKey(job.key);
      removed += 1;
    }
  }
  return removed;
}

async function clearQueue(queueTarget, { dryRun = false, cleanLimit = CLEAN_LIMIT } = {}) {
  const { key, label, queue } = queueTarget;
  const before = await queue.getJobCounts();

  if (dryRun) {
    return {
      key,
      label,
      before,
      after: before,
      actions: [],
      dryRun: true
    };
  }

  const actions = [];
  let pausedForCleanup = false;

  try {
    const alreadyPaused = await queue.isPaused();
    if (!alreadyPaused) {
      await queue.pause();
      pausedForCleanup = true;
      actions.push('pause');
    }

    await queue.drain(true);
    actions.push('drain');

    const cleanedCompleted = await queue.clean(0, cleanLimit, 'completed');
    if (Array.isArray(cleanedCompleted) && cleanedCompleted.length > 0) {
      actions.push(`clean:completed:${cleanedCompleted.length}`);
    }

    const cleanedFailed = await queue.clean(0, cleanLimit, 'failed');
    if (Array.isArray(cleanedFailed) && cleanedFailed.length > 0) {
      actions.push(`clean:failed:${cleanedFailed.length}`);
    }

    const cleanedDelayed = await queue.clean(0, cleanLimit, 'delayed');
    if (Array.isArray(cleanedDelayed) && cleanedDelayed.length > 0) {
      actions.push(`clean:delayed:${cleanedDelayed.length}`);
    }

    const cleanedWaitingChildren = await queue.clean(0, cleanLimit, 'waiting-children');
    if (Array.isArray(cleanedWaitingChildren) && cleanedWaitingChildren.length > 0) {
      actions.push(`clean:waiting-children:${cleanedWaitingChildren.length}`);
    }

    const repeatableRemoved = await removeRepeatables(queue);
    if (repeatableRemoved > 0) {
      actions.push(`repeatable-removed:${repeatableRemoved}`);
    }

    const afterPreCheck = await queue.getJobCounts();
    const remaining =
      (afterPreCheck.waiting || 0) +
      (afterPreCheck.active || 0) +
      (afterPreCheck.failed || 0) +
      (afterPreCheck.delayed || 0);

    if (remaining > 0) {
      await queue.obliterate({ force: true });
      actions.push('obliterate');
    }
  } finally {
    if (pausedForCleanup) {
      await queue.resume();
      actions.push('resume');
    }
  }

  const after = await queue.getJobCounts();

  return {
    key,
    label,
    before,
    after,
    actions,
    dryRun: false
  };
}

async function notifyFailure(message, context = {}) {
  logger.error(message, {
    provider: 'reset-redis-queues',
    ...context
  });

  try {
    await alertManager.createAlert({
      type: 'redis-queue-reset',
      category: 'health-check',
      severity: 'critical',
      title: 'Redis Queue Reset Failure',
      message,
      context_data: context,
      source: 'reset-redis-queues'
    });
  } catch (alertError) {
    logger.error('Failed to create alert for redis queue reset failure', {
      provider: 'reset-redis-queues',
      error: alertError.message
    });
  }
}

function filterQueueTargets(allTargets, includeKeys) {
  if (!Array.isArray(includeKeys) || includeKeys.length === 0) {
    return allTargets;
  }

  const lookup = new Set(includeKeys);
  return allTargets.filter((target) => lookup.has(target.key));
}

module.exports = {
  jobConfig: {
    name: 'reset-redis-queues',
    description: 'Reset BullMQ queues after daily summary email',
    queue: 'health-check-queue',
    data: {
      type: 'health-check',
      script: 'reset-redis-queues.js'
    },
    options: {
      priority: 1,
      attempts: 3
    }
  },

  createJobs: async function(parameters = {}, flowId = null, overrideOptions = {}) {
    const start = Date.now();
    const correlationId = logger.generateCorrelationId();
    logger.setCorrelationId(correlationId);

    const dryRun = Boolean(parameters.dryRun || overrideOptions.dryRun);
    const includeQueues = parameters.queues || overrideOptions.queues;
    const queueTargets = filterQueueTargets(overrideOptions.queueTargets || QUEUE_TARGETS, includeQueues);

    const results = [];

    try {
      logger.info('Reset Redis queues provider started', {
        provider: 'reset-redis-queues',
        flowId,
        dryRun,
        queueCount: queueTargets.length,
        correlationId
      });

      for (const target of queueTargets) {
        try {
          const result = await clearQueue(target, {
            dryRun,
            cleanLimit: overrideOptions.cleanLimit || CLEAN_LIMIT
          });
          results.push(result);
        } catch (queueError) {
          await notifyFailure(`Failed to reset queue ${target.label}`, {
            queue: target.key,
            error: queueError.message,
            flowId,
            correlationId
          });
          throw queueError;
        }
      }

      const job = await healthCheckQueue.add('reset-redis-queues', {
        flowId,
        provider: 'reset-redis-queues',
        executedAt: new Date().toISOString(),
        correlationId,
        dryRun,
        results
      });

      const duration = Date.now() - start;

      logger.info('Reset Redis queues provider completed', {
        provider: 'reset-redis-queues',
        duration,
        jobId: job.id,
        dryRun,
        correlationId
      });

      return {
        success: true,
        totalJobsCreated: 1,
        failedJobs: 0,
        duration,
        jobs: [job],
        results,
        dryRun
      };
    } catch (error) {
      await notifyFailure(error.message, {
        flowId,
        dryRun,
        correlationId
      });

      return {
        success: false,
        totalJobsCreated: 0,
        failedJobs: 1,
        error: error.message,
        correlationId
      };
    } finally {
      logger.setCorrelationId(null);
    }
  },

  helpers: {
    clearQueue,
    filterQueueTargets
  }
};


