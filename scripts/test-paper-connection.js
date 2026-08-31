#!/usr/bin/env node
'use strict';

/**
 * Paper Connection Test - Phase 0.4
 *
 * Comprehensive test of the paper trading connection.
 * Verifies:
 * 1. Connection and handshake
 * 2. Account ID matches configuration
 * 3. Can request account summary
 * 4. Market data type (real-time vs delayed)
 */

const { IBApi, EventName } = require('@stoqey/ib');
require('dotenv').config();

const HOST = process.env.IBKR_HOST || '127.0.0.1';
const PORT = parseInt(process.env.IBKR_PORT, 10) || 4002;
const CLIENT_ID = 998;  // Different from verify script
const EXPECTED_ACCOUNT = process.env.IBKR_PAPER_ACCOUNT_ID;
const TIMEOUT_MS = 30000;

console.log('═══════════════════════════════════════════════════════════════');
console.log('              Paper Connection Test - Phase 0.4                 ');
console.log('═══════════════════════════════════════════════════════════════\n');

console.log('Configuration:');
console.log(`  Host:             ${HOST}`);
console.log(`  Port:             ${PORT}`);
console.log(`  Client ID:        ${CLIENT_ID}`);
console.log(`  Expected Account: ${EXPECTED_ACCOUNT || '(not configured)'}`);
console.log('');

const results = {
  connected: false,
  serverVersion: null,
  nextValidId: null,
  accountId: null,
  accountIdMatches: false,
  accountSummary: {},
  marketDataType: null,
  errors: []
};

const ib = new IBApi({ host: HOST, port: PORT, clientId: CLIENT_ID });

let accountSummaryReqId = 1001;
let summaryComplete = false;

const timeout = setTimeout(() => {
  console.log('\n✗ TIMEOUT: Test did not complete within timeout');
  printResults();
  cleanup();
  process.exit(2);
}, TIMEOUT_MS);

function handleConnected() {
  results.connected = true;
  console.log('✓ Connected to Gateway');
}

function handleServer(version, connectionTime) {
  results.serverVersion = version;
  console.log(`✓ Server version: ${version}`);
  console.log(`  Connection time: ${connectionTime}`);
}

function handleNextValidId(orderId) {
  results.nextValidId = orderId;
  console.log(`✓ Next valid order ID: ${orderId}`);
  console.log('  (API handshake complete)');
}

function handleManagedAccounts(accountsList) {
  const accounts = accountsList.split(',').map(a => a.trim()).filter(Boolean);
  results.accountId = accounts[0];

  console.log(`✓ Managed accounts: ${accounts.join(', ')}`);

  // Check if account matches expected
  if (EXPECTED_ACCOUNT) {
    results.accountIdMatches = results.accountId === EXPECTED_ACCOUNT;
    if (results.accountIdMatches) {
      console.log(`✓ Account ID matches IBKR_PAPER_ACCOUNT_ID`);
    } else {
      console.log(`✗ Account ID MISMATCH!`);
      console.log(`  Expected: ${EXPECTED_ACCOUNT}`);
      console.log(`  Got:      ${results.accountId}`);
      results.errors.push('Account ID mismatch');
    }
  }

  // Check if paper account
  if (results.accountId && results.accountId.startsWith('D')) {
    console.log(`✓ Account type: PAPER (starts with D)`);
  } else {
    console.log(`✗ Account type: LIVE (not a paper account!)`);
    results.errors.push('Not a paper account');
  }

  // Request account summary
  console.log('\nRequesting account summary...');
  ib.reqAccountSummary(accountSummaryReqId, 'All', 'NetLiquidation,TotalCashValue,BuyingPower');
}

function handleAccountSummary(reqId, account, tag, value, currency) {
  if (reqId === accountSummaryReqId) {
    results.accountSummary[tag] = { value, currency };
    console.log(`  ${tag}: ${value} ${currency}`);
  }
}

