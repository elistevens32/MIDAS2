/**
 * Clear Redis Flow Orchestrator
 * Queue: health-check-queue
 *
 * Attempts to send Redis summary email before executing the queue reset provider.
 * If email fails, logs warning but proceeds with queue reset (email is informational).
 * Supports dry-run passthrough.
 */

const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');
const { healthCheckQueue } = require('../../queues');

const redisSummaryProvider = require('./redis-summary-jobs-email');
const resetRedisQueuesProvider = require('./reset-redis-queues');

async function notifyFailure(message, context = {}) {
  logger.error(message, {
    provider: 'clear-redis-flow',
    ...context
  });

  try {
    await alertManager.createAlert({
      type: 'clear-redis-flow',
      category: 'health-check',
      severity: 'critical',
      title: 'Clear Redis Flow Failure',
      message,
      context_data: context,
      source: 'clear-redis-flow'
    });
  } catch (alertError) {
    logger.error('Failed to create alert for clear-redis-flow failure', {
      provider: 'clear-redis-flow',
      error: alertError.message
    });
  }
}

async function notifyEmailWarning(message, context = {}) {
  logger.warn(message, {
    provider: 'clear-redis-flow',
    ...context
  });

  try {
    await alertManager.createAlert({
      type: 'clear-redis-flow-email-warning',
      category: 'health-check',
      severity: 'warning',
      title: 'Clear Redis Flow - Email Failed But Proceeding',
      message,
      context_data: context,
      source: 'clear-redis-flow'
    });
  } catch (alertError) {
    logger.error('Failed to create alert for email warning', {
      provider: 'clear-redis-flow',
      error: alertError.message
    });
  }
}

module.exports = {
  jobConfig: {
    name: 'clear-redis-flow',
    description: 'Orchestrates Redis summary email and queue reset',
    queue: 'health-check-queue',
    data: {
      type: 'health-check',
      script: 'clear-redis-flow.js'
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

    try {
      logger.info('Clear Redis flow started', {
        provider: 'clear-redis-flow',
        flowId,
        correlationId,
        dryRun: Boolean(parameters.dryRun || overrideOptions.dryRun)
      });

      // Attempt to send summary email (informational, not critical)
      const emailResult = await redisSummaryProvider.createJobs(parameters, flowId, overrideOptions.email || {});
      let emailWarning = null;
      
      if (!emailResult.success) {
        // Email failed, but we'll proceed with queue reset since email is informational
        const emailError = emailResult.error || 'Redis summary email failed';
        emailWarning = `Redis summary email failed (${emailError}) — proceeding with queue reset anyway`;
        
        await notifyEmailWarning(emailWarning, {
          flowId,
          correlationId,
          stage: 'email',
          error: emailError,
          action: 'proceeding_with_reset'
        });

        logger.warn('Redis summary email failed, but proceeding with queue reset', {
          provider: 'clear-redis-flow',
          flowId,
          correlationId,
          emailError
        });
      }

      const resetResult = await resetRedisQueuesProvider.createJobs(parameters, flowId, {
        ...(overrideOptions.reset || {}),
        dryRun: Boolean(parameters.dryRun || overrideOptions.dryRun)
      });

      if (!resetResult.success) {
        await notifyFailure('Redis queue reset failed after email was sent', {
          flowId,
          correlationId,
          stage: 'reset',
          error: resetResult.error
        });

        return {
          success: false,
          totalJobsCreated: emailResult.totalJobsCreated || 0,
          failedJobs: 1,
          error: resetResult.error || 'Redis queue reset failed',
          correlationId
        };
      }

      const summaryJob = await healthCheckQueue.add('clear-redis-flow', {
        flowId,
        provider: 'clear-redis-flow',
        executedAt: new Date().toISOString(),
        correlationId,
        dryRun: Boolean(parameters.dryRun || overrideOptions.dryRun),
        stages: {
          emailJobId: emailResult?.jobs?.[0]?.id || null,
          resetJobId: resetResult.jobs?.[0]?.id || null,
          emailWarning: emailWarning || null
        }
      });

      const duration = Date.now() - start;

      logger.info('Clear Redis flow completed successfully', {
        provider: 'clear-redis-flow',
        duration,
        summaryJobId: summaryJob.id,
        emailJobId: emailResult?.jobs?.[0]?.id || null,
        resetJobId: resetResult.jobs?.[0]?.id || null,
        emailWarning: emailWarning ? 'Email failed but flow continued' : null,
        correlationId
      });

      return {
        success: true,
        totalJobsCreated:
          (emailResult?.totalJobsCreated || 0) +
          (resetResult.totalJobsCreated || 0) +
          1,
        failedJobs: emailResult?.success === false ? 1 : 0,
        duration,
        jobs: [summaryJob],
        emailWarning: emailWarning || null,
        correlationId
      };
    } catch (error) {
      await notifyFailure(error.message, {
        flowId,
        correlationId,
        stage: 'orchestrator'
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
  }
};


