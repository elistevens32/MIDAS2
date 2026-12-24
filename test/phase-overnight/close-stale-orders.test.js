'use strict';

/** scripts/close-stale-orders.js on a temp database. No IBKR anywhere. */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const fixture = require('../helpers/h6-harness-fixture');
const db = require('../../src/core/db');

const SCRIPT = path.join(__dirname, '../../scripts/close-stale-orders.js');
const SEP = Date.UTC(2026, 8, 1);
const DEC = Date.UTC(2026, 11, 23);
let dbPath;

function order(id, o = {}) {
  const r = { status: 'pending', perm_id: null, filled_quantity: 0, last_updated: SEP, ...o };
  db.run(`INSERT INTO orders (id, account_id, client_order_id, perm_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, filled_quantity, last_updated)
          VALUES (?, ?, ?, ?, ?, 'SPY', 756733, 'BUY', 1, 'MKT', 'DAY', ?, ?, ?)`,
  [id, fixture.ACCOUNT, id, r.perm_id, fixture.INSTANCE, r.status, r.filled_quantity, r.last_updated]);
}
const run = (...a) => spawnSync(process.execPath, [SCRIPT, '--db', dbPath, ...a], { encoding: 'utf8' });
const status = (id) => db.queryOne('SELECT status FROM orders WHERE id = ?', [id]).status;

before(() => {
  ({ dbPath } = fixture.setup());
  order('stale-1'); order('stale-2', { status: 'submitted' });
  db.run("INSERT INTO order_journal (account_id, client_order_id, intent, in_flight, submitted_at) VALUES (?, 'stale-1', '{}', 1, ?)", [fixture.ACCOUNT, SEP]);
  order('at-ibkr', { status: 'submitted', perm_id: 12345 });
  order('partly-filled', { status: 'submitted', filled_quantity: 1 });
  order('recent', { last_updated: DEC });
  order('done', { status: 'filled' });
});
after(() => {
  for (const f of fs.readdirSync(path.dirname(dbPath))) if (f.startsWith(path.basename(dbPath) + '.before')) fs.unlinkSync(path.join(path.dirname(dbPath), f));
  fixture.teardown();
});

test('dry run lists and changes nothing', () => {
  const r = run();
  assert.strictEqual(r.status, 0, r.stderr);
  assert.match(r.stdout, /To close \(2\)/);
  assert.match(r.stdout, /Left alone \(2\)/);
  assert.match(r.stdout, /Dry run/);
  assert.strictEqual(status('stale-1'), 'pending');
});

test('refuses while MIDAS is running', () => {
  db.run("INSERT INTO system_health (metric, value, created_at) VALUES ('event_loop_delay_ms', 0, ?)", [Date.now()]);
  const r = run('--apply');
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /REFUSED/);
  assert.strictEqual(status('stale-1'), 'pending');
  db.run('DELETE FROM system_health');
});

test('--apply backs up, closes only the stale ones and their journal entries', () => {
  const r = run('--apply');
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(/Backup: (.+)/.exec(r.stdout)[1]));
  assert.deepStrictEqual(['stale-1', 'stale-2', 'at-ibkr', 'partly-filled', 'recent', 'done'].map(status),
    ['cancelled', 'cancelled', 'submitted', 'submitted', 'pending', 'filled']);
  assert.strictEqual(db.queryOne("SELECT in_flight FROM order_journal WHERE client_order_id = 'stale-1'").in_flight, 0);
  assert.match(run('--apply').stdout, /Open orders last updated before 2026-12-01: 2/);
});
