'use strict';

/**
 * Fresh in-memory MIDAS database with every migration applied, installed as
 * the core/db singleton (Hookup Plan H4 tests).
 */

const path = require('path');
const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');

function freshDb() {
  db.closeDb();
  const handle = db.initDb({ path: ':memory:', walMode: false });
  migrations.migrateUp(path.join(__dirname, '..', '..', 'migrations'));
  return handle;
}

module.exports = { freshDb };
