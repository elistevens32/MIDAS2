'use strict';

/**
 * Clock Drift tests - Phase 5.4
 *
 * Exit criteria verified:
 * - Clock drift beyond threshold detected and alerted
 * - Beyond hard threshold raises alert and records event
 */

const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const clockDrift = require('../../src/broker/clock-drift');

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

// Test setup
let testDbPath;

function setup() {
  testDbPath = path.join(os.tmpdir(), `midas-test-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  db.initDb({ path: testDbPath });
  const migrationsDir = path.join(__dirname, '../../migrations');
  migrations.migrateUp(migrationsDir);
  clock.resetToLive();
  clockDrift.reset();
  clockDrift.configure({ warnThresholdMs: 1000, alertThresholdMs: 5000 });
}

function teardown() {
  clockDrift.reset();
  db.closeDb();
  if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
  const walPath = testDbPath + '-wal';
  const shmPath = testDbPath + '-shm';
  if (fs.existsSync(walPath)) fs.unlinkSync(walPath);
  if (fs.existsSync(shmPath)) fs.unlinkSync(shmPath);
}

console.log('\n=== Clock Drift Tests - Phase 5.4 ===\n');

// Test 1: Initial status
console.log('Test 1: Initial status');
setup();
try {
  const status = clockDrift.getStatus();
  assertEqual(status.lastDriftMs, null, 'No drift recorded initially');
  assertEqual(status.alertRaised, false, 'No alert initially');
} finally {
  teardown();
}

// Test 2: Normal drift (within threshold)
console.log('\nTest 2: Normal drift (within threshold)');
setup();
try {
  // Server time in seconds - make it match local time closely
  const localTimeMs = Date.now();
  const serverTimeSec = Math.floor(localTimeMs / 1000);

  const result = clockDrift.processServerTime(serverTimeSec);

  // Server time in seconds means max 1 second precision
  // So drift should be under 1000ms + a small margin
  assert(result.absDrift < 1500, 'Drift within reasonable range');
  assert(result.withinAlert, 'Within alert threshold');
} finally {
  teardown();
}

// Test 3: Warning drift (beyond soft threshold)
console.log('\nTest 3: Warning drift (beyond soft threshold)');
setup();
try {
  const localTimeSec = Math.floor(Date.now() / 1000);
  const serverTimeSec = localTimeSec - 2; // 2 seconds behind (local ahead)

  const result = clockDrift.processServerTime(serverTimeSec);

  assertEqual(result.severity, 'warning', 'Severity is warning');
  assertEqual(result.action, 'warning_logged', 'Warning logged');
  assert(!result.withinWarn, 'Beyond warning threshold');
  assert(result.withinAlert, 'Within alert threshold');

  // Check event logged
  const events = db.query(
    "SELECT * FROM events WHERE type = 'clock_drift_warning'"
  );
  assertEqual(events.length, 1, 'Warning event logged');
} finally {
  teardown();
}

// Test 4: Alert drift (beyond hard threshold)
console.log('\nTest 4: Alert drift (beyond hard threshold)');
setup();
try {
  const localTimeSec = Math.floor(Date.now() / 1000);
  const serverTimeSec = localTimeSec - 6; // 6 seconds behind (local ahead)

  const result = clockDrift.processServerTime(serverTimeSec);

  assertEqual(result.severity, 'alert', 'Severity is alert');
  assertEqual(result.action, 'alert_raised', 'Alert raised');
  assert(!result.withinAlert, 'Beyond alert threshold');

  // Status should show alert
  const status = clockDrift.getStatus();
  assertEqual(status.alertRaised, true, 'Alert flag set');

  // Check event logged
  const events = db.query(
    "SELECT * FROM events WHERE type = 'clock_drift_alert'"
  );
  assertEqual(events.length, 1, 'Alert event logged');
} finally {
  teardown();
}

// Test 5: Alert cleared when drift returns to normal
console.log('\nTest 5: Alert cleared when drift returns to normal');
setup();
try {
  // First trigger alert
  let localTimeSec = Math.floor(Date.now() / 1000);
  clockDrift.processServerTime(localTimeSec - 6);
  assertEqual(clockDrift.getStatus().alertRaised, true, 'Alert raised');

  // Now return to normal
  localTimeSec = Math.floor(Date.now() / 1000);
  const result = clockDrift.processServerTime(localTimeSec);

  assertEqual(result.action, 'alert_cleared', 'Alert cleared');
  assertEqual(clockDrift.getStatus().alertRaised, false, 'Alert flag cleared');

  // Check cleared event
  const events = db.query(
    "SELECT * FROM events WHERE type = 'clock_drift_cleared'"
  );
  assertEqual(events.length, 1, 'Cleared event logged');
} finally {
  teardown();
}

// Test 6: Direction detection
console.log('\nTest 6: Direction detection');
setup();
try {
  let localTimeSec = Math.floor(Date.now() / 1000);

  // Local ahead
  let result = clockDrift.processServerTime(localTimeSec - 2);
  assertEqual(result.direction, 'local_ahead', 'Detects local ahead');

  // Local behind
  result = clockDrift.processServerTime(localTimeSec + 2);
  assertEqual(result.direction, 'local_behind', 'Detects local behind');
} finally {
  teardown();
}

// Test 7: Trend analysis
console.log('\nTest 7: Trend analysis');
setup();
try {
  // Add several samples
  for (let i = 0; i < 5; i++) {
    const localTimeSec = Math.floor(Date.now() / 1000);
    clockDrift.processServerTime(localTimeSec - i * 0.1);
  }

  const trend = clockDrift.getTrend();
  assertEqual(trend.samples, 5, 'Five samples recorded');
  assert(trend.avgDriftMs !== null, 'Average calculated');
  assert(trend.minDriftMs !== null, 'Min calculated');
  assert(trend.maxDriftMs !== null, 'Max calculated');
} finally {
  teardown();
}

// Test 8: isAcceptable check
console.log('\nTest 8: isAcceptable check');
setup();
try {
  // Never checked
  let check = clockDrift.isAcceptable();
  assertEqual(check.acceptable, false, 'Not acceptable when never checked');

  // Normal drift
  let localTimeSec = Math.floor(Date.now() / 1000);
  clockDrift.processServerTime(localTimeSec);
  check = clockDrift.isAcceptable();
  assertEqual(check.acceptable, true, 'Acceptable with normal drift');

  // Alert condition
  clockDrift.processServerTime(localTimeSec - 10);
  check = clockDrift.isAcceptable();
  assertEqual(check.acceptable, false, 'Not acceptable with alert');
} finally {
  teardown();
}

// Test 9: History maintained
console.log('\nTest 9: History maintained');
setup();
try {
  const localTimeSec = Math.floor(Date.now() / 1000);

  for (let i = 0; i < 3; i++) {
    clockDrift.processServerTime(localTimeSec);
  }

  const history = clockDrift.getHistory(10);
  assertEqual(history.length, 3, 'Three history entries');
  assert(history[0].timestamp !== undefined, 'Entry has timestamp');
  assert(history[0].driftMs !== undefined, 'Entry has driftMs');
} finally {
  teardown();
}

// Test 10: Configurable thresholds
console.log('\nTest 10: Configurable thresholds');
setup();
try {
  clockDrift.configure({ warnThresholdMs: 500, alertThresholdMs: 2000 });

  const thresholds = clockDrift.getThresholds();
  assertEqual(thresholds.warnThresholdMs, 500, 'Warn threshold configured');
  assertEqual(thresholds.alertThresholdMs, 2000, 'Alert threshold configured');

  // Test with new threshold
  const localTimeSec = Math.floor(Date.now() / 1000);
  const result = clockDrift.processServerTime(localTimeSec - 0.7); // 700ms

  assertEqual(result.severity, 'warning', 'Warning at 700ms with 500ms threshold');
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
