'use strict';

/**
 * Break Classifier tests - Phase 6.2
 *
 * Exit criteria verified:
 * - Classification is a chain of registered modules
 * - A break claimed by no classifier is genuine
 * - A classifier that throws does not swallow the break
 * - Classifier order is explicit and deterministic
 * - The near-miss test: 300 expected, 299 observed escalates
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const breakClassifier = require('../../src/safety/break-classifier');
const tradingModes = require('../../src/safety/trading-modes');
const expectations = require('../../src/safety/expectations');

// Timing classifier
const timingClassifier = require('../../src/safety/classifiers/timing');
// Expected classifier
const expectedClassifier = require('../../src/safety/classifiers/expected');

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

function assertNotEqual(actual, expected, message) {
  if (actual !== expected) {
    passCount++;
    console.log(`  [PASS] ${message}`);
  } else {
    failCount++;
    console.log(`  [FAIL] ${message} - expected NOT ${expected}`);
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

  // Clear and re-register classifiers
  breakClassifier.clearClassifiers();
  expectations.clearAll();
}

function teardown() {
  breakClassifier.clearClassifiers();
  expectations.clearAll();

  // Clear any mode causes
  try {
    const causes = tradingModes.getActiveCauses();
    for (const cause of causes) {
      tradingModes.clearCause({
        causeKey: cause.cause_key,
        clearedBy: 'system:test',
        reason: 'Test cleanup'
      });
    }
  } catch (e) { /* ignore */ }

  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

console.log('\n=== Break Classifier Tests - Phase 6.2 ===\n');

// Test 1: Register classifier
console.log('Test 1: Register classifier');
setup();
try {
  breakClassifier.registerClassifier(timingClassifier);
  const classifiers = breakClassifier.getClassifiers();
  assertEqual(classifiers.length, 1, 'One classifier registered');
  assertEqual(classifiers[0].name, 'timing', 'Timing classifier registered');
} finally {
  teardown();
}

// Test 2: No classifier = genuine
console.log('\nTest 2: No classifier = genuine');
setup();
try {
  // Don't register any classifiers
  const result = breakClassifier.classifyBreak({
    type: 'position',
    localValue: 100,
    brokerValue: 200
  });

  assertEqual(result.classification, 'genuine', 'Unmatched break is genuine');
  assertEqual(result.isGenuine, true, 'isGenuine flag set');
  assertEqual(result.classifiedBy, null, 'No classifier claimed it');
} finally {
  teardown();
}

// Test 3: Classifier throws - break not swallowed
console.log('\nTest 3: Classifier throws - break not swallowed');
setup();
try {
  // Register a classifier that throws
  breakClassifier.registerClassifier({
    name: 'throwing-classifier',
    classify: () => { throw new Error('Test error'); }
  });

  const result = breakClassifier.classifyBreak({
    type: 'position',
    localValue: 100,
    brokerValue: 200
  });

  // Break should fall through to genuine
  assertEqual(result.classification, 'genuine', 'Break falls through to genuine');
  assert(result.classifierErrors !== undefined, 'Errors recorded');
  assertEqual(result.classifierErrors[0].classifierName, 'throwing-classifier', 'Error source recorded');
} finally {
  teardown();
}

// Test 4: Classifier order is deterministic
console.log('\nTest 4: Classifier order is deterministic');
setup();
try {
  // Register classifiers in order
  breakClassifier.registerClassifier({
    name: 'first',
    classify: () => ({ classification: 'timing', reason: 'first wins' })
  });
  breakClassifier.registerClassifier({
    name: 'second',
    classify: () => ({ classification: 'expected', reason: 'second would win' })
  });

  const result = breakClassifier.classifyBreak({ type: 'position' });

  assertEqual(result.classifiedBy, 'first', 'First classifier wins');
  assertEqual(result.classification, 'timing', 'First classification used');
} finally {
  teardown();
}

