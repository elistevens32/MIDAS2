'use strict';

/**
 * Startup schema check (Hookup Plan V2, H0.5): src/core/migration-check.js.
 *
 * Pending or changed migrations raise schema_not_current (global
 * reduce_only: entries blocked, exits allowed); a later check that finds the
 * schema current clears it. Reviewed differences in accepted-checksums.json
 * pass only while both checksums are unchanged.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const check = require('../../src/core/migration-check');
const tradingModes = require('../../src/safety/trading-modes');

const REPO_MIGRATIONS = path.join(__dirname, '../../migrations');

describe('startup schema check', () => {
  let dbPath;
  let dir; // copy of migrations/ the test can change

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-mig-check-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(REPO_MIGRATIONS);
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-migrations-'));
    for (const f of fs.readdirSync(REPO_MIGRATIONS)) {
      if (f.endsWith('.sql')) fs.copyFileSync(path.join(REPO_MIGRATIONS, f), path.join(dir, f));
    }
  });

  after(() => {
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  });

  const activeCause = () => db.query(
    "SELECT mode, scope FROM mode_causes WHERE cause_key = 'schema_not_current' AND cleared_at IS NULL");

  it('fresh database with every migration applied: current, no cause', () => {
    const r = check.enforceAtStartup({ dir });
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.deepStrictEqual(r.pending, []);
    assert.deepStrictEqual(r.changed, []);
    assert.strictEqual(activeCause().length, 0);
    assert.strictEqual(tradingModes.isActionAllowed('open').allowed, true);
  });

  it('a pending migration raises reduce_only: entries blocked, exits allowed', () => {
    fs.writeFileSync(path.join(dir, '999_test_pending.sql'),
      '-- UP\nCREATE TABLE IF NOT EXISTS _h05_probe (id INTEGER);\n-- DOWN\nDROP TABLE IF EXISTS _h05_probe;\n');
    const r = check.enforceAtStartup({ dir });
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(r.pending, ['999_test_pending.sql']);
    const causes = activeCause();
    assert.strictEqual(causes.length, 1);
    assert.strictEqual(causes[0].mode, 'reduce_only');
    assert.strictEqual(causes[0].scope, 'global');
    assert.strictEqual(tradingModes.isActionAllowed('open').allowed, false);
    assert.strictEqual(tradingModes.isActionAllowed('close').allowed, true);
  });

  it('after the migration is applied, the next check clears the cause', () => {
    migrations.migrateUp(dir);
    const r = check.enforceAtStartup({ dir });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(activeCause().length, 0);
    assert.strictEqual(tradingModes.isActionAllowed('open').allowed, true);
  });

  it('an applied migration whose file changed is reported and blocks entries', () => {
    const f = path.join(dir, '999_test_pending.sql');
    fs.appendFileSync(f, '-- edited after it ran\n');
    const r = check.enforceAtStartup({ dir });
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(r.changed, ['999_test_pending.sql']);
    assert.strictEqual(activeCause().length, 1);
  });

  it('a reviewed difference in accepted-checksums.json passes only while both checksums match', () => {
    const name = '999_test_pending.sql';
    const recorded = db.queryOne('SELECT checksum FROM _migrations WHERE name = ?', [name]).checksum;
    const fileNow = check.calculateChecksum(fs.readFileSync(path.join(dir, name), 'utf8'));
    const acceptedPath = path.join(dir, check.ACCEPTED_FILE);
    fs.writeFileSync(acceptedPath, JSON.stringify({ [name]: { recorded, file: fileNow, reason: 'test' } }));

    let r = check.enforceAtStartup({ dir });
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.accepted, [name]);
    assert.strictEqual(activeCause().length, 0);

    fs.appendFileSync(path.join(dir, name), '-- edited again\n');
    r = check.checkMigrations({ dir });
    assert.strictEqual(r.ok, false);
    assert.deepStrictEqual(r.changed, [name]);
  });

  it('core/migrations and the check share one checksum', () => {
    const content = fs.readFileSync(path.join(REPO_MIGRATIONS, '001_initial_schema.sql'), 'utf8');
    const recorded = db.queryOne("SELECT checksum FROM _migrations WHERE name = '001_initial_schema.sql'").checksum;
    assert.strictEqual(check.calculateChecksum(content), recorded);
  });

  it('every entry in the repo accepted-checksums.json names an existing migration', () => {
    const accepted = JSON.parse(fs.readFileSync(path.join(REPO_MIGRATIONS, check.ACCEPTED_FILE), 'utf8'));
    for (const [name, a] of Object.entries(accepted)) {
      assert.ok(fs.existsSync(path.join(REPO_MIGRATIONS, name)), `${name} exists`);
      assert.strictEqual(a.file, check.calculateChecksum(fs.readFileSync(path.join(REPO_MIGRATIONS, name), 'utf8')),
        `${name}: file changed since it was accepted`);
      assert.ok(a.recorded && a.reason, `${name}: recorded checksum and reason given`);
    }
  });
});
