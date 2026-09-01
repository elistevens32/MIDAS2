#!/usr/bin/env node
'use strict';

/**
 * Migration Runner
 *
 * Usage: node scripts/run-migrations.js [--status|--up|--down]
 */

const path = require('path');
const db = require('../src/core/db');
const migrations = require('../src/core/migrations');

const DB_PATH = path.join(__dirname, '../data/midas.db');
const MIGRATIONS_DIR = path.join(__dirname, '../migrations');

function main() {
  const command = process.argv[2] || '--status';

  // Initialize database
  db.initDb({ path: DB_PATH });

  console.log(`\nDatabase: ${DB_PATH}`);
  console.log(`Migrations directory: ${MIGRATIONS_DIR}\n`);

  try {
    switch (command) {
      case '--status': {
        const status = migrations.getMigrationStatus(MIGRATIONS_DIR);
        console.log('Applied migrations:');
        if (status.applied.length === 0) {
          console.log('  (none)');
        } else {
          status.applied.forEach(m => console.log(`  ✓ ${m}`));
        }
        console.log('\nPending migrations:');
        if (status.pending.length === 0) {
          console.log('  (none)');
        } else {
          status.pending.forEach(m => console.log(`  ○ ${m}`));
        }
        break;
      }

      case '--up': {
        console.log('Running pending migrations...\n');
        const result = migrations.migrateUp(MIGRATIONS_DIR);
        if (result.applied === 0) {
          console.log('No pending migrations.');
        } else {
          console.log(`Applied ${result.applied} migration(s):`);
          result.migrations.forEach(m => console.log(`  ✓ ${m}`));
        }
        break;
      }

      case '--down': {
        console.log('Rolling back last migration...\n');
        const result = migrations.migrateDown(MIGRATIONS_DIR, 1);
        if (result.rolledBack === 0) {
          console.log('No migrations to roll back.');
        } else {
          console.log(`Rolled back ${result.rolledBack} migration(s):`);
          result.migrations.forEach(m => console.log(`  ↩ ${m}`));
        }
        break;
      }

      default:
        console.log('Usage: node scripts/run-migrations.js [--status|--up|--down]');
        process.exit(1);
    }
  } catch (err) {
    console.error(`\nError: ${err.message}`);
    process.exit(1);
  } finally {
    db.closeDb();
  }

  console.log('\nDone.');
}

main();
