'use strict';

/**
 * H1.6: a position change MIDAS caused is never reported as a break.
 * Each execution registers an expectation; reconciliation's 'expected'
 * classifier consumes it. Real order manager, reconciliation, classifier.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const breakClassifier = require('../../src/safety/break-classifier');
const accountReadiness = require('../../src/startup/account-readiness');
const recon = require('../../src/safety/startup-reconciliation');
const { startHarness, stopHarness, ACCOUNT, SPY } = require('../mocks/hookup-harness');

function genuineCause() {
  return db.queryOne("SELECT * FROM mode_causes WHERE cause_key = 'genuine_reconciliation_break' AND cleared_at IS NULL");
}

describe('H1.6 fill expectations', () => {
  let h;
  beforeEach(async () => {
    h = await startHarness();
    breakClassifier.clearClassifiers();
    accountReadiness.ensureClassifiers();
  });
  afterEach(() => {
    breakClassifier.clearClassifiers();
    delete process.env.MIDAS_HOOKUP_H1_EXPECTATIONS;
    stopHarness(h);
  });

  it('every execution registers an expectation for its account', () => {
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    const rows = db.query('SELECT * FROM expected_position_changes');
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].account_id, ACCOUNT);
    assert.strictEqual(rows[0].expected_quantity_delta, 5);
  });

  it('IBKR snapshot lags a fill MIDAS just booked: classified expected, no reduce_only', async () => {
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    h.mock.positionsByConId.set(SPY, { contract: { conId: SPY, symbol: 'SPY' }, position: 0 }); // stale snapshot
    const r = await recon.reconcileAccount(ACCOUNT, h.mock, { timeoutMs: 1000 });
    assert.strictEqual(r.breaks, 1);
    assert.strictEqual(r.processed[0].classification, 'expected');
    assert.strictEqual(genuineCause(), undefined);
    const exp = db.queryOne('SELECT consumed_at FROM expected_position_changes');
    assert.ok(exp.consumed_at, 'expectation consumed');
  });

  it('the same difference after the 30 s window is genuine', async () => {
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    h.advance(31);
    h.mock.positionsByConId.set(SPY, { contract: { conId: SPY, symbol: 'SPY' }, position: 0 });
    const r = await recon.reconcileAccount(ACCOUNT, h.mock, { timeoutMs: 1000 });
    assert.strictEqual(r.processed[0].classification, 'genuine');
    assert.ok(genuineCause());
  });

  it('a difference of a different size is genuine (no near misses)', async () => {
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    h.mock.positionsByConId.set(SPY, { contract: { conId: SPY, symbol: 'SPY' }, position: 1 });
    const r = await recon.reconcileAccount(ACCOUNT, h.mock, { timeoutMs: 1000 });
    assert.strictEqual(r.processed[0].classification, 'genuine');
  });

  it('an expectation is consumed once: a second identical break is genuine', async () => {
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    h.mock.positionsByConId.set(SPY, { contract: { conId: SPY, symbol: 'SPY' }, position: 0 });
    await recon.reconcileAccount(ACCOUNT, h.mock, { timeoutMs: 1000 });
    const r2 = await recon.reconcileAccount(ACCOUNT, h.mock, { timeoutMs: 1000 });
    assert.strictEqual(r2.processed[0].classification, 'genuine');
  });

  it('switch off: no expectation registered', () => {
    process.env.MIDAS_HOOKUP_H1_EXPECTATIONS = 'false';
    h.submitSingle({ qty: 5, action: 'BUY', orderType: 'MKT', isEntry: true });
    assert.strictEqual(db.query('SELECT 1 FROM expected_position_changes').length, 0);
  });
});