// Test 5: Timing classifier with working orders
console.log('\nTest 5: Timing classifier with working orders');
setup();
try {
  breakClassifier.registerClassifier(timingClassifier);

  const result = breakClassifier.classifyBreak({
    type: 'position',
    localValue: 0,
    brokerValue: 50,
    workingBuy: 100,
    workingSell: 0,
    envelopeMin: 0,
    envelopeMax: 100
  });

  assertEqual(result.classification, 'timing', 'Classified as timing');
  assert(result.reason.includes('buy'), 'Reason mentions buy orders');
} finally {
  teardown();
}

// Test 6: No working orders = not timing
console.log('\nTest 6: No working orders = not timing');
setup();
try {
  breakClassifier.registerClassifier(timingClassifier);

  const result = breakClassifier.classifyBreak({
    type: 'position',
    localValue: 100,
    brokerValue: 200,
    workingBuy: 0,
    workingSell: 0,
    envelopeMin: 100,
    envelopeMax: 100
  });

  // Should fall through to genuine (timing returns null)
  assertEqual(result.classification, 'genuine', 'No timing excuse without working orders');
} finally {
  teardown();
}

// Test 7: Expected classifier matches
console.log('\nTest 7: Expected classifier matches');
setup();
try {
  breakClassifier.registerClassifier(expectedClassifier);

  // Register an expectation
  const now = clock.now();
  expectations.register({ accountId: 'paper',
    symbol: 'AAPL',
    conId: 265598,
    source: 'fill',
    expectedQuantityDelta: 100,
    expectedAt: now,
    validFrom: now - 1000,
    validUntil: now + 30000
  });

  const result = breakClassifier.classifyBreak({
    type: 'position',
    symbol: 'AAPL',
    conId: 265598,
    localValue: 0,
    brokerValue: 100 // Delta of +100
  });

  assertEqual(result.classification, 'expected', 'Classified as expected');
  assert(result.expectationId !== undefined, 'Expectation ID returned');
} finally {
  teardown();
}

// Test 8: THE NEAR-MISS TEST
// 300 shares expected, 299 observed = escalate
console.log('\nTest 8: THE NEAR-MISS TEST (300 expected, 299 observed)');
setup();
try {
  breakClassifier.registerClassifier(expectedClassifier);

  // Register expectation for 300 shares
  const now = clock.now();
  expectations.register({ accountId: 'paper',
    symbol: 'AAPL',
    conId: 265598,
    source: 'fill',
    expectedQuantityDelta: 300, // Expecting 300
    expectedAt: now,
    validFrom: now - 1000,
    validUntil: now + 30000
  });

  // But broker shows only 299
  const result = breakClassifier.classifyBreak({
    type: 'position',
    symbol: 'AAPL',
    conId: 265598,
    localValue: 0,
    brokerValue: 299 // 299 is NOT 300
  });

  // MUST NOT match - near-miss is not a match
  assertNotEqual(result.classification, 'expected', 'Near-miss does NOT match');
  assertEqual(result.classification, 'genuine', 'Near-miss escalates to genuine');
  assertEqual(result.isGenuine, true, 'isGenuine flag set for near-miss');
} finally {
  teardown();
}

// Test 9: Process break escalates genuine
console.log('\nTest 9: Process break escalates genuine');
setup();
try {
  // No classifiers - break will be genuine
  const result = breakClassifier.processBreak({ accountId: 'paper',
    type: 'position',
    localValue: 100,
    brokerValue: 200
  });

  assertEqual(result.action, 'escalated', 'Action is escalated');
  assertEqual(tradingModes.getCurrentMode(), 'reduce_only', 'Mode is reduce_only');
} finally {
  teardown();
}

// Test 10: Break recorded in database
console.log('\nTest 10: Break recorded in database');
setup();
try {
  const result = breakClassifier.processBreak({ accountId: 'paper',
    type: 'position',
    symbol: 'AAPL',
    localValue: 100,
    brokerValue: 200
  });

  const breakData = breakClassifier.getBreak(result.breakId);
  assert(breakData !== null, 'Break recorded');
  assertEqual(breakData.type, 'position', 'Type recorded');
  assertEqual(breakData.classification, 'genuine', 'Classification recorded');
} finally {
  teardown();
}

