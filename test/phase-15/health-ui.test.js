'use strict';

/**
 * Phase 15: UI and Health Tests
 *
 * Tests for:
 * - Health aggregator thresholds
 * - Status computation
 * - Organ health reporting
 * - SSE module
 * - Bootstrap 4 compliance
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');

// Module paths
const healthAggregatorPath = path.join(__dirname, '../../src/ui/health-aggregator');
const ssePath = path.join(__dirname, '../../src/ui/sse');
const stateStorePath = path.join(__dirname, '../../src/core/state-store');

let healthAggregator;
let sse;
let stateStore;
let NAMESPACES;

describe('Phase 15: UI and Health Dashboard', function() {
  this.timeout(10000);

  before(function() {
    // Load modules
    healthAggregator = require(healthAggregatorPath);
    sse = require(ssePath);
    const storeModule = require(stateStorePath);
    stateStore = storeModule.stateStore;
    NAMESPACES = storeModule.NAMESPACES;
  });

  afterEach(function() {
    // Reset state between tests
    healthAggregator.reset();
    sse.reset();
    stateStore.clear(NAMESPACES.IBKR);
    stateStore.clear(NAMESPACES.SCHEDULER);
    stateStore.clear(NAMESPACES.PIPELINE);
    stateStore.clear(NAMESPACES.HEALTH);
    stateStore.clear(NAMESPACES.AUTONOMY);
    stateStore.clear('database');
    stateStore.clear('telegram');
    stateStore.clear('healthchecks');
    stateStore.clear('eventloop');
  });

  // ============================================
  // Health Aggregator Tests
  // ============================================

  describe('Health Aggregator', function() {

    // Test 1: Default thresholds exist
    it('should have default thresholds defined', function() {
      const thresholds = healthAggregator.getThresholds();

      assert.ok(thresholds.ibkr_latency_amber_ms, 'IBKR latency amber threshold missing');
      assert.ok(thresholds.ibkr_latency_red_ms, 'IBKR latency red threshold missing');
      assert.ok(thresholds.scheduler_drift_amber_ms, 'Scheduler drift amber threshold missing');
      assert.ok(thresholds.pipeline_duration_amber_ms, 'Pipeline duration amber threshold missing');
      assert.ok(thresholds.db_query_amber_ms, 'DB query amber threshold missing');
      assert.ok(thresholds.event_loop_lag_amber_ms, 'Event loop lag amber threshold missing');
    });

    // Test 2: Thresholds can be configured
    it('should allow threshold configuration', function() {
      const originalThresholds = healthAggregator.getThresholds();
      const originalAmber = originalThresholds.ibkr_latency_amber_ms;

      healthAggregator.configure({ ibkr_latency_amber_ms: 999 });

      const newThresholds = healthAggregator.getThresholds();
      assert.strictEqual(newThresholds.ibkr_latency_amber_ms, 999);

      // Other thresholds should remain unchanged
      assert.strictEqual(newThresholds.ibkr_latency_red_ms, originalThresholds.ibkr_latency_red_ms);
    });

    // Test 3: Status computation - green
    it('should compute GREEN status when below amber threshold', function() {
      const status = healthAggregator.computeStatus(100, 500, 2000);
      assert.strictEqual(status, healthAggregator.STATUS.GREEN);
    });

    // Test 4: Status computation - amber
    it('should compute AMBER status when between thresholds', function() {
      const status = healthAggregator.computeStatus(700, 500, 2000);
      assert.strictEqual(status, healthAggregator.STATUS.AMBER);
    });

    // Test 5: Status computation - red
    it('should compute RED status when above red threshold', function() {
      const status = healthAggregator.computeStatus(2500, 500, 2000);
      assert.strictEqual(status, healthAggregator.STATUS.RED);
    });

    // Test 6: Status computation - unknown for null
    it('should compute UNKNOWN status for null values', function() {
      const status = healthAggregator.computeStatus(null, 500, 2000);
      assert.strictEqual(status, healthAggregator.STATUS.UNKNOWN);
    });

    // Test 7: IBKR health from state store
    it('should compute IBKR health from state store', function() {
      stateStore.set(NAMESPACES.IBKR, 'connected', true);
      stateStore.set(NAMESPACES.IBKR, 'latencyMs', 50);
      stateStore.set(NAMESPACES.IBKR, 'disconnectsToday', 0);
      stateStore.set(NAMESPACES.IBKR, 'account', 'DU12345');

      const health = healthAggregator.getIbkrHealth();

      assert.strictEqual(health.organ, 'ibkr');
      assert.strictEqual(health.status, 'green');
      assert.strictEqual(health.connected, true);
      assert.strictEqual(health.latencyMs, 50);
      assert.strictEqual(health.account, 'DU12345');
    });

    // Test 8: IBKR disconnected = red
    it('should report RED status when IBKR disconnected', function() {
      stateStore.set(NAMESPACES.IBKR, 'connected', false);

      const health = healthAggregator.getIbkrHealth();
      assert.strictEqual(health.status, 'red');
    });

    // Test 9: Scheduler health
    it('should compute scheduler health from state store', function() {
      stateStore.set(NAMESPACES.SCHEDULER, 'running', true);
      stateStore.set(NAMESPACES.SCHEDULER, 'driftMs', 100);
      stateStore.set(NAMESPACES.SCHEDULER, 'skippedTicks', 0);
      stateStore.set(NAMESPACES.SCHEDULER, 'marketPhase', 'RTH');

      const health = healthAggregator.getSchedulerHealth();

      assert.strictEqual(health.organ, 'scheduler');
      assert.strictEqual(health.status, 'green');
      assert.strictEqual(health.running, true);
      assert.strictEqual(health.marketPhase, 'RTH');
    });

    // Test 10: Pipeline health
    it('should compute pipeline health from state store', function() {
      stateStore.set(NAMESPACES.PIPELINE, 'avgDurationMs', 50);
      stateStore.set(NAMESPACES.PIPELINE, 'errorsLast5Min', 0);
      stateStore.set(NAMESPACES.PIPELINE, 'evaluationsLast5Min', 100);
      stateStore.set(NAMESPACES.PIPELINE, 'signalsLast5Min', 5);

      const health = healthAggregator.getPipelineHealth();

      assert.strictEqual(health.organ, 'pipeline');
      assert.strictEqual(health.status, 'green');
      assert.strictEqual(health.evaluationsLast5Min, 100);
      assert.strictEqual(health.signalsLast5Min, 5);
    });

    // Test 11: Database health
    it('should compute database health from state store', function() {
      stateStore.set('database', 'avgQueryMs', 10);
      stateStore.set('database', 'diskUsageMb', 50);
      stateStore.set('database', 'walMode', true);

      const health = healthAggregator.getDatabaseHealth();

      assert.strictEqual(health.organ, 'database');
      assert.strictEqual(health.status, 'green');
      assert.strictEqual(health.walMode, true);
    });

    // Test 12: Telegram health
    it('should compute Telegram health from state store', function() {
      stateStore.set('telegram', 'connected', true);
      stateStore.set('telegram', 'failuresLast5Min', 0);
      stateStore.set('telegram', 'queueSize', 0);
      stateStore.set('telegram', 'messagesSentToday', 10);

      const health = healthAggregator.getTelegramHealth();

      assert.strictEqual(health.organ, 'telegram');
      assert.strictEqual(health.status, 'green');
      assert.strictEqual(health.messagesSentToday, 10);
    });

    // Test 13: Healthchecks.io health
    it('should compute Healthchecks.io health from state store', function() {
      stateStore.set('healthchecks', 'configured', true);
      stateStore.set('healthchecks', 'missedChecks', 0);

      const health = healthAggregator.getHealthchecksHealth();

      assert.strictEqual(health.organ, 'healthchecks');
      assert.strictEqual(health.status, 'green');
      assert.strictEqual(health.configured, true);
    });

    // Test 14: Autonomy health
    it('should compute autonomy health from state store', function() {
      stateStore.set(NAMESPACES.AUTONOMY, 'daysSinceIntervention', 7);
      stateStore.set(NAMESPACES.AUTONOMY, 'tradeCount', 150);
      stateStore.set(NAMESPACES.AUTONOMY, 'errorCount', 2);
      stateStore.set(NAMESPACES.AUTONOMY, 'uptimeSeconds', 86400 * 7);

      const health = healthAggregator.getAutonomyHealth();

      assert.strictEqual(health.organ, 'autonomy');
      assert.strictEqual(health.status, 'green'); // Autonomy is informational
      assert.strictEqual(health.daysSinceIntervention, 7);
      assert.strictEqual(health.tradeCount, 150);
    });

    // Test 15: Event loop health
    it('should compute event loop health from state store', function() {
      stateStore.set('eventloop', 'lagMs', 5);

      const health = healthAggregator.getEventLoopHealth();

      assert.strictEqual(health.organ, 'eventloop');
      assert.strictEqual(health.status, 'green');
      assert.strictEqual(health.lagMs, 5);
    });

    // Test 16: Event loop amber on lag
    it('should report AMBER status for event loop lag', function() {
      const thresholds = healthAggregator.getThresholds();
      stateStore.set('eventloop', 'lagMs', thresholds.event_loop_lag_amber_ms + 10);

      const health = healthAggregator.getEventLoopHealth();
      assert.strictEqual(health.status, 'amber');
    });

    // Test 17: Get all health
    it('should aggregate all organ health statuses', function() {
      // Set all organs to healthy state
      stateStore.set(NAMESPACES.IBKR, 'connected', true);
      stateStore.set(NAMESPACES.IBKR, 'latencyMs', 50);
      stateStore.set(NAMESPACES.SCHEDULER, 'running', true);
      stateStore.set(NAMESPACES.PIPELINE, 'avgDurationMs', 50);
      stateStore.set('database', 'avgQueryMs', 10);
      stateStore.set('telegram', 'connected', true);
      stateStore.set('healthchecks', 'missedChecks', 0);
      stateStore.set(NAMESPACES.AUTONOMY, 'daysSinceIntervention', 7);
      stateStore.set('eventloop', 'lagMs', 5);

      const health = healthAggregator.getAllHealth();

      assert.ok(health.organs, 'Should have organs object');
      assert.ok(health.organs.ibkr, 'Should have IBKR organ');
      assert.ok(health.organs.scheduler, 'Should have scheduler organ');
      assert.ok(health.organs.pipeline, 'Should have pipeline organ');
      assert.ok(health.organs.database, 'Should have database organ');
      assert.ok(health.organs.telegram, 'Should have telegram organ');
      assert.ok(health.organs.healthchecks, 'Should have healthchecks organ');
      assert.ok(health.organs.autonomy, 'Should have autonomy organ');
      assert.ok(health.organs.eventloop, 'Should have eventloop organ');

      assert.strictEqual(health.overall, 'green');
      assert.ok(health.timestamp, 'Should have timestamp');
      assert.ok(health.nodeVersion, 'Should have node version');
    });

    // Test 18: Overall status reflects worst organ
    it('should report worst organ status as overall', function() {
      stateStore.set(NAMESPACES.IBKR, 'connected', false); // RED
      stateStore.set('eventloop', 'lagMs', 5); // GREEN

      const health = healthAggregator.getAllHealth();
      assert.strictEqual(health.overall, 'red');
    });

    // Test 19: Active issues list
    it('should list active issues for non-green organs', function() {
      stateStore.set(NAMESPACES.IBKR, 'connected', false); // RED
      stateStore.set('eventloop', 'lagMs', 100); // AMBER

      const health = healthAggregator.getAllHealth();

      assert.ok(health.activeIssues, 'Should have activeIssues');
      assert.ok(health.activeIssues.length >= 2, 'Should have at least 2 issues');

      const ibkrIssue = health.activeIssues.find(i => i.organ === 'ibkr');
      assert.ok(ibkrIssue, 'Should have IBKR issue');
      assert.strictEqual(ibkrIssue.status, 'red');
    });

    // Test 20: Staleness check
    it('should detect stale data', function() {
      const now = Date.now();
      const staleTimestamp = now - 60000; // 60 seconds ago

      const result = healthAggregator.checkStaleness(staleTimestamp);

      assert.strictEqual(result.stale, true);
      assert.ok(result.ageSeconds > 30);
    });

    // Test 21: Fresh data not stale
    it('should not mark fresh data as stale', function() {
      const now = Date.now();
      const freshTimestamp = now - 5000; // 5 seconds ago

      const result = healthAggregator.checkStaleness(freshTimestamp);

      assert.strictEqual(result.stale, false);
      assert.strictEqual(result.status, 'green');
    });

    // Test 22: Latency history recording
    it('should record latency measurements', function() {
      healthAggregator.recordLatency(50);
      healthAggregator.recordLatency(75);
      healthAggregator.recordLatency(60);

      const history = healthAggregator.getLatencyHistory(10);

      assert.strictEqual(history.length, 3);
      assert.strictEqual(history[0].latencyMs, 50);
      assert.strictEqual(history[1].latencyMs, 75);
      assert.strictEqual(history[2].latencyMs, 60);
    });

    // Test 23: Latency history bounded
    it('should limit latency history to requested count', function() {
      for (let i = 0; i < 50; i++) {
        healthAggregator.recordLatency(i * 10);
      }

      const history = healthAggregator.getLatencyHistory(10);
      assert.strictEqual(history.length, 10);
    });

    // Test 24: All twelve organs reported
    it('should report all eight organs', function() {
      const health = healthAggregator.getAllHealth();
      const organNames = Object.keys(health.organs);

      assert.ok(organNames.includes('ibkr'), 'Missing ibkr');
      assert.ok(organNames.includes('scheduler'), 'Missing scheduler');
      assert.ok(organNames.includes('pipeline'), 'Missing pipeline');
      assert.ok(organNames.includes('database'), 'Missing database');
      assert.ok(organNames.includes('telegram'), 'Missing telegram');
      assert.ok(organNames.includes('healthchecks'), 'Missing healthchecks');
      assert.ok(organNames.includes('autonomy'), 'Missing autonomy');
      assert.ok(organNames.includes('eventloop'), 'Missing eventloop');
    });

  });

  // ============================================
  // SSE Module Tests
  // ============================================

  describe('SSE Module', function() {

    // Test 25: getStats returns correct structure
    it('should return connection statistics', function() {
      const stats = sse.getStats();

      assert.ok('activeConnections' in stats, 'Should have activeConnections');
      assert.ok('updateIntervalMs' in stats, 'Should have updateIntervalMs');
      assert.ok('timerRunning' in stats, 'Should have timerRunning');

      assert.strictEqual(stats.activeConnections, 0);
      assert.strictEqual(stats.timerRunning, false);
    });

    // Test 26: sendEvent function exists
    it('should have sendEvent function', function() {
      assert.strictEqual(typeof sse.sendEvent, 'function');
    });

    // Test 27: broadcastHealth function exists
    it('should have broadcastHealth function', function() {
      assert.strictEqual(typeof sse.broadcastHealth, 'function');
    });

    // Test 28: broadcastLatency function exists
    it('should have broadcastLatency function', function() {
      assert.strictEqual(typeof sse.broadcastLatency, 'function');
    });

    // Test 29: closeAll function exists
    it('should have closeAll function', function() {
      assert.strictEqual(typeof sse.closeAll, 'function');
    });

  });

  // ============================================
  // Bootstrap 4 Compliance Tests
  // ============================================

  describe('Bootstrap 4 Compliance', function() {

    const viewsDir = path.join(__dirname, '../../views');

    // Test 30: No Bootstrap 5 data attributes
    it('should not use Bootstrap 5 data-bs-* attributes', function() {
      const files = getAllEjsFiles(viewsDir);
      const bs5Pattern = /data-bs-/;

      for (const file of files) {
        const content = fs.readFileSync(file, 'utf8');
        const matches = content.match(bs5Pattern);
        assert.strictEqual(matches, null, `Found Bootstrap 5 attribute in ${file}`);
      }
    });

    // Test 31: No Bootstrap 5 spacing classes
    it('should not use Bootstrap 5 ms-*/me-* classes', function() {
      const files = getAllEjsFiles(viewsDir);
      const bs5SpacingPattern = /\b(ms|me)-[0-9]/g;

      for (const file of files) {
        const content = fs.readFileSync(file, 'utf8');
        const matches = content.match(bs5SpacingPattern);
        assert.strictEqual(matches, null, `Found Bootstrap 5 spacing in ${file}: ${matches}`);
      }
    });

    // Test 32: Uses Bootstrap 4 data-toggle
    it('should use Bootstrap 4 data-toggle attributes', function() {
      const topbarPath = path.join(viewsDir, 'partials/topbar.ejs');
      const content = fs.readFileSync(topbarPath, 'utf8');

      assert.ok(content.includes('data-toggle="dropdown"'), 'Should use data-toggle');
    });

    // Test 33: Uses Bootstrap 4 spacing classes
    it('should use Bootstrap 4 ml-*/mr-* classes', function() {
      const topbarPath = path.join(viewsDir, 'partials/topbar.ejs');
      const content = fs.readFileSync(topbarPath, 'utf8');

      assert.ok(/\bml-[0-9]|\bmr-[0-9]/.test(content), 'Should use Bootstrap 4 spacing');
    });

    // Test 34: Health dashboard exists
    it('should have health dashboard view', function() {
      const healthPath = path.join(viewsDir, 'pages/health.ejs');
      assert.ok(fs.existsSync(healthPath), 'Health dashboard view should exist');
    });

    // Test 35: Health dashboard has autonomy panel
    it('should have large autonomy days display', function() {
      const healthPath = path.join(viewsDir, 'pages/health.ejs');
      const content = fs.readFileSync(healthPath, 'utf8');

      assert.ok(content.includes('display-1'), 'Should have display-1 class for large text');
      assert.ok(content.includes('autonomy-days'), 'Should have autonomy-days element');
    });

    // Test 36: Health dashboard has vitals strip
    it('should have full-width vitals strip', function() {
      const healthPath = path.join(viewsDir, 'pages/health.ejs');
      const content = fs.readFileSync(healthPath, 'utf8');

      assert.ok(content.includes('col-12'), 'Should have col-12 for vitals');
      assert.ok(content.includes('System Vitals'), 'Should have System Vitals label');
    });

    // Test 37: Health dashboard has latency chart
    it('should have latency chart', function() {
      const healthPath = path.join(viewsDir, 'pages/health.ejs');
      const content = fs.readFileSync(healthPath, 'utf8');

      assert.ok(content.includes('latencyChart'), 'Should have latency chart canvas');
      assert.ok(content.includes('Chart.js'), 'Should include Chart.js');
    });

    // Test 38: Health dashboard has SSE indicator
    it('should have SSE/polling mode indicator', function() {
      const healthPath = path.join(viewsDir, 'pages/health.ejs');
      const content = fs.readFileSync(healthPath, 'utf8');

      assert.ok(content.includes('update-mode'), 'Should have update mode indicator');
      assert.ok(content.includes('sse-status'), 'Should have SSE status element');
    });

    // Test 39: Topbar has IBKR indicator
    it('should have IBKR indicator in topbar', function() {
      const topbarPath = path.join(viewsDir, 'partials/topbar.ejs');
      const content = fs.readFileSync(topbarPath, 'utf8');

      assert.ok(content.includes('ibkr-indicator'), 'Should have IBKR indicator');
      assert.ok(content.includes('ibkrDropdown'), 'Should have IBKR dropdown');
    });

    // Test 40: Topbar has system health dropdown
    it('should have system health dropdown in topbar', function() {
      const topbarPath = path.join(viewsDir, 'partials/topbar.ejs');
      const content = fs.readFileSync(topbarPath, 'utf8');

      assert.ok(content.includes('healthDropdown'), 'Should have health dropdown');
      assert.ok(content.includes('health-indicator'), 'Should have health indicator');
    });

  });

  // ============================================
  // Client-side JavaScript Tests
  // ============================================

  describe('Client-side JavaScript', function() {

    const jsPath = path.join(__dirname, '../../public/js/health-dashboard.js');

    // Test 41: Health dashboard JS exists
    it('should have health dashboard JavaScript', function() {
      assert.ok(fs.existsSync(jsPath), 'health-dashboard.js should exist');
    });

    // Test 42: Has SSE connection handling
    it('should handle SSE connections', function() {
      const content = fs.readFileSync(jsPath, 'utf8');
      assert.ok(content.includes('EventSource'), 'Should use EventSource');
      assert.ok(content.includes('connectSSE'), 'Should have connectSSE function');
    });

    // Test 43: Has polling fallback
    it('should have polling fallback', function() {
      const content = fs.readFileSync(jsPath, 'utf8');
      assert.ok(content.includes('startPolling'), 'Should have startPolling function');
      assert.ok(content.includes('setInterval'), 'Should use setInterval for polling');
    });

    // Test 44: Has Chart.js initialization
    it('should initialize Chart.js', function() {
      const content = fs.readFileSync(jsPath, 'utf8');
      assert.ok(content.includes('new Chart'), 'Should create Chart instance');
      assert.ok(content.includes('initChart'), 'Should have initChart function');
    });

    // Test 45: Has stale data handling
    it('should handle stale data', function() {
      const content = fs.readFileSync(jsPath, 'utf8');
      assert.ok(content.includes('STALE_THRESHOLD'), 'Should have stale threshold');
      assert.ok(content.includes('setUpdated'), 'Should have setUpdated function');
    });

    // Test 46: Has status badge rendering
    it('should render status badges', function() {
      const content = fs.readFileSync(jsPath, 'utf8');
      assert.ok(content.includes('statusBadge'), 'Should have statusBadge function');
      assert.ok(content.includes('badge-success'), 'Should use success badge');
      assert.ok(content.includes('badge-warning'), 'Should use warning badge');
      assert.ok(content.includes('badge-danger'), 'Should use danger badge');
    });

    // Test 47: Updates all organs
    it('should update all organ panels', function() {
      const content = fs.readFileSync(jsPath, 'utf8');
      assert.ok(content.includes('updateIbkr'), 'Should have updateIbkr');
      assert.ok(content.includes('updateScheduler'), 'Should have updateScheduler');
      assert.ok(content.includes('updatePipeline'), 'Should have updatePipeline');
      assert.ok(content.includes('updateDatabase'), 'Should have updateDatabase');
      assert.ok(content.includes('updateTelegram'), 'Should have updateTelegram');
      assert.ok(content.includes('updateHealthchecks'), 'Should have updateHealthchecks');
      assert.ok(content.includes('updateAutonomy'), 'Should have updateAutonomy');
      assert.ok(content.includes('updateEventloop'), 'Should have updateEventloop');
    });

    // Test 48: Handles active issues
    it('should handle active issues alert', function() {
      const content = fs.readFileSync(jsPath, 'utf8');
      assert.ok(content.includes('updateActiveIssues'), 'Should have updateActiveIssues');
      assert.ok(content.includes('active-issues-alert'), 'Should reference alert element');
    });

  });

  // ============================================
  // Integration Tests
  // ============================================

  describe('Integration', function() {

    // Test 49: State store and health aggregator integration
    it('should read all health from state store correctly', function() {
      // Set comprehensive state
      stateStore.set(NAMESPACES.IBKR, 'connected', true);
      stateStore.set(NAMESPACES.IBKR, 'latencyMs', 50);
      stateStore.set(NAMESPACES.IBKR, 'disconnectsToday', 0);
      stateStore.set(NAMESPACES.IBKR, 'account', 'DU12345');
      stateStore.set(NAMESPACES.IBKR, 'marketDataType', 'REALTIME');
      stateStore.set(NAMESPACES.IBKR, 'farms', ['usfarm']);
      stateStore.set(NAMESPACES.IBKR, 'clockDrift', 15);
      stateStore.set(NAMESPACES.IBKR, 'reconnecting', false);
      stateStore.set(NAMESPACES.IBKR, 'updatedAt', Date.now());

      stateStore.set(NAMESPACES.SCHEDULER, 'running', true);
      stateStore.set(NAMESPACES.SCHEDULER, 'driftMs', 100);
      stateStore.set(NAMESPACES.SCHEDULER, 'skippedTicks', 0);
      stateStore.set(NAMESPACES.SCHEDULER, 'marketPhase', 'RTH');
      stateStore.set(NAMESPACES.SCHEDULER, 'lastTickAt', Date.now() - 1000);
      stateStore.set(NAMESPACES.SCHEDULER, 'nextTickAt', Date.now() + 1000);

      stateStore.set(NAMESPACES.PIPELINE, 'avgDurationMs', 45);
      stateStore.set(NAMESPACES.PIPELINE, 'errorsLast5Min', 0);
      stateStore.set(NAMESPACES.PIPELINE, 'evaluationsLast5Min', 250);
      stateStore.set(NAMESPACES.PIPELINE, 'signalsLast5Min', 12);

      stateStore.set('database', 'avgQueryMs', 8);
      stateStore.set('database', 'diskUsageMb', 120);
      stateStore.set('database', 'walMode', true);

      stateStore.set('telegram', 'connected', true);
      stateStore.set('telegram', 'failuresLast5Min', 0);
      stateStore.set('telegram', 'queueSize', 0);
      stateStore.set('telegram', 'messagesSentToday', 25);

      stateStore.set('healthchecks', 'configured', true);
      stateStore.set('healthchecks', 'missedChecks', 0);
      stateStore.set('healthchecks', 'lastPingAt', Date.now() - 30000);

      stateStore.set(NAMESPACES.AUTONOMY, 'daysSinceIntervention', 14);
      stateStore.set(NAMESPACES.AUTONOMY, 'tradeCount', 342);
      stateStore.set(NAMESPACES.AUTONOMY, 'errorCount', 5);
      stateStore.set(NAMESPACES.AUTONOMY, 'uptimeSeconds', 86400 * 14);

      stateStore.set('eventloop', 'lagMs', 3);

      stateStore.set(NAMESPACES.HEALTH, 'acceptingWork', true);
      stateStore.set(NAMESPACES.HEALTH, 'tradingMode', 'paper');

      const health = healthAggregator.getAllHealth();

      // Verify overall
      assert.strictEqual(health.overall, 'green');
      assert.strictEqual(health.acceptingWork, true);
      assert.strictEqual(health.mode, 'paper');

      // Verify IBKR
      assert.strictEqual(health.organs.ibkr.connected, true);
      assert.strictEqual(health.organs.ibkr.latencyMs, 50);
      assert.strictEqual(health.organs.ibkr.account, 'DU12345');

      // Verify scheduler
      assert.strictEqual(health.organs.scheduler.running, true);
      assert.strictEqual(health.organs.scheduler.marketPhase, 'RTH');

      // Verify autonomy
      assert.strictEqual(health.organs.autonomy.daysSinceIntervention, 14);
      assert.strictEqual(health.organs.autonomy.tradeCount, 342);

      // Verify no active issues
      assert.strictEqual(health.activeIssues.length, 0);
    });

    // Test 50: Routes file exists
    it('should have health routes file', function() {
      const routesPath = path.join(__dirname, '../../routes/health.js');
      assert.ok(fs.existsSync(routesPath), 'routes/health.js should exist');
    });

  });

});

/**
 * Get all EJS files in a directory recursively.
 */
function getAllEjsFiles(dir) {
  const files = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...getAllEjsFiles(fullPath));
    } else if (entry.name.endsWith('.ejs')) {
      files.push(fullPath);
    }
  }

  return files;
}
