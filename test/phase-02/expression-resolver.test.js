'use strict';

/**
 * Expression resolver tests - Phase 2.3
 *
 * Exit criteria verified:
 * - A session-relative expression (close-30m) resolves correctly on a normal day AND on a half day
 */

const resolver = require('../../src/scheduler/expression-resolver');
const bell = require('../../src/scheduler/bell');
const clock = require('../../src/core/clock');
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

function assertApproxEqual(actual, expected, toleranceMs, message) {
  const diff = Math.abs(actual - expected);
  if (diff <= toleranceMs) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message} - expected ~${expected}, got ${actual} (diff: ${diff}ms)`);
  }
}

async function runTests() {
  console.log('\n=== Expression Resolver Tests (Phase 2.3) ===\n');

  // Setup
  clock.resetToLive();
  bell.clearProvider();

  const provider = createUSEquitiesProvider();
  bell.injectProvider(provider);

  // Test 1: Parse session-relative expressions
  console.log('Test 1: Parse session-relative expressions');
  {
    const parsed1 = resolver.parseSessionRelative('close-30m');
    assertEqual(parsed1.anchor, 'close', 'close-30m anchor is close');
    assertEqual(parsed1.offsetMs, -30 * 60 * 1000, 'close-30m offset is -30 minutes');

    const parsed2 = resolver.parseSessionRelative('open+15m');
    assertEqual(parsed2.anchor, 'open', 'open+15m anchor is open');
    assertEqual(parsed2.offsetMs, 15 * 60 * 1000, 'open+15m offset is +15 minutes');

    const parsed3 = resolver.parseSessionRelative('close-2h');
    assertEqual(parsed3.anchor, 'close', 'close-2h anchor is close');
    assertEqual(parsed3.offsetMs, -2 * 60 * 60 * 1000, 'close-2h offset is -2 hours');

    const parsed4 = resolver.parseSessionRelative('open+30s');
    assertEqual(parsed4.anchor, 'open', 'open+30s anchor is open');
    assertEqual(parsed4.offsetMs, 30 * 1000, 'open+30s offset is +30 seconds');

    const invalid = resolver.parseSessionRelative('invalid');
    assertEqual(invalid, null, 'Invalid expression returns null');
  }

  // Test 2: Resolve close-30m on NORMAL day (Jan 16, 2024)
  console.log('\nTest 2: Resolve close-30m on NORMAL day (Jan 16, 2024)');
  {
    // January 16, 2024 - normal trading day
    // Close is 4:00 PM EST = 21:00 UTC
    // close-30m should be 3:30 PM EST = 20:30 UTC

    const normalDay = Date.UTC(2024, 0, 16, 15, 0, 0); // Midday

    const result = resolver.resolveSessionRelative('close-30m', 'AAPL', normalDay);

    assert(result.resolved !== null, 'close-30m resolved on normal day');
    assert(!result.isHalfDay, 'Normal day is not a half day');
    assertEqual(result.anchor, 'close', 'Anchor is close');
    assertEqual(result.offsetMs, -30 * 60 * 1000, 'Offset is -30 minutes');

    // Expected: 21:00 UTC - 30 min = 20:30 UTC
    const expectedClose = Date.UTC(2024, 0, 16, 21, 0, 0);
    const expectedResolved = expectedClose - (30 * 60 * 1000);

    assertEqual(result.resolved, expectedResolved, `close-30m resolves to 20:30 UTC on normal day`);

    // Double-check by formatting
    const resolvedDate = new Date(result.resolved);
    assertEqual(resolvedDate.getUTCHours(), 20, 'Resolved hour is 20 UTC');
    assertEqual(resolvedDate.getUTCMinutes(), 30, 'Resolved minute is 30');
  }

  // Test 3: Resolve close-30m on HALF DAY (July 3, 2024)
  console.log('\nTest 3: Resolve close-30m on HALF DAY (July 3, 2024)');
  {
    // Clear cache to ensure fresh lookup for different date
    bell.clearCache();

    // July 3, 2024 - half day (Independence Day Eve)
    // Close is 1:00 PM EDT = 17:00 UTC
    // close-30m should be 12:30 PM EDT = 16:30 UTC

    const halfDay = Date.UTC(2024, 6, 3, 15, 0, 0); // Morning

    const result = resolver.resolveSessionRelative('close-30m', 'AAPL', halfDay);

    assert(result.resolved !== null, 'close-30m resolved on half day');
    assert(result.isHalfDay, 'July 3 is detected as half day');
    assertEqual(result.anchor, 'close', 'Anchor is close');

    // Expected: 17:00 UTC - 30 min = 16:30 UTC
    const expectedClose = Date.UTC(2024, 6, 3, 17, 0, 0);
    const expectedResolved = expectedClose - (30 * 60 * 1000);

    assertEqual(result.resolved, expectedResolved, `close-30m resolves to 16:30 UTC on half day`);

    // Double-check by formatting
    const resolvedDate = new Date(result.resolved);
    assertEqual(resolvedDate.getUTCHours(), 16, 'Resolved hour is 16 UTC');
    assertEqual(resolvedDate.getUTCMinutes(), 30, 'Resolved minute is 30');
  }

  // Test 4: Compare normal day vs half day - time of day difference
  console.log('\nTest 4: Compare close-30m normal day vs half day - time of day');
  {
    // Clear cache to ensure fresh lookups
    bell.clearCache();

    const normalDay = Date.UTC(2024, 0, 16, 12, 0, 0);
    const halfDay = Date.UTC(2024, 6, 3, 12, 0, 0);

    const normalResult = resolver.resolveSessionRelative('close-30m', 'AAPL', normalDay);
    const halfResult = resolver.resolveSessionRelative('close-30m', 'AAPL', halfDay);

    // Extract time of day (hour:minute) from each resolved time
    const normalResolved = new Date(normalResult.resolved);
    const halfResolved = new Date(halfResult.resolved);

    // Normal day close-30m: 20:30 UTC (3:30 PM EST)
    // Half day close-30m: 16:30 UTC (12:30 PM EDT)
    // The half day time-of-day is earlier

    const normalTimeOfDay = normalResolved.getUTCHours() * 60 + normalResolved.getUTCMinutes();
    const halfTimeOfDay = halfResolved.getUTCHours() * 60 + halfResolved.getUTCMinutes();

    assert(
      halfTimeOfDay < normalTimeOfDay,
      `Half day close-30m (${halfResolved.getUTCHours()}:${halfResolved.getUTCMinutes()} UTC) is earlier in day than normal (${normalResolved.getUTCHours()}:${normalResolved.getUTCMinutes()} UTC)`
    );

    // Half day close-30m should be at 16:30 UTC, normal at 20:30 UTC
    // That's a 4-hour difference in time-of-day
    const diffMinutes = normalTimeOfDay - halfTimeOfDay;
    assertEqual(diffMinutes, 4 * 60, 'Half day close-30m is 4 hours earlier in the day');

    // Verify both results are valid
    assert(normalResult.resolved !== null && halfResult.resolved !== null, 'Both days resolved');
  }

  // Test 5: Resolve open+15m on normal day
  console.log('\nTest 5: Resolve open+15m on normal day');
  {
    const normalDay = Date.UTC(2024, 0, 16, 12, 0, 0);

    const result = resolver.resolveSessionRelative('open+15m', 'AAPL', normalDay);

    assert(result.resolved !== null, 'open+15m resolved');

    // Open is 9:30 AM EST = 14:30 UTC
    // open+15m should be 9:45 AM EST = 14:45 UTC
    const resolvedDate = new Date(result.resolved);
    assertEqual(resolvedDate.getUTCHours(), 14, 'Resolved hour is 14 UTC');
    assertEqual(resolvedDate.getUTCMinutes(), 45, 'Resolved minute is 45');
  }

  // Test 6: No session on holiday
  console.log('\nTest 6: Expression fails on holiday');
  {
    // Clear cache to ensure fresh lookup
    bell.clearCache();

    const holiday = Date.UTC(2024, 0, 1, 12, 0, 0); // New Year's Day

    const result = resolver.resolveSessionRelative('close-30m', 'AAPL', holiday);

    assert(result.resolved === null, 'No resolution on holiday');
    assert(result.error !== undefined, 'Error message provided');
  }

  // Test 7: No session on weekend
  console.log('\nTest 7: Expression fails on weekend');
  {
    // Clear cache to ensure fresh lookup
    bell.clearCache();

    const saturday = Date.UTC(2024, 0, 6, 12, 0, 0);

    const result = resolver.resolveSessionRelative('close-30m', 'AAPL', saturday);

    assert(result.resolved === null, 'No resolution on weekend');
    assert(result.error !== undefined, 'Error message provided');
  }

  // Test 8: Cron expression parsing
  console.log('\nTest 8: Cron expression parsing');
  {
    assert(resolver.isCron('30 14 * * 1-5'), 'Valid cron recognized');
    assert(resolver.isCron('0 9 1 * *'), 'Valid cron with dom recognized');
    assert(!resolver.isCron('invalid'), 'Invalid string not recognized as cron');
    assert(!resolver.isCron('close-30m'), 'Session-relative not recognized as cron');
  }

  // Test 9: Get next cron time
  console.log('\nTest 9: Get next cron time');
  {
    // Every hour at :00
    const afterTime = Date.UTC(2024, 0, 16, 14, 30, 0);
    const result = resolver.getNextCronTime('0 * * * *', afterTime);

    assert(result.next !== null, 'Next cron time found');

    // Should be 15:00 UTC
    const nextDate = new Date(result.next);
    assertEqual(nextDate.getUTCHours(), 15, 'Next hour is 15 UTC');
    assertEqual(nextDate.getUTCMinutes(), 0, 'Next minute is 0');
  }

  // Test 10: isSessionRelative helper
  console.log('\nTest 10: isSessionRelative helper');
  {
    assert(resolver.isSessionRelative('close-30m'), 'close-30m is session-relative');
    assert(resolver.isSessionRelative('open+15m'), 'open+15m is session-relative');
    assert(resolver.isSessionRelative('CLOSE-2h'), 'Case insensitive');
    assert(!resolver.isSessionRelative('30 14 * * *'), 'Cron is not session-relative');
    assert(!resolver.isSessionRelative('invalid'), 'Invalid is not session-relative');
  }

  // Test 11: Resolve generic function
  console.log('\nTest 11: Resolve generic function');
  {
    const normalDay = Date.UTC(2024, 0, 16, 12, 0, 0);

    const sessionResult = resolver.resolve('close-30m', { symbol: 'AAPL', timestamp: normalDay });
    assertEqual(sessionResult.type, 'session_relative', 'Session expression has correct type');
    assert(sessionResult.resolved !== null, 'Session expression resolved');

    const cronResult = resolver.resolve('0 15 * * *', { timestamp: normalDay });
    assertEqual(cronResult.type, 'cron', 'Cron expression has correct type');
    assert(cronResult.resolved !== null, 'Cron expression resolved');

    // Session-relative without symbol should error
    const noSymbol = resolver.resolve('close-30m', { timestamp: normalDay });
    assert(noSymbol.error !== undefined, 'Session expression without symbol errors');
  }

  // Test 12: Tests can fail
  console.log('\nTest 12: Tests can fail');
  {
    // Verify we correctly detect wrong values
    const wrongOffset = -31 * 60 * 1000;
    const correctOffset = -30 * 60 * 1000;
    assert(wrongOffset !== correctOffset, 'Test can detect wrong offset');

    const parsed = resolver.parseSessionRelative('close-30m');
    assert(parsed.offsetMs === correctOffset, 'Parsed offset is exactly correct');
    assert(parsed.offsetMs !== wrongOffset, 'Test would fail with wrong value');
  }

  // Cleanup
  bell.clearProvider();

  console.log('\n=== Summary ===');
  console.log(`Passed: ${passCount}`);
  console.log(`Failed: ${failCount}`);

  if (failCount > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
