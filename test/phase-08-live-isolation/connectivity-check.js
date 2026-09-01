'use strict';

/**
 * Quick connectivity check for Phase 8 testing.
 * Uses test-band client IDs (100-109) to avoid conflicts with running app.
 */

const db = require('../../src/core/db');
const accountRegistry = require('../../src/core/account-registry');
const adapterRegistry = require('../../src/broker/adapter-registry');
const ConnectionSupervisor = require('../../src/broker/connection-supervisor');
const { CLIENT_ID_BANDS } = require('../../config/client-id-bands');
const fs = require('fs');
const path = require('path');

// Test-band client IDs (100-109) to avoid conflicts with running app (1-9)
const TEST_CLIENT_ID_PAPER = CLIENT_ID_BANDS.test.defaults.paper; // 101
const TEST_CLIENT_ID_LIVE = CLIENT_ID_BANDS.test.defaults.live;   // 102

const REAL_DB_PATH = path.join(__dirname, '../../data/midas.db');

async function checkConnectivity() {
  console.log('\n=== MIDAS Connectivity Check ===\n');

  // Initialize database
  if (!fs.existsSync(REAL_DB_PATH)) {
    console.log('Database not found at', REAL_DB_PATH);
    process.exit(1);
  }
  db.initDb({ path: REAL_DB_PATH });

  // Initialize registries
  accountRegistry.invalidateCache();
  adapterRegistry.init();

  const accounts = accountRegistry.getAllAccounts().filter(a => a.enabled);
  console.log('Enabled accounts:', accounts.length);
  console.log('Live enabled:', adapterRegistry.isLiveEnabled());
  console.log('');

  const results = [];

  for (const account of accounts) {
    // Use test-band client IDs to allow running alongside the app
    const testClientId = account.type === 'paper' ? TEST_CLIENT_ID_PAPER : TEST_CLIENT_ID_LIVE;

    console.log(`${account.id} (${account.type}):`);
    console.log(`  Port: ${account.gatewayPort}`);
    console.log(`  Production Client ID: ${account.clientId}`);
    console.log(`  Test Client ID: ${testClientId}`);

    try {
      // Create test-specific connection supervisor with test-band client ID
      const supervisor = new ConnectionSupervisor({
        ...account,
        clientId: testClientId
      });

      // Add error handler to prevent crashes
      const errorHandler = (err) => {
        console.log(`  [Error event: ${err.message || err}]`);
      };
      supervisor.on('error', errorHandler);

      console.log(`  Initial state: connected=${supervisor.isConnected()}`);

      if (!supervisor.isConnected()) {
        console.log('  Attempting connection...');
        try {
          await Promise.race([
            supervisor.connect(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Timeout')), 10000))
          ]);

          // Wait a moment for connection to stabilize
          await new Promise(resolve => setTimeout(resolve, 2000));

          const connected = supervisor.isConnected();
          console.log(`  After connect: connected=${connected}`);

          results.push({
            accountId: account.id,
            type: account.type,
            port: account.gatewayPort,
            connected: connected
          });
        } catch (err) {
          console.log(`  Connection failed: ${err.message}`);
          results.push({
            accountId: account.id,
            type: account.type,
            port: account.gatewayPort,
            connected: false,
            error: err.message
          });
        }
      } else {
        results.push({
          accountId: account.id,
          type: account.type,
          port: account.gatewayPort,
          connected: true
        });
      }

      supervisor.removeListener('error', errorHandler);
    } catch (err) {
      console.log(`  Adapter error: ${err.message}`);
      results.push({
        accountId: account.id,
        type: account.type,
        connected: false,
        error: err.message
      });
    }
    console.log('');
  }

  // Summary
  console.log('=== Summary ===\n');
  for (const r of results) {
    const status = r.connected ? '✓ CONNECTED' : '✗ NOT CONNECTED';
    console.log(`  ${r.accountId} (${r.type}, port ${r.port}): ${status}`);
    if (r.error) {
      console.log(`    Error: ${r.error}`);
    }
  }

  const allConnected = results.every(r => r.connected);
  const paperConnected = results.find(r => r.type === 'paper')?.connected;
  const liveConnected = results.find(r => r.type === 'live')?.connected;

  console.log('\n=== Phase 8 Test Readiness ===\n');
  if (allConnected) {
    console.log('✓ All gateways connected - Ready for full Phase 8 tests');
  } else if (paperConnected && !liveConnected) {
    console.log('◐ Paper connected, Live not connected');
    console.log('  - Paper-only tests will run');
    console.log('  - Live isolation tests will be skipped');
    console.log('  - Start Live gateway on port 4001 for full tests');
  } else if (!paperConnected) {
    console.log('✗ Paper gateway not connected');
    console.log('  - Most tests will be skipped');
    console.log('  - Ensure Paper gateway is running on port 4002');
  }

  console.log('');
  process.exit(allConnected ? 0 : 1);
}

checkConnectivity().catch(err => {
  console.error('Check failed:', err);
  process.exit(1);
});
