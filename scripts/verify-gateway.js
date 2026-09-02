#!/usr/bin/env node
'use strict';

/**
 * Gateway Verification Script
 *
 * Standalone script to verify IB Gateway is running and accessible.
 * No MIDAS dependencies — can run before MIDAS is working.
 *
 * USAGE:
 *   node scripts/verify-gateway.js
 *   node scripts/verify-gateway.js --port 4002
 *   node scripts/verify-gateway.js --host 127.0.0.1 --port 4002
 *
 * WHAT IT CHECKS:
 * 1. Connects to Gateway on the specified port
 * 2. Waits for nextValidId (confirms API handshake complete)
 * 3. Waits for managedAccounts (confirms account access)
 * 4. Prints the account ID
 * 5. Disconnects cleanly
 *
 * EXIT CODES:
 * 0 - Success: Gateway is running and accessible
 * 1 - Connection failed
 * 2 - Timeout waiting for handshake
 * 3 - No account ID received
 */

const { IBApi, EventName } = require('@stoqey/ib');
const { CLIENT_ID_BANDS } = require('../config/client-id-bands');

// ═══════════════════════════════════════════════════════════════════════════
// CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 4002;  // Gateway paper trading
const DEFAULT_CLIENT_ID = CLIENT_ID_BANDS.probe.defaults.paper;  // 200 - probe band
const TIMEOUT_MS = 15000;  // 15 seconds

// Parse command line arguments
function parseArgs() {
  const args = process.argv.slice(2);
  const config = {
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    clientId: DEFAULT_CLIENT_ID
  };

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--host' && args[i + 1]) {
      config.host = args[++i];
    } else if (args[i] === '--port' && args[i + 1]) {
      config.port = parseInt(args[++i], 10);
    } else if (args[i] === '--client-id' && args[i + 1]) {
      config.clientId = parseInt(args[++i], 10);
    } else if (args[i] === '--help' || args[i] === '-h') {
      printHelp();
      process.exit(0);
    }
  }

  return config;
}

function printHelp() {
  console.log(`
Gateway Verification Script

Usage: node scripts/verify-gateway.js [options]

Options:
  --host <ip>        Gateway host (default: 127.0.0.1)
  --port <port>      Gateway port (default: 4002 for paper)
  --client-id <id>   Client ID (default: 999)
  --help, -h         Show this help

Examples:
  node scripts/verify-gateway.js
  node scripts/verify-gateway.js --port 4001   # Live Gateway
  node scripts/verify-gateway.js --port 7497   # TWS Paper
`);
}

// ═══════════════════════════════════════════════════════════════════════════
// VERIFICATION
// ═══════════════════════════════════════════════════════════════════════════

