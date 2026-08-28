'use strict';

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

let dbInstance = null;

function initDb(options) {
  const {
    path: dbPath,
    walMode = true,
    busyTimeout = 5000,
    synchronous = 'NORMAL',
    verbose = false
  } = options;

  const dbDir = path.dirname(dbPath);
  if (!fs.existsSync(dbDir)) {
    fs.mkdirSync(dbDir, { recursive: true });
  }

  const db = new Database(dbPath, {
    verbose: verbose ? console.log : null
  });

  db.pragma(`busy_timeout = ${busyTimeout}`);

  if (walMode) {
    const result = db.pragma('journal_mode = WAL');
    if (result[0].journal_mode !== 'wal') {
      throw new Error(`Failed to enable WAL mode: got ${result[0].journal_mode}`);
    }
  }

  db.pragma(`synchronous = ${synchronous}`);
  db.pragma('foreign_keys = ON');

  const fkResult = db.pragma('foreign_keys');
  if (fkResult[0].foreign_keys !== 1) {
    throw new Error('Failed to enable foreign keys');
  }

  dbInstance = db;
  return db;
}

function getDb(options) {
  if (dbInstance !== null) return dbInstance;
  if (!options) throw new Error('Database not initialized');
  return initDb(options);
}

function closeDb() {
  if (dbInstance !== null) {
    dbInstance.close();
    dbInstance = null;
  }
}

function resetDb() {
  closeDb();
}

function isInitialized() {
  return dbInstance !== null;
}

function query(sql, params = []) {
  const db = getDb();
  const stmt = db.prepare(sql);
  return Array.isArray(params) ? stmt.all(...params) : stmt.all(params);
}

function queryOne(sql, params = []) {
  const db = getDb();
  const stmt = db.prepare(sql);
  return Array.isArray(params) ? stmt.get(...params) : stmt.get(params);
}

function run(sql, params = []) {
  const db = getDb();
  const stmt = db.prepare(sql);
  return Array.isArray(params) ? stmt.run(...params) : stmt.run(params);
}

function transaction(fn) {
  const db = getDb();
  return db.transaction(fn)();
}

function exec(sql) {
  const db = getDb();
  db.exec(sql);
}

function explainQueryPlan(sql, params = []) {
  const db = getDb();
  const stmt = db.prepare(`EXPLAIN QUERY PLAN ${sql}`);
  return Array.isArray(params) ? stmt.all(...params) : stmt.all(params);
}

function isIndexUsed(sql, indexName, params = []) {
  const plan = explainQueryPlan(sql, params);
  const planText = plan.map(row => row.detail).join(' ');
  return planText.includes(indexName);
}

function getJournalMode() {
  const db = getDb();
  const result = db.pragma('journal_mode');
  return result[0].journal_mode;
}

function areForeignKeysEnabled() {
  const db = getDb();
  const result = db.pragma('foreign_keys');
  return result[0].foreign_keys === 1;
}

function getTables() {
  const rows = query(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  );
  return rows.map(row => row.name);
}

function getIndexes(tableName) {
  return query(
    "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name=? ORDER BY name",
    [tableName]
  );
}

function tableExists(tableName) {
  const row = queryOne(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
    [tableName]
  );
  return row !== undefined;
}

module.exports = {
  initDb,
  getDb,
  closeDb,
  resetDb,
  isInitialized,
  query,
  queryOne,
  run,
  transaction,
  exec,
  explainQueryPlan,
  isIndexUsed,
  getJournalMode,
  areForeignKeysEnabled,
  getTables,
  getIndexes,
  tableExists
};
