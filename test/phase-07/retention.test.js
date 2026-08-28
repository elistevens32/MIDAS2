'use strict';

/**
 * Retention Policy Tests - Phase 7
 *
 * CRITICAL: A purge that would break any instance's warm-up is REFUSED.
 * Bars for symbols no longer in config are REPORTED, not auto-removed.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const barStore = require('../../src/data/bar-store');
const retention = require('../../src/data/retention');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-retention.db');

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();
  db.initDb({ path: TEST_DB_PATH });
  db.exec(`
    CREATE TABLE IF NOT EXISTS bars (
      id INTEGER PRIMARY KEY,
      symbol TEXT NOT NULL,
      con_id INTEGER NOT NULL,
      timeframe TEXT NOT NULL,
      open_time INTEGER NOT NULL,
      open_cents INTEGER NOT NULL,
      high_cents INTEGER NOT NULL,
      low_cents INTEGER NOT NULL,
      close_cents INTEGER NOT NULL,
      volume REAL NOT NULL,
      vwap_cents INTEGER,
      bar_count INTEGER,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      consumed_at INTEGER,
      UNIQUE(symbol, timeframe, open_time)
    );
    CREATE INDEX IF NOT EXISTS idx_bars_symbol_tf_time ON bars(symbol, timeframe, open_time);
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY,
      type TEXT NOT NULL,
      source TEXT NOT NULL,
      detail TEXT,
      created_at INTEGER NOT NULL
    );
  `);
  barStore.reset();
  retention.reset();
}

function cleanup() {
  db.closeDb();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
  clock.resetToLive();
}

function teardown() {
  cleanup();
}

function makeTime(daysAgo, hour = 12, minute = 0) {
  const date = new Date(Date.UTC(2024, 0, 15 - daysAgo, hour, minute, 0));
  return date.getTime();
}

function insertBar(symbol, timeframe, openTime) {
  db.run(`
    INSERT INTO bars (symbol, con_id, timeframe, open_time, open_cents, high_cents, low_cents, close_cents, volume, source, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [symbol, 12345, timeframe, openTime, 100, 101, 99, 100, 1000, 'live', openTime]);
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// CRITICAL: Warm-up Protection Tests
// ============================================================================

test('WARM-UP PROTECTION: refuses purge that would break instance requirement', () => {
  // Set clock to "now"
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  // Register an instance that needs 500 bars (about 8.3 hours of 1m bars)
  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 500
  });

  // Insert bars for AAPL going back 2 days (2880 minutes = plenty of bars)
  const twodays = 2 * 24 * 60; // 2880 minutes
  for (let i = 0; i < twodays; i++) {
    const openTime = now - (i * 60 * 1000);
    insertBar('AAPL', '1m', openTime);
  }

  // Use 6 hour retention (360 minutes)
  // 500-bar warmup = 500 minutes = 8.3 hours
  // 6 hour retention = 360 minutes cutoff
  // Bars older than 6 hours would include some needed for warmup
  // So cutoff (6h ago = 360 min) < warmup window (500 min) -> should refuse
  retention.init({
    retention: { '1m': 0.25 } // 6 hours = 0.25 days
  });

  const result = retention.purgeBars({ timeframe: '1m' });

  // Should refuse to purge AAPL because 6-hour retention would delete warmup bars
  assert.ok(result.symbolsRefused.length > 0, 'Should refuse at least one symbol');
  assert.ok(result.symbolsRefused.some(r => r.symbol === 'AAPL'), 'Should refuse AAPL');
});

test('WARM-UP PROTECTION: allows purge that preserves warm-up bars', () => {
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  // Register instance needing only 60 bars (1 hour)
  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 60
  });

  // Insert bars going back 60 days
  const dayMs = 24 * 60 * 60 * 1000;
  for (let d = 0; d < 60; d++) {
    insertBar('AAPL', '1m', now - (d * dayMs));
  }

  // Purge with 30-day retention (should keep recent bars including warm-up)
  retention.init({
    retention: { '1m': 30 }
  });

  const result = retention.purgeBars({ timeframe: '1m' });

  // Should NOT refuse AAPL (warm-up is within 30 days)
  assert.strictEqual(result.symbolsRefused.length, 0, 'Should not refuse any symbols');
  assert.ok(result.barsDeleted > 0, 'Should delete old bars');
});

test('WARM-UP PROTECTION: checkPurgeImpact reports affected instances', () => {
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 500
  });

  retention.registerRequirement({
    instanceId: 'strategy-2',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 1000
  });

  // Cutoff that would break strategy-2 but not strategy-1
  const cutoffTime = now - (700 * 60 * 1000); // 700 minutes ago

  const impact = retention.checkPurgeImpact({
    symbol: 'AAPL',
    timeframe: '1m',
    cutoffTime
  });

  assert.strictEqual(impact.wouldBreakRequirements, true);
  assert.strictEqual(impact.affectedInstances.length, 1);
  assert.strictEqual(impact.affectedInstances[0].instanceId, 'strategy-2');
});

// ============================================================================
// Orphaned Symbol Tests
// ============================================================================

test('ORPHANED: reports symbols no longer in config', () => {
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  // Insert bars for AAPL and ORPHAN
  const dayMs = 24 * 60 * 60 * 1000;
  insertBar('AAPL', '1m', now - (35 * dayMs)); // 35 days old
  insertBar('ORPHAN', '1m', now - (35 * dayMs)); // 35 days old

  // Only register AAPL
  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 60
  });

  retention.init({
    retention: { '1m': 30 }
  });

  const result = retention.purgeBars({ timeframe: '1m' });

  // ORPHAN should be reported as no longer needed
  assert.ok(result.symbolsNoLongerNeeded.includes('ORPHAN'), 'Should report ORPHAN');
  // But NOT auto-deleted
  const orphanBars = db.query('SELECT * FROM bars WHERE symbol = ?', ['ORPHAN']);
  assert.ok(orphanBars.length > 0, 'ORPHAN bars should still exist');
});

test('ORPHANED: sends alert for orphaned symbols', () => {
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  const dayMs = 24 * 60 * 60 * 1000;
  insertBar('ORPHAN', '1m', now - (35 * dayMs));

  let alertSent = false;
  retention.init({
    retention: { '1m': 30 },
    sendAlert: ({ severity, alertKey, message }) => {
      alertSent = true;
      assert.strictEqual(severity, 'info');
      assert.ok(alertKey.includes('orphaned'));
      assert.ok(message.includes('ORPHANED BAR DATA'));
    }
  });

  retention.purgeBars({ timeframe: '1m' });

  assert.strictEqual(alertSent, true);
});

// ============================================================================
// Force Delete Orphaned Tests
// ============================================================================

test('forceDeleteOrphaned: removes orphaned bars', () => {
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  insertBar('ORPHAN', '1m', now - 1000);

  // No requirements for ORPHAN

  const result = retention.forceDeleteOrphaned({
    symbols: ['ORPHAN'],
    reason: 'Manual cleanup'
  });

  assert.ok(result.deleted > 0);
  const remaining = db.query('SELECT * FROM bars WHERE symbol = ?', ['ORPHAN']);
  assert.strictEqual(remaining.length, 0);
});

test('forceDeleteOrphaned: skips symbols with requirements', () => {
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  insertBar('ACTIVE', '1m', now - 1000);

  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'ACTIVE',
    timeframe: '1m',
    warmupBars: 60
  });

  const result = retention.forceDeleteOrphaned({
    symbols: ['ACTIVE'],
    reason: 'Attempted cleanup'
  });

  assert.strictEqual(result.deleted, 0, 'Should not delete active symbol');
  const remaining = db.query('SELECT * FROM bars WHERE symbol = ?', ['ACTIVE']);
  assert.ok(remaining.length > 0);
});

// ============================================================================
// Requirement Management Tests
// ============================================================================

test('registerRequirement: adds new requirement', () => {
  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 500
  });

  const status = retention.getStatus();
  assert.strictEqual(status.requirements, 1);
});

test('registerRequirement: updates existing requirement', () => {
  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 500
  });

  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 1000 // Updated
  });

  const status = retention.getStatus();
  assert.strictEqual(status.requirements, 1, 'Should not duplicate');
});

test('unregisterInstance: removes all requirements for instance', () => {
  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 500
  });

  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'GOOG',
    timeframe: '1m',
    warmupBars: 500
  });

  retention.unregisterInstance('strategy-1');

  const status = retention.getStatus();
  assert.strictEqual(status.requirements, 0);
});

// ============================================================================
// Purge All Tests
// ============================================================================

test('purgeAll: processes all timeframes', () => {
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  const dayMs = 24 * 60 * 60 * 1000;

  // Insert old bars for multiple timeframes
  insertBar('AAPL', '1m', now - (40 * dayMs));
  insertBar('AAPL', '5m', now - (100 * dayMs));
  insertBar('AAPL', '1h', now - (400 * dayMs));

  // Register requirement for AAPL
  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 60
  });

  const result = retention.purgeAll();

  assert.ok(result.timeframes['1m']);
  assert.ok(result.timeframes['5m']);
  assert.ok(result.timeframes['1h']);
});

// ============================================================================
// Estimation Tests
// ============================================================================

test('estimatePurge: estimates without executing', () => {
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  const dayMs = 24 * 60 * 60 * 1000;
  for (let i = 0; i < 10; i++) {
    insertBar('AAPL', '1m', now - ((35 + i) * dayMs));
  }

  retention.init({ retention: { '1m': 30 } });

  const estimate = retention.estimatePurge('1m');

  assert.ok(estimate.totalBars > 0);
  assert.ok(estimate.symbolBreakdown.length > 0);

  // Bars should still exist
  const remaining = db.query('SELECT COUNT(*) as count FROM bars');
  assert.ok(remaining[0].count > 0);
});

// ============================================================================
// Status Tests
// ============================================================================

test('getStatus: returns comprehensive status', () => {
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  retention.registerRequirement({
    instanceId: 'strategy-1',
    symbol: 'AAPL',
    timeframe: '1m',
    warmupBars: 500
  });

  retention.registerRequirement({
    instanceId: 'strategy-2',
    symbol: 'GOOG',
    timeframe: '1m',
    warmupBars: 300
  });

  const status = retention.getStatus();

  assert.strictEqual(status.requirements, 2);
  assert.strictEqual(status.symbols, 2);
  assert.ok(status.retention);
  assert.ok(status.cutoffs);
});

test('getCutoffTime: calculates correct cutoff', () => {
  const now = Date.UTC(2024, 0, 15, 12, 0, 0);
  clock.setTestTime(now);

  retention.init({
    retention: { '1m': 30 }
  });

  const cutoff = retention.getCutoffTime('1m');
  const expectedCutoff = now - (30 * 24 * 60 * 60 * 1000);

  assert.strictEqual(cutoff, expectedCutoff);
});

// ============================================================================
// Default Retention Tests
// ============================================================================

test('DEFAULT_RETENTION: has correct values', () => {
  assert.strictEqual(retention.DEFAULT_RETENTION['1m'], 30);
  assert.strictEqual(retention.DEFAULT_RETENTION['5m'], 90);
  assert.strictEqual(retention.DEFAULT_RETENTION['15m'], 180);
  assert.strictEqual(retention.DEFAULT_RETENTION['30m'], 365);
  assert.strictEqual(retention.DEFAULT_RETENTION['1h'], 365);
  assert.strictEqual(retention.DEFAULT_RETENTION['1d'], 730);
});

// ============================================================================
// Test runner
// ============================================================================

async function runTests() {
  console.log('\n=== Retention Policy Tests (Phase 7) ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    setup();
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
      if (err.stack) {
        const lines = err.stack.split('\n').slice(1, 3);
        lines.forEach(l => console.log(`    ${l.trim()}`));
      }
      failed++;
    } finally {
      teardown();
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
