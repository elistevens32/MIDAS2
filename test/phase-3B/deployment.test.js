'use strict';

/**
 * Phase 3B: Deployment and Durability Tests
 *
 * Verifies all deployment infrastructure components exist and are correctly configured.
 *
 * Exit criteria verified:
 * - Service management: systemd units exist with correct configuration
 * - Durability: Litestream configuration, restore script
 * - Deployment: deploy.sh with safety checks, rollback.sh
 * - Filesystem: Log rotation config, configurable paths
 * - Runbook: RUNBOOK.md exists with required entries
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

const DEPLOY_DIR = path.join(__dirname, '../../deploy');
const DOCS_DIR = path.join(__dirname, '../../docs');
const CONFIG_DIR = path.join(__dirname, '../../config');

// ============================================================================
// Service Management Tests
// ============================================================================

test('midas.service exists and has correct configuration', () => {
  const servicePath = path.join(DEPLOY_DIR, 'midas.service');
  assert.ok(fs.existsSync(servicePath), 'deploy/midas.service should exist');

  const content = fs.readFileSync(servicePath, 'utf8');

  // Check ordering dependencies
  assert.ok(content.includes('After='), 'Should have After= directive');
  assert.ok(content.includes('litestream.service'), 'Should depend on litestream');
  assert.ok(content.includes('ibc-gateway.service'), 'Should order after gateway');

  // Check Requires= for litestream (hard dependency)
  assert.ok(content.includes('Requires=litestream.service'), 'Should require litestream');

  // Check bounded restart policy
  assert.ok(content.includes('StartLimitIntervalSec'), 'Should have restart interval limit');
  assert.ok(content.includes('StartLimitBurst'), 'Should have restart burst limit');

  // Check TimeoutStopSec exceeds drain timeout (30s default)
  const timeoutMatch = content.match(/TimeoutStopSec=(\d+)/);
  assert.ok(timeoutMatch, 'Should have TimeoutStopSec');
  assert.ok(parseInt(timeoutMatch[1]) > 30, 'TimeoutStopSec should exceed drain timeout');

  // Check restart policy is on-failure, not always
  assert.ok(content.includes('Restart=on-failure'), 'Restart policy should be on-failure');
});

test('ibc-gateway.service exists and has correct configuration', () => {
  const servicePath = path.join(DEPLOY_DIR, 'ibc-gateway.service');
  assert.ok(fs.existsSync(servicePath), 'deploy/ibc-gateway.service should exist');

  const content = fs.readFileSync(servicePath, 'utf8');

  // Check DISPLAY environment for Xvfb
  assert.ok(content.includes('DISPLAY='), 'Should set DISPLAY for Xvfb');

  // Check restart policy
  assert.ok(content.includes('Restart='), 'Should have restart policy');
  assert.ok(content.includes('StartLimitBurst'), 'Should have restart limits');
});

test('litestream.service exists and starts before midas', () => {
  const servicePath = path.join(DEPLOY_DIR, 'litestream.service');
  assert.ok(fs.existsSync(servicePath), 'deploy/litestream.service should exist');

  const content = fs.readFileSync(servicePath, 'utf8');

  // Check ordering: Before midas
  assert.ok(content.includes('Before=midas.service'), 'Should start before midas');

  // Check restart policy
  assert.ok(content.includes('Restart='), 'Should have restart policy');
});

test('restart policy is bounded (max 5 in 5 min)', () => {
  const servicePath = path.join(DEPLOY_DIR, 'midas.service');
  const content = fs.readFileSync(servicePath, 'utf8');

  const intervalMatch = content.match(/StartLimitIntervalSec=(\d+)/);
  const burstMatch = content.match(/StartLimitBurst=(\d+)/);

  assert.ok(intervalMatch, 'Should have StartLimitIntervalSec');
  assert.ok(burstMatch, 'Should have StartLimitBurst');

  // Default: 5 restarts in 300 seconds (5 min)
  assert.strictEqual(parseInt(intervalMatch[1]), 300, 'Interval should be 300s');
  assert.strictEqual(parseInt(burstMatch[1]), 5, 'Burst should be 5');
});

// ============================================================================
// Litestream / Durability Tests
// ============================================================================

test('litestream.yml exists with correct configuration', () => {
  const configPath = path.join(DEPLOY_DIR, 'litestream.yml');
  assert.ok(fs.existsSync(configPath), 'deploy/litestream.yml should exist');

  const content = fs.readFileSync(configPath, 'utf8');

  // Check database path
  assert.ok(content.includes('/opt/midas/data/midas.db'), 'Should replicate correct database');

  // Check replica configuration
  assert.ok(content.includes('replicas:'), 'Should have replicas configuration');
  assert.ok(content.includes('type: file'), 'Should use file replica');
  assert.ok(content.includes('/var/backups/midas/replica'), 'Replica path should be different from db');

  // Check retention
  assert.ok(content.includes('retention:'), 'Should have retention setting');

  // Check sync interval
  assert.ok(content.includes('sync-interval:'), 'Should have sync interval');
});

test('restore.sh exists with required safety checks', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'restore.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/restore.sh should exist');

  const content = fs.readFileSync(scriptPath, 'utf8');

  // Check it uses Litestream restore
  assert.ok(content.includes('litestream restore'), 'Should use litestream restore');

  // Check verification
  assert.ok(content.includes('integrity_check') || content.includes('PRAGMA integrity'),
    'Should verify database integrity');

  // Check timing measurement
  assert.ok(content.includes('RESTORE_TIMING') || content.includes('RESTORE_DURATION'),
    'Should measure restore timing');

  // Check for confirmation before destroy
  assert.ok(content.includes('DESTROY') || content.includes('confirm'),
    'Should require confirmation');
});

test('replica freshness checker exists', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'check-replica-freshness.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/check-replica-freshness.sh should exist');
});

// ============================================================================
// Deployment Script Tests
// ============================================================================

test('deploy.sh exists with all safety checks', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'deploy.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/deploy.sh should exist');

  const content = fs.readFileSync(scriptPath, 'utf8');

  // Check: refuses if uncommitted changes
  assert.ok(content.includes('git diff') && content.includes('uncommitted'),
    'Should check for uncommitted changes');

  // Check: refuses if migrations not run
  assert.ok(content.includes('migration'),
    'Should check migrations');

  // Check: refuses if order in flight
  assert.ok(content.includes('order') && content.includes('flight'),
    'Should check for orders in flight');

  // Check: warns on open positions (requires --force)
  assert.ok(content.includes('position') && content.includes('force'),
    'Should warn on open positions');

  // Check: sends SIGTERM
  assert.ok(content.includes('systemctl stop') || content.includes('SIGTERM'),
    'Should send SIGTERM for graceful shutdown');

  // Check: records deployment
  assert.ok(content.includes('DEPLOY_HISTORY') || content.includes('record'),
    'Should record deployment');
});

test('deploy.sh uses --dry-run option', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'deploy.sh');
  const content = fs.readFileSync(scriptPath, 'utf8');

  assert.ok(content.includes('--dry-run'), 'Should support --dry-run option');
  assert.ok(content.includes('DRY_RUN'), 'Should have DRY_RUN flag');
});

test('rollback.sh exists and is scripted', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'rollback.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/rollback.sh should exist');

  const content = fs.readFileSync(scriptPath, 'utf8');

  // Check it's a proper script
  assert.ok(content.includes('#!/bin/bash'), 'Should be a bash script');

  // Check rollback functionality
  assert.ok(content.includes('git checkout') || content.includes('rsync'),
    'Should perform code rollback');

  // Check it records rollback
  assert.ok(content.includes('ROLLBACK') && content.includes('record'),
    'Should record rollback');
});

// ============================================================================
// Configuration Tests
// ============================================================================

test('deployment.yaml exists with required paths', () => {
  const configPath = path.join(CONFIG_DIR, 'deployment.yaml');
  assert.ok(fs.existsSync(configPath), 'config/deployment.yaml should exist');

  const content = fs.readFileSync(configPath, 'utf8');

  // Check paths are configurable
  assert.ok(content.includes('midas_home:'), 'Should have midas_home path');
  assert.ok(content.includes('database:'), 'Should have database path');
  assert.ok(content.includes('replica_path:'), 'Should have replica path');
  assert.ok(content.includes('log_directory:'), 'Should have log directory path');

  // Check ports are defined
  assert.ok(content.includes('gateway_paper:'), 'Should have paper gateway port');
  assert.ok(content.includes('gateway_live:'), 'Should have live gateway port');

  // Check shutdown timeout matches service
  assert.ok(content.includes('shutdown_drain_timeout'), 'Should document drain timeout');
});

test('deployment.yaml specifies correct ports', () => {
  const configPath = path.join(CONFIG_DIR, 'deployment.yaml');
  const content = fs.readFileSync(configPath, 'utf8');

  // Paper: 4002, Live: 4001 (Gateway ports)
  assert.ok(content.includes('4002'), 'Should have paper port 4002');
  assert.ok(content.includes('4001'), 'Should have live port 4001');
});

// ============================================================================
// Runbook Tests
// ============================================================================

test('RUNBOOK.md exists with alert entries', () => {
  const runbookPath = path.join(DOCS_DIR, 'RUNBOOK.md');
  assert.ok(fs.existsSync(runbookPath), 'docs/RUNBOOK.md should exist');

  const content = fs.readFileSync(runbookPath, 'utf8');

  // Check for required sections per alert
  assert.ok(content.includes('What triggered'), 'Should explain triggers');
  assert.ok(content.includes('How to confirm'), 'Should explain confirmation');
  assert.ok(content.includes('What to do'), 'Should explain remediation');
  assert.ok(content.includes('How to verify'), 'Should explain verification');
});

test('RUNBOOK.md covers Phase 3B alerts', () => {
  const runbookPath = path.join(DOCS_DIR, 'RUNBOOK.md');
  const content = fs.readFileSync(runbookPath, 'utf8');

  // Check for service-related alerts
  assert.ok(content.toLowerCase().includes('service') && content.toLowerCase().includes('down'),
    'Should cover service down alert');

  // Check for Litestream alerts
  assert.ok(content.toLowerCase().includes('litestream') || content.toLowerCase().includes('replica'),
    'Should cover replication alerts');

  // Check for restart loop
  assert.ok(content.toLowerCase().includes('restart') && content.toLowerCase().includes('loop'),
    'Should cover restart loop alert');

  // Check for disk space
  assert.ok(content.toLowerCase().includes('disk'),
    'Should cover disk space alert');
});

// ============================================================================
// Helper Script Tests
// ============================================================================

test('install-services.sh exists', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'install-services.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/install-services.sh should exist');
});

test('verify-deployment.sh exists', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'verify-deployment.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/verify-deployment.sh should exist');
});

test('verify-post-reboot.sh exists', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'verify-post-reboot.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/verify-post-reboot.sh should exist');
});

test('ensure-wal-mode.sh exists', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'ensure-wal-mode.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/ensure-wal-mode.sh should exist');
});

test('create-snapshot.sh exists', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'create-snapshot.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/create-snapshot.sh should exist');
});

test('start-gateway.sh exists', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'start-gateway.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/start-gateway.sh should exist');
});

test('IBC config template exists', () => {
  const templatePath = path.join(DEPLOY_DIR, 'ibc-config.ini.template');
  assert.ok(fs.existsSync(templatePath), 'deploy/ibc-config.ini.template should exist');
});

// ============================================================================
// New Phase 3B Items (disk monitoring, cron)
// ============================================================================

test('disk-monitor.js exists with required functions', () => {
  const monitorPath = path.join(__dirname, '../../src/core/disk-monitor.js');
  assert.ok(fs.existsSync(monitorPath), 'src/core/disk-monitor.js should exist');

  const content = fs.readFileSync(monitorPath, 'utf8');

  // Check for required exports
  assert.ok(content.includes('getDiskSpace'), 'Should export getDiskSpace');
  assert.ok(content.includes('isSafeForWrites'), 'Should export isSafeForWrites');
  assert.ok(content.includes('getStatus'), 'Should export getStatus');

  // Check thresholds are defined
  assert.ok(content.includes('THRESHOLD_WARNING'), 'Should define THRESHOLD_WARNING');
  assert.ok(content.includes('THRESHOLD_CRITICAL'), 'Should define THRESHOLD_CRITICAL');
  assert.ok(content.includes('THRESHOLD_EMERGENCY'), 'Should define THRESHOLD_EMERGENCY');
});

test('cron configuration exists with required jobs', () => {
  const cronPath = path.join(DEPLOY_DIR, 'cron.d/midas-monitoring');
  assert.ok(fs.existsSync(cronPath), 'deploy/cron.d/midas-monitoring should exist');

  const content = fs.readFileSync(cronPath, 'utf8');

  // Check for required cron jobs
  assert.ok(content.includes('check-replica-freshness.sh'), 'Should have replica freshness job');
  assert.ok(content.includes('create-snapshot.sh'), 'Should have snapshot job');
  assert.ok(content.includes('cleanup-old-backups.sh'), 'Should have cleanup job');
  assert.ok(content.includes('check-disk-space.sh'), 'Should have disk space job');
});

test('check-disk-space.sh exists', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'check-disk-space.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/check-disk-space.sh should exist');

  const content = fs.readFileSync(scriptPath, 'utf8');
  assert.ok(content.includes('#!/bin/bash'), 'Should be a bash script');
  assert.ok(content.includes('--alert'), 'Should support --alert option');
});

test('cleanup-old-backups.sh exists', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'cleanup-old-backups.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/cleanup-old-backups.sh should exist');

  const content = fs.readFileSync(scriptPath, 'utf8');
  assert.ok(content.includes('#!/bin/bash'), 'Should be a bash script');
  assert.ok(content.includes('MAX_SNAPSHOTS'), 'Should define MAX_SNAPSHOTS');
  assert.ok(content.includes('MAX_CODE_BACKUPS'), 'Should define MAX_CODE_BACKUPS');
});

test('test-disk-full.sh exists', () => {
  const scriptPath = path.join(DEPLOY_DIR, 'test-disk-full.sh');
  assert.ok(fs.existsSync(scriptPath), 'deploy/test-disk-full.sh should exist');

  const content = fs.readFileSync(scriptPath, 'utf8');
  assert.ok(content.includes('#!/bin/bash'), 'Should be a bash script');
  assert.ok(content.includes('LOOP_'), 'Should use loop device for testing');
  assert.ok(content.includes('integrity_check'), 'Should verify database integrity');
});

// ============================================================================
// TimeoutStopSec vs Drain Timeout Test
// ============================================================================

test('TimeoutStopSec exceeds configured shutdown drain timeout', () => {
  // Read config
  const configPath = path.join(CONFIG_DIR, 'deployment.yaml');
  const configContent = fs.readFileSync(configPath, 'utf8');

  // Parse drain timeout from config
  const drainMatch = configContent.match(/shutdown_drain_timeout_sec:\s*(\d+)/);
  const drainTimeout = drainMatch ? parseInt(drainMatch[1]) : 30;

  // Read service file
  const servicePath = path.join(DEPLOY_DIR, 'midas.service');
  const serviceContent = fs.readFileSync(servicePath, 'utf8');

  const stopMatch = serviceContent.match(/TimeoutStopSec=(\d+)/);
  assert.ok(stopMatch, 'midas.service should have TimeoutStopSec');

  const stopTimeout = parseInt(stopMatch[1]);
  assert.ok(stopTimeout > drainTimeout,
    `TimeoutStopSec (${stopTimeout}) should exceed drain timeout (${drainTimeout})`);
});

// ============================================================================
// Script Executability Test
// ============================================================================

test('all shell scripts are executable', () => {
  const scripts = [
    'deploy.sh',
    'restore.sh',
    'rollback.sh',
    'install-services.sh',
    'verify-deployment.sh',
    'verify-post-reboot.sh',
    'check-replica-freshness.sh',
    'check-disk-space.sh',
    'cleanup-old-backups.sh',
    'test-disk-full.sh',
    'create-snapshot.sh',
    'ensure-wal-mode.sh',
    'start-gateway.sh'
  ];

  for (const script of scripts) {
    const scriptPath = path.join(DEPLOY_DIR, script);
    if (fs.existsSync(scriptPath)) {
      const stats = fs.statSync(scriptPath);
      const isExecutable = (stats.mode & parseInt('0111', 8)) !== 0;
      assert.ok(isExecutable, `${script} should be executable`);
    }
  }
});

// ============================================================================
// Test Runner
// ============================================================================

async function runTests() {
  console.log('\n=== Phase 3B: Deployment and Durability Tests ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  \u2713 ${name}`);
      passed++;
    } catch (err) {
      console.log(`  \u2717 ${name}`);
      console.log(`    ${err.message}`);
      failed++;
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runTests();
}

module.exports = { runTests };