// Test 11: Break aging
console.log('\nTest 11: Break aging');
setup();
try {
  // Record a break
  const breakId = breakClassifier.recordBreak({ accountId: 'paper',
    type: 'position',
    symbol: 'AAPL',
    localValue: 100,
    brokerValue: 200,
    classification: 'timing'
  });

  // Record again (same break)
  breakClassifier.recordBreak({ accountId: 'paper',
    type: 'position',
    symbol: 'AAPL',
    localValue: 100,
    brokerValue: 200,
    classification: 'timing'
  });

  const breakData = breakClassifier.getBreak(breakId);
  assertEqual(breakData.cycle_count, 2, 'Cycle count incremented');
} finally {
  teardown();
}

// Test 12: Aged timing break escalates
console.log('\nTest 12: Aged timing break escalates');
setup();
try {
  const breakId = breakClassifier.recordBreak({ accountId: 'paper',
    type: 'position',
    symbol: 'AAPL',
    localValue: 100,
    brokerValue: 200,
    classification: 'timing'
  });

  // Simulate aging
  for (let i = 0; i < 5; i++) {
    breakClassifier.recordBreak({ accountId: 'paper',
      type: 'position',
      symbol: 'AAPL',
      localValue: 100,
      brokerValue: 200,
      classification: 'timing'
    });
  }

  // Check if aged
  assert(breakClassifier.isAged(breakId, 5), 'Break is aged after 5 cycles');

  // Escalate
  breakClassifier.escalateTimingBreak(breakId);

  const breakData = breakClassifier.getBreak(breakId);
  assertEqual(breakData.classification, 'genuine', 'Classification changed to genuine');
  assertEqual(tradingModes.getCurrentMode(), 'reduce_only', 'Mode escalated');
} finally {
  teardown();
}

// Test 13: Resolve break
console.log('\nTest 13: Resolve break');
setup();
try {
  const breakId = breakClassifier.recordBreak({ accountId: 'paper',
    type: 'position',
    symbol: 'AAPL',
    localValue: 100,
    brokerValue: 200,
    classification: 'timing'
  });

  breakClassifier.resolveBreak(breakId, 'Position reconciled');

  const breakData = breakClassifier.getBreak(breakId);
  assert(breakData.resolved_at !== null, 'Resolved at set');
  assert(breakData.duration_ms !== null, 'Duration calculated');
  assertEqual(breakData.resolution, 'Position reconciled', 'Resolution recorded');
} finally {
  teardown();
}

// Test 14: Active breaks query
console.log('\nTest 14: Active breaks query');
setup();
try {
  breakClassifier.recordBreak({ accountId: 'paper',
    type: 'position',
    symbol: 'AAPL',
    localValue: 100,
    brokerValue: 200,
    classification: 'timing'
  });

  const active = breakClassifier.getActiveBreaks();
  assertEqual(active.length, 1, 'One active break');

  // Resolve it
  breakClassifier.resolveBreak(active[0].id, 'Resolved');

  const afterResolve = breakClassifier.getActiveBreaks();
  assertEqual(afterResolve.length, 0, 'No active breaks after resolve');
} finally {
  teardown();
}

// Test 15: No heuristic classification
// A mismatch matching no registered expectation escalates
console.log('\nTest 15: No heuristic classification path');
setup();
try {
  breakClassifier.registerClassifier(expectedClassifier);
  breakClassifier.registerClassifier(timingClassifier);

  // No expectations registered, no working orders
  // Even if the mismatch happens to look like a 2:1 split, it should NOT be classified
  const result = breakClassifier.classifyBreak({
    type: 'position',
    symbol: 'AAPL',
    conId: 265598,
    localValue: 100,
    brokerValue: 200, // Looks like a 2:1 split!
    workingBuy: 0,
    workingSell: 0,
    envelopeMin: 100,
    envelopeMax: 100
  });

  // NO heuristic classification - must escalate
  assertEqual(result.classification, 'genuine', 'No heuristic classification');
  assertEqual(result.isGenuine, true, 'Escalates without expectation');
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
