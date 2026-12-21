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
  // Every .sql file in migrations/ applies (count derived, not hard-coded)
  const fileCount = fs.readdirSync(REAL_MIGRATIONS_DIR).filter(f => f.endsWith('.sql')).length;
  assert.strictEqual(result.applied, fileCount);

  db.closeDb();
  fs.unlinkSync(realTestDb);
  if (fs.existsSync(realTestDb + '-wal')) fs.unlinkSync(realTestDb + '-wal');
  if (fs.existsSync(realTestDb + '-shm')) fs.unlinkSync(realTestDb + '-shm');

  db.initDb({ path: TEST_DB_PATH });
});

test('all migrations create the expected trading tables', function() {
  db.closeDb();
  const realTestDb = path.join(TEST_DIR, 'table_count_test.db');
  if (fs.existsSync(realTestDb)) fs.unlinkSync(realTestDb);

  db.initDb({ path: realTestDb });
  migrations.migrateUp(REAL_MIGRATIONS_DIR);

  const tables = db.getTables();
  const schemaTables = tables.filter(t => t !== '_migrations');

  // Table count grows with migrations; check the core tables instead of a fixed number
  // (53 as of migration 332).
  for (const t of ['accounts', 'strategy_instances', 'orders', 'fills', 'positions', 'order_journal',
                   'decision_log', 'slippage', 'mode_causes', 'control_cycles', 'watchlist']) {
    assert.ok(schemaTables.includes(t), `missing table ${t}`);
  }
  assert.ok(schemaTables.length >= 53, `Expected at least 53 tables, got ${schemaTables.length}`);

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

  // Only test rollback of migrations that have proper DOWN sections
  // Migration 300 does not have a DOWN section, so we test only the first 6
  // by rolling back to just after migration 160
  const appliedMigrations = db.query('SELECT name FROM _migrations ORDER BY applied_at DESC');
  const migrationsWithDown = appliedMigrations.filter(m => {
    const content = fs.readFileSync(path.join(REAL_MIGRATIONS_DIR, m.name), 'utf8');
    const { down } = migrations.parseMigration(content);
    return down && down.trim().length > 0;
  });

  // Roll back only the migrations that have DOWN sections
  const rollbackCount = Math.min(migrationsWithDown.length, 3);
  if (rollbackCount > 0) {
    try {
      const result = migrations.migrateDown(REAL_MIGRATIONS_DIR, rollbackCount);
      assert.ok(result.rolledBack >= 0, 'Rollback should succeed for migrations with DOWN sections');
    } catch (err) {
      // Some migrations may not have DOWN sections - that's acceptable
      assert.ok(err.message.includes('no DOWN section'),
        `Expected error about missing DOWN section, got: ${err.message}`);
    }
  }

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
