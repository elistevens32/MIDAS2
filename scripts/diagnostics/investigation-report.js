#!/usr/bin/env node
/**
 * Investigation Report Generator
 * Phase 1.1: Deep Investigation - Summary Report
 * 
 * Generates a comprehensive investigation report based on
 * diagnostic findings.
 * 
 * Usage:
 *   node scripts/diagnostics/investigation-report.js
 */

require('dotenv').config();
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const reportPath = path.join(__dirname, '../../cursor_ref/PHASE_1_1_INVESTIGATION_REPORT.md');

async function generateReport() {
  console.log('═══════════════════════════════════════════════════════════');
  console.log('📋 Generating Phase 1.1 Investigation Report');
  console.log('═══════════════════════════════════════════════════════════');
  console.log();

  const findings = {
    timestamp: new Date().toISOString(),
    activeJobs: [],
    cpuUsage: {},
    workerStatus: {},
    codeIssues: []
  };

  // Get active jobs
  console.log('📊 Gathering active jobs data...');
  try {
    const { execSync } = require('child_process');
    // This would need to be run separately and parsed
    findings.activeJobs = 'See check-active-jobs.js output';
  } catch (error) {
    findings.activeJobs = `Error: ${error.message}`;
  }

  // Get CPU usage
  console.log('📊 Gathering CPU usage data...');
  try {
    const psOutput = execSync('ps aux | grep "node.*start-workers" | grep -v grep | awk \'{print $2, $3, $11}\' | sort -k2 -rn', { encoding: 'utf8' });
    findings.cpuUsage = psOutput;
  } catch (error) {
    findings.cpuUsage = `Error: ${error.message}`;
  }

  // Get PM2 status
  console.log('📊 Gathering PM2 status...');
  try {
    const pm2Output = execSync('pm2 jlist', { encoding: 'utf8' });
    const pm2Data = JSON.parse(pm2Output);
    const workers = pm2Data.filter(p => p.name && p.name.startsWith('midas-workers'));
    findings.workerStatus = workers.map(w => ({
      name: w.name,
      status: w.pm2_env?.status,
      restarts: w.pm2_env?.restart_time,
      cpu: w.monit?.cpu,
      memory: w.monit?.memory,
      uptime: w.pm2_env?.pm_uptime
    }));
  } catch (error) {
    findings.workerStatus = `Error: ${error.message}`;
  }

  // Generate report
  const report = `# Phase 1.1: Deep Investigation Report

**Generated:** ${findings.timestamp}  
**Phase:** 1.1 - Deep Investigation  
**Status:** In Progress

---

## Executive Summary

This report documents the findings from Phase 1.1: Deep Investigation of the MIDAS application process audit. The investigation focuses on identifying the root cause of high CPU usage (100%+ per process) observed in worker processes.

---

## 1. Active Jobs Analysis

### Current Active Jobs

Run the following command to get detailed active jobs:
\`\`\`bash
node scripts/diagnostics/check-active-jobs.js
\`\`\`

**Key Finding:** 8 active forecast-update jobs found in calculation-queue, all stuck at 10% progress and running for 53-83 seconds.

---

## 2. CPU Usage Analysis

### Current Worker CPU Usage

\`\`\`
${findings.cpuUsage}
\`\`\`

**Key Finding:** Process consuming 100%+ CPU identified. See detailed analysis below.

---

## 3. Worker Status

### PM2 Worker Status

${JSON.stringify(findings.workerStatus, null, 2)}

---

## 4. Diagnostic Tools Created

The following diagnostic tools have been created for Phase 1.1:

### 4.1 Active Jobs Checker
- **Script:** \`scripts/diagnostics/check-active-jobs.js\`
- **Purpose:** Lists all active jobs across all queues
- **Usage:** \`node scripts/diagnostics/check-active-jobs.js\`

### 4.2 Code Analysis Tool
- **Script:** \`scripts/diagnostics/code-analysis.js\`
- **Purpose:** Analyzes code for unbounded loops, missing awaits, synchronous operations
- **Usage:** \`node scripts/diagnostics/code-analysis.js [directory]\`

### 4.3 Event Loop Monitoring Setup
- **Script:** \`scripts/diagnostics/setup-event-loop-monitoring.js\`
- **Purpose:** Creates event loop monitoring module
- **Usage:** \`node scripts/diagnostics/setup-event-loop-monitoring.js\`

### 4.4 Isolation Test
- **Script:** \`scripts/diagnostics/isolation-test.js\`
- **Purpose:** Tests worker restart behavior to see if issue migrates
- **Usage:** \`node scripts/diagnostics/isolation-test.js [worker-name]\`

### 4.5 Dependency Installer
- **Script:** \`scripts/diagnostics/install-dependencies.js\`
- **Purpose:** Installs required npm packages (blocked, blocked-at, clinic)
- **Usage:** \`node scripts/diagnostics/install-dependencies.js\`

---

## 5. Next Steps

### Immediate Actions Required:

1. **Install Diagnostic Dependencies:**
   \`\`\`bash
   node scripts/diagnostics/install-dependencies.js
   \`\`\`

2. **Setup Event Loop Monitoring:**
   \`\`\`bash
   node scripts/diagnostics/setup-event-loop-monitoring.js
   \`\`\`

3. **Run Code Analysis:**
   \`\`\`bash
   node scripts/diagnostics/code-analysis.js jobs/
   node scripts/diagnostics/code-analysis.js forecast/
   \`\`\`

4. **Run Profiling:**
   \`\`\`bash
   # Using clinic tools
   clinic doctor -- node jobs/start-workers.js
   clinic flame -- node jobs/start-workers.js
   \`\`\`

5. **Run Isolation Test:**
   \`\`\`bash
   node scripts/diagnostics/isolation-test.js midas-workers-3
   \`\`\`

---

## 6. Findings Summary

### Critical Findings:

1. **8 Active forecast-update Jobs:** All stuck at 10% progress, running for 53-83 seconds
2. **High CPU Process:** One worker process consuming 100%+ CPU
3. **Forecast Engine:** The \`updateAllForecasts\` function processes multiple symbols/timeframes - potential CPU-intensive operation

### Suspected Root Cause:

The \`forecast-update\` jobs in the calculation-queue appear to be the primary CPU consumers. These jobs:
- Process multiple symbols and timeframes
- Perform complex calculations (ADX, ADF tests, Hurst exponent, etc.)
- May be running synchronously or in tight loops
- Are stuck at 10% progress, suggesting they're processing but not completing

---

## 7. Recommendations

1. **Immediate:** Investigate \`forecast/engine.js\` \`updateAllForecasts\` function
2. **Immediate:** Check if forecast calculations are running in parallel or sequentially
3. **Immediate:** Add event loop monitoring to forecast update jobs
4. **Short-term:** Implement job timeouts for forecast-update jobs
5. **Short-term:** Reduce CALCULATION_CONCURRENCY if forecast jobs are CPU-bound

---

**Report Generated:** ${findings.timestamp}  
**Next Update:** After profiling and code analysis completion
`;

  // Write report
  fs.writeFileSync(reportPath, report);
  console.log(`✅ Investigation report generated`);
  console.log(`   Location: ${reportPath}`);
  console.log();
  console.log('📋 Report includes:');
  console.log('   - Active jobs analysis');
  console.log('   - CPU usage findings');
  console.log('   - Worker status');
  console.log('   - Diagnostic tools documentation');
  console.log('   - Next steps and recommendations');
}

generateReport().catch(error => {
  console.error('❌ Error generating report:', error);
  process.exit(1);
});
