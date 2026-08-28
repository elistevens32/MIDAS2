'use strict';

/**
 * Bracket Validator Tests - Phase 9.3
 *
 * Tests that wrong-side stops are caught and escalated.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const bracketValidator = require('../../src/orders/bracket-validator');

let passCount = 0;
let failCount = 0;
let testDbPath;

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

console.log('\n=== Bracket Validator Tests - Phase 9.3 ===\n');

// Setup
testDbPath = path.join(os.tmpdir(), `midas-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
db.initDb({ path: testDbPath });
const migrationsDir = path.join(__dirname, '../../migrations');
migrations.migrateUp(migrationsDir);

try {

// Test 1: Valid long bracket
console.log('Test 1: Valid long bracket');
{
  const result = bracketValidator.validateBracket({
    entry: {
      action: 'BUY',
      decisionPriceCents: 10000,
      quantity: 100
    },
    stop: {
      action: 'SELL',
      stopPriceCents: 9800,
      quantity: 100
    },
    target: {
      action: 'SELL',
      limitPriceCents: 10400,
      quantity: 100
    },
    direction: 'long'
  });

  assertEqual(result.valid, true, 'Long bracket is valid');
  assertEqual(result.errors.length, 0, 'No errors');
}

// Test 2: Valid short bracket
console.log('\nTest 2: Valid short bracket');
{
  const result = bracketValidator.validateBracket({
    entry: {
      action: 'SELL',
      decisionPriceCents: 10000,
      quantity: 100
    },
    stop: {
      action: 'BUY',
      stopPriceCents: 10200,
      quantity: 100
    },
    target: {
      action: 'BUY',
      limitPriceCents: 9600,
      quantity: 100
    },
    direction: 'short'
  });

  assertEqual(result.valid, true, 'Short bracket is valid');
  assertEqual(result.errors.length, 0, 'No errors');
}

// Test 3: WRONG-SIDE STOP - long position with stop above entry
console.log('\nTest 3: WRONG-SIDE STOP - long with stop above entry');
{
  const result = bracketValidator.validateBracket({
    entry: {
      action: 'BUY',
      decisionPriceCents: 10000,
      quantity: 100
    },
    stop: {
      action: 'SELL',
      stopPriceCents: 10200, // WRONG: above entry for long
      quantity: 100
    },
    target: {
      action: 'SELL',
      limitPriceCents: 10400,
      quantity: 100
    },
    direction: 'long'
  });

  assertEqual(result.valid, false, 'Invalid bracket');
  assert(result.errors.some(e => e.includes('WRONG-SIDE')), 'Error mentions WRONG-SIDE');
  assert(result.errors.some(e => e.includes('stop')), 'Error mentions stop');
}

// Test 4: WRONG-SIDE STOP - short position with stop below entry
console.log('\nTest 4: WRONG-SIDE STOP - short with stop below entry');
{
  const result = bracketValidator.validateBracket({
    entry: {
      action: 'SELL',
      decisionPriceCents: 10000,
      quantity: 100
    },
    stop: {
      action: 'BUY',
      stopPriceCents: 9800, // WRONG: below entry for short
      quantity: 100
    },
    target: {
      action: 'BUY',
      limitPriceCents: 9600,
      quantity: 100
    },
    direction: 'short'
  });

  assertEqual(result.valid, false, 'Invalid bracket');
  assert(result.errors.some(e => e.includes('WRONG-SIDE')), 'Error mentions WRONG-SIDE');
}

// Test 5: WRONG-SIDE TARGET - long position with target below entry
console.log('\nTest 5: WRONG-SIDE TARGET - long with target below entry');
{
  const result = bracketValidator.validateBracket({
    entry: {
      action: 'BUY',
      decisionPriceCents: 10000,
      quantity: 100
    },
    stop: {
      action: 'SELL',
      stopPriceCents: 9800,
      quantity: 100
    },
    target: {
      action: 'SELL',
      limitPriceCents: 9600, // WRONG: below entry for long
      quantity: 100
    },
    direction: 'long'
  });

  assertEqual(result.valid, false, 'Invalid bracket');
  assert(result.errors.some(e => e.includes('WRONG-SIDE')), 'Error mentions WRONG-SIDE');
  assert(result.errors.some(e => e.includes('target')), 'Error mentions target');
}

// Test 6: WRONG-SIDE TARGET - short position with target above entry
console.log('\nTest 6: WRONG-SIDE TARGET - short with target above entry');
{
  const result = bracketValidator.validateBracket({
    entry: {
      action: 'SELL',
      decisionPriceCents: 10000,
      quantity: 100
    },
    stop: {
      action: 'BUY',
      stopPriceCents: 10200,
      quantity: 100
    },
    target: {
      action: 'BUY',
      limitPriceCents: 10400, // WRONG: above entry for short
      quantity: 100
    },
    direction: 'short'
  });

  assertEqual(result.valid, false, 'Invalid bracket');
  assert(result.errors.some(e => e.includes('WRONG-SIDE')), 'Error mentions WRONG-SIDE');
}

// Test 7: Quantity mismatch
console.log('\nTest 7: Quantity mismatch');
{
  const result = bracketValidator.validateBracket({
    entry: {
      action: 'BUY',
      decisionPriceCents: 10000,
      quantity: 100
    },
    stop: {
      action: 'SELL',
      stopPriceCents: 9800,
      quantity: 50 // WRONG: should match entry
    },
    target: {
      action: 'SELL',
      limitPriceCents: 10400,
      quantity: 100
    },
    direction: 'long'
  });

  assertEqual(result.valid, false, 'Invalid bracket');
  assert(result.errors.some(e => e.includes('quantity')), 'Error mentions quantity');
}

// Test 8: Wrong action direction
console.log('\nTest 8: Wrong action direction');
{
  const result = bracketValidator.validateBracket({
    entry: {
      action: 'BUY',
      decisionPriceCents: 10000,
      quantity: 100
    },
    stop: {
      action: 'BUY', // WRONG: should be SELL for long
      stopPriceCents: 9800,
      quantity: 100
    },
    target: {
      action: 'SELL',
      limitPriceCents: 10400,
      quantity: 100
    },
    direction: 'long'
  });

  assertEqual(result.valid, false, 'Invalid bracket');
  assert(result.errors.some(e => e.includes('action')), 'Error mentions action');
}

// Summary
console.log('\n=== Summary ===');
console.log(`Passed: ${passCount}`);
console.log(`Failed: ${failCount}`);

} finally {
  // Cleanup
  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

if (failCount > 0) {
  process.exit(1);
}
