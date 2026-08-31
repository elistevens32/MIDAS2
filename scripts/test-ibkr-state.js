#!/usr/bin/env node
'use strict';

/**
 * IBKR State Test - Phase 0.8
 *
 * Tests that IBKR connection state changes are reflected in the UI.
 * This is a mini IBKR adapter that:
 * 1. Connects to Gateway
 * 2. Updates stateStore with connection info
 * 3. Monitors for disconnection
 * 4. Updates stateStore when disconnected
 *
 * Run this alongside the MIDAS app to test induced conditions.
 *
 * Usage:
 *   node scripts/test-ibkr-state.js
 *
 * Then in another terminal:
 *   npm start
 *   # Open http://localhost:3000 and watch the IBKR indicator
 *   # Kill Gateway and observe the indicator change to red
 */

const { IBApi, EventName } = require('@stoqey/ib');
require('dotenv').config();

// Import health collector to update stateStore
const healthCollector = require('../src/ui/health-collector');

const HOST = process.env.IBKR_HOST || '127.0.0.1';
const PORT = parseInt(process.env.IBKR_PORT, 10) || 4002;
const CLIENT_ID = 997;  // Different from other scripts

console.log('═══════════════════════════════════════════════════════════════');
console.log('              IBKR State Test - Phase 0.8                       ');
console.log('═══════════════════════════════════════════════════════════════\n');

console.log('This script updates the stateStore with IBKR connection state.');
console.log('Run MIDAS app in another terminal to see UI changes.\n');

console.log('Configuration:');
console.log(`  Host:      ${HOST}`);
console.log(`  Port:      ${PORT}`);
console.log(`  Client ID: ${CLIENT_ID}`);
console.log('');

const state = {
  connected: false,
  latencyMs: 0,
  account: null,
  marketDataType: null,
  farms: [],
  clockDrift: 0,
  reconnecting: false,
  disconnectsToday: 0
};

const ib = new IBApi({ host: HOST, port: PORT, clientId: CLIENT_ID });
let connectTime = null;
let reconnectAttempts = 0;

function updateState() {
  healthCollector.updateIbkrState(state);
  console.log(`  State updated: connected=${state.connected}, account=${state.account}`);
}

function handleConnected() {
  connectTime = Date.now();
  state.connected = true;
  state.reconnecting = false;
  console.log('✓ Connected to Gateway');
  updateState();
}

function handleServer(version, connectionTime) {
  console.log(`✓ Server version: ${version}`);
  // Estimate latency from connection time
  state.latencyMs = Date.now() - connectTime;
}

function handleNextValidId(orderId) {
  console.log(`✓ Next valid order ID: ${orderId}`);
  console.log('  (API handshake complete)');
  updateState();
}

function handleManagedAccounts(accountsList) {
  const accounts = accountsList.split(',').map(a => a.trim()).filter(Boolean);
  state.account = accounts[0];

  console.log(`✓ Managed accounts: ${accounts.join(', ')}`);

  if (state.account && state.account.startsWith('D')) {
    console.log('  Account type: PAPER');
  } else {
    console.log('  Account type: LIVE');
  }

  updateState();
  console.log('\n✓ State published to stateStore');
  console.log('  Check the MIDAS dashboard - IBKR indicator should be GREEN\n');
  console.log('To test disconnection:');
  console.log('  1. Kill IB Gateway (or press Ctrl+C here)');
  console.log('  2. Watch the MIDAS dashboard - IBKR indicator should turn RED\n');
}

function handleDisconnected() {
  console.log('\n✗ Disconnected from Gateway');
  state.connected = false;
  state.disconnectsToday++;
  state.account = 'Disconnected';
  updateState();

  console.log('  State updated: connected=false');
  console.log('  Check the MIDAS dashboard - IBKR indicator should be RED\n');

  // Try to reconnect
  if (reconnectAttempts < 3) {
    reconnectAttempts++;
    state.reconnecting = true;
    updateState();
    console.log(`  Attempting reconnect (${reconnectAttempts}/3)...`);
    setTimeout(() => {
      ib.connect();
    }, 2000);
  } else {
    console.log('  Max reconnect attempts reached. Exiting.');
    process.exit(1);
  }
}

function handleError(err, code, reqId) {
  // Filter out informational messages
  const infoMessages = [2104, 2106, 2158, 2119];
  if (infoMessages.includes(code)) {
    // Check for farm info
    if (code === 2104 || code === 2106) {
      const farmMatch = err.match(/data farm connection is (OK|broken):(\w+)/);
      if (farmMatch) {
        const farmName = farmMatch[2];
        if (!state.farms.includes(farmName)) {
          state.farms.push(farmName);
          updateState();
        }
      }
    }
    return;
  }

  if (code === 502) {
    console.log(`\n✗ Connection failed (code ${code}): ${err}`);
    state.connected = false;
    state.account = 'Connection Failed';
    updateState();
    process.exit(1);
  }

  console.log(`  Warning (${code}): ${err}`);
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n\nShutting down...');
  state.connected = false;
  state.account = 'Shutdown';
  updateState();
  ib.disconnect();
  process.exit(0);
});

// Register listeners
ib.on(EventName.connected, handleConnected);
ib.on(EventName.server, handleServer);
ib.on(EventName.nextValidId, handleNextValidId);
ib.on(EventName.managedAccounts, handleManagedAccounts);
ib.on(EventName.disconnected, handleDisconnected);
ib.on(EventName.error, handleError);

// Initial state - not connected
updateState();

// Connect
console.log('Connecting...\n');
ib.connect();
