'use strict';

/**
 * system_state helper (Hookup Plan V2, H0.6): src/core/system-kv.js.
 * Also a ratchet: files converted to the helper must not go back to raw SQL.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const systemKv = require('../../src/core/system-kv');

const ROOT = path.join(__dirname, '../..');

// Files that use src/core/system-kv.js. Add a file here when its phase converts it.
const CONVERTED = [
  'src/startup/start-scheduler.js',
  'src/scheduler/handlers/connection.js',
  'src/scheduler/handlers/session.js'
];

describe('system-kv', () => {
  let dbPath;
  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-kv-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(ROOT, 'migrations'));
  });
  after(() => {
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  it('round-trips JSON values with updated_at', () => {
    systemKv.set('h06_probe', { phase: 'midday', n: 2 }, 1234);
    assert.deepStrictEqual(systemKv.get('h06_probe'), { phase: 'midday', n: 2 });
    const e = systemKv.getEntry('h06_probe');
    assert.strictEqual(e.updatedAt, 1234);
    assert.strictEqual(e.raw, JSON.stringify({ phase: 'midday', n: 2 }));
  });

  it('overwrites, returns raw strings that are not JSON, and removes', () => {
    systemKv.set('h06_probe', { phase: 'close' }, 5678);
    assert.strictEqual(systemKv.get('h06_probe').phase, 'close');
    db.run("INSERT OR REPLACE INTO system_state (key, value, updated_at) VALUES ('h06_raw', 'not json', 1)");
    assert.strictEqual(systemKv.get('h06_raw'), 'not json');
    systemKv.remove('h06_probe');
    assert.strictEqual(systemKv.get('h06_probe'), null);
    assert.strictEqual(systemKv.getEntry('missing_key'), null);
  });

  it('converted files use the helper, not raw system_state SQL', () => {
    for (const f of CONVERTED) {
      const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
      assert.ok(!/(FROM|INTO|UPDATE)\s+system_state\b/.test(src), `${f} has raw system_state SQL`);
    }
  });

  it('core/system-state.js stays deleted (trading modes live in mode_causes)', () => {
    assert.ok(!fs.existsSync(path.join(ROOT, 'src/core/system-state.js')));
  });
});