async function verifyGateway(config) {
  console.log('═══════════════════════════════════════════════════════════════');
  console.log('               IB Gateway Verification Script                   ');
  console.log('═══════════════════════════════════════════════════════════════\n');

  console.log(`Configuration:`);
  console.log(`  Host:      ${config.host}`);
  console.log(`  Port:      ${config.port}`);
  console.log(`  Client ID: ${config.clientId}`);
  console.log(`  Timeout:   ${TIMEOUT_MS}ms`);
  console.log('');

  const ib = new IBApi({
    host: config.host,
    port: config.port,
    clientId: config.clientId
  });

  // Track BOTH required events with timestamps
  let nextValidId = null;
  let nextValidIdReceivedAt = null;
  let accountId = null;
  let managedAccountsReceivedAt = null;
  let serverVersion = null;
  let resolved = false;

  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      if (resolved) return;
      resolved = true;

      // Report WHICH event was missing
      console.log('\n✗ TIMEOUT: Did not receive complete handshake within timeout period');
      console.log('  Missing events:');
      if (!nextValidIdReceivedAt) {
        console.log('    - nextValidId (API handshake incomplete)');
      }
      if (!managedAccountsReceivedAt) {
        console.log('    - managedAccounts (account access not confirmed)');
      }
      console.log('');

      cleanup();
      reject(new Error('Timeout waiting for Gateway handshake'));
    }, TIMEOUT_MS);

    // Check if BOTH events have been received
    function checkComplete() {
      if (resolved) return;
      if (nextValidIdReceivedAt && managedAccountsReceivedAt) {
        resolved = true;
        clearTimeout(timeout);
        cleanup();

        console.log('\n═══════════════════════════════════════════════════════════════');
        console.log('                     VERIFICATION PASSED                        ');
        console.log('═══════════════════════════════════════════════════════════════\n');

        console.log('Summary:');
        console.log(`  Server version:     ${serverVersion}`);
        console.log(`  Account ID:         ${accountId}`);
        console.log(`  Account type:       ${accountId && accountId.startsWith('D') ? 'PAPER' : 'LIVE'}`);
        console.log(`  Next valid ID:      ${nextValidId}`);
        console.log('');
        console.log('Event timing:');
        console.log(`  managedAccounts:    ${managedAccountsReceivedAt}ms after connect`);
        console.log(`  nextValidId:        ${nextValidIdReceivedAt}ms after connect`);
        const first = managedAccountsReceivedAt < nextValidIdReceivedAt ? 'managedAccounts' : 'nextValidId';
        console.log(`  First to arrive:    ${first}`);
        console.log('');

        resolve({ accountId, serverVersion, nextValidId });
      }
    }

    // Event: Connection established
    const connectTime = Date.now();
    function handleConnected() {
      console.log('✓ Connected to Gateway');
    }

    // Event: Server version (first handshake response)
    function handleServer(version, connectionTime) {
      serverVersion = version;
      console.log(`✓ Server version: ${version}`);
      console.log(`  Connection time: ${connectionTime}`);
    }

    // Event: Next valid order ID (confirms API handshake complete)
    function handleNextValidId(orderId) {
      nextValidId = orderId;
      nextValidIdReceivedAt = Date.now() - connectTime;
      console.log(`✓ Next valid order ID: ${orderId}`);
      console.log('  (API handshake complete)');
      checkComplete();
    }

    // Event: Managed accounts (confirms account access)
    function handleManagedAccounts(accountsList) {
      const accounts = accountsList.split(',').map(a => a.trim()).filter(Boolean);
      accountId = accounts[0];
      managedAccountsReceivedAt = Date.now() - connectTime;

      console.log(`✓ Managed accounts: ${accounts.join(', ')}`);

      // Check if paper account
      if (accountId && accountId.startsWith('D')) {
        console.log(`  Account type: PAPER (starts with D)`);
      } else if (accountId) {
        console.log(`  Account type: LIVE (does not start with D)`);
      }

      checkComplete();
    }

    // Event: Error
    function handleError(err, code, reqId) {
      // Error code 502 = "Couldn't connect" - fatal
      if (code === 502) {
        clearTimeout(timeout);
        cleanup();
        console.log(`\n✗ Connection failed (code ${code}): ${err}`);
        console.log('\nPossible causes:');
        console.log('  1. IB Gateway is not running');
        console.log('  2. Gateway is not logged in');
        console.log('  3. Wrong port (paper=4002, live=4001)');
        console.log('  4. API connections not enabled in Gateway settings');
        console.log('');
        reject(new Error(`Connection failed: ${err}`));
        return;
      }

      // Other errors - log but don't fail
      console.log(`  Warning (code ${code}): ${err}`);
    }

    // Event: Disconnected
    function handleDisconnected() {
      console.log('  Disconnected from Gateway');
    }

    // Cleanup function
    function cleanup() {
      ib.removeListener(EventName.connected, handleConnected);
      ib.removeListener(EventName.server, handleServer);
      ib.removeListener(EventName.nextValidId, handleNextValidId);
      ib.removeListener(EventName.managedAccounts, handleManagedAccounts);
      ib.removeListener(EventName.error, handleError);
      ib.removeListener(EventName.disconnected, handleDisconnected);
      ib.disconnect();
    }

    // Register listeners
    ib.on(EventName.connected, handleConnected);
    ib.on(EventName.server, handleServer);
    ib.on(EventName.nextValidId, handleNextValidId);
    ib.on(EventName.managedAccounts, handleManagedAccounts);
    ib.on(EventName.error, handleError);
    ib.on(EventName.disconnected, handleDisconnected);

    // Attempt connection
    console.log(`Connecting to ${config.host}:${config.port}...`);
    console.log('');

    try {
      ib.connect();
    } catch (err) {
      clearTimeout(timeout);
      cleanup();
      reject(err);
    }
  });
}

// ═══════════════════════════════════════════════════════════════════════════
// MAIN
// ═══════════════════════════════════════════════════════════════════════════

const config = parseArgs();

verifyGateway(config)
  .then(result => {
    if (!result.accountId) {
      console.log('Warning: No account ID received');
      process.exit(3);
    }
    if (!result.nextValidId) {
      console.log('Warning: No nextValidId received - API not ready');
      process.exit(2);
    }
    process.exit(0);
  })
  .catch(err => {
    console.error(`\nVerification failed: ${err.message}`);
    if (err.message.includes('Connection failed')) {
      process.exit(1);
    }
    process.exit(2);
  });
