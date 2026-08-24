const moment = require('moment-timezone');
const { logger } = require('../../../utils/logger');
const alertManager = require('../../../services/alerting/alert-manager');
const { healthCheckQueue } = require('../../queues');

const EST_TIMEZONE = 'America/New_York';

const auditProviders = [
  {
    name: 'alerting-thresholds-review',
    module: require('./alerting-thresholds-review')
  },
  {
    name: 'dependency-vulnerability-scan',
    module: require('./dependency-vulnerability-scan')
  },
  {
    name: 'security-review',
    module: require('./security-review')
  },
  {
    name: 'worker-performance-review',
    module: require('./worker-performance-review')
  },
  {
    name: 'daily-summary-email-audit',
    module: require('./daily-summary-email-audit')
  }
];

async function createFlowAlert(severity, title, message, context, correlationId) {
  try {
    await alertManager.createAlert({
      type: 'audit-health-check-flow',
      category: 'audit',
      severity,
      title,
      message,
      context_data: context,
      source: 'audit-health-check-flow',
      correlation_id: correlationId
    });
  } catch (error) {
    logger.error('Failed to create audit flow alert', {
      provider: 'audit-health-check-flow',
      error: error.message,
      correlationId
    });
  }
}

module.exports = {
  jobConfig: {
    name: 'audit-health-check-flow',
    description: 'Audit Health Check flow orchestrator',
    queue: 'health-check-queue',
    data: {
      type: 'audit-health-check-flow'
    },
    options: {
      priority: 2,
      attempts: 1
    }
  },

  async createJobs(parameters = {}, flowId = null, overrideOptions = {}) {
    const start = Date.now();
    const correlationId = logger.generateCorrelationId();
    logger.setCorrelationId(correlationId);

    const dryRun = Boolean(parameters.dryRun || overrideOptions.dryRun);
    const executionDate = parameters.executionDate
      ? new Date(parameters.executionDate)
      : new Date();
    const executionMoment = moment(executionDate).tz(EST_TIMEZONE);

    logger.info('Audit Health Check flow started', {
      provider: 'audit-health-check-flow',
      flowId,
      correlationId,
      dryRun
    });

    const results = [];
    let failures = 0;
    let warnings = 0;
    let providerJobsCreated = 0;

    for (const provider of auditProviders) {
      const providerName = provider.name;
      const providerModule = provider.module;
      const providerOverrides =
        (overrideOptions.providers && overrideOptions.providers[providerName]) || {};

      const providerParameters = {
        ...parameters,
        executionDate,
        dryRun
      };

      const shouldRun =
        typeof providerModule.shouldRun === 'function'
          ? providerModule.shouldRun(executionDate, providerParameters)
          : true;

      if (!shouldRun) {
        results.push({
          name: providerName,
          skipped: true,
          reason: 'cadence-skip'
        });
        continue;
      }

      try {
        const providerResult = await providerModule.createJobs(
          providerParameters,
          flowId,
          providerOverrides
        );

        const severity = providerResult.severity || (providerResult.success ? 'healthy' : 'critical');
        const normalizedSeverity = ['critical', 'warning', 'healthy', 'info', 'error'].includes(
          severity
        )
          ? severity
          : providerResult.success
          ? 'healthy'
          : 'critical';

        if (!providerResult.success || ['critical', 'error'].includes(normalizedSeverity)) {
          failures += 1;
        } else if (normalizedSeverity === 'warning') {
          warnings += 1;
        }

        providerJobsCreated += providerResult.totalJobsCreated || 0;

        results.push({
          name: providerName,
          skipped: false,
          severity: normalizedSeverity,
          success: providerResult.success,
          summary: providerResult.summary || null,
          dryRun: providerResult.dryRun || dryRun
        });
      } catch (error) {
        logger.error('Audit provider execution failed', {
          provider: providerName,
          error: error.message,
          correlationId
        });

        failures += 1;
        results.push({
          name: providerName,
          skipped: false,
          severity: 'critical',
          success: false,
          error: error.message
        });
      }
    }

    const summaryPayload = {
      flowId,
      provider: 'audit-health-check-flow',
      executedAt: new Date().toISOString(),
      executionTimeEST: executionMoment.format(),
      correlationId,
      dryRun,
      totals: {
        configured: auditProviders.length,
        executed: results.filter((r) => !r.skipped).length,
        skipped: results.filter((r) => r.skipped).length,
        warnings,
        failures
      },
      results
    };

    let summaryJob = null;

    if (!dryRun) {
      const queueOptions = {
        removeOnComplete: 200,
        removeOnFail: 50,
        priority: 2,
        attempts: 1,
        ...(overrideOptions.jobOptions || {})
      };

      summaryJob = await healthCheckQueue.add(
        'audit-health-check-flow-summary',
        summaryPayload,
        queueOptions
      );
    }

    if (!dryRun) {
      if (failures > 0) {
        // Phase 3.1: Extract failed provider information for enhanced alert messages
        const failedProviders = results.filter((r) => 
          !r.skipped && (!r.success || ['critical', 'error'].includes(r.severity))
        );
        
        // Build detailed provider information
        const providerDetails = failedProviders.map((r) => {
          if (r.error) {
            // Provider threw an exception - include error message
            const errorMsg = String(r.error).length > 200 
              ? String(r.error).substring(0, 200) + '...'
              : String(r.error);
            return `- ${r.name}: ${errorMsg}`;
          } else if (r.summary) {
            // Provider returned critical finding with summary
            const summaryText = typeof r.summary === 'object' 
              ? JSON.stringify(r.summary).substring(0, 200)
              : String(r.summary).substring(0, 200);
            return `- ${r.name}: ${summaryText}`;
          } else {
            // Provider failed but no error/summary available
            return `- ${r.name}: Critical finding (no details available)`;
          }
        }).join('\n');
        
        // Phase 3.1: Enhanced alert title - specific for single vs multiple providers
        const title = failedProviders.length === 1
          ? `Audit Health Check Flow - ${failedProviders[0].name} critical finding`
          : `Audit Health Check Flow - ${failedProviders.length} providers failed (${failedProviders.map(p => p.name).join(', ')})`;
        
        // Phase 3.1: Enhanced alert message with provider details and correlation ID
        const message = `Audit Health Check flow reported ${failures} critical provider finding(s):\n\n${providerDetails}\n\nCorrelation ID: ${correlationId}`;
        
        await createFlowAlert(
          'critical',
          title,
          message,
          summaryPayload,
          correlationId
        );
      } else if (warnings > 0) {
        // Phase 3.1: Enhanced warning alerts with provider details
        const warningProviders = results.filter((r) => 
          !r.skipped && r.severity === 'warning'
        );
        
        // Build detailed warning provider information
        const warningDetails = warningProviders.map((r) => {
          if (r.error) {
            const errorMsg = String(r.error).length > 200 
              ? String(r.error).substring(0, 200) + '...'
              : String(r.error);
            return `- ${r.name}: ${errorMsg}`;
          } else if (r.summary) {
            const summaryText = typeof r.summary === 'object' 
              ? JSON.stringify(r.summary).substring(0, 200)
              : String(r.summary).substring(0, 200);
            return `- ${r.name}: ${summaryText}`;
          } else {
            return `- ${r.name}: Warning (no details available)`;
          }
        }).join('\n');
        
        // Phase 3.1: Enhanced warning alert title
        const warningTitle = warningProviders.length === 1
          ? `Audit Health Check Flow - ${warningProviders[0].name} warning`
          : `Audit Health Check Flow - ${warningProviders.length} providers reported warnings (${warningProviders.map(p => p.name).join(', ')})`;
        
        // Phase 3.1: Enhanced warning alert message
        const warningMessage = `Audit Health Check flow reported ${warnings} provider warning(s):\n\n${warningDetails}\n\nCorrelation ID: ${correlationId}`;
        
        await createFlowAlert(
          'warning',
          warningTitle,
          warningMessage,
          {
            correlationId,
            warnings,
            warningProviders: results.filter((r) => r.severity === 'warning'),
            summaryPayload
          },
          correlationId
        );
      }
    }

    const duration = Date.now() - start;

    logger.info('Audit Health Check flow completed', {
      provider: 'audit-health-check-flow',
      duration,
      failures,
      warnings,
      correlationId,
      dryRun
    });

    return {
      success: failures === 0,
      totalJobsCreated: providerJobsCreated + (summaryJob ? 1 : 0),
      failedJobs: failures,
      warnings,
      duration,
      jobs: summaryJob ? [summaryJob] : [],
      correlationId,
      results
    };
  }
};


