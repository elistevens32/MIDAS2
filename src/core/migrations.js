'use strict';

const fs = require('fs');
const path = require('path');
const db = require('./db');
const clock = require('./clock');

const MIGRATIONS_TABLE = '_migrations';

function ensureMigrationsTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      applied_at INTEGER NOT NULL,
      checksum TEXT NOT NULL
    )
  `);
}

function calculateChecksum(content) {
  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash;
  }
  return Math.abs(hash).toString(16);
}

function parseMigration(content) {
  const upMatch = content.match(/--\s*UP\s*\n([\s\S]*?)(?=--\s*DOWN|$)/i);
  const downMatch = content.match(/--\s*DOWN\s*\n([\s\S]*?)$/i);

  if (!upMatch) {
    throw new Error('Migration missing -- UP section');
  }

  return {
    up: upMatch[1].trim(),
    down: downMatch ? downMatch[1].trim() : ''
  };
}

function getMigrationFiles(migrationsDir) {
  if (!fs.existsSync(migrationsDir)) return [];

  const files = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort();

  return files.map(name => ({
    name,
    path: path.join(migrationsDir, name)
  }));
}

function getAppliedMigrations() {
  ensureMigrationsTable();
  return db.query(
    `SELECT name, applied_at, checksum FROM ${MIGRATIONS_TABLE} ORDER BY name`
  );
}

function getPendingMigrations(migrationsDir) {
  const files = getMigrationFiles(migrationsDir);
  const applied = new Set(getAppliedMigrations().map(m => m.name));

  return files
    .filter(f => !applied.has(f.name))
    .map(f => ({
      ...f,
      content: fs.readFileSync(f.path, 'utf8')
    }));
}

function runMigrationUp(name, content) {
  const { up } = parseMigration(content);
  const checksum = calculateChecksum(content);

  if (!up) {
    throw new Error(`Migration ${name} has empty UP section`);
  }

  db.transaction(() => {
    db.exec(up);
    db.run(
      `INSERT INTO ${MIGRATIONS_TABLE} (name, applied_at, checksum) VALUES (?, ?, ?)`,
      [name, clock.now(), checksum]
    );
  });
}

function runMigrationDown(name, content) {
  const { down } = parseMigration(content);

  if (!down) {
    throw new Error(`Migration ${name} has no DOWN section - cannot rollback`);
  }

  db.transaction(() => {
    db.exec(down);
    db.run(`DELETE FROM ${MIGRATIONS_TABLE} WHERE name = ?`, [name]);
  });
}

function migrateUp(migrationsDir) {
  ensureMigrationsTable();

  const pending = getPendingMigrations(migrationsDir);
  const applied = [];

  for (const migration of pending) {
    try {
      runMigrationUp(migration.name, migration.content);
      applied.push(migration.name);
    } catch (err) {
      throw new Error(
        `Migration ${migration.name} failed: ${err.message}. ` +
        `Applied before failure: ${applied.join(', ') || 'none'}`
      );
    }
  }

  return { applied: applied.length, migrations: applied };
}

function migrateDown(migrationsDir, count = 1) {
  ensureMigrationsTable();

  const applied = getAppliedMigrations().reverse();
  const toRollback = applied.slice(0, count);
  const rolledBack = [];

  for (const migration of toRollback) {
    const filePath = path.join(migrationsDir, migration.name);

    if (!fs.existsSync(filePath)) {
      throw new Error(`Cannot rollback ${migration.name}: file not found`);
    }

    const content = fs.readFileSync(filePath, 'utf8');

    try {
      runMigrationDown(migration.name, content);
      rolledBack.push(migration.name);
    } catch (err) {
      throw new Error(`Rollback of ${migration.name} failed: ${err.message}`);
    }
  }

  return { rolledBack: rolledBack.length, migrations: rolledBack };
}

function migrateDownAll(migrationsDir) {
  const applied = getAppliedMigrations();
  return migrateDown(migrationsDir, applied.length);
}

function getMigrationStatus(migrationsDir) {
  ensureMigrationsTable();
  const applied = getAppliedMigrations();
  const pending = getPendingMigrations(migrationsDir);
  return {
    applied: applied.map(m => m.name),
    pending: pending.map(m => m.name)
  };
}

module.exports = {
  ensureMigrationsTable,
  parseMigration,
  getMigrationFiles,
  getAppliedMigrations,
  getPendingMigrations,
  migrateUp,
  migrateDown,
  migrateDownAll,
  getMigrationStatus,
  runMigrationUp,
  runMigrationDown,
  calculateChecksum,
  MIGRATIONS_TABLE
};
