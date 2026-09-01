'use strict';

/**
 * Instance Live Guard Tests - Phase 5
 *
 * Tests per-instance verification at arm time.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const liveGuard = require('../../src/safety/live-guard');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-live-guard.db');

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();

  db.initDb({ path: TEST_DB_PATH });

  // Create required tables
  db.exec(`
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      gateway_host TEXT,
      gateway_port INTEGER,
      client_id INTEGER,
      enabled INTEGER NOT NULL DEFAULT 0,
      display_name TEXT NOT NULL,
      accent_colour TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      source TEXT NOT NULL,
      detail TEXT,
      created_at INTEGER NOT NULL
    );
  `);

  const now = Date.now();

  // Paper account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['DU1234567', 'paper', '127.0.0.1', 4002, 1, 1, 'Paper Trading', '#4CAF50', now]);

  // Test account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['TEST001', 'test', null, null, null, 1, 'Test Account', '#9E9E9E', now]);

  accountRegistry.invalidateCache();
  liveGuard.reset();
}

function cleanup() {
  liveGuard.reset();
  db.closeDb();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// VERIFICATION TESTS
// ============================================================================

test('verifyInstanceAccount: requires instance', async () => {
  await assert.rejects(
    async () => liveGuard.verifyInstanceAccount(null, {}),
    /Instance is required/
  );
});

test('verifyInstanceAccount: requires instance ID', async () => {
  await assert.rejects(
    async () => liveGuard.verifyInstanceAccount({}, {}),
    /Instance ID is required/
  );
});

test('verifyInstanceAccount: requires accountId', async () => {
  await assert.rejects(
    async () => liveGuard.verifyInstanceAccount({ id: 'inst-001' }, {}),
    /has no declared accountId/
  );
});

test('verifyInstanceAccount: requires adapter', async () => {
  await assert.rejects(
    async () => liveGuard.verifyInstanceAccount({ id: 'inst-001', accountId: 'DU1234567' }, null),
    /Adapter is required/
  );
});

test('verifyInstanceAccount: validates account exists', async () => {
  await assert.rejects(
    async () => liveGuard.verifyInstanceAccount(
      { id: 'inst-001', accountId: 'NONEXISTENT' },
      { accountId: 'NONEXISTENT', accountType: 'paper' }
    ),
    /not found/
  );
});

test('verifyInstanceAccount: passes for matching paper account', async () => {
  const instance = { id: 'inst-001', accountId: 'DU1234567' };
  const adapter = { accountId: 'DU1234567', accountType: 'paper', port: 4002 };

  const result = await liveGuard.verifyInstanceAccount(instance, adapter);

  assert.strictEqual(result.verified, true);
  assert.strictEqual(result.checks.accountIdMatch.passed, true);
  assert.strictEqual(result.checks.typeMatch.passed, true);
});

test('verifyInstanceAccount: passes for test account', async () => {
  const instance = { id: 'inst-002', accountId: 'TEST001' };
  const adapter = { accountId: 'TEST001', accountType: 'test' };

  const result = await liveGuard.verifyInstanceAccount(instance, adapter);

  assert.strictEqual(result.verified, true);
});

test('verifyInstanceAccount: fails for account ID mismatch', async () => {
  const instance = { id: 'inst-003', accountId: 'DU1234567' };
  const adapter = { accountId: 'TEST001', accountType: 'test' };

  await assert.rejects(
    async () => liveGuard.verifyInstanceAccount(instance, adapter),
    /REFUSED TO ARM/
  );
});

test('verifyInstanceAccount: fails for type mismatch', async () => {
  const instance = { id: 'inst-004', accountId: 'DU1234567' };
  const adapter = { accountId: 'DU1234567', accountType: 'live' }; // Wrong type

  await assert.rejects(
    async () => liveGuard.verifyInstanceAccount(instance, adapter),
    /REFUSED TO ARM/
  );
});

test('verifyInstanceAccount: tracks verification in stats', async () => {
  liveGuard.reset();

  const instance = { id: 'inst-005', accountId: 'DU1234567' };
  const adapter = { accountId: 'DU1234567', accountType: 'paper', port: 4002 };

  await liveGuard.verifyInstanceAccount(instance, adapter);

  const stats = liveGuard.getStats();
  assert.strictEqual(stats.verificationsPassed, 1);
  assert.strictEqual(stats.instancesArmed, 1);
});

test('verifyInstanceAccount: logs to events table', async () => {
  const instance = { id: 'inst-006', accountId: 'DU1234567' };
  const adapter = { accountId: 'DU1234567', accountType: 'paper', port: 4002 };

  await liveGuard.verifyInstanceAccount(instance, adapter);

  const events = db.query(
    "SELECT * FROM events WHERE type = 'live_guard_passed'"
  );

  assert.ok(events.length >= 1);
});

// ============================================================================
// PROMOTABLE TESTS
// ============================================================================

test('checkPromotable: requires instance', () => {
  const result = liveGuard.checkPromotable(null);
  assert.strictEqual(result.allowed, false);
});

test('checkPromotable: blocks when promotable is false', () => {
  const result = liveGuard.checkPromotable({ id: 'inst-007', promotable: false });
  assert.strictEqual(result.allowed, false);
  assert.ok(result.reason.includes('blocked unconditionally'));
});

test('checkPromotable: allows when promotable is true', () => {
  const result = liveGuard.checkPromotable({ id: 'inst-008', promotable: true });
  assert.strictEqual(result.allowed, true);
});

test('checkPromotable: allows when promotable is undefined', () => {
  const result = liveGuard.checkPromotable({ id: 'inst-009' });
  assert.strictEqual(result.allowed, true);
});

// ============================================================================
// PROMOTION ELIGIBILITY TESTS
// ============================================================================

test('verifyPromotionEligibility: not eligible when promotable is false', () => {
  const result = liveGuard.verifyPromotionEligibility(
    { id: 'inst-010', promotable: false },
    {}
  );

  assert.strictEqual(result.eligible, false);
  assert.strictEqual(result.checks.promotable.passed, false);
});

test('verifyPromotionEligibility: eligible when promotable is true', () => {
  const result = liveGuard.verifyPromotionEligibility(
    { id: 'inst-011', promotable: true },
    {}
  );

  assert.strictEqual(result.eligible, true);
  assert.strictEqual(result.checks.promotable.passed, true);
});

// ============================================================================
// STATE MANAGEMENT TESTS
// ============================================================================

test('isInstanceVerified: returns false before verification', () => {
  assert.strictEqual(liveGuard.isInstanceVerified('inst-never-verified'), false);
});

test('isInstanceVerified: returns true after verification', async () => {
  const instance = { id: 'inst-012', accountId: 'DU1234567' };
  const adapter = { accountId: 'DU1234567', accountType: 'paper', port: 4002 };

  await liveGuard.verifyInstanceAccount(instance, adapter);

  assert.strictEqual(liveGuard.isInstanceVerified('inst-012'), true);
});

test('clearInstanceVerification: removes verification', async () => {
  const instance = { id: 'inst-013', accountId: 'DU1234567' };
  const adapter = { accountId: 'DU1234567', accountType: 'paper', port: 4002 };

  await liveGuard.verifyInstanceAccount(instance, adapter);
  assert.strictEqual(liveGuard.isInstanceVerified('inst-013'), true);

  liveGuard.clearInstanceVerification('inst-013');
  assert.strictEqual(liveGuard.isInstanceVerified('inst-013'), false);
});

test('clearAllVerifications: removes all verifications', async () => {
  const adapter = { accountId: 'DU1234567', accountType: 'paper', port: 4002 };

  await liveGuard.verifyInstanceAccount({ id: 'inst-014', accountId: 'DU1234567' }, adapter);
  await liveGuard.verifyInstanceAccount({ id: 'inst-015', accountId: 'DU1234567' }, adapter);

  assert.strictEqual(liveGuard.getStats().instancesArmed, 2);

  liveGuard.clearAllVerifications();

  assert.strictEqual(liveGuard.getStats().instancesArmed, 0);
});

async function runTests() {
  console.log('\n=== Instance Live Guard Tests (Phase 5) ===\n');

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
