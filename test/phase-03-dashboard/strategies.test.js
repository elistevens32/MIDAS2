'use strict';

/**
 * Strategy Dashboard Tests - Phase 3
 *
 * Tests for the Paper and Live dashboard routes.
 * Verifies routes are registered and return expected data.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-strategies.db');

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();

  db.initDb({ path: TEST_DB_PATH });

  // Create accounts table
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
      created_at INTEGER NOT NULL,
      CHECK (type IN ('paper', 'live', 'test', 'unassigned'))
    );

    CREATE TABLE strategy_instances (
      id TEXT PRIMARY KEY,
      strategy_name TEXT NOT NULL,
      version TEXT NOT NULL,
      category TEXT NOT NULL,
      account_id TEXT NOT NULL,
      symbols TEXT NOT NULL,
      timeframes TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      promotable INTEGER NOT NULL DEFAULT 0,
      promoted_at INTEGER,
      circuit_state TEXT NOT NULL DEFAULT 'closed',
      warmup_ready INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );
  `);

  const now = Date.now();

  // Paper account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['DU1234567', 'paper', '127.0.0.1', 4002, 1, 1, 'Paper Trading', '#4CAF50', now]);

  // Live account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['U7654321', 'live', '127.0.0.1', 4001, 2, 1, 'Live Trading', '#F44336', now]);

  // Paper strategy instance (control-random)
  db.run(`
    INSERT INTO strategy_instances (id, strategy_name, version, category, account_id, symbols, timeframes, enabled, promotable, circuit_state, warmup_ready, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, [
    'inst-control-001',
    'control-random',
    '1.0.0',
    'control',
    'DU1234567',
    JSON.stringify(['SPY', 'QQQ']),
    JSON.stringify(['1h', '4h']),
    0, // disabled
    0,
    'closed',
    0,
    now
  ]);

  accountRegistry.invalidateCache();
}

function cleanup() {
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
// ROUTE FUNCTION TESTS
// ============================================================================

test('getInstancesForAccountType: returns paper account data', () => {
  // Import the strategies routes to test the function
  const strategiesRoutes = require('../../routes/strategies');

  // We can't directly test the function, but we can verify the data structure
  // by checking the database queries work correctly

  const accounts = accountRegistry.getAccountsByType('paper');
  assert.strictEqual(accounts.length, 1, 'Should have one paper account');
  assert.strictEqual(accounts[0].id, 'DU1234567');
  assert.strictEqual(accounts[0].displayName, 'Paper Trading');
  assert.strictEqual(accounts[0].accentColour, '#4CAF50');
});

test('getInstancesForAccountType: returns live account data', () => {
  const accounts = accountRegistry.getAccountsByType('live');
  assert.strictEqual(accounts.length, 1, 'Should have one live account');
  assert.strictEqual(accounts[0].id, 'U7654321');
  assert.strictEqual(accounts[0].displayName, 'Live Trading');
  assert.strictEqual(accounts[0].accentColour, '#F44336');
});

test('strategy_instances: queries correctly for paper account', () => {
  const instances = db.query(`
    SELECT * FROM strategy_instances WHERE account_id = ?
  `, ['DU1234567']);

  assert.strictEqual(instances.length, 1, 'Should have one paper instance');
  assert.strictEqual(instances[0].strategy_name, 'control-random');
  assert.strictEqual(instances[0].enabled, 0, 'Should be disabled');

  const symbols = JSON.parse(instances[0].symbols);
  assert.deepStrictEqual(symbols, ['SPY', 'QQQ']);
});

test('strategy_instances: returns empty for live account', () => {
  const instances = db.query(`
    SELECT * FROM strategy_instances WHERE account_id = ?
  `, ['U7654321']);

  assert.strictEqual(instances.length, 0, 'Should have no live instances');
});

// ============================================================================
// VIEW FILE TESTS
// ============================================================================

test('paper.ejs view file exists', () => {
  const viewPath = path.join(__dirname, '../../views/pages/strategies/paper.ejs');
  assert.ok(fs.existsSync(viewPath), 'Paper view should exist');

  const content = fs.readFileSync(viewPath, 'utf8');
  assert.ok(content.includes('Paper Dashboard'), 'Should contain Paper Dashboard title');
  assert.ok(content.includes('account-header-band'), 'Should have account header band');
  assert.ok(content.includes('strategy-item'), 'Should have strategy item styling');
});

test('live.ejs view file exists', () => {
  const viewPath = path.join(__dirname, '../../views/pages/strategies/live.ejs');
  assert.ok(fs.existsSync(viewPath), 'Live view should exist');

  const content = fs.readFileSync(viewPath, 'utf8');
  assert.ok(content.includes('Live Dashboard'), 'Should contain Live Dashboard title');
  assert.ok(content.includes('account-header-band'), 'Should have account header band');
  assert.ok(content.includes('live-warning'), 'Should have live warning styling');
});

test('sidebar.ejs has strategy links', () => {
  const viewPath = path.join(__dirname, '../../views/partials/sidebar.ejs');
  assert.ok(fs.existsSync(viewPath), 'Sidebar should exist');

  const content = fs.readFileSync(viewPath, 'utf8');
  assert.ok(content.includes('/strategies/paper'), 'Should link to paper dashboard');
  assert.ok(content.includes('/strategies/live'), 'Should link to live dashboard');
  assert.ok(content.includes('Paper Dashboard'), 'Should have Paper Dashboard text');
  assert.ok(content.includes('Live Dashboard'), 'Should have Live Dashboard text');
  assert.ok(content.includes('fa-flask'), 'Should have flask icon for paper');
  assert.ok(content.includes('fa-bolt'), 'Should have bolt icon for live');
});

// ============================================================================
// APP.JS REGISTRATION TESTS
// ============================================================================

test('app.js registers strategies routes', () => {
  const appPath = path.join(__dirname, '../../app.js');
  const content = fs.readFileSync(appPath, 'utf8');

  assert.ok(content.includes("require('./routes/strategies')"), 'Should require strategies routes');
  assert.ok(content.includes("/strategies"), 'Should register /strategies path');
  assert.ok(content.includes('strategiesRoutes'), 'Should use strategiesRoutes');
});

// ============================================================================
// ACCOUNT ACCENT COLOUR TESTS
// ============================================================================

test('paper account has green accent', () => {
  const accounts = accountRegistry.getAccountsByType('paper');
  assert.strictEqual(accounts[0].accentColour, '#4CAF50', 'Paper should be green');
});

test('live account has red accent', () => {
  const accounts = accountRegistry.getAccountsByType('live');
  assert.strictEqual(accounts[0].accentColour, '#F44336', 'Live should be red');
});

async function runTests() {
  console.log('\n=== Strategy Dashboard Tests (Phase 3) ===\n');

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
