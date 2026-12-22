'use strict';

/**
 * H1.7: the reconcile_* tasks compare with IBKR (not just count local rows),
 * and a position whose stop disappeared at IBKR raises reduce_only.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const breakClassifier = require('../../src/safety/break-classifier');
const accountReadiness = require('../../src/startup/account-readiness');
const handlers = require('../../src/scheduler/handlers');
const { startHarness, stopHarness, ACCOUNT, SPY } = require('../mocks/hookup-harness');

function cause(key) {
  return db.queryOne('SELECT * FROM mode_causes WHERE cause_key = ? AND cleared_at IS NULL', [key]);
}

describe('H1.7 scheduled reconciliation', () => {
  let h;
  beforeEach(async () => {
    h = await startHarness();
    breakClassifier.clearClassifiers();
    accountReadiness.setReadyAccountsProvider(() => [{ accountId: ACCOUNT, ib: h.mock }]);
  });
  afterEach(() => {
    accountReadiness.setReadyAccountsProvider(null);
    breakClassifier.clearClassifiers();
    delete process.env.MIDAS_HOOKUP_H1_SCHEDULED_RECONCILE;
    stopHarness(h);
  });

  it('reconcile_positions compares with IBKR: a position MIDAS does not know is a genuine break', async () => {
    h.mock.positionsByConId.set(SPY, { contract: { conId: SPY, symbol: 'SPY' }, position: 7 });
    const r = await handlers.handlers.reconcile_positions({ timestamp: h.now });
    assert.strictEqual(r.ibkr.length, 1);
    assert.strictEqual(r.ibkr[0].breaks, 1);
    assert.ok(cause('genuine_reconciliation_break'));
    assert.strictEqual(r.local.success, true, 'old summary still runs');
    const rec = db.queryOne('SELECT detail FROM reconciliations ORDER BY id DESC LIMIT 1');
    assert.strictEqual(JSON.parse(rec.detail).trigger, 'scheduled');
  });

  it('in step with IBKR: passes, no cause', async () => {
    h.submitBracket({ qty: 10 });
    const r = await handlers.handlers.reconcile_orders({ timestamp: h.now });
    assert.strictEqual(r.ibkr[0].passed, true);
    assert.strictEqual(r.ibkr[0].breaks, 0);
    assert.strictEqual(r.ibkr[0].missingStops, 0);
    assert.strictEqual(cause('genuine_reconciliation_break'), undefined);
    assert.strictEqual(cause('naked_position'), undefined);
  });

  it('the stop vanished at IBKR (e.g. while disconnected): local stop cancelled, reduce_only for the account', async () => {
    const ids = h.submitBracket({ qty: 10 });
    h.kill();
    h.mock.orders.get(h.order(ids.stop).broker_order_id).status = 'Cancelled';
    h.restartMidas();
    const r = await handlers.handlers.reconcile_positions({ timestamp: h.now });
    assert.strictEqual(h.order(ids.stop).status, 'cancelled');
    assert.strictEqual(r.ibkr[0].missingStops, 1);
    const c = cause('naked_position');
    assert.ok(c, 'naked_position raised');
    assert.strictEqual(c.mode, 'reduce_only');
    assert.strictEqual(c.account_id, ACCOUNT);
  });

  it('switch off: only the local summary, nothing asked of IBKR', async () => {
    process.env.MIDAS_HOOKUP_H1_SCHEDULED_RECONCILE = 'false';
    const before = h.mock.callsOf('reqPositions').length;
    const r = await handlers.handlers.reconcile_positions({ timestamp: h.now });
    assert.strictEqual(r.ibkr, null);
    assert.strictEqual(h.mock.callsOf('reqPositions').length, before);
  });
});
