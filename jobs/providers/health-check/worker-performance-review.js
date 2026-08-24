const { createAuditProvider } = require('./audit-provider-factory');
const {
  reviewWorkerPerformance
} = require('../../../scripts/audits/worker-performance-review');

module.exports = createAuditProvider({
  name: 'worker-performance-review',
  description: 'Worker performance audit',
  runAudit: () => reviewWorkerPerformance(),
  alertType: 'performance-audit',
  alertCategory: 'audit-performance',
  evaluateSeverity: (report) => {
    if (!report) {
      return 'critical';
    }

    if (report.status === 'error') {
      return 'critical';
    }

    if ((report.errors || []).length > 0) {
      return 'critical';
    }

    if ((report.warnings || []).length > 0) {
      return 'warning';
    }

    return 'healthy';
  },
  extractSummary: (report) => ({
    status: report.status,
    databasePerformance: report.databasePerformance || {},
    redisPerformance: {
      totalWaiting: report.redisPerformance?.totalWaiting || 0,
      totalFailed: report.redisPerformance?.totalFailed || 0,
      queueCount: report.redisPerformance?.queueCount || 0
    },
    dailySummaryMetrics: report.dailySummaryMetrics || {},
    warnings: report.warnings || [],
    errors: report.errors || [],
    recommendations: report.recommendations || []
  }),
  extractAlertContext: (report) => ({
    warnings: report.warnings || [],
    errors: report.errors || [],
    metrics: {
      databaseQueryTime: report.databasePerformance?.connectionTest?.queryTimeMs,
      redisFailedJobs: report.redisPerformance?.totalFailed || 0
    }
  })
});


