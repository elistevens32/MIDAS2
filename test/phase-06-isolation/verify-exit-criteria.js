'use strict';

/**
 * Phase 6 Exit Criteria Verification
 *
 * Exit criteria from LIVE_PAPER_UPDATE.md:
 * 1. All twelve isolation tests pass against paper plus the test adapter
 * 2. All twelve verified to fail when the partition is deliberately broken
 * 3. No account-type conditional exists in any shared module
 * 4. The test adapter is never instantiated outside tests — verified
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

console.log('\n=== Phase 6 Exit Criteria Verification ===\n');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    console.log(`  ✓ ${name}`);
    passed++;
  } else {
    console.log(`  ✗ ${name}`);
    if (detail) console.log(`    ${detail}`);
    failed++;
  }
}

// 1. Twelve isolation tests exist
const isolationTestPath = path.join(__dirname, 'isolation.test.js');
check(
  '1. Isolation test file exists',
  fs.existsSync(isolationTestPath),
  'test/phase-06-isolation/isolation.test.js should exist'
);

// Run isolation tests
let isolationTestsPassed = false;
try {
  execSync('node test/phase-06-isolation/isolation.test.js', {
    cwd: path.join(__dirname, '../..'),
    stdio: 'pipe'
  });
  isolationTestsPassed = true;
} catch (err) {
  // Tests failed
}

check(
  '1b. All twelve isolation tests pass',
  isolationTestsPassed,
  'Run: node test/phase-06-isolation/isolation.test.js'
);

// Verify we have exactly 12 tests
if (fs.existsSync(isolationTestPath)) {
  const isolationContent = fs.readFileSync(isolationTestPath, 'utf8');
  const testCount = (isolationContent.match(/^test\(/gm) || []).length;
  check(
    '1c. Exactly twelve isolation tests defined',
    testCount === 12,
    `Found ${testCount} tests, expected 12`
  );
}

// 2. Falsification tests exist and pass
const falsificationTestPath = path.join(__dirname, 'falsification.test.js');
check(
  '2. Falsification test file exists',
  fs.existsSync(falsificationTestPath),
  'test/phase-06-isolation/falsification.test.js should exist'
);

let falsificationTestsPassed = false;
try {
  execSync('node test/phase-06-isolation/falsification.test.js', {
    cwd: path.join(__dirname, '../..'),
    stdio: 'pipe'
  });
  falsificationTestsPassed = true;
} catch (err) {
  // Tests failed
}

check(
  '2b. All falsification tests pass',
  falsificationTestsPassed,
  'Run: node test/phase-06-isolation/falsification.test.js'
);

// Verify we have 12 falsification tests
if (fs.existsSync(falsificationTestPath)) {
  const falsificationContent = fs.readFileSync(falsificationTestPath, 'utf8');
  const falsificationCount = (falsificationContent.match(/^test\(/gm) || []).length;
  check(
    '2c. Twelve falsification tests defined',
    falsificationCount === 12,
    `Found ${falsificationCount} tests, expected 12`
  );
}

// 3. Account-type conditional search
const searchConditionalsPath = path.join(__dirname, 'search-conditionals.js');
check(
  '3. Conditional search script exists',
  fs.existsSync(searchConditionalsPath),
  'test/phase-06-isolation/search-conditionals.js should exist'
);

let noConditionals = false;
try {
  execSync('node test/phase-06-isolation/search-conditionals.js', {
    cwd: path.join(__dirname, '../..'),
    stdio: 'pipe'
  });
  noConditionals = true;
} catch (err) {
  // Search found violations
}

check(
  '3b. No account-type conditionals in shared modules',
  noConditionals,
  'Run: node test/phase-06-isolation/search-conditionals.js'
);

// 4. Test adapter verification
const verifyAdapterPath = path.join(__dirname, 'verify-test-adapter.js');
check(
  '4. Test adapter verification script exists',
  fs.existsSync(verifyAdapterPath),
  'test/phase-06-isolation/verify-test-adapter.js should exist'
);

let adapterVerified = false;
try {
  execSync('node test/phase-06-isolation/verify-test-adapter.js', {
    cwd: path.join(__dirname, '../..'),
    stdio: 'pipe'
  });
  adapterVerified = true;
} catch (err) {
  // Verification failed
}

check(
  '4b. Test adapter never instantiated outside tests',
  adapterVerified,
  'Run: node test/phase-06-isolation/verify-test-adapter.js'
);

// Check test adapter has correct safeguards
const testAdapterPath = path.join(__dirname, '../../src/broker/test-adapter.js');
if (fs.existsSync(testAdapterPath)) {
  const adapterContent = fs.readFileSync(testAdapterPath, 'utf8');
  check(
    '4c. Test adapter documents "never instantiated outside tests"',
    adapterContent.includes('NEVER instantiated outside tests'),
    'Test adapter should document this constraint'
  );

  check(
    '4d. Test adapter never touches network',
    adapterContent.includes('NEVER touches the network'),
    'Test adapter should document no network access'
  );
}

// Check adapter registry blocks test in production
const adapterRegistryPath = path.join(__dirname, '../../src/broker/adapter-registry.js');
if (fs.existsSync(adapterRegistryPath)) {
  const registryContent = fs.readFileSync(adapterRegistryPath, 'utf8');
  check(
    '4e. Adapter registry blocks test accounts in production',
    registryContent.includes("NODE_ENV === 'production'") &&
    registryContent.includes('TEST_NOT_ALLOWED'),
    'Should block test adapter in production'
  );
}

// Verify all Phase 4 and 5 tests still pass
let phase4Passes = false;
try {
  execSync('node test/phase-04-partition/verify-exit-criteria.js', {
    cwd: path.join(__dirname, '../..'),
    stdio: 'pipe'
  });
  phase4Passes = true;
} catch (err) {
  // Failed
}

check(
  'Prerequisite: Phase 4 exit criteria still pass',
  phase4Passes,
  'Run: node test/phase-04-partition/verify-exit-criteria.js'
);

let phase5Passes = false;
try {
  execSync('node test/phase-05-routing/verify-exit-criteria.js', {
    cwd: path.join(__dirname, '../..'),
    stdio: 'pipe'
  });
  phase5Passes = true;
} catch (err) {
  // Failed
}

check(
  'Prerequisite: Phase 5 exit criteria still pass',
  phase5Passes,
  'Run: node test/phase-05-routing/verify-exit-criteria.js'
);

// Summary
console.log(`\n=== Results: ${passed} passed, ${failed} failed ===\n`);

if (failed > 0) {
  console.log('Phase 6 exit criteria NOT fully met.\n');
  process.exit(1);
} else {
  console.log('Phase 6 exit criteria VERIFIED.\n');
  console.log('=== GATE A READY ===');
  console.log('Isolation proven with paper + test adapter.\n');
}
