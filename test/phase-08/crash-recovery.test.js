'use strict';

/**
 * Crash Recovery tests for Phase 8.
 *
 * Tests orphan detection and alert raising.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const journal = require('../../src/orders/journal');
const crashRecovery = require('../../src/safety/crash-recovery');

const migrationsDir = path.join(__dirname, '../../migrations');

let testDbPath;
let testDbDir;

function setup() {
  testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-test-'));
  testDbPath = path.join(testDbDir, 'test.db');

  db.resetDb();
  db.initDb({ path: testDbPath, walMode: true });
  migrations.migrateUp(migrationsDir);
  clock.setTestTime(1700000000000);
}

function cleanup() {
  db.closeDb();
  clock.resetToLive();
  if (testDbDir && fs.existsSync(testDbDir)) {
    fs.rmSync(testDbDir, { recursive: true, force: true });
  }
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ===========================================================================
// Clean Recovery
// ===========================================================================

test('performRecovery returns clean when no orphans', () => {
  const result = crashRecovery.performRecovery();

  assert.strictEqual(result.outcome, crashRecovery.RECOVERY_OUTCOMES.CLEAN);
  assert.strictEqual(result.orphansFound, 0);
  assert.deepStrictEqual(result.orphans, []);
});

test('clean recovery logs event', () => {
  crashRecovery.performRecovery();

  const lastRecovery = crashRecovery.getLastRecovery();
  assert.ok(lastRecovery);
  assert.strictEqual(lastRecovery.detail.type, 'recovery_clean');
});

// ===========================================================================
// Orphan Detection
// ===========================================================================

test('performRecovery detects seeded orphan', () => {
  // Seed an orphan (simulating crash during order submission)
  crashRecovery.seedTestOrphan({
    clientOrderId: 'orphan-001',
    intent: {
      action: 'BUY',
      quantity: 100,
      symbol: 'SPY'
    }
  });

  const result = crashRecovery.performRecovery();

  assert.strictEqual(result.outcome, crashRecovery.RECOVERY_OUTCOMES.ORPHANS_FOUND);
  assert.strictEqual(result.orphansFound, 1);
  assert.strictEqual(result.orphans[0].clientOrderId, 'orphan-001');
});

test('performRecovery marks orphans as unknown', () => {
  crashRecovery.seedTestOrphan({
    clientOrderId: 'orphan-002',
    intent: { action: 'BUY' }
  });

  crashRecovery.performRecovery();

  const entry = journal.getEntry('orphan-002');
  assert.strictEqual(entry.outcome, 'unknown');
  assert.ok(entry.intent._recoveryDetail);
});

test('performRecovery raises alert for each orphan', () => {
  crashRecovery.seedTestOrphan({
    clientOrderId: 'orphan-003',
    intent: { action: 'BUY' }
  });

  crashRecovery.performRecovery();

  // Check outbox for alert
  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = ?
  `, ['orphan:orphan-003']);

  assert.ok(alert);
  assert.strictEqual(alert.severity, 'warning');
  assert.ok(alert.message.includes('ORPHANED ORDER'));
});

test('orphan alert message includes what to do', () => {
  crashRecovery.seedTestOrphan({
    clientOrderId: 'orphan-004',
    intent: { action: 'SELL', quantity: 50 }
  });

  crashRecovery.performRecovery();

  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = ?
  `, ['orphan:orphan-004']);

  assert.ok(alert.message.includes('WHAT HAPPENED'));
  assert.ok(alert.message.includes('WHAT TO DO'));
  assert.ok(alert.message.includes('RUNBOOK'));
});

test('performRecovery handles multiple orphans', () => {
  crashRecovery.seedTestOrphan({ clientOrderId: 'multi-1', intent: {} });
  crashRecovery.seedTestOrphan({ clientOrderId: 'multi-2', intent: {} });
  crashRecovery.seedTestOrphan({ clientOrderId: 'multi-3', intent: {} });

  const result = crashRecovery.performRecovery();

  assert.strictEqual(result.orphansFound, 3);

  // Check all alerts raised
  const alerts = db.query(
    "SELECT * FROM outbox WHERE alert_key LIKE 'orphan:%'"
  );
  assert.strictEqual(alerts.length, 3);
});

// ===========================================================================
// Recovery History
// ===========================================================================

test('getRecoveryHistory returns past recoveries', () => {
  crashRecovery.performRecovery(); // Clean

  clock.advanceTestTime(1000);

  crashRecovery.seedTestOrphan({ clientOrderId: 'hist-1', intent: {} });
  crashRecovery.performRecovery(); // With orphan

  const history = crashRecovery.getRecoveryHistory();

  assert.strictEqual(history.length, 2);
  assert.strictEqual(history[0].detail.type, 'recovery_orphans_found');
  assert.strictEqual(history[1].detail.type, 'recovery_clean');
});

test('getLastRecovery returns most recent', () => {
  crashRecovery.performRecovery();
  clock.advanceTestTime(1000);
  crashRecovery.seedTestOrphan({ clientOrderId: 'last-1', intent: {} });
  crashRecovery.performRecovery();

  const last = crashRecovery.getLastRecovery();

  assert.strictEqual(last.detail.type, 'recovery_orphans_found');
  assert.strictEqual(last.detail.orphanCount, 1);
});

test('getLastRecovery returns null when no recoveries', () => {
  const last = crashRecovery.getLastRecovery();
  assert.strictEqual(last, null);
});

// ===========================================================================
// Orphan Status
// ===========================================================================

test('getOrphanStatus shows unresolved orphans', () => {
  crashRecovery.seedTestOrphan({ clientOrderId: 'status-1', intent: {} });
  crashRecovery.performRecovery();

  const status = crashRecovery.getOrphanStatus();

  assert.strictEqual(status.hasUnresolved, true);
  assert.strictEqual(status.count, 1);
});

test('getOrphanStatus empty after resolution', () => {
  crashRecovery.seedTestOrphan({ clientOrderId: 'resolve-1', intent: {} });
  crashRecovery.performRecovery();

  // Resolve the orphan
  journal.resolveUnknown({
    clientOrderId: 'resolve-1',
    outcome: 'filled',
    resolvedBy: 'operator:test'
  });

  const status = crashRecovery.getOrphanStatus();

  assert.strictEqual(status.hasUnresolved, false);
  assert.strictEqual(status.count, 0);
});

// ===========================================================================
// Status
// ===========================================================================

test('getStatus returns comprehensive status', () => {
  crashRecovery.seedTestOrphan({ clientOrderId: 'comp-1', intent: {} });
  crashRecovery.performRecovery();

  const status = crashRecovery.getStatus();

  assert.ok(status.lastRecovery);
  assert.strictEqual(status.lastRecovery.orphansFound, 1);
  assert.strictEqual(status.unresolvedOrphans.count, 1);
});

// ===========================================================================
// Already resolved entries are not re-orphaned
// ===========================================================================

test('completed journal entries are not detected as orphans', () => {
  // Create a completed entry
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'completed-1', intent: {} });
  journal.confirmOutcome({ clientOrderId: 'completed-1', outcome: 'filled' });

  // Also seed a real orphan
  crashRecovery.seedTestOrphan({ clientOrderId: 'real-orphan', intent: {} });

  const result = crashRecovery.performRecovery();

  // Should only find the real orphan
  assert.strictEqual(result.orphansFound, 1);
  assert.strictEqual(result.orphans[0].clientOrderId, 'real-orphan');
});

// ===========================================================================
// Age calculation
// ===========================================================================

test('orphan age is calculated correctly', () => {
  crashRecovery.seedTestOrphan({ clientOrderId: 'age-1', intent: {} });

  // Simulate time passing (crash)
  clock.advanceTestTime(5 * 60 * 1000); // 5 minutes

  const result = crashRecovery.performRecovery();

  assert.ok(result.orphans[0].ageMs >= 5 * 60 * 1000);
});

// ===========================================================================
// Run tests
// ===========================================================================

async function runTests() {
  console.log('\n=== Crash Recovery Tests (Phase 8) ===\n');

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
        console.log(`    ${err.stack.split('\n').slice(1, 3).join('\n    ')}`);
      }
      failed++;
    } finally {
      cleanup();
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
