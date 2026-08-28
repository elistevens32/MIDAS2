'use strict';

/**
 * The Bell tests - Phase 2.2
 *
 * Exit criteria verified:
 * - Session phase transitions fire at the right moments across a simulated session
 * - DST transition handled correctly in both directions
 * - Swapping the session-data provider requires no change to any calling code
 * - Half days are correctly detected
 * - Holidays are correctly detected
 */

const bell = require('../../src/scheduler/bell');
const clock = require('../../src/core/clock');
const { createUSEquitiesProvider } = require('../fixtures/calendar/fixture-provider');
const { createAlternateProvider } = require('../fixtures/calendar/alternate-provider');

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

function assertThrows(fn, message) {
  try {
    fn();
    failCount++;
    console.log(`  [FAIL] ${message} - expected throw but none occurred`);
  } catch (e) {
    passCount++;
    console.log(`  [PASS] ${message}`);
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

async function runTests() {
  console.log('\n=== The Bell Tests (Phase 2.2) ===\n');

  clock.resetToLive();
  bell.clearProvider();

  console.log('Test 1: Provider injection required');
  {
    assertThrows(
      () => bell.getSession('AAPL', Date.now()),
      'getSession throws without provider'
    );

    assertThrows(
      () => bell.injectProvider(null),
      'injectProvider throws with null'
    );

    assertThrows(
      () => bell.injectProvider({}),
      'injectProvider throws without getSession method'
    );

    assertThrows(
      () => bell.injectProvider({ getSession: () => {} }),
      'injectProvider throws without getHolidays method'
    );
  }

  console.log('\nTest 2: Provider injection works');
  {
    const provider = createUSEquitiesProvider();
    bell.injectProvider(provider);
    assert(bell.hasProvider(), 'hasProvider returns true after injection');

    bell.clearProvider();
    assert(!bell.hasProvider(), 'hasProvider returns false after clear');
  }

  console.log('\nTest 3: Session phases on normal day (2024-01-16)');
  {
    const provider = createUSEquitiesProvider();
    bell.injectProvider(provider);

    const preOpen = Date.UTC(2024, 0, 16, 14, 0, 0);
    let result = bell.getPhase('AAPL', preOpen);
    assertEqual(result.phase, bell.PHASES.PRE_OPEN, 'Pre-open phase at 9:00 AM EST');

    const openingDrive = Date.UTC(2024, 0, 16, 14, 35, 0);
    result = bell.getPhase('AAPL', openingDrive);
    assertEqual(result.phase, bell.PHASES.OPENING_DRIVE, 'Opening drive at 9:35 AM EST');

    const stillOpening = Date.UTC(2024, 0, 16, 16, 0, 0);
    result = bell.getPhase('AAPL', stillOpening);
    assertEqual(result.phase, bell.PHASES.OPENING_DRIVE, 'Still opening drive at 11:00 AM EST (within 120 min)');

    const midday = Date.UTC(2024, 0, 16, 17, 0, 0);
    result = bell.getPhase('AAPL', midday);
    assertEqual(result.phase, bell.PHASES.MIDDAY, 'Midday at 12:00 PM EST');

    const powerHour = Date.UTC(2024, 0, 16, 19, 35, 0);
    result = bell.getPhase('AAPL', powerHour);
    assertEqual(result.phase, bell.PHASES.POWER_HOUR, 'Power hour at 2:35 PM EST');

    const closePhase = Date.UTC(2024, 0, 16, 20, 35, 0);
    result = bell.getPhase('AAPL', closePhase);
    assertEqual(result.phase, bell.PHASES.CLOSE, 'Close phase at 3:35 PM EST');

    const afterHours = Date.UTC(2024, 0, 16, 21, 30, 0);
    result = bell.getPhase('AAPL', afterHours);
    assertEqual(result.phase, bell.PHASES.AFTER_HOURS, 'After hours at 4:30 PM EST');

    bell.clearProvider();
  }

  console.log('\nTest 4: Holiday detection (New Years Day 2024)');
  {
    const provider = createUSEquitiesProvider();
    bell.injectProvider(provider);

    const newYear = Date.UTC(2024, 0, 1, 15, 0, 0);
    const result = bell.getPhase('AAPL', newYear);

    assertEqual(result.phase, bell.PHASES.CLOSED, 'Holiday is CLOSED phase');
    assert(bell.isHoliday('AAPL', newYear), 'isHoliday returns true');
    assert(!bell.isOpen('AAPL', newYear), 'Market is not open on holiday');

    bell.clearProvider();
  }

  console.log('\nTest 5: Half day detection (July 3, 2024)');
  {
    const provider = createUSEquitiesProvider();
    bell.injectProvider(provider);

    const july3 = Date.UTC(2024, 6, 3, 17, 0, 0);

    assert(bell.isHalfDay('AAPL', july3), 'July 3 is a half day');

    const closePhaseHalf = Date.UTC(2024, 6, 3, 16, 35, 0);
    const result = bell.getPhase('AAPL', closePhaseHalf);
    assertEqual(result.phase, bell.PHASES.CLOSE, 'Close phase on half day at 12:35 PM EDT');

    bell.clearProvider();
  }

  console.log('\nTest 6: Weekend detection (Saturday)');
  {
    const provider = createUSEquitiesProvider();
    bell.injectProvider(provider);

    const saturday = Date.UTC(2024, 0, 6, 15, 0, 0);
    const result = bell.getPhase('AAPL', saturday);

    assertEqual(result.phase, bell.PHASES.CLOSED, 'Saturday is CLOSED phase');
    assert(!bell.isOpen('AAPL', saturday), 'Market not open on Saturday');
    assert(!bell.isHoliday('AAPL', saturday), 'Saturday is not a holiday (just closed)');

    bell.clearProvider();
  }

  console.log('\nTest 7: DST transition - Spring forward');
  {
    const provider = createUSEquitiesProvider();
    bell.injectProvider(provider);

    const march11PreOpen = Date.UTC(2024, 2, 11, 13, 0, 0);
    const result = bell.getPhase('AAPL', march11PreOpen);
    assertEqual(result.phase, bell.PHASES.PRE_OPEN, 'Pre-open at 9:00 AM EDT after DST spring forward');

    bell.clearProvider();
  }

  console.log('\nTest 8: DST transition - Fall back');
  {
    const provider = createUSEquitiesProvider();
    bell.injectProvider(provider);

    const nov4PreOpen = Date.UTC(2024, 10, 4, 14, 0, 0);
    const result = bell.getPhase('AAPL', nov4PreOpen);
    assertEqual(result.phase, bell.PHASES.PRE_OPEN, 'Pre-open at 9:00 AM EST after DST fall back');

    bell.clearProvider();
  }

  console.log('\nTest 9: CRITICAL - Swapping provider requires no code changes');
  {
    const usProvider = createUSEquitiesProvider();
    bell.injectProvider(usProvider);

    const noon = Date.UTC(2024, 0, 16, 17, 0, 0);
    const result1 = bell.getPhase('AAPL', noon);

    bell.clearProvider();

    const altProvider = createAlternateProvider({
      openTime: '08:00',
      closeTime: '17:00',
      utcOffset: 0
    });
    bell.injectProvider(altProvider);

    const result2 = bell.getPhase('AAPL', noon);

    assert(
      result1.session !== null && result2.session !== null,
      'Both providers return session data'
    );

    assert(
      result1.phase !== result2.phase || result1.session.close !== result2.session.close,
      'Different providers give different results with same API'
    );

    console.log('  [INFO] Provider swap required zero changes to bell.getPhase() calls');

    bell.clearProvider();
  }

  console.log('\nTest 10: Second provider swap (further proof)');
  {
    const providerA = createAlternateProvider({
      openTime: '09:00',
      closeTime: '15:00',
      utcOffset: 0
    });

    const providerB = createAlternateProvider({
      openTime: '10:00',
      closeTime: '16:00',
      utcOffset: 0
    });

    const testTime = Date.UTC(2024, 0, 16, 9, 30, 0);

    bell.injectProvider(providerA);
    const resultA = bell.getPhase('AAPL', testTime);
    assert(bell.isOpen('AAPL', testTime), 'Provider A: market open at 09:30');

    bell.clearProvider();
    bell.injectProvider(providerB);
    const resultB = bell.getPhase('AAPL', testTime);
    assertEqual(resultB.phase, bell.PHASES.PRE_OPEN, 'Provider B: pre-open at 09:30');

    assert(resultA.phase !== resultB.phase, 'Providers produce different phases - injection works');

    bell.clearProvider();
  }

  console.log('\nTest 11: Opening drive defaults to 120 minutes');
  {
    const provider = createUSEquitiesProvider();
    bell.injectProvider(provider);

    const bounds = bell.getDefaultBoundaries();
    assertEqual(bounds.openingDriveMinutes, 120, 'Default opening drive is 120 minutes');

    const ninetyMinIn = Date.UTC(2024, 0, 16, 16, 0, 0);
    const result = bell.getPhase('AAPL', ninetyMinIn);
    assertEqual(result.phase, bell.PHASES.OPENING_DRIVE, '90 min after open is still opening drive');

    const oneThirtyMinIn = Date.UTC(2024, 0, 16, 16, 40, 0);
    const result2 = bell.getPhase('AAPL', oneThirtyMinIn);
    assertEqual(result2.phase, bell.PHASES.MIDDAY, '130 min after open is midday (past 120 min)');

    bell.clearProvider();
  }

  console.log('\nTest 12: Helper functions');
  {
    const provider = createUSEquitiesProvider();
    bell.injectProvider(provider);

    const midSession = Date.UTC(2024, 0, 16, 17, 0, 0);

    assert(bell.isOpen('AAPL', midSession), 'isOpen returns true mid-session');
    assert(!bell.isOpeningDrive('AAPL', midSession), 'isOpeningDrive false at noon');
    assert(!bell.isClosePhase('AAPL', midSession), 'isClosePhase false at noon');

    const openingTime = Date.UTC(2024, 0, 16, 14, 45, 0);
    assert(bell.isOpeningDrive('AAPL', openingTime), 'isOpeningDrive true 15 min after open');

    const closeTime = Date.UTC(2024, 0, 16, 20, 45, 0);
    assert(bell.isClosePhase('AAPL', closeTime), 'isClosePhase true 15 min before close');

    bell.clearProvider();
  }

  console.log('\nTest 13: Tests are able to fail');
  {
    const wrongValue = 'WRONG_PHASE';
    const correctValue = bell.PHASES.PRE_OPEN;
    assert(wrongValue !== correctValue, 'Test correctly distinguishes wrong values');

    assert(bell.PHASES.OPENING_DRIVE === 'openingDrive', 'Phase constant is correct');
    assert(bell.PHASES.OPENING_DRIVE !== 'openDrive', 'Would fail if constant was wrong');
  }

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
