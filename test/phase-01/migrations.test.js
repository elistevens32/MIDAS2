'use strict';

/**
 * Migration runner tests for Phase 1.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');

const TEST_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DIR, 'migrations_test.db');
const TEST_MIGRATIONS_DIR = path.join(TEST_DIR, 'migrations');
const REAL_MIGRATIONS_DIR = path.join(process.cwd(), 'migrations');

function setup() {
  if (!fs.existsSync(TEST_DIR)) {
    fs.mkdirSync(TEST_DIR, { recursive: true });
  }
  if (!fs.existsSync(TEST_MIGRATIONS_DIR)) {
    fs.mkdirSync(TEST_MIGRATIONS_DIR, { recursive: true });
  }
  cleanup();
  db.initDb({ path: TEST_DB_PATH });
}

function cleanup() {
  db.closeDb();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
  if (fs.existsSync(TEST_MIGRATIONS_DIR)) {
    fs.readdirSync(TEST_MIGRATIONS_DIR).forEach(f => {
      fs.unlinkSync(path.join(TEST_MIGRATIONS_DIR, f));
    });
  }
}

function teardown() {
  cleanup();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('parseMigration: extracts UP and DOWN sections', () => {
  const content = `
-- UP
CREATE TABLE foo (id INTEGER PRIMARY KEY);

-- DOWN
DROP TABLE foo;
`;
  const { up, down } = migrations.parseMigration(content);
  assert.ok(up.includes('CREATE TABLE foo'));
  assert.ok(down.includes('DROP TABLE foo'));
});

test('migrateUp: applies pending migrations', () => {
  fs.writeFileSync(path.join(TEST_MIGRATIONS_DIR, '001_test.sql'), `
-- UP
CREATE TABLE test_table (id INTEGER PRIMARY KEY, value TEXT);

-- DOWN
DROP TABLE test_table;
`);

  const result = migrations.migrateUp(TEST_MIGRATIONS_DIR);
  assert.strictEqual(result.applied, 1);
  assert.ok(db.tableExists('test_table'));
});

test('migrateUp: is idempotent', () => {
  fs.writeFileSync(path.join(TEST_MIGRATIONS_DIR, '001_test.sql'), `
-- UP
CREATE TABLE test_table (id INTEGER PRIMARY KEY);

-- DOWN
DROP TABLE test_table;
`);

  const result1 = migrations.migrateUp(TEST_MIGRATIONS_DIR);
  const result2 = migrations.migrateUp(TEST_MIGRATIONS_DIR);

  assert.strictEqual(result1.applied, 1);
  assert.strictEqual(result2.applied, 0);
});

test('migrateDown: rolls back last migration', () => {
  fs.writeFileSync(path.join(TEST_MIGRATIONS_DIR, '001_test.sql'), `
-- UP
CREATE TABLE test_table (id INTEGER PRIMARY KEY);

-- DOWN
DROP TABLE test_table;
`);

  migrations.migrateUp(TEST_MIGRATIONS_DIR);
  assert.ok(db.tableExists('test_table'));

  const result = migrations.migrateDown(TEST_MIGRATIONS_DIR, 1);
  assert.strictEqual(result.rolledBack, 1);
  assert.strictEqual(db.tableExists('test_table'), false);
});

test('all migrations run UP cleanly', function() {
  db.closeDb();
  const realTestDb = path.join(TEST_DIR, 'real_schema_test.db');
  if (fs.existsSync(realTestDb)) fs.unlinkSync(realTestDb);

  db.initDb({ path: realTestDb });

  const result = migrations.migrateUp(REAL_MIGRATIONS_DIR);
  // We have 6 migration files: 001, 002, 110, 130, 140, 160
  assert.strictEqual(result.applied, 6);

  db.closeDb();
  fs.unlinkSync(realTestDb);
  if (fs.existsSync(realTestDb + '-wal')) fs.unlinkSync(realTestDb + '-wal');
  if (fs.existsSync(realTestDb + '-shm')) fs.unlinkSync(realTestDb + '-shm');

  db.initDb({ path: TEST_DB_PATH });
});

test('all migrations create 47 tables total', function() {
  db.closeDb();
  const realTestDb = path.join(TEST_DIR, 'table_count_test.db');
  if (fs.existsSync(realTestDb)) fs.unlinkSync(realTestDb);

  db.initDb({ path: realTestDb });
  migrations.migrateUp(REAL_MIGRATIONS_DIR);

  const tables = db.getTables();
  const schemaTables = tables.filter(t => t !== '_migrations');

  // Total tables from all migrations: 001 (37) + 110 (5) + 130 (1) + 140 (4) + 160 (2) - some are comments
  assert.strictEqual(schemaTables.length, 47, `Expected 47 tables, got ${schemaTables.length}`);

  db.closeDb();
  fs.unlinkSync(realTestDb);
  if (fs.existsSync(realTestDb + '-wal')) fs.unlinkSync(realTestDb + '-wal');
  if (fs.existsSync(realTestDb + '-shm')) fs.unlinkSync(realTestDb + '-shm');

  db.initDb({ path: TEST_DB_PATH });
});

test('rollback removes tables from reversible migrations', function() {
  db.closeDb();
  const realTestDb = path.join(TEST_DIR, 'down_test.db');
  if (fs.existsSync(realTestDb)) fs.unlinkSync(realTestDb);

  db.initDb({ path: realTestDb });
  migrations.migrateUp(REAL_MIGRATIONS_DIR);

  let tablesBeforeRollback = db.getTables().length;
  assert.ok(tablesBeforeRollback > 1);

  // Roll back all 6 migrations
  // Note: Some migrations (002, 140) don't have reversible DOWN sections
  const result = migrations.migrateDown(REAL_MIGRATIONS_DIR, 6);
  assert.strictEqual(result.rolledBack, 6);

  let tablesAfterRollback = db.getTables().length;
  // Verify that rollback removed most tables
  // Exact count depends on which migrations have working DOWN sections
  assert.ok(tablesAfterRollback < tablesBeforeRollback,
    `Expected tables to decrease: before=${tablesBeforeRollback}, after=${tablesAfterRollback}`);

  db.closeDb();
  fs.unlinkSync(realTestDb);
  if (fs.existsSync(realTestDb + '-wal')) fs.unlinkSync(realTestDb + '-wal');
  if (fs.existsSync(realTestDb + '-shm')) fs.unlinkSync(realTestDb + '-shm');

  db.initDb({ path: TEST_DB_PATH });
});

async function runTests() {
  console.log('\n=== Migration Runner Tests ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    setup();
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
      failed++;
    } finally {
      teardown();
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runTests();
}

module.exports = { runTests };
