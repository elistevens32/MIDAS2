'use strict';

/**
 * One name for the test-harness instances (Hookup Plan V2, H0.7).
 *
 * Migration 337 makes databases built from migrations match the real one:
 * harness-SPY/QQQ/IWM/TLT on the seeded paper account, no test-harness-SPY-paper. Rows that
 * referenced the old id move to harness-SPY. harness-cli and
 * place-test-bracket default to harness-SPY with no fallback list.
 */

const { describe, it, after } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const harnessCli = require('../../src/control/harness-cli');

const REPO = path.join(__dirname, '../../migrations');
const M337 = '337_canonical_harness_instance_ids.sql';
const tmpFiles = [];

function freshDb(dir = REPO) {
  const p = path.join(os.tmpdir(), `midas-h07-${Date.now()}-${Math.random().toString(36).slice(2)}.db`);
  tmpFiles.push(p);
  db.initDb({ path: p });
  migrations.migrateUp(dir);
}

after(() => {
  try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
  for (const f of tmpFiles) for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(f + s); } catch (e) { /* ignore */ } }
});

const { SEEDED_ACCOUNT } = require('../helpers/seeded-account');

describe('canonical harness instance ids', () => {
  it('a database built from migrations has harness-SPY/QQQ/IWM/TLT on the seeded paper account', () => {
    freshDb();
    const rows = db.query("SELECT id, account_id, symbols, enabled FROM strategy_instances WHERE strategy_name = 'test-harness' ORDER BY id");
    assert.deepStrictEqual(rows.map(r => r.id), ['harness-IWM', 'harness-QQQ', 'harness-SPY', 'harness-TLT']);
    for (const r of rows) {
      assert.strictEqual(r.account_id, SEEDED_ACCOUNT);
      assert.deepStrictEqual(JSON.parse(r.symbols), [r.id.replace('harness-', '')]);
      assert.strictEqual(r.enabled, 0);
    }
    assert.strictEqual(db.queryOne("SELECT 1 AS x FROM strategy_instances WHERE id = 'test-harness-SPY-paper'"), undefined);
  });

  it('migration 338 removed control-random-001 and the orphan state row', () => {
    assert.strictEqual(db.queryOne("SELECT 1 AS x FROM strategy_instances WHERE id = 'control-random-001'"), undefined);
    assert.strictEqual(db.queryOne(
      "SELECT 1 AS x FROM strategy_state WHERE instance_id IN ('control-random-001', 'test-harness-SPY-paper')"), undefined);
  });

  it('harness-cli defaults to harness-SPY and validates explicit ids', () => {
    assert.strictEqual(harnessCli.resolveInstanceId(), 'harness-SPY');
    assert.strictEqual(harnessCli.resolveInstanceId('harness-QQQ'), 'harness-QQQ');
    assert.throws(() => harnessCli.resolveInstanceId('nope'), /not found/);
    db.run(`INSERT INTO strategy_instances (id, strategy_name, category, account_id, symbols, timeframes, created_at)
            VALUES ('other-001', 'other', 'dayTrade', '${SEEDED_ACCOUNT}', '["SPY"]', '["5m"]', 1)`);
    assert.throws(() => harnessCli.resolveInstanceId('other-001'), /not a test-harness/);
  });

  it('337 moves rows that referenced test-harness-SPY-paper and keeps enabled', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-h07-mig-'));
    for (const f of fs.readdirSync(REPO)) {
      if (f.endsWith('.sql') && f < M337) fs.copyFileSync(path.join(REPO, f), path.join(dir, f));
    }
    freshDb(dir);
    db.run("UPDATE strategy_instances SET enabled = 1 WHERE id = 'test-harness-SPY-paper'");
    db.run(`INSERT INTO control_cycles (cycle_number, instance_id, account_id, direction, seed, intended_hold_ms, created_at)
            VALUES (1, 'test-harness-SPY-paper', '${SEEDED_ACCOUNT}', 'long', 's', 1000, 1)`);

    fs.copyFileSync(path.join(REPO, M337), path.join(dir, M337));
    migrations.migrateUp(dir);

    assert.strictEqual(db.queryOne("SELECT instance_id FROM control_cycles WHERE seed = 's'").instance_id, 'harness-SPY');
    assert.strictEqual(db.queryOne("SELECT enabled FROM strategy_instances WHERE id = 'harness-SPY'").enabled, 1);
    assert.strictEqual(db.queryOne("SELECT 1 AS x FROM strategy_instances WHERE id = 'test-harness-SPY-paper'"), undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('337 leaves an existing harness-SPY alone (the real database)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-h07-real-'));
    for (const f of fs.readdirSync(REPO)) {
      if (f.endsWith('.sql') && f < M337) fs.copyFileSync(path.join(REPO, f), path.join(dir, f));
    }
    freshDb(dir);
    // Shape of the real DB: harness-SPY enabled with its own params, no old row.
    db.run(`INSERT INTO strategy_instances (id, strategy_name, category, account_id, symbols, timeframes, params, enabled, warmup_ready, created_at)
            SELECT 'harness-SPY', strategy_name, category, '${SEEDED_ACCOUNT}', '["SPY"]', timeframes, '{}', 1, 1, created_at
            FROM strategy_instances WHERE id = 'test-harness-SPY-paper'`);
    db.run("DELETE FROM strategy_instances WHERE id = 'test-harness-SPY-paper'");
    const before = db.queryOne("SELECT * FROM strategy_instances WHERE id = 'harness-SPY'");

    fs.copyFileSync(path.join(REPO, M337), path.join(dir, M337));
    migrations.migrateUp(dir);

    assert.deepStrictEqual(db.queryOne("SELECT * FROM strategy_instances WHERE id = 'harness-SPY'"), before);
    assert.strictEqual(db.query("SELECT id FROM strategy_instances WHERE id LIKE 'harness-%'").length, 4);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
