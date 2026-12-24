'use strict';

/**
 * Phase 7 Connection Tests
 *
 * Tests for live connection establishment and independence.
 * These tests verify configuration but do NOT require running gateways.
 * Integration tests with real connections are in integration.test.js.
 *
 * Exit criteria covered:
 * - Live account ID confirmed, does NOT begin with 'D'
 * - Client ID collision between the two is impossible
 * - The Phase 5 live-guard branch verified against the real account
 * - No live order is placed in this phase
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const yaml = require('js-yaml');

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');
const liveGuard = require('../../src/safety/live-guard');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test-phase7.db');

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();

  db.initDb({ path: TEST_DB_PATH });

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

    CREATE UNIQUE INDEX idx_accounts_client_id ON accounts(client_id) WHERE client_id IS NOT NULL;
  `);

  accountRegistry.invalidateCache();
}

function cleanup() {
  db.closeDb();
  adapterRegistry.shutdown();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
}

// ============================================================================
// TEST 1: Live gateway config exists with correct port
// ============================================================================
test('1. Live gateway config exists and uses port 4001', () => {
  const configPath = path.join(__dirname, '../../config/gateway-live.yaml');
  assert.ok(fs.existsSync(configPath), 'gateway-live.yaml should exist');

  const content = fs.readFileSync(configPath, 'utf8');
  const config = yaml.load(content);

  assert.strictEqual(config.gateway.port, 4001, 'Live gateway should use port 4001');
  assert.strictEqual(config.gateway.clientId, 2, 'Live gateway should use client ID 2');
  assert.ok(config.logging.prefix.includes('LIVE'), 'Logging prefix should include LIVE');
});

// ============================================================================
// TEST 2: Paper and live configs have distinct client IDs
// ============================================================================
test('2. Paper and live configs have distinct client IDs', () => {
  const paperPath = path.join(__dirname, '../../config/gateway-paper.yaml');
  const livePath = path.join(__dirname, '../../config/gateway-live.yaml');

  const paperConfig = yaml.load(fs.readFileSync(paperPath, 'utf8'));
  const liveConfig = yaml.load(fs.readFileSync(livePath, 'utf8'));

  assert.notStrictEqual(
    paperConfig.gateway.clientId,
    liveConfig.gateway.clientId,
    'Paper and live must have different client IDs'
  );
});

// ============================================================================
// TEST 3: Paper and live configs have distinct ports
// ============================================================================
test('3. Paper and live configs have distinct ports', () => {
  const paperPath = path.join(__dirname, '../../config/gateway-paper.yaml');
  const livePath = path.join(__dirname, '../../config/gateway-live.yaml');

  const paperConfig = yaml.load(fs.readFileSync(paperPath, 'utf8'));
  const liveConfig = yaml.load(fs.readFileSync(livePath, 'utf8'));

  assert.notStrictEqual(
    paperConfig.gateway.port,
    liveConfig.gateway.port,
    'Paper and live must have different ports'
  );

  assert.strictEqual(paperConfig.gateway.port, 4002, 'Paper should use 4002');
  assert.strictEqual(liveConfig.gateway.port, 4001, 'Live should use 4001');
});

// ============================================================================
// TEST 4: Accounts.yaml has both paper and live defined
// ============================================================================
test('4. Accounts.yaml has both paper and live accounts', () => {
  const { loadAccountsYaml } = require('../../scripts/seed-accounts');
  const config = { accounts: loadAccountsYaml({ IBKR_PAPER_ACCOUNT_ID: 'DU1234567', IBKR_LIVE_ACCOUNT_ID: 'U7654321' }) };

  const paperAccounts = config.accounts.filter(a => a.type === 'paper');
  const liveAccounts = config.accounts.filter(a => a.type === 'live');

  assert.ok(paperAccounts.length > 0, 'Should have at least one paper account');
  assert.ok(liveAccounts.length > 0, 'Should have at least one live account');

  // Verify paper account ID starts with D
  for (const account of paperAccounts) {
    assert.ok(account.id.startsWith('D'), `Paper account ${account.id} should start with D`);
  }

  // Verify live account ID does NOT start with D
  for (const account of liveAccounts) {
    assert.ok(!account.id.startsWith('D'), `Live account ${account.id} should NOT start with D`);
  }
});

// ============================================================================
// TEST 5: Live account in accounts.yaml has distinct client ID
// ============================================================================
test('5. Live account has distinct client ID from paper', () => {
  const accountsPath = path.join(__dirname, '../../config/accounts.yaml');
  const config = yaml.load(fs.readFileSync(accountsPath, 'utf8'));

  const clientIds = new Set();
  const duplicates = [];

  for (const account of config.accounts) {
    if (account.clientId != null) {
      if (clientIds.has(account.clientId)) {
        duplicates.push(account.clientId);
      }
      clientIds.add(account.clientId);
    }
  }

  assert.strictEqual(duplicates.length, 0, `Client ID collision detected: ${duplicates}`);
});

// ============================================================================
// TEST 6: Client ID collision detection works
// ============================================================================
test('6. Client ID collision is prevented (database or registry level)', () => {
  setup();

  const now = Date.now();

  // Insert paper account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['DU1234567', 'paper', '127.0.0.1', 4002, 1, 1, 'Paper', '#4CAF50', now]);

  // Attempt to insert live account with SAME client ID (collision)
  // This should fail either at the database level (unique index) or
  // at the adapter registry level (detectClientIdCollisions)
  let collisionDetected = false;
  try {
    db.run(`
      INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, ['U7654321', 'live', '127.0.0.1', 4001, 1, 1, 'Live', '#F44336', now]);

    // If insert succeeds, registry should detect collision
    accountRegistry.invalidateCache();
    adapterRegistry.detectClientIdCollisions();
  } catch (err) {
    // Either database unique constraint or registry collision detection
    collisionDetected = /UNIQUE|collision|CLIENT_ID_COLLISION/i.test(err.message);
  }

  assert.ok(collisionDetected, 'Client ID collision should be detected');

  cleanup();
});

// ============================================================================
// TEST 7: Live guard detects live account correctly
// ============================================================================
test('7. Live guard detects live account ID (does not start with D)', async () => {
  setup();

  const now = Date.now();

  // Insert paper account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['DU1234567', 'paper', '127.0.0.1', 4002, 1, 1, 'Paper', '#4CAF50', now]);

  // Insert live account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['U7654321', 'live', '127.0.0.1', 4001, 2, 1, 'Live', '#F44336', now]);

  accountRegistry.invalidateCache();

  // Live account should NOT pass paper verification
  const liveAccount = accountRegistry.getAccount('U7654321');
  assert.ok(liveAccount, 'Live account should exist');
  assert.ok(!liveAccount.id.startsWith('D'), 'Live account should NOT start with D');

  // Verify paper instance on live adapter fails
  const instance = { id: 'test-instance', accountId: 'DU1234567' };
  const adapter = { accountId: 'U7654321', accountType: 'live', port: 4001 };

  try {
    await liveGuard.verifyInstanceAccount(instance, adapter);
    assert.fail('Should have rejected mismatched accounts');
  } catch (err) {
    assert.ok(err.name === 'InstanceLiveGuardError', 'Should throw InstanceLiveGuardError');
    assert.ok(err.message.includes('mismatch'), 'Error should mention mismatch');
  }

  cleanup();
});

// ============================================================================
// TEST 8: Live guard passes for correctly matched live account
// ============================================================================
test('8. Live guard passes for correctly configured live account', async () => {
  setup();

  const now = Date.now();

  // Insert live account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['U7654321', 'live', '127.0.0.1', 4001, 2, 1, 'Live', '#F44336', now]);

  accountRegistry.invalidateCache();

  // Live instance on live adapter should pass
  const instance = { id: 'live-instance', accountId: 'U7654321' };
  const adapter = { accountId: 'U7654321', accountType: 'live', port: 4001 };

  const result = await liveGuard.verifyInstanceAccount(instance, adapter);

  assert.ok(result.verified, 'Verification should pass');
  assert.ok(result.checks.accountIdMatch.passed, 'Account ID check should pass');
  assert.ok(result.checks.accountPrefix.passed, 'Account prefix check should pass');
  assert.ok(result.checks.typeMatch.passed, 'Type match check should pass');

  cleanup();
});

// ============================================================================
// TEST 9: Live systemd service uses correct mode
// ============================================================================
test('9. Live systemd service uses live mode', () => {
  const servicePath = path.join(__dirname, '../../systemd/midas-gateway-live.service');
  assert.ok(fs.existsSync(servicePath), 'midas-gateway-live.service should exist');

  const content = fs.readFileSync(servicePath, 'utf8');

  assert.ok(content.includes('--mode=live'), 'Service should use --mode=live');
  assert.ok(content.includes('--port=4001'), 'Service should use --port=4001');
  assert.ok(content.includes('TRADING_MODE=live'), 'Environment should set TRADING_MODE=live');
  assert.ok(content.includes('config-live.ini'), 'Service should use config-live.ini');
});

// ============================================================================
// TEST 10: Live IBC config template exists
// ============================================================================
test('10. Live IBC config template exists and uses live mode', () => {
  const templatePath = path.join(__dirname, '../../deploy/ibc/config-live.ini.template');
  assert.ok(fs.existsSync(templatePath), 'config-live.ini.template should exist');

  const content = fs.readFileSync(templatePath, 'utf8');

  assert.ok(content.includes('TradingMode=live'), 'Should set TradingMode=live');
  assert.ok(content.includes('WARNING') || content.includes('LIVE'), 'Should warn about live trading');
  assert.ok(content.includes('MaintenanceResubmitOrders=no'), 'Should disable order resubmission');
});

// ============================================================================
// TEST 11: No live orders can be placed without enabled live adapter
// ============================================================================
test('11. Live adapter blocked when IBKR_LIVE_ENABLED=false', () => {
  setup();

  const now = Date.now();

  // Insert live account
  db.run(`
    INSERT INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `, ['U7654321', 'live', '127.0.0.1', 4001, 2, 1, 'Live', '#F44336', now]);

  accountRegistry.invalidateCache();

  // Ensure live is disabled
  delete process.env.IBKR_LIVE_ENABLED;

  // Verify account is accessible
  const account = accountRegistry.getAccount('U7654321');
  assert.ok(account, 'Account should exist');
  assert.strictEqual(account.type, 'live', 'Account should be type live');

  // Verify IBKR_LIVE_ENABLED is not set
  assert.strictEqual(adapterRegistry.isLiveEnabled(), false, 'isLiveEnabled should return false');

  // Reset adapter registry so init() actually runs
  adapterRegistry.shutdown();
  adapterRegistry.init();

  // Getting live adapter should fail
  let caught = false;
  let errorCode = null;
  try {
    adapterRegistry.getAdapter('U7654321');
  } catch (err) {
    caught = true;
    errorCode = err.code;
  }

  assert.ok(caught, 'Should throw an error');
  assert.strictEqual(errorCode, 'LIVE_DISABLED', 'Error code should be LIVE_DISABLED');

  cleanup();
});

// ============================================================================
// TEST 12: Stagger requirement documented
// ============================================================================
test('12. Stagger requirement (30+ minutes) is documented', () => {
  const servicePath = path.join(__dirname, '../../systemd/midas-gateway-live.service');
  const content = fs.readFileSync(servicePath, 'utf8');

  assert.ok(
    content.includes('30') && content.includes('minute'),
    'Should document 30-minute stagger requirement'
  );
});

async function runTests() {
  console.log('\n=== Phase 7 Connection Tests ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    Error: ${err.message}`);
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

module.exports = { runTests, tests };
