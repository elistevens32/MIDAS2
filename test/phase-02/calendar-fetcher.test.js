'use strict';

/**
 * Tests for calendar fetcher with source validation.
 *
 * Exit criteria verified:
 * - Calendar fetcher: a deliberately corrupted source response
 *   FAILS VALIDATION and leaves cached data INTACT
 * - Exchange calendar fails closed (unknown = closed)
 * - Market events fail open (unknown = empty)
 */

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const calendarFetcher = require('../../src/scheduler/calendar-fetcher');

// Test database path
const TEST_DB_PATH = path.join(__dirname, '../../data/test-calendar-fetcher.db');
const MIGRATIONS_DIR = path.join(__dirname, '../../migrations');

// Test utilities
function setupTestDb() {
  if (fs.existsSync(TEST_DB_PATH)) {
    fs.unlinkSync(TEST_DB_PATH);
  }
  db.initDb({ path: TEST_DB_PATH });
  const migrations = require('../../src/core/migrations');
  migrations.migrateUp(MIGRATIONS_DIR);
}

function teardownTestDb() {
  db.closeDb();
  if (fs.existsSync(TEST_DB_PATH)) {
    fs.unlinkSync(TEST_DB_PATH);
  }
  clock.resetToLive();
  calendarFetcher.clearSources();
  calendarFetcher.clearValidationErrors();
}

// Mock source providers
function createValidCalendarProvider(data) {
  return {
    fetch: async () => data
  };
}

function createCorruptedCalendarProvider() {
  return {
    fetch: async () => [
      { date: 'not-a-date', exchange: 'NYSE', status: 'open' },
      { date: '2024-01-15', status: 'open' },  // Missing exchange
      { date: '2024-01-16', exchange: 'NYSE', status: 'invalid_status' },
      { exchange: 'NYSE', status: 'open' },  // Missing date
    ]
  };
}

function createPartiallyCorruptedProvider() {
  return {
    fetch: async () => [
      { date: '2024-01-15', exchange: 'NYSE', status: 'open', open_time: '09:30', close_time: '16:00' },
      { date: 'bad-date', exchange: 'NYSE', status: 'open' },  // 1 bad entry
      { date: '2024-01-16', exchange: 'NYSE', status: 'open', open_time: '09:30', close_time: '16:00' },
    ]
  };
}

function createErrorProvider() {
  return {
    fetch: async () => {
      throw new Error('Network connection failed');
    }
  };
}

