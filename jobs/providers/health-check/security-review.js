const { createAuditProvider } = require('./audit-provider-factory');
const {
  reviewSecurity
} = require('../../../scripts/audits/security-review');

module.exports = createAuditProvider({
  name: 'security-review',
  description: 'Security posture audit',
  runAudit: () => reviewSecurity(),
  alertType: 'security-audit',
  alertCategory: 'audit-security',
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
    checks: report.checks || {},
    warnings: report.warnings || [],
    errors: report.errors || [],
    recommendations: report.recommendations || []
  }),
  extractAlertContext: (report) => ({
    warnings: report.warnings || [],
    errors: report.errors || [],
    recommendations: report.recommendations || []
  }),
  cadence: {
    type: 'weekly',
    days: ['wednesday']
  }
});


