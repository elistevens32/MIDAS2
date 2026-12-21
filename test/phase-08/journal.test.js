'use strict';

/**
 * Order Journal tests for Phase 8.
 *
 * Tests journaling before broker calls, in_flight flag, and idempotent replay.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const journal = require('../../src/orders/journal');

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
// journalBeforeSubmit
// ===========================================================================

test('journalBeforeSubmit creates entry with in_flight=1', () => {
  const result = journal.journalBeforeSubmit({ accountId: 'paper',
    clientOrderId: 'order-001',
    intent: {
      action: 'BUY',
      quantity: 100,
      symbol: 'SPY',
      orderType: 'LIMIT',
      limitPrice: 450.00
    }
  });

  assert.ok(result.journalId);
  assert.strictEqual(result.alreadyJournaled, false);
  assert.strictEqual(result.inFlight, true);
});

test('journalBeforeSubmit stores intent as JSON', () => {
  const intent = {
    action: 'BUY',
    quantity: 100,
    symbol: 'SPY'
  };

  journal.journalBeforeSubmit({ accountId: 'paper',
    clientOrderId: 'order-002',
    intent
  });

  const entry = journal.getEntry('order-002');
  assert.deepStrictEqual(entry.intent, intent);
});

test('journalBeforeSubmit is idempotent - same clientOrderId returns existing', () => {
  const intent = { action: 'BUY', quantity: 100 };

  const result1 = journal.journalBeforeSubmit({ accountId: 'paper',
    clientOrderId: 'order-003',
    intent
  });

  const result2 = journal.journalBeforeSubmit({ accountId: 'paper',
    clientOrderId: 'order-003',
    intent
  });

  assert.strictEqual(result1.journalId, result2.journalId);
  assert.strictEqual(result2.alreadyJournaled, true);
});

test('journalBeforeSubmit requires clientOrderId', () => {
  assert.throws(() => {
    journal.journalBeforeSubmit({ accountId: 'paper', intent: {} });
  }, /clientOrderId is required/);
});

test('journalBeforeSubmit requires intent', () => {
  assert.throws(() => {
    journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'test' });
  }, /intent is required/);
});

// ===========================================================================
// confirmOutcome
// ===========================================================================

test('confirmOutcome updates entry with outcome', () => {
  journal.journalBeforeSubmit({ accountId: 'paper',
    clientOrderId: 'order-004',
    intent: { action: 'BUY' }
  });

  journal.confirmOutcome({
    clientOrderId: 'order-004',
    outcome: 'submitted'
  });

  const entry = journal.getEntry('order-004');
  assert.strictEqual(entry.outcome, 'submitted');
  assert.strictEqual(entry.inFlight, true); // submitted is not terminal
});

test('confirmOutcome with terminal outcome sets in_flight=0', () => {
  journal.journalBeforeSubmit({ accountId: 'paper',
    clientOrderId: 'order-005',
    intent: { action: 'BUY' }
  });

  journal.confirmOutcome({
    clientOrderId: 'order-005',
    outcome: 'filled'
  });

  const entry = journal.getEntry('order-005');
  assert.strictEqual(entry.outcome, 'filled');
  assert.strictEqual(entry.inFlight, false);
});

test('confirmOutcome validates outcome values', () => {
  assert.throws(() => {
    journal.confirmOutcome({
      clientOrderId: 'order-006',
      outcome: 'invalid'
    });
  }, /Invalid outcome/);
});

test('confirmOutcome creates entry if missing (account taken from the order row)', () => {
  db.run(`INSERT INTO strategy_instances (account_id, id, strategy_name, symbols, timeframes, category, params, enabled, created_at)
          VALUES ('paper', 'orphan-inst', 's', '[]', '[]', 'dayTrade', '{}', 0, 1)`);
  db.run(`INSERT INTO orders (account_id, id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, last_updated)
          VALUES ('paper', 'order-orphan', 'order-orphan', 'orphan-inst', 'SPY', 756733, 'BUY', 1, 'MKT', 'DAY', 'submitted', 1)`);
  journal.confirmOutcome({
    clientOrderId: 'order-orphan',
    outcome: 'filled'
  });

  const entry = journal.getEntry('order-orphan');
  assert.ok(entry);
  assert.strictEqual(entry.outcome, 'filled');
});

test('confirmOutcome without journal entry or order row writes nothing', () => {
  const result = journal.confirmOutcome({
    clientOrderId: 'order-unknown',
    outcome: 'filled'
  });
  assert.strictEqual(result.created, false);
  assert.strictEqual(result.reason, 'unknown_account');
  assert.strictEqual(journal.getEntry('order-unknown'), null);
});

// ===========================================================================
// getEntry
// ===========================================================================

test('getEntry returns null for non-existent entry', () => {
  const entry = journal.getEntry('non-existent');
  assert.strictEqual(entry, null);
});

test('getEntry parses intent JSON', () => {
  const intent = { action: 'SELL', quantity: 50, symbol: 'QQQ' };

  journal.journalBeforeSubmit({ accountId: 'paper',
    clientOrderId: 'order-007',
    intent
  });

  const entry = journal.getEntry('order-007');
  assert.deepStrictEqual(entry.intent, intent);
});

// ===========================================================================
// In-flight queries
// ===========================================================================

test('getInFlight returns only in-flight entries', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'inflight-1', intent: {} });
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'inflight-2', intent: {} });
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'completed', intent: {} });

  journal.confirmOutcome({ clientOrderId: 'completed', outcome: 'filled' });

  const inFlight = journal.getInFlight();

  assert.strictEqual(inFlight.length, 2);
  assert.ok(inFlight.some(e => e.client_order_id === 'inflight-1'));
  assert.ok(inFlight.some(e => e.client_order_id === 'inflight-2'));
});

test('getInFlightCount returns correct count', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'count-1', intent: {} });
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'count-2', intent: {} });
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'count-3', intent: {} });

  assert.strictEqual(journal.getInFlightCount(), 3);

  journal.confirmOutcome({ clientOrderId: 'count-1', outcome: 'rejected' });

  assert.strictEqual(journal.getInFlightCount(), 2);
});

test('isInFlight returns correct status', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'check-1', intent: {} });

  assert.strictEqual(journal.isInFlight('check-1'), true);

  journal.confirmOutcome({ clientOrderId: 'check-1', outcome: 'filled' });

  assert.strictEqual(journal.isInFlight('check-1'), false);
});

test('isInFlight returns false for non-existent entry', () => {
  assert.strictEqual(journal.isInFlight('no-such-order'), false);
});

// ===========================================================================
// Replay Idempotency
// ===========================================================================

test('replay: journaling same order twice has no effect', () => {
  const intent = { action: 'BUY', quantity: 100 };

  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'replay-1', intent });
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'replay-1', intent });

  const entry = journal.getEntry('replay-1');
  assert.strictEqual(entry.inFlight, true);

  // Confirm once
  journal.confirmOutcome({ clientOrderId: 'replay-1', outcome: 'filled' });

  // Try to re-journal - should return existing completed entry
  const result = journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'replay-1', intent });

  assert.strictEqual(result.alreadyJournaled, true);
  assert.strictEqual(result.inFlight, false);
  assert.strictEqual(result.outcome, 'filled');
});

test('replay: confirming same outcome twice is safe', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'replay-2', intent: {} });

  journal.confirmOutcome({ clientOrderId: 'replay-2', outcome: 'submitted' });
  journal.confirmOutcome({ clientOrderId: 'replay-2', outcome: 'filled' });

  const entry = journal.getEntry('replay-2');
  assert.strictEqual(entry.outcome, 'filled');
  assert.strictEqual(entry.inFlight, false);
});

// ===========================================================================
// Purge Old Entries
// ===========================================================================

test('purgeOld removes old completed entries', () => {
  // Create old entry
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'old-1', intent: {} });
  journal.confirmOutcome({ clientOrderId: 'old-1', outcome: 'filled' });

  // Advance time past retention
  clock.advanceTestTime(100 * 24 * 60 * 60 * 1000); // 100 days

  const result = journal.purgeOld({ retentionDays: 90 });

  assert.strictEqual(result.purged, 1);
  assert.strictEqual(journal.getEntry('old-1'), null);
});

test('purgeOld NEVER removes in-flight entries regardless of age', () => {
  // Create old in-flight entry
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'inflight-old', intent: {} });

  // Advance time way past retention
  clock.advanceTestTime(365 * 24 * 60 * 60 * 1000); // 1 year

  const result = journal.purgeOld({ retentionDays: 90 });

  // Should not be purged
  assert.strictEqual(result.purged, 0);
  const entry = journal.getEntry('inflight-old');
  assert.ok(entry);
  assert.strictEqual(entry.inFlight, true);
});

test('purgeOld preserves recent completed entries', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'recent-1', intent: {} });
  journal.confirmOutcome({ clientOrderId: 'recent-1', outcome: 'filled' });

  // Small time advance
  clock.advanceTestTime(10 * 24 * 60 * 60 * 1000); // 10 days

  const result = journal.purgeOld({ retentionDays: 90 });

  assert.strictEqual(result.purged, 0);
  assert.ok(journal.getEntry('recent-1'));
});

// ===========================================================================
// Unknown/Ambiguous Entries (Crash Recovery)
// ===========================================================================

test('markUnknown marks in-flight entry as unknown', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'unknown-1', intent: {} });

  const result = journal.markUnknown({
    clientOrderId: 'unknown-1',
    detail: 'Crashed during submission'
  });

  assert.strictEqual(result.found, true);
  assert.strictEqual(result.markedUnknown, true);

  const entry = journal.getEntry('unknown-1');
  assert.strictEqual(entry.outcome, 'unknown');
  assert.strictEqual(entry.inFlight, true); // Still in-flight until resolved
  assert.ok(entry.intent._recoveryDetail);
});

test('markUnknown does nothing for non-existent entry', () => {
  const result = journal.markUnknown({
    clientOrderId: 'no-such',
    detail: 'Test'
  });

  assert.strictEqual(result.found, false);
});

test('markUnknown does nothing for already resolved entry', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'resolved-1', intent: {} });
  journal.confirmOutcome({ clientOrderId: 'resolved-1', outcome: 'filled' });

  const result = journal.markUnknown({
    clientOrderId: 'resolved-1',
    detail: 'Test'
  });

  assert.strictEqual(result.found, true);
  assert.strictEqual(result.alreadyResolved, true);
});

test('resolveUnknown resolves ambiguous entry', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'resolve-1', intent: {} });
  journal.markUnknown({ clientOrderId: 'resolve-1', detail: 'Crash' });

  const result = journal.resolveUnknown({
    clientOrderId: 'resolve-1',
    outcome: 'filled',
    resolvedBy: 'operator:john'
  });

  assert.strictEqual(result.resolved, true);

  const entry = journal.getEntry('resolve-1');
  assert.strictEqual(entry.outcome, 'filled');
  assert.strictEqual(entry.inFlight, false);
  assert.ok(entry.intent._resolvedBy);
});

test('resolveUnknown requires terminal outcome', () => {
  assert.throws(() => {
    journal.resolveUnknown({
      clientOrderId: 'test',
      outcome: 'submitted',
      resolvedBy: 'operator'
    });
  }, /terminal/);
});

// ===========================================================================
// Statistics
// ===========================================================================

test('getStats returns correct statistics', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'stat-1', intent: {} });
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'stat-2', intent: {} });
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'stat-3', intent: {} });
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'stat-4', intent: {} });

  journal.confirmOutcome({ clientOrderId: 'stat-1', outcome: 'filled' });
  journal.confirmOutcome({ clientOrderId: 'stat-2', outcome: 'filled' });
  journal.confirmOutcome({ clientOrderId: 'stat-3', outcome: 'rejected' });
  journal.markUnknown({ clientOrderId: 'stat-4', detail: 'Test' });

  const stats = journal.getStats();

  assert.strictEqual(stats.total, 4);
  assert.strictEqual(stats.inFlight, 1); // stat-4 with unknown
  assert.strictEqual(stats.unknown, 1);
  assert.strictEqual(stats.byOutcome.filled, 2);
  assert.strictEqual(stats.byOutcome.rejected, 1);
  assert.strictEqual(stats.byOutcome.unknown, 1);
});

// ===========================================================================
// Recent Entries
// ===========================================================================

test('getRecent returns entries in descending order', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'recent-a', intent: {} });
  clock.advanceTestTime(1000);
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'recent-b', intent: {} });
  clock.advanceTestTime(1000);
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'recent-c', intent: {} });

  const recent = journal.getRecent({ limit: 10 });

  assert.strictEqual(recent.length, 3);
  assert.strictEqual(recent[0].client_order_id, 'recent-c');
  assert.strictEqual(recent[2].client_order_id, 'recent-a');
});

test('getRecent with inFlightOnly filters correctly', () => {
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'filter-1', intent: {} });
  journal.journalBeforeSubmit({ accountId: 'paper', clientOrderId: 'filter-2', intent: {} });
  journal.confirmOutcome({ clientOrderId: 'filter-1', outcome: 'filled' });

  const inFlightOnly = journal.getRecent({ inFlightOnly: true });

  assert.strictEqual(inFlightOnly.length, 1);
  assert.strictEqual(inFlightOnly[0].client_order_id, 'filter-2');
});

// ===========================================================================
// Persistence
// ===========================================================================

test('journal entries persist across db reconnect', () => {
  journal.journalBeforeSubmit({ accountId: 'paper',
    clientOrderId: 'persist-1',
    intent: { action: 'BUY', quantity: 100 }
  });

  const dbPath = testDbPath;
  db.closeDb();
  db.initDb({ path: dbPath, walMode: true });

  const entry = journal.getEntry('persist-1');
  assert.ok(entry);
  assert.strictEqual(entry.inFlight, true);
  assert.strictEqual(entry.intent.action, 'BUY');
});

// ===========================================================================
// Run tests
// ===========================================================================

async function runTests() {
  console.log('\n=== Order Journal Tests (Phase 8) ===\n');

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
