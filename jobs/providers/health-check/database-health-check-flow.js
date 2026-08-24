const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');
const { healthCheckQueue } = require('../../queues');

const databaseHealthCheckProvider = require('./database-health-check');
const dailyDbCleanupProvider = require('./daily-db-cleanup');
const failedJobsCleanupProvider = require('./failed_jobs_cleanup');
const dailyLogCleanupProvider = require('./daily-log-cleanup');

const DEFAULT_MODE = 'deep';

function resolveMode(mode) {
  const normalized = String(mode || DEFAULT_MODE).toLowerCase();
  return normalized === 'light' ? 'light' : DEFAULT_MODE;
}

async function notifyFailure(message, context = {}) {
  logger.error(message, {
    provider: 'database-health-check-flow',
    ...context
  });

  try {
    await alertManager.createAlert({
      type: 'database-health-check-flow',
      category: 'health-check',
      severity: 'critical',
      title: 'Database Health Check Flow Failure',
      message,
      context_data: context,
      source: 'database-health-check-flow'
    });
  } catch (alertError) {
    logger.error('Failed to create alert for database-health-check-flow failure', {
      provider: 'database-health-check-flow',
      error: alertError.message
    });
  }
}

module.exports = {
  jobConfig: {
    name: 'database-health-check-flow',
    description: 'Nightly database diagnostics and maintenance orchestrator',
    queue: 'health-check-queue',
    data: {
      type: 'health-check',
      script: 'database-health-check-flow.js'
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

    const mode = resolveMode(parameters.mode);
    const dryRun = Boolean(parameters.dryRun);
    const stageOverrides = parameters.stages || {};
    const stageResults = [];
    let totalJobsCreated = 0;

    try {
      logger.info('Database health check flow started', {
        provider: 'database-health-check-flow',
        flowId,
        correlationId,
        mode,
        dryRun
      });

      const stages = [
        {
          key: 'databaseHealthCheck',
          name: 'database-health-check',
          runner: () => databaseHealthCheckProvider.createJobs(
            {
              mode,
              ...stageOverrides.databaseHealthCheck
            },
            flowId,
            overrideOptions.databaseHealthCheck || {}
          )
        },
        {
          key: 'dailyDbCleanup',
          name: 'daily-db-cleanup',
          runner: () => dailyDbCleanupProvider.createJobs({
            mode,
            dryRun,
            ...stageOverrides.dailyDbCleanup
          }, flowId)
        },
        {
          key: 'failedJobsCleanup',
          name: 'failed_jobs_cleanup',
          runner: () => {
            const stageParams = {
              mode: DEFAULT_MODE,
              dryRun,
              ...stageOverrides.failedJobsCleanup
            };

            if (dryRun) {
              stageParams.executeRemovals = false;
            }

            return failedJobsCleanupProvider.createJobs(
              stageParams,
              flowId,
              overrideOptions.failedJobsCleanup || {}
            );
          }
        },
        {
          key: 'dailyLogCleanup',
          name: 'daily-log-cleanup',
          runner: () => dailyLogCleanupProvider.createJobs({
            mode,
            ...stageOverrides.dailyLogCleanup
          }, flowId)
        }
      ];

      for (const stage of stages) {
        try {
          const result = await stage.runner();
          const success = result.success !== false;

          stageResults.push({
            key: stage.key,
            provider: stage.name,
            success,
            result
          });

          if (result.totalJobsCreated) {
            totalJobsCreated += result.totalJobsCreated;
          }

          if (!success) {
            await notifyFailure(`Stage ${stage.name} failed`, {
              flowId,
              correlationId,
              stage: stage.key,
              error: result.error || 'Unknown stage failure'
            });

            return {
              success: false,
              totalJobsCreated,
              failedStage: stage.key,
              error: result.error || `Stage ${stage.name} failed`,
              stageResults,
              correlationId
            };
          }
        } catch (error) {
          await notifyFailure(`Stage ${stage.name} threw an error`, {
            flowId,
            correlationId,
            stage: stage.key,
            error: error.message
          });

          return {
            success: false,
            totalJobsCreated,
            failedStage: stage.key,
            error: error.message,
            stageResults,
            correlationId
          };
        }
      }

      const summaryPayload = {
        flowId,
        provider: 'database-health-check-flow',
        executedAt: new Date().toISOString(),
        correlationId,
        mode,
        dryRun,
        stages: stageResults.reduce((acc, stage) => {
          acc[stage.key] = {
            provider: stage.provider,
            success: stage.success,
            meta: stage.result
          };
          return acc;
        }, {})
      };

      const summaryJob = await healthCheckQueue.add(
        'database-health-check-flow',
        summaryPayload,
        {
          ...module.exports.jobConfig.options,
          ...overrideOptions.summary
        }
      );

      totalJobsCreated += 1;
      const duration = Date.now() - start;

      logger.info('Database health check flow completed successfully', {
        provider: 'database-health-check-flow',
        flowId,
        duration,
        correlationId,
        summaryJobId: summaryJob.id
      });

      return {
        success: true,
        totalJobsCreated,
        failedJobs: 0,
        duration,
        jobs: [summaryJob],
        stageResults,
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
        totalJobsCreated,
        failedStage: 'orchestrator',
        error: error.message,
        stageResults,
        correlationId
      };
    } finally {
      logger.setCorrelationId(null);
    }
  }
};
