'use strict';

/**
 * Database module tests for Phase 1.
 */

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const db = require('../../src/core/db');

const TEST_DB_DIR = path.join(__dirname, 'fixtures');
const TEST_DB_PATH = path.join(TEST_DB_DIR, 'test.db');

function setup() {
  if (!fs.existsSync(TEST_DB_DIR)) {
    fs.mkdirSync(TEST_DB_DIR, { recursive: true });
  }
  cleanup();
}

function cleanup() {
  db.closeDb();
  [TEST_DB_PATH, TEST_DB_PATH + '-wal', TEST_DB_PATH + '-shm'].forEach(f => {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  });
}

function teardown() {
  cleanup();
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

test('initDb: creates database file', () => {
  db.initDb({ path: TEST_DB_PATH });
  assert.ok(fs.existsSync(TEST_DB_PATH));
});

test('initDb: enables WAL mode', () => {
  db.initDb({ path: TEST_DB_PATH, walMode: true });
  assert.strictEqual(db.getJournalMode(), 'wal');
});

test('initDb: enables foreign keys', () => {
  db.initDb({ path: TEST_DB_PATH });
  assert.strictEqual(db.areForeignKeysEnabled(), true);
});

test('foreign key violation is rejected', () => {
  db.initDb({ path: TEST_DB_PATH });

  db.exec(`
    CREATE TABLE parent (id INTEGER PRIMARY KEY);
    CREATE TABLE child (
      id INTEGER PRIMARY KEY,
      parent_id INTEGER NOT NULL,
      FOREIGN KEY (parent_id) REFERENCES parent(id)
    );
  `);

  db.run('INSERT INTO parent (id) VALUES (?)', [1]);
  db.run('INSERT INTO child (id, parent_id) VALUES (?, ?)', [1, 1]);

  assert.throws(
    () => db.run('INSERT INTO child (id, parent_id) VALUES (?, ?)', [2, 999]),
    /FOREIGN KEY constraint failed/
  );
});

test('query: returns all rows', () => {
  db.initDb({ path: TEST_DB_PATH });
  db.exec('CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)');
  db.run('INSERT INTO test (value) VALUES (?)', ['a']);
  db.run('INSERT INTO test (value) VALUES (?)', ['b']);

  const rows = db.query('SELECT * FROM test ORDER BY id');
  assert.strictEqual(rows.length, 2);
});

test('transaction: commits on success', () => {
  db.initDb({ path: TEST_DB_PATH });
  db.exec('CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)');

  db.transaction(() => {
    db.run('INSERT INTO test (value) VALUES (?)', ['a']);
    db.run('INSERT INTO test (value) VALUES (?)', ['b']);
  });

  assert.strictEqual(db.query('SELECT * FROM test').length, 2);
});

test('transaction: rolls back on error', () => {
  db.initDb({ path: TEST_DB_PATH });
  db.exec('CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)');

  assert.throws(() => {
    db.transaction(() => {
      db.run('INSERT INTO test (value) VALUES (?)', ['a']);
      throw new Error('Simulated failure');
    });
  });

  assert.strictEqual(db.query('SELECT * FROM test').length, 0);
});

test('explainQueryPlan: returns query plan', () => {
  db.initDb({ path: TEST_DB_PATH });
  db.exec('CREATE TABLE test (id INTEGER PRIMARY KEY, value TEXT)');
  db.exec('CREATE INDEX idx_test_value ON test(value)');

  const plan = db.explainQueryPlan('SELECT * FROM test WHERE value = ?', ['x']);
  assert.ok(plan.length > 0);
});

async function runTests() {
  console.log('\n=== Database Module Tests ===\n');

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
