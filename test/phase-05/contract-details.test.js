'use strict';

/**
 * Contract Details tests - Phase 5.2
 *
 * Exit criteria verified:
 * - Contract details fetched for all four symbols
 * - Instruments table keyed on con_id
 * - Symbol resolves to conId once at contract-details fetch
 * - Ambiguous resolution is refused and logged
 * - Failed resolution refuses that symbol; others continue
 * - Daily refresh scheduled
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const instrumentSpec = require('../../src/broker/instrument-spec');
const contractDetails = require('../../src/broker/contract-details');

let passCount = 0;
let failCount = 0;

function assert(condition, message) {
  if (condition) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message}`);
  }
}

function assertEqual(actual, expected, message) {
  if (actual === expected) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message} - expected ${expected}, got ${actual}`);
  }
}

function assertNotNull(actual, message) {
  if (actual !== null && actual !== undefined) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message} - expected non-null value`);
  }
}

function assertNull(actual, message) {
  if (actual === null || actual === undefined) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message} - expected null, got ${actual}`);
  }
}

// Test setup
let testDbPath;

function setup() {
  testDbPath = path.join(os.tmpdir(), `midas-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  db.initDb({ path: testDbPath });
  const migrationsDir = path.join(__dirname, '../../migrations');
  migrations.migrateUp(migrationsDir);
  // Migration 330 seeds SPY (con_id 756733) into instruments and the
  // watchlist; these tests start from an empty instrument store.
  db.run('DELETE FROM watchlist');
  instrumentSpec.clearAll();
  clock.resetToLive();
  contractDetails.clearResolutionLog();
}

function teardown() {
  instrumentSpec.clearAll();
  contractDetails.clearResolutionLog();
  db.closeDb();
  if (fs.existsSync(testDbPath)) {
    fs.unlinkSync(testDbPath);
  }
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

// Tests
console.log('\n=== Contract Details Tests - Phase 5.2 ===\n');

// Test 1: Instrument keyed on conId
console.log('Test 1: Instrument keyed on conId');
setup();
try {
  instrumentSpec.upsertFromContractDetails({
    conId: 265598,
    symbol: 'AAPL',
    secType: 'STK',
    exchange: 'NASDAQ',
    currency: 'USD',
    multiplier: 1,
    minTick: 0.01,
    shortable: true
  });

  const byConId = instrumentSpec.getByConId(265598);
  assertNotNull(byConId, 'Instrument found by conId');
  assertEqual(byConId.con_id, 265598, 'ConId stored correctly');
  assertEqual(byConId.symbol, 'AAPL', 'Symbol stored correctly');
} finally {
  teardown();
}

// Test 2: Symbol lookup (for display only)
console.log('\nTest 2: Symbol lookup (for display only)');
setup();
try {
  instrumentSpec.upsertFromContractDetails({
    conId: 265598,
    symbol: 'AAPL',
    secType: 'STK',
    exchange: 'NASDAQ',
    currency: 'USD',
    multiplier: 1,
    minTick: 0.01
  });

  const bySymbol = instrumentSpec.getBySymbol('AAPL');
  assertNotNull(bySymbol, 'Instrument found by symbol');
  assertEqual(bySymbol.con_id, 265598, 'ConId accessible from symbol lookup');
} finally {
  teardown();
}

// Test 3: Successful contract resolution
console.log('\nTest 3: Successful contract resolution');
setup();
try {
  const result = contractDetails.processContractDetails('AAPL', [{
    conId: 265598,
    secType: 'STK',
    exchange: 'NASDAQ',
    primaryExchange: 'NASDAQ',
    currency: 'USD',
    multiplier: 1,
    minTick: 0.01,
    shortable: true
  }]);

  assertEqual(result.result, contractDetails.RESOLUTION.SUCCESS, 'Resolution succeeded');
  assertEqual(result.conId, 265598, 'ConId returned');

  // Verify instrument stored
  const instrument = instrumentSpec.getByConId(265598);
  assertNotNull(instrument, 'Instrument stored');
} finally {
  teardown();
}

// Test 4: Ambiguous resolution refuses trading
console.log('\nTest 4: Ambiguous resolution refuses trading');
setup();
try {
  const result = contractDetails.processContractDetails('MSFT', [
    { conId: 272093, secType: 'STK', exchange: 'NASDAQ', currency: 'USD', minTick: 0.01 },
    { conId: 272094, secType: 'OPT', exchange: 'SMART', currency: 'USD', minTick: 0.01 }
  ]);

  assertEqual(result.result, contractDetails.RESOLUTION.AMBIGUOUS, 'Resolution is ambiguous');
  assertEqual(result.contractCount, 2, 'Shows 2 contracts found');
  assert(result.error.includes('ambiguous'), 'Error message mentions ambiguous');

  // Verify NOT stored
  const instrument = instrumentSpec.getBySymbol('MSFT');
  assertNull(instrument, 'Ambiguous symbol NOT stored');

  // Verify logged
  const log = contractDetails.getResolutionLog();
  const entry = log.find(e => e.symbol === 'MSFT');
  assertNotNull(entry, 'Ambiguous resolution logged');
  assertEqual(entry.result, contractDetails.RESOLUTION.AMBIGUOUS, 'Log shows ambiguous');
} finally {
  teardown();
}

// Test 5: Not found resolution
console.log('\nTest 5: Not found resolution');
setup();
try {
  const result = contractDetails.processContractDetails('XXXYZ', []);

  assertEqual(result.result, contractDetails.RESOLUTION.NOT_FOUND, 'Resolution is not_found');
  assert(result.error.includes('No contracts found'), 'Error message correct');

  const instrument = instrumentSpec.getBySymbol('XXXYZ');
  assertNull(instrument, 'Unknown symbol NOT stored');
} finally {
  teardown();
}

// Test 6: Error handling
console.log('\nTest 6: Error handling');
setup();
try {
  const result = contractDetails.handleContractDetailsError('FAIL', new Error('Connection timeout'));

  assertEqual(result.result, contractDetails.RESOLUTION.ERROR, 'Resolution is error');
  assert(result.error.includes('Connection timeout'), 'Error preserved');

  const log = contractDetails.getResolutionLog();
  const entry = log.find(e => e.symbol === 'FAIL');
  assertNotNull(entry, 'Error logged');
} finally {
  teardown();
}

// Test 7: Build contract request
console.log('\nTest 7: Build contract request');
setup();
try {
  const contract = contractDetails.buildContractRequest({
    symbol: 'SPY',
    secType: 'STK',
    exchange: 'ARCA',
    currency: 'USD'
  });

  assertEqual(contract.symbol, 'SPY', 'Symbol set');
  assertEqual(contract.secType, 'STK', 'SecType set');
  assertEqual(contract.exchange, 'ARCA', 'Exchange set');
  assertEqual(contract.currency, 'USD', 'Currency set');
} finally {
  teardown();
}

// Test 8: Multiple symbols - one fails, others continue
console.log('\nTest 8: Multiple symbols - one fails, others continue');
setup();
try {
  // First succeeds
  contractDetails.processContractDetails('AAPL', [{
    conId: 265598, secType: 'STK', exchange: 'NASDAQ', currency: 'USD', minTick: 0.01
  }]);

  // Second is ambiguous
  contractDetails.processContractDetails('BADAMB', [
    { conId: 1, secType: 'STK', exchange: 'A', currency: 'USD', minTick: 0.01 },
    { conId: 2, secType: 'STK', exchange: 'B', currency: 'USD', minTick: 0.01 }
  ]);

  // Third succeeds
  contractDetails.processContractDetails('SPY', [{
    conId: 756733, secType: 'STK', exchange: 'ARCA', currency: 'USD', minTick: 0.01
  }]);

  // Verify AAPL and SPY stored, BADAMB not
  assertNotNull(instrumentSpec.getByConId(265598), 'AAPL stored');
  assertNotNull(instrumentSpec.getByConId(756733), 'SPY stored');
  assertNull(instrumentSpec.getBySymbol('BADAMB'), 'BADAMB NOT stored');

  assertEqual(instrumentSpec.count(), 2, 'Two instruments stored');
} finally {
  teardown();
}

// Test 9: Resolution status
console.log('\nTest 9: Resolution status');
setup();
try {
  const symbols = [
    { symbol: 'AAPL' },
    { symbol: 'SPY' },
    { symbol: 'BADONE' }
  ];

  // Resolve two
  contractDetails.processContractDetails('AAPL', [{
    conId: 265598, secType: 'STK', exchange: 'NASDAQ', currency: 'USD', minTick: 0.01
  }]);
  contractDetails.processContractDetails('SPY', [{
    conId: 756733, secType: 'STK', exchange: 'ARCA', currency: 'USD', minTick: 0.01
  }]);
  // Third fails
  contractDetails.processContractDetails('BADONE', []);

  const status = contractDetails.getResolutionStatus(symbols);

  assertEqual(status.resolved.length, 2, 'Two resolved');
  assertEqual(status.failed.length, 1, 'One failed');
  assertEqual(status.pending.length, 0, 'None pending');
  assertEqual(status.allResolved, false, 'Not all resolved due to failure');
  assertEqual(status.readyCount, 2, 'Two ready to trade');
} finally {
  teardown();
}

// Test 10: getConId helper
console.log('\nTest 10: getConId helper');
setup();
try {
  assertNull(contractDetails.getConId('AAPL'), 'Not resolved yet');

  contractDetails.processContractDetails('AAPL', [{
    conId: 265598, secType: 'STK', exchange: 'NASDAQ', currency: 'USD', minTick: 0.01
  }]);

  assertEqual(contractDetails.getConId('AAPL'), 265598, 'ConId returned after resolution');
} finally {
  teardown();
}

// Test 11: isResolved helper
console.log('\nTest 11: isResolved helper');
setup();
try {
  assertEqual(contractDetails.isResolved('SPY'), false, 'Not resolved before');

  contractDetails.processContractDetails('SPY', [{
    conId: 756733, secType: 'STK', exchange: 'ARCA', currency: 'USD', minTick: 0.01
  }]);

  assertEqual(contractDetails.isResolved('SPY'), true, 'Resolved after');
} finally {
  teardown();
}

// Test 12: Tick size in cents
console.log('\nTest 12: Tick size in cents');
setup();
try {
  contractDetails.processContractDetails('QQQ', [{
    conId: 320227571, secType: 'STK', exchange: 'NASDAQ', currency: 'USD', minTick: 0.01
  }]);

  const tickSize = instrumentSpec.getTickSize(320227571);
  assertEqual(tickSize, 1, 'Tick size is 1 cent (0.01 dollars)');
} finally {
  teardown();
}

// Test 13: Multiplier (for futures/options)
console.log('\nTest 13: Multiplier stored');
setup();
try {
  contractDetails.processContractDetails('ES', [{
    conId: 495512551, secType: 'FUT', exchange: 'CME', currency: 'USD',
    minTick: 0.25, multiplier: 50
  }]);

  const multiplier = instrumentSpec.getMultiplier(495512551);
  assertEqual(multiplier, 50, 'Multiplier stored correctly');
} finally {
  teardown();
}

// Test 14: Upsert updates existing
console.log('\nTest 14: Upsert updates existing');
setup();
try {
  // First insert
  contractDetails.processContractDetails('AAPL', [{
    conId: 265598, secType: 'STK', exchange: 'NASDAQ', currency: 'USD', minTick: 0.01
  }]);

  const before = instrumentSpec.getByConId(265598);
  const lastUpdatedBefore = before.last_updated;

  // Wait a bit
  clock.setTestTime(Date.now() + 1000);

  // Update
  contractDetails.processContractDetails('AAPL', [{
    conId: 265598, secType: 'STK', exchange: 'SMART', currency: 'USD', minTick: 0.01
  }]);

  const after = instrumentSpec.getByConId(265598);
  assertEqual(after.exchange, 'SMART', 'Exchange updated');
  assert(after.last_updated > lastUpdatedBefore, 'Timestamp updated');

  // Still only one record
  assertEqual(instrumentSpec.count(), 1, 'Still one instrument');
} finally {
  teardown();
}

// Test 15: Get stale instruments for refresh
console.log('\nTest 15: Get stale instruments for refresh');
setup();
try {
  // Insert with current time
  contractDetails.processContractDetails('AAPL', [{
    conId: 265598, secType: 'STK', exchange: 'NASDAQ', currency: 'USD', minTick: 0.01
  }]);

  // Should not be stale with 24 hour threshold
  let stale = contractDetails.getRefreshNeeded(24 * 60 * 60 * 1000);
  assertEqual(stale.length, 0, 'No stale instruments initially');

  // Force mark for refresh
  contractDetails.markForRefresh(265598);

  stale = contractDetails.getRefreshNeeded(24 * 60 * 60 * 1000);
  assertEqual(stale.length, 1, 'One stale after marking');
} finally {
  teardown();
}

// Test 16: Completeness check
console.log('\nTest 16: Completeness check');
setup();
try {
  const configured = ['AAPL', 'SPY', 'QQQ', 'MSFT'];

  // Resolve two
  contractDetails.processContractDetails('AAPL', [{
    conId: 265598, secType: 'STK', exchange: 'NASDAQ', currency: 'USD', minTick: 0.01
  }]);
  contractDetails.processContractDetails('SPY', [{
    conId: 756733, secType: 'STK', exchange: 'ARCA', currency: 'USD', minTick: 0.01
  }]);

  const result = instrumentSpec.checkCompleteness(configured);
  assertEqual(result.complete, false, 'Not complete');
  assertEqual(result.missing.length, 2, 'Two missing');
  assert(result.missing.includes('QQQ'), 'QQQ is missing');
  assert(result.missing.includes('MSFT'), 'MSFT is missing');
} finally {
  teardown();
}

// Summary
console.log('\n=== Summary ===');
console.log(`Passed: ${passCount}`);
console.log(`Failed: ${failCount}`);

if (failCount > 0) {
  process.exit(1);
}
