#!/usr/bin/env node
/**
 * Master Audit Script
 * Phase 3 Area 4: Periodic Audits
 * 
 * Execute all audits sequentially and output unified JSON report
 * Aggregates results from all audit scripts
 * 
 * Usage:
 *   node scripts/audits/run-all-audits.js [--json-only]
 */

const { runRedisHealth } = require('./redis-health');
const { reviewWorkerPerformance } = require('./worker-performance-review');
const { scanDependencies } = require('./dependency-vulnerability-scan');
const { reviewAlertingThresholds } = require('./alerting-thresholds-review');
const { reviewSecurity } = require('./security-review');

async function runAllAudits() {
  const masterReport = {
    timestamp: new Date().toISOString(),
    auditType: 'master-audit',
    status: 'healthy',
    audits: {},
    summary: {
      totalAudits: 0,
      passed: 0,
      warnings: 0,
      errors: 0,
      critical: 0
    },
    overallStatus: 'healthy',
    recommendations: [],
    criticalIssues: []
  };

  const jsonOnly = process.argv.includes('--json-only');

  if (!jsonOnly) {
    console.log('🔍 Running All Audits');
    console.log('='.repeat(60));
    console.log(`Timestamp: ${masterReport.timestamp}\n`);
  }

  // Run all audits sequentially
  const audits = [
    { 
      name: 'redis-health',
      fn: async () => {
        const { report } = await runRedisHealth({ checks: new Set(['config', 'memory', 'connection', 'queues']), writeLog: false });
        return report;
      }
    },
    { name: 'worker-performance-review', fn: reviewWorkerPerformance },
    { name: 'dependency-vulnerability-scan', fn: scanDependencies },
    { name: 'alerting-thresholds-review', fn: reviewAlertingThresholds },
    { name: 'security-review', fn: reviewSecurity }
  ];

  for (const audit of audits) {
    masterReport.summary.totalAudits++;
    
    if (!jsonOnly) {
      console.log(`\n📦 Running ${audit.name}...`);
      console.log('-'.repeat(60));
    }

    try {
      const result = await audit.fn();
      masterReport.audits[audit.name] = result;

      // Aggregate status
      if (result.status === 'critical') {
        masterReport.summary.critical++;
        masterReport.overallStatus = 'critical';
        if (result.errors && result.errors.length > 0) {
          masterReport.criticalIssues.push(...result.errors.map(e => `${audit.name}: ${e}`));
        }
      } else if (result.status === 'error' && masterReport.overallStatus !== 'critical') {
        masterReport.summary.errors++;
        masterReport.overallStatus = 'error';
      } else if (result.status === 'warning' && masterReport.overallStatus === 'healthy') {
        masterReport.summary.warnings++;
        masterReport.overallStatus = 'warning';
      } else if (result.status === 'healthy') {
        masterReport.summary.passed++;
      }

      // Aggregate recommendations
      if (result.recommendations && result.recommendations.length > 0) {
        masterReport.recommendations.push(...result.recommendations.map(r => `${audit.name}: ${r}`));
      }

    } catch (error) {
      masterReport.audits[audit.name] = {
        status: 'error',
        error: error.message,
        timestamp: new Date().toISOString()
      };
      masterReport.summary.errors++;
      masterReport.overallStatus = 'error';
      masterReport.criticalIssues.push(`${audit.name}: ${error.message}`);
      
      if (!jsonOnly) {
        console.error(`❌ ${audit.name} failed: ${error.message}`);
      }
    }
  }

  // Generate summary
  if (!jsonOnly) {
    console.log('\n' + '='.repeat(60));
    console.log('📊 Master Audit Summary');
    console.log('='.repeat(60));
    console.log(`Overall Status: ${masterReport.overallStatus.toUpperCase()}`);
    console.log(`Total Audits: ${masterReport.summary.totalAudits}`);
    console.log(`Passed: ${masterReport.summary.passed} ✅`);
    console.log(`Warnings: ${masterReport.summary.warnings} ⚠️`);
    console.log(`Errors: ${masterReport.summary.errors} ❌`);
    console.log(`Critical: ${masterReport.summary.critical} 🚨`);
    console.log('');

    if (masterReport.criticalIssues.length > 0) {
      console.log('🚨 Critical Issues:');
      masterReport.criticalIssues.forEach(issue => console.log(`   - ${issue}`));
      console.log('');
    }

    if (masterReport.recommendations.length > 0) {
      console.log('💡 Recommendations:');
      masterReport.recommendations.forEach(rec => console.log(`   - ${rec}`));
      console.log('');
    }

    // Individual audit statuses
    console.log('📋 Individual Audit Results:');
    Object.entries(masterReport.audits).forEach(([name, result]) => {
      const statusIcon = result.status === 'healthy' ? '✅' : 
                        result.status === 'warning' ? '⚠️' : 
                        result.status === 'critical' ? '🚨' : '❌';
      console.log(`   ${statusIcon} ${name}: ${result.status.toUpperCase()}`);
    });
  }

  // Output JSON report
  if (jsonOnly || process.argv.includes('--json')) {
    console.log(JSON.stringify(masterReport, null, 2));
  }

  // Exit with appropriate code
  const exitCode = masterReport.overallStatus === 'critical' || masterReport.overallStatus === 'error' ? 1 : 0;
  return { report: masterReport, exitCode };
}

// Run if executed directly
if (require.main === module) {
  runAllAudits()
    .then(({ report, exitCode }) => {
      process.exit(exitCode);
    })
    .catch(error => {
      console.error('Failed to run master audit:', error);
      process.exit(1);
    });
}

module.exports = { runAllAudits };