// Test runner
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    setupTestDb();
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${err.message}`);
    failed++;
  } finally {
    teardownTestDb();
  }
}

async function runTests() {
  console.log('\nCalendar Fetcher Tests');
  console.log('═'.repeat(50));

  // ─────────────────────────────────────────────────────────────────
  // Validation tests
  // ─────────────────────────────────────────────────────────────────

  await test('validateCalendarEntry accepts valid entry', () => {
    const result = calendarFetcher.validateCalendarEntry({
      date: '2024-01-15',
      exchange: 'NYSE',
      status: 'open',
      open_time: '09:30',
      close_time: '16:00'
    });

    assert.strictEqual(result.valid, true);
    assert.strictEqual(result.errors.length, 0);
  });

  await test('validateCalendarEntry rejects missing date', () => {
    const result = calendarFetcher.validateCalendarEntry({
      exchange: 'NYSE',
      status: 'open'
    });

    assert.strictEqual(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('date')));
  });

  await test('validateCalendarEntry rejects invalid date format', () => {
    const result = calendarFetcher.validateCalendarEntry({
      date: '01/15/2024',  // Wrong format
      exchange: 'NYSE',
      status: 'open'
    });

    assert.strictEqual(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('Invalid date format')));
  });

  await test('validateCalendarEntry rejects invalid status', () => {
    const result = calendarFetcher.validateCalendarEntry({
      date: '2024-01-15',
      exchange: 'NYSE',
      status: 'partially_open'  // Invalid
    });

    assert.strictEqual(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('Invalid status')));
  });

  await test('validateCalendarBatch rejects non-array input', () => {
    const result = calendarFetcher.validateCalendarBatch('not an array', 'test');

    assert.strictEqual(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('Expected array')));
  });

  await test('validateCalendarBatch rejects empty array', () => {
    const result = calendarFetcher.validateCalendarBatch([], 'test');

    assert.strictEqual(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('Empty calendar')));
  });

  await test('validateCalendarBatch detects duplicates', () => {
    const result = calendarFetcher.validateCalendarBatch([
      { date: '2024-01-15', exchange: 'NYSE', status: 'open' },
      { date: '2024-01-15', exchange: 'NYSE', status: 'open' }  // Duplicate
    ], 'test');

    assert.strictEqual(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('Duplicate')));
  });

  // ─────────────────────────────────────────────────────────────────
  // CRITICAL: Corrupted source rejection
  // ─────────────────────────────────────────────────────────────────

  await test('CRITICAL: corrupted source FAILS validation', async () => {
    calendarFetcher.registerSource('corrupted', createCorruptedCalendarProvider());

    const result = await calendarFetcher.fetchCalendar('corrupted');

    assert.strictEqual(result.success, false);
    assert.strictEqual(result.stored, 0);
    assert.ok(result.errors.length > 0);
  });

  await test('CRITICAL: corrupted source leaves cached data INTACT', async () => {
    // Step 1: First, store valid data
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    const validData = [
      { date: '2024-01-15', exchange: 'NYSE', status: 'open', open_time: '09:30', close_time: '16:00' },
      { date: '2024-01-16', exchange: 'NYSE', status: 'open', open_time: '09:30', close_time: '16:00' }
    ];

    calendarFetcher.registerSource('valid', createValidCalendarProvider(validData));

    const validResult = await calendarFetcher.fetchCalendar('valid');
    assert.strictEqual(validResult.success, true);
    assert.strictEqual(validResult.stored, 2);

    // Verify data is in cache
    const beforeCorruption = calendarFetcher.getCachedCalendar('NYSE');
    assert.strictEqual(beforeCorruption.length, 2);

    // Step 2: Now attempt to fetch corrupted data
    calendarFetcher.registerSource('corrupted', createCorruptedCalendarProvider());

    const corruptResult = await calendarFetcher.fetchCalendar('corrupted');
    assert.strictEqual(corruptResult.success, false);

    // Step 3: CRITICAL CHECK - verify cached data is UNCHANGED
    const afterCorruption = calendarFetcher.getCachedCalendar('NYSE');
    assert.strictEqual(afterCorruption.length, 2);
    assert.strictEqual(afterCorruption[0].date, '2024-01-15');
    assert.strictEqual(afterCorruption[1].date, '2024-01-16');
  });

  await test('batch with >20% invalid entries is rejected entirely', async () => {
    // 50% invalid = should reject
    calendarFetcher.registerSource('half_bad', {
      fetch: async () => [
        { date: '2024-01-15', exchange: 'NYSE', status: 'open' },  // valid
        { date: 'bad', exchange: 'NYSE', status: 'open' },         // invalid
      ]
    });

    const result = await calendarFetcher.fetchCalendar('half_bad');
    assert.strictEqual(result.success, false);
  });

  await test('validation errors are recorded for inspection', async () => {
    calendarFetcher.registerSource('errors_test', createCorruptedCalendarProvider());

    await calendarFetcher.fetchCalendar('errors_test');

    const errors = calendarFetcher.getValidationErrors();
    assert.strictEqual(errors.length, 1);
    assert.strictEqual(errors[0].source, 'errors_test');
    assert.ok(errors[0].errors.length > 0);
  });

  // ─────────────────────────────────────────────────────────────────
  // Fetch error handling
  // ─────────────────────────────────────────────────────────────────

  await test('fetch error is handled and recorded', async () => {
    calendarFetcher.registerSource('error_source', createErrorProvider());

    const result = await calendarFetcher.fetchCalendar('error_source');

    assert.strictEqual(result.success, false);
    assert.ok(result.errors.some(e => e.includes('Network connection')));
  });

  await test('consecutive failures are tracked', async () => {
    calendarFetcher.registerSource('failing', createErrorProvider());

    await calendarFetcher.fetchCalendar('failing');
    await calendarFetcher.fetchCalendar('failing');
    await calendarFetcher.fetchCalendar('failing');

    const failures = calendarFetcher.getConsecutiveFailures('failing');
    assert.strictEqual(failures, 3);
  });

  await test('successful fetch resets consecutive failures', async () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    // First, some failures
    calendarFetcher.registerSource('reset_test', createErrorProvider());
    await calendarFetcher.fetchCalendar('reset_test');
    await calendarFetcher.fetchCalendar('reset_test');

    let failures = calendarFetcher.getConsecutiveFailures('reset_test');
    assert.strictEqual(failures, 2);

    // Now succeed
    calendarFetcher.registerSource('reset_test', createValidCalendarProvider([
      { date: '2024-01-15', exchange: 'NYSE', status: 'open' }
    ]));
    await calendarFetcher.fetchCalendar('reset_test');

    failures = calendarFetcher.getConsecutiveFailures('reset_test');
    assert.strictEqual(failures, 0);
  });

  // ─────────────────────────────────────────────────────────────────
  // Fail postures
  // ─────────────────────────────────────────────────────────────────

  await test('exchange calendar fails CLOSED (unknown = closed)', () => {
    // No data in cache for this date
    const status = calendarFetcher.getCalendarStatus('NYSE', '2024-06-15');

    assert.strictEqual(status.status, 'closed');
    assert.strictEqual(status.source, 'fail_closed');
    assert.strictEqual(status.stale, true);
  });

  await test('market events fail OPEN (unknown = empty array)', () => {
    // No data in cache
    const events = calendarFetcher.getMarketEventsForDate('2024-06-15');

    assert.ok(Array.isArray(events));
    assert.strictEqual(events.length, 0);
  });

  await test('market events fetch error returns success (fail open)', async () => {
    calendarFetcher.registerSource('market_events_error', createErrorProvider());

    const result = await calendarFetcher.fetchMarketEvents('market_events_error');

    // Fail OPEN means the operation "succeeds" with empty data
    assert.strictEqual(result.success, true);
    assert.strictEqual(result.failedOpen, true);
  });

  // ─────────────────────────────────────────────────────────────────
  // Market events validation
  // ─────────────────────────────────────────────────────────────────

  await test('validateMarketEventEntry accepts valid entry', () => {
    const result = calendarFetcher.validateMarketEventEntry({
      date: '2024-01-31',
      type: 'FOMC',
      name: 'Federal Reserve Meeting',
      event_time: '14:00'
    });

    assert.strictEqual(result.valid, true);
  });

  await test('validateMarketEventEntry rejects missing type', () => {
    const result = calendarFetcher.validateMarketEventEntry({
      date: '2024-01-31',
      name: 'Some Event'
    });

    assert.strictEqual(result.valid, false);
    assert.ok(result.errors.some(e => e.includes('type')));
  });

  await test('empty market events batch is valid (fail open)', () => {
    const result = calendarFetcher.validateMarketEventBatch([], 'test');

    // Empty is OK for market events (fail open)
    assert.strictEqual(result.valid, true);
  });

  // ─────────────────────────────────────────────────────────────────
  // Valid data storage
  // ─────────────────────────────────────────────────────────────────

  await test('valid calendar data is stored correctly', async () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    calendarFetcher.registerSource('store_test', createValidCalendarProvider([
      { date: '2024-01-15', exchange: 'NYSE', status: 'open', open_time: '09:30', close_time: '16:00' },
      { date: '2024-01-16', exchange: 'NYSE', status: 'early_close', open_time: '09:30', close_time: '13:00' }
    ]));

    const result = await calendarFetcher.fetchCalendar('store_test');

    assert.strictEqual(result.success, true);
    assert.strictEqual(result.stored, 2);

    const cached = calendarFetcher.getCachedCalendar('NYSE');
    assert.strictEqual(cached.length, 2);
    assert.strictEqual(cached[0].status, 'open');
    assert.strictEqual(cached[1].status, 'early_close');
  });

  await test('getCalendarStatus returns cached data with staleness', async () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    calendarFetcher.registerSource('staleness_test', createValidCalendarProvider([
      { date: '2024-01-15', exchange: 'NYSE', status: 'open', open_time: '09:30', close_time: '16:00' }
    ]));

    await calendarFetcher.fetchCalendar('staleness_test');

    // Fresh data
    let status = calendarFetcher.getCalendarStatus('NYSE', '2024-01-15');
    assert.strictEqual(status.status, 'open');
    assert.strictEqual(status.stale, false);

    // Advance time past staleness threshold
    clock.setTestTime(baseTime + 8 * 24 * 60 * 60 * 1000); // 8 days later

    status = calendarFetcher.getCalendarStatus('NYSE', '2024-01-15');
    assert.strictEqual(status.status, 'open');
    assert.strictEqual(status.stale, true);
  });

  await test('upsert updates existing calendar entries', async () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    // First fetch
    calendarFetcher.registerSource('upsert_test', createValidCalendarProvider([
      { date: '2024-01-15', exchange: 'NYSE', status: 'open', open_time: '09:30', close_time: '16:00' }
    ]));
    await calendarFetcher.fetchCalendar('upsert_test');

    // Second fetch with updated data
    calendarFetcher.registerSource('upsert_test', createValidCalendarProvider([
      { date: '2024-01-15', exchange: 'NYSE', status: 'early_close', open_time: '09:30', close_time: '13:00' }
    ]));
    await calendarFetcher.fetchCalendar('upsert_test');

    const cached = calendarFetcher.getCachedCalendar('NYSE');
    assert.strictEqual(cached.length, 1);  // Still 1, not 2
    assert.strictEqual(cached[0].status, 'early_close');  // Updated
  });

  // ─────────────────────────────────────────────────────────────────
  // Discrepancy recording
  // ─────────────────────────────────────────────────────────────────

  await test('discrepancies are recorded', () => {
    const baseTime = Date.UTC(2024, 0, 15, 12, 0, 0);
    clock.setTestTime(baseTime);

    calendarFetcher.recordDiscrepancy({
      date: '2024-01-15',
      instrument: 'SPY',
      ibkrValue: 'open',
      otherValue: 'closed',
      otherSource: 'test_source',
      resolution: 'ibkr_wins'
    });

    const discrepancies = db.query('SELECT * FROM calendar_discrepancies');
    assert.strictEqual(discrepancies.length, 1);
    assert.strictEqual(discrepancies[0].resolution, 'ibkr_wins');
  });

  // ─────────────────────────────────────────────────────────────────
  // Summary
  // ─────────────────────────────────────────────────────────────────

  console.log('\n' + '─'.repeat(50));
  console.log(`Results: ${passed} passed, ${failed} failed`);

  return failed === 0;
}

// Run if executed directly
if (require.main === module) {
  runTests()
    .then(success => process.exit(success ? 0 : 1))
    .catch(err => {
      console.error('Test runner error:', err);
      process.exit(1);
    });
}

module.exports = { runTests };
