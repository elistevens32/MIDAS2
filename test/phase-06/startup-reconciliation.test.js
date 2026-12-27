'use strict';

/**
 * Broker reconciliation on connect (src/safety/startup-reconciliation.js).
 * Fake IBKR client answers reqPositions / reqAllOpenOrders through the real
 * event dispatcher; a temp database runs all migrations.
 */

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const migrations = require('../../src/core/migrations');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');
const breakClassifier = require('../../src/safety/break-classifier');
const recon = require('../../src/safety/startup-reconciliation');

const { SEEDED_ACCOUNT: ACCOUNT } = require('../helpers/seeded-account');
const SPY = 756733;

function fakeIb({ positions = [], orders = [], silent = false } = {}) {
  return {
    reqPositions() {
      if (silent) return;
      setImmediate(() => {
        for (const p of positions) {
          dispatcher.dispatch(ACCOUNT, EventType.POSITION, {
            account: ACCOUNT, contract: { conId: p.conId, symbol: p.symbol }, position: p.quantity, avgCost: 1
          });
        }
        dispatcher.dispatch(ACCOUNT, EventType.POSITION_END, {});
      });
    },
    cancelPositions() {},
    reqAllOpenOrders() {
      setImmediate(() => {
        for (const o of orders) {
          dispatcher.dispatch(ACCOUNT, EventType.OPEN_ORDER, {
            orderId: o.orderId, contract: { conId: o.conId, symbol: 'SPY' },
            order: { action: o.action, totalQuantity: o.qty, filledQuantity: 0, account: ACCOUNT },
            orderState: { status: o.status || 'Submitted' }
          });
        }
        dispatcher.dispatch(ACCOUNT, EventType.OPEN_ORDER_END, {});
      });
    }
  };
}

function activeGenuineCauses() {
  return db.query(
    "SELECT account_id, mode FROM mode_causes WHERE cause_key = 'genuine_reconciliation_break' AND cleared_at IS NULL"
  );
}

describe('reconcile with IBKR on connect', () => {
  let dbPath;

  before(() => {
    dbPath = path.join(os.tmpdir(), `midas-recon-${Date.now()}-${process.pid}.db`);
    db.initDb({ path: dbPath });
    migrations.migrateUp(path.join(__dirname, '../../migrations'));
    breakClassifier.clearClassifiers(); // no classifier claims a break: every break is genuine
  });

  after(() => {
    try { db.closeDb && db.closeDb(); } catch (e) { /* ignore */ }
    try { fs.unlinkSync(dbPath); } catch (e) { /* ignore */ }
  });

  beforeEach(() => {
    db.run('DELETE FROM reconciliation_breaks');
    db.run("DELETE FROM mode_causes WHERE cause_key = 'genuine_reconciliation_break'");
  });

  it('both flat: clean, recorded, no cause', async () => {
    const r = await recon.reconcileAccount(ACCOUNT, fakeIb(), { trigger: 'startup', timeoutMs: 2000 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.breaks, 0);
    const row = db.queryOne('SELECT outcome FROM reconciliations WHERE account_id = ? ORDER BY id DESC LIMIT 1', [ACCOUNT]);
    assert.strictEqual(row.outcome, 'clean');
    assert.strictEqual(activeGenuineCauses().length, 0);
  });

  it('IBKR holds SPY, MIDAS is flat: break, reduce_only for THIS account', async () => {
    const r = await recon.reconcileAccount(ACCOUNT,
      fakeIb({ positions: [{ conId: SPY, symbol: 'SPY', quantity: 1 }] }), { timeoutMs: 2000 });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.breaks, 1);
    const causes = activeGenuineCauses();
    assert.strictEqual(causes.length, 1);
    assert.strictEqual(causes[0].account_id, ACCOUNT, 'cause is scoped to the account, not the break id');
    assert.strictEqual(causes[0].mode, 'reduce_only');
  });

  it('a working BUY order explains the difference: no break', async () => {
    const r = await recon.reconcileAccount(ACCOUNT, fakeIb({
      positions: [{ conId: SPY, symbol: 'SPY', quantity: 1 }],
      orders: [{ orderId: 7, conId: SPY, action: 'BUY', qty: 1 }]
    }), { timeoutMs: 2000 });
    assert.strictEqual(r.breaks, 0);
  });

  it('MIDAS position matches IBKR: clean', async () => {
    const inst = db.queryOne('SELECT id FROM strategy_instances LIMIT 1');
    assert.ok(inst, 'migrations create at least one strategy instance');
    db.run(`INSERT INTO positions (account_id, instance_id, symbol, con_id, quantity, avg_entry_cents, opened_at)
            VALUES (?, ?, 'SPY', ?, 2, 59000, 1)`, [ACCOUNT, inst.id, SPY]);
    try {
      const r = await recon.reconcileAccount(ACCOUNT,
        fakeIb({ positions: [{ conId: SPY, symbol: 'SPY', quantity: 2 }] }), { timeoutMs: 2000 });
      assert.strictEqual(r.breaks, 0);
    } finally {
      db.run('DELETE FROM positions WHERE account_id = ?', [ACCOUNT]);
    }
  });

  it('IBKR never answers: returns ok=false, records a failed run, does not throw', async () => {
    const r = await recon.reconcileAccount(ACCOUNT, fakeIb({ silent: true }), { timeoutMs: 200 });
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /timed out/);
    const row = db.queryOne('SELECT outcome FROM reconciliations WHERE account_id = ? ORDER BY id DESC LIMIT 1', [ACCOUNT]);
    assert.strictEqual(row.outcome, 'failed');
  });
});