function handleAccountSummaryEnd(reqId) {
  if (reqId === accountSummaryReqId && !summaryComplete) {
    summaryComplete = true;
    console.log('✓ Account summary received');

    // Cancel the subscription
    ib.cancelAccountSummary(accountSummaryReqId);

    // Request market data type
    console.log('\nRequesting market data type...');
    ib.reqMarketDataType(1); // 1 = Live, 2 = Frozen, 3 = Delayed, 4 = Delayed Frozen
  }
}

function handleMarketDataType(reqId, marketDataType) {
  results.marketDataType = marketDataType;
  const types = { 1: 'LIVE', 2: 'FROZEN', 3: 'DELAYED', 4: 'DELAYED_FROZEN' };
  const typeName = types[marketDataType] || `UNKNOWN(${marketDataType})`;

  if (marketDataType === 1) {
    console.log(`✓ Market data type: ${typeName}`);
  } else {
    console.log(`⚠ Market data type: ${typeName} (not real-time)`);
    if (marketDataType === 3 || marketDataType === 4) {
      results.errors.push(`Market data is ${typeName}, not LIVE`);
    }
  }

  // Test complete
  clearTimeout(timeout);
  printResults();
  cleanup();
}

function handleError(err, code, reqId) {
  // Filter out informational messages
  const infoMessages = [2104, 2106, 2158, 2119];
  if (infoMessages.includes(code)) {
    console.log(`  Info (${code}): ${err}`);
    return;
  }

  if (code === 502) {
    console.log(`\n✗ Connection failed (code ${code}): ${err}`);
    results.errors.push(`Connection failed: ${err}`);
    clearTimeout(timeout);
    printResults();
    cleanup();
    process.exit(1);
  }

  console.log(`  Warning (${code}): ${err}`);
}

function printResults() {
  console.log('\n═══════════════════════════════════════════════════════════════');
  console.log('                        TEST RESULTS                            ');
  console.log('═══════════════════════════════════════════════════════════════\n');

  console.log('Connection:');
  console.log(`  Connected:        ${results.connected ? '✓ YES' : '✗ NO'}`);
  console.log(`  Server version:   ${results.serverVersion || 'N/A'}`);
  console.log(`  Next valid ID:    ${results.nextValidId || 'N/A'}`);

  console.log('\nAccount:');
  console.log(`  Account ID:       ${results.accountId || 'N/A'}`);
  console.log(`  Expected:         ${EXPECTED_ACCOUNT || '(not configured)'}`);
  console.log(`  Match:            ${results.accountIdMatches ? '✓ YES' : '✗ NO'}`);
  console.log(`  Type:             ${results.accountId?.startsWith('D') ? 'PAPER' : 'LIVE'}`);

  console.log('\nAccount Summary:');
  for (const [tag, data] of Object.entries(results.accountSummary)) {
    console.log(`  ${tag}: ${data.value} ${data.currency}`);
  }

  console.log('\nMarket Data:');
  const types = { 1: 'LIVE', 2: 'FROZEN', 3: 'DELAYED', 4: 'DELAYED_FROZEN' };
  console.log(`  Type: ${types[results.marketDataType] || 'N/A'}`);

  if (results.errors.length > 0) {
    console.log('\n⚠ ISSUES FOUND:');
    for (const err of results.errors) {
      console.log(`  - ${err}`);
    }
    console.log('');
    process.exitCode = 1;
  } else {
    console.log('\n✓ ALL TESTS PASSED\n');
    process.exitCode = 0;
  }
}

function cleanup() {
  ib.removeAllListeners();
  ib.disconnect();
}

// Register listeners
ib.on(EventName.connected, handleConnected);
ib.on(EventName.server, handleServer);
ib.on(EventName.nextValidId, handleNextValidId);
ib.on(EventName.managedAccounts, handleManagedAccounts);
ib.on(EventName.accountSummary, handleAccountSummary);
ib.on(EventName.accountSummaryEnd, handleAccountSummaryEnd);
ib.on(EventName.marketDataType, handleMarketDataType);
ib.on(EventName.error, handleError);

// Connect
console.log('Connecting...\n');
ib.connect();
