'use strict';

/**
 * IBKR Session Provider tests - Phase 5.3
 *
 * Exit criteria verified:
 * - The Bell's session data now comes from reqContractDetails, not fixtures
 * - NO CALLING CODE CHANGES - provider swap works with same interface
 * - Exchange calendar fails closed against unavailable contract
 * - IBKR-versus-cached discrepancy logged with IBKR winning
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const instrumentSpec = require('../../src/broker/instrument-spec');
const bell = require('../../src/scheduler/bell');
const { createIBKRProvider, parseTradingHours, getEasternOffset, logDiscrepancy, getDiscrepancies } = require('../../src/broker/ibkr-session-provider');
const { createUSEquitiesProvider } = require('../fixtures/calendar/fixture-provider');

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
  clock.resetToLive();
  bell.clearProvider();
}

function teardown() {
  instrumentSpec.clearAll();
  bell.clearProvider();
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
console.log('\n=== IBKR Session Provider Tests - Phase 5.3 ===\n');

// Test 1: Parse trading hours string
console.log('Test 1: Parse trading hours string');
setup();
try {
  const hours = '20241223:0930-1600;20241224:0930-1300;20241225:CLOSED';
  const parsed = parseTradingHours(hours);

  assertNotNull(parsed['2024-12-23'], 'Dec 23 parsed');
  assertEqual(parsed['2024-12-23'].openHour, 9, 'Dec 23 open hour');
  assertEqual(parsed['2024-12-23'].closeHour, 16, 'Dec 23 close hour');

  assertNotNull(parsed['2024-12-24'], 'Dec 24 parsed');
  assertEqual(parsed['2024-12-24'].closeHour, 13, 'Dec 24 early close');
  assertEqual(parsed['2024-12-24'].halfDay, true, 'Dec 24 is half day');

  assertNotNull(parsed['2024-12-25'], 'Dec 25 parsed');
  assertEqual(parsed['2024-12-25'].closed, true, 'Dec 25 is closed');
} finally {
  teardown();
}

// Test 2: Eastern timezone offset (EST)
console.log('\nTest 2: Eastern timezone offset (EST)');
setup();
try {
  // January 15, 2024 - EST (UTC-5)
  const jan15 = Date.UTC(2024, 0, 15, 12, 0, 0);
  const offset = getEasternOffset(jan15);
  assertEqual(offset, 5, 'EST is UTC-5');
} finally {
  teardown();
}

// Test 3: Eastern timezone offset (EDT)
console.log('\nTest 3: Eastern timezone offset (EDT)');
setup();
try {
  // July 15, 2024 - EDT (UTC-4)
  const jul15 = Date.UTC(2024, 6, 15, 12, 0, 0);
  const offset = getEasternOffset(jul15);
  assertEqual(offset, 4, 'EDT is UTC-4');
} finally {
  teardown();
}

// Test 4: IBKR provider implements same interface as fixture provider
console.log('\nTest 4: IBKR provider implements same interface as fixture provider');
setup();
try {
  const ibkrProvider = createIBKRProvider();
  const fixtureProvider = createUSEquitiesProvider();

  // Both have getSession
  assertEqual(typeof ibkrProvider.getSession, 'function', 'IBKR has getSession');
  assertEqual(typeof fixtureProvider.getSession, 'function', 'Fixture has getSession');

  // Both have getHolidays
  assertEqual(typeof ibkrProvider.getHolidays, 'function', 'IBKR has getHolidays');
  assertEqual(typeof fixtureProvider.getHolidays, 'function', 'Fixture has getHolidays');
} finally {
  teardown();
}

// Test 5: The Bell works with IBKR provider (NO CODE CHANGES)
console.log('\nTest 5: The Bell works with IBKR provider (NO CODE CHANGES)');
setup();
try {
  // Store an instrument with trading hours
  instrumentSpec.upsertFromContractDetails({
    conId: 265598,
    symbol: 'AAPL',
    secType: 'STK',
    exchange: 'NASDAQ',
    currency: 'USD',
    multiplier: 1,
    minTick: 0.01,
    tradingHours: '20240715:0930-1600'
  });

  // Inject IBKR provider into The Bell
  const ibkrProvider = createIBKRProvider();
  bell.injectProvider(ibkrProvider);

  // Use The Bell exactly as before
  const jul15_noon = Date.UTC(2024, 6, 15, 16, 0, 0); // Noon ET = 16:00 UTC during EDT
  const phase = bell.getPhase('AAPL', jul15_noon);

  assertNotNull(phase, 'Phase returned');
  assertEqual(phase.phase, 'midday', 'Phase is midday at noon');
  assert(bell.isOpen('AAPL', jul15_noon), 'Market is open');
} finally {
  teardown();
}

// Test 6: Fails closed when no instrument data (Standing Constraint 20)
console.log('\nTest 6: Fails closed when no instrument data');
setup();
try {
  const ibkrProvider = createIBKRProvider();
  bell.injectProvider(ibkrProvider);

  // Try to get phase for unknown symbol - use a known weekday (Monday Jul 15, 2024)
  const weekday = Date.UTC(2024, 6, 15, 16, 0, 0);
  const result = bell.getPhase('UNKNOWN', weekday);

  assertEqual(result.phase, 'closed', 'Phase is closed for unknown symbol');
  assertEqual(result.reason, 'no_session_times', 'Reason indicates no session');
} finally {
  teardown();
}

// Test 7: Weekend detection
console.log('\nTest 7: Weekend detection');
setup();
try {
  instrumentSpec.upsertFromContractDetails({
    conId: 265598, symbol: 'AAPL', secType: 'STK', exchange: 'NASDAQ',
    currency: 'USD', multiplier: 1, minTick: 0.01
  });

  const ibkrProvider = createIBKRProvider();
  bell.injectProvider(ibkrProvider);

  // Saturday July 13, 2024
  const saturday = Date.UTC(2024, 6, 13, 12, 0, 0);
  const phase = bell.getPhase('AAPL', saturday);

  assertEqual(phase.phase, 'closed', 'Closed on Saturday');
  assertEqual(phase.reason, 'weekend', 'Reason is weekend');
} finally {
  teardown();
}

// Test 8: Holiday detection from trading hours
console.log('\nTest 8: Holiday detection from trading hours');
setup();
try {
  instrumentSpec.upsertFromContractDetails({
    conId: 265598, symbol: 'AAPL', secType: 'STK', exchange: 'NASDAQ',
    currency: 'USD', multiplier: 1, minTick: 0.01,
    tradingHours: '20241224:0930-1300;20241225:CLOSED'
  });

  const ibkrProvider = createIBKRProvider();
  bell.injectProvider(ibkrProvider);

  // Christmas 2024
  const christmas = Date.UTC(2024, 11, 25, 16, 0, 0);
  const phase = bell.getPhase('AAPL', christmas);

  assertEqual(phase.phase, 'closed', 'Closed on Christmas');
  assert(bell.isHoliday('AAPL', christmas), 'Is marked as holiday');
} finally {
  teardown();
}

// Test 9: Half day detection
console.log('\nTest 9: Half day detection');
setup();
try {
  instrumentSpec.upsertFromContractDetails({
    conId: 265598, symbol: 'AAPL', secType: 'STK', exchange: 'NASDAQ',
    currency: 'USD', multiplier: 1, minTick: 0.01,
    tradingHours: '20241224:0930-1300'
  });

  const ibkrProvider = createIBKRProvider();
  bell.injectProvider(ibkrProvider);

  // Christmas Eve 2024
  const christmasEve = Date.UTC(2024, 11, 24, 15, 0, 0); // 10 AM ET
  const session = ibkrProvider.getSession('AAPL', christmasEve);

  assertEqual(session.isHalfDay, true, 'Christmas Eve is half day');
} finally {
  teardown();
}

// Test 10: Discrepancy logging
console.log('\nTest 10: Discrepancy logging');
setup();
try {
  logDiscrepancy({
    date: '2024-07-15',
    symbol: 'AAPL',
    ibkrValue: { open: '09:30', close: '16:00' },
    cachedValue: { open: '09:30', close: '15:00' },
    cachedSource: 'calendar_api'
  });

  const discrepancies = getDiscrepancies(10);
  assertEqual(discrepancies.length, 1, 'Discrepancy logged');
  assertEqual(discrepancies[0].resolution, 'ibkr_wins', 'Resolution is ibkr_wins');
} finally {
  teardown();
}

// Test 11: Provider swap with same calling code
console.log('\nTest 11: Provider swap with same calling code (CRITICAL)');
setup();
try {
  // First use fixture provider
  const fixtureProvider = createUSEquitiesProvider();
  bell.injectProvider(fixtureProvider);

  const jul15_fixture = Date.UTC(2024, 6, 15, 16, 0, 0);
  const phaseFixture = bell.getPhase('AAPL', jul15_fixture);

  // Now swap to IBKR provider (NO CODE CHANGES TO CALLING CODE)
  instrumentSpec.upsertFromContractDetails({
    conId: 265598, symbol: 'AAPL', secType: 'STK', exchange: 'NASDAQ',
    currency: 'USD', multiplier: 1, minTick: 0.01,
    tradingHours: '20240715:0930-1600'
  });

  const ibkrProvider = createIBKRProvider();
  bell.injectProvider(ibkrProvider);

  // SAME CALLING CODE
  const phaseIBKR = bell.getPhase('AAPL', jul15_fixture);

  // Both work
  assertNotNull(phaseFixture, 'Fixture provider works');
  assertNotNull(phaseIBKR, 'IBKR provider works');
  assertEqual(phaseFixture.phase, phaseIBKR.phase, 'Both return same phase');
} finally {
  teardown();
}

// Test 12: getHolidays from trading hours
console.log('\nTest 12: getHolidays from trading hours');
setup();
try {
  instrumentSpec.upsertFromContractDetails({
    conId: 265598, symbol: 'AAPL', secType: 'STK', exchange: 'NASDAQ',
    currency: 'USD', multiplier: 1, minTick: 0.01,
    tradingHours: '20241224:0930-1300;20241225:CLOSED;20250101:CLOSED'
  });

  const ibkrProvider = createIBKRProvider();
  const holidays2024 = ibkrProvider.getHolidays('AAPL', 2024);
  const holidays2025 = ibkrProvider.getHolidays('AAPL', 2025);

  assertEqual(holidays2024.length, 1, 'One holiday in 2024');
  assertEqual(holidays2024[0].date, '2024-12-25', 'Christmas 2024');

  assertEqual(holidays2025.length, 1, 'One holiday in 2025');
  assertEqual(holidays2025[0].date, '2025-01-01', 'New Years 2025');
} finally {
  teardown();
}

// Test 13: Default hours when no specific trading hours
console.log('\nTest 13: Default hours when no specific trading hours');
setup();
try {
  // Instrument without trading hours
  instrumentSpec.upsertFromContractDetails({
    conId: 265598, symbol: 'AAPL', secType: 'STK', exchange: 'NASDAQ',
    currency: 'USD', multiplier: 1, minTick: 0.01
    // No tradingHours
  });

  const ibkrProvider = createIBKRProvider();
  const jul15 = Date.UTC(2024, 6, 15, 12, 0, 0);
  const session = ibkrProvider.getSession('AAPL', jul15);

  assertEqual(session.source, 'default', 'Source is default');
  assertNotNull(session.open, 'Open time provided');
  assertNotNull(session.close, 'Close time provided');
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
