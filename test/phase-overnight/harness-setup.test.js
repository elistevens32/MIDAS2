'use strict';

/**
 * Control setup helper (overnight 2026-12-21): assigning the Control
 * instance to a paper account must go through the paper-only guard.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const os = require('os');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const accountRegistry = require('../../src/core/account-registry');
const harnessCli = require('../../src/control/harness-cli');

const INSTANCE = 'harness-SPY';
// Migration 337 puts harness-SPY on the paper account from migration 335.
const { SEEDED_ACCOUNT } = require('../helpers/seeded-account');

function freshDb() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-hsetup-'));
  db.initDb({ path: path.join(tmp, 'h.db') });
  migrations.migrateUp(path.join(__dirname, '../../migrations'));
  // Migration 330 seeds a paper account; disable it so each test controls
  // which accounts are candidates.
  db.run("UPDATE accounts SET enabled = 0 WHERE type = 'paper'");
  accountRegistry.invalidateCache();
}

let nextClientId = 70;
function addAccount(id, type, port, enabled = true) {
  accountRegistry.createAccount({ id, type, gatewayHost: '127.0.0.1', gatewayPort: port,
    clientId: nextClientId++, enabled, displayName: id, accentColour: '#000' });
  accountRegistry.invalidateCache();
}

test('assign-account picks the single enabled paper account', () => {
  freshDb();
  addAccount('DU0000011', 'paper', 4002);
  addAccount('U0000022', 'live', 4001);
  const r = harnessCli.assignAccount();
  assert.strictEqual(r.accountId, 'DU0000011');
  assert.strictEqual(r.previous, SEEDED_ACCOUNT);
  const row = db.queryOne('SELECT account_id FROM strategy_instances WHERE id = ?', [INSTANCE]);
  assert.strictEqual(row.account_id, 'DU0000011');
});

test('assign-account refuses a live account', () => {
  freshDb();
  addAccount('DU0000011', 'paper', 4002);
  addAccount('U0000022', 'live', 4001);
  assert.throws(() => harnessCli.assignAccount('U0000022'), /refusing/);
  const row = db.queryOne('SELECT account_id FROM strategy_instances WHERE id = ?', [INSTANCE]);
  assert.strictEqual(row.account_id, SEEDED_ACCOUNT, 'unchanged');
});

test('assign-account refuses a paper account on a live port', () => {
  freshDb();
  addAccount('DU0000011', 'paper', 4001);
  assert.throws(() => harnessCli.assignAccount('DU0000011'), /not a paper port/);
});

test('assign-account needs exactly one candidate when no id is given', () => {
  freshDb();
  addAccount('DU0000011', 'paper', 4002);
  addAccount('DU0000033', 'paper', 4002);
  assert.throws(() => harnessCli.assignAccount(), /exactly one/);
});
