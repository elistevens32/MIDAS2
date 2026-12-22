'use strict';

/**
 * H1.5: detectors raise their causes through the trading-mode policy.
 * A reconciliation break is the detector exercised end to end (real
 * reconciliation, break classifier, policy, enforcer, mock IBKR).
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const db = require('../../src/core/db');
const policy = require('../../src/safety/trading-mode-policy');
const breakClassifier = require('../../src/safety/break-classifier');
const recon = require('../../src/safety/startup-reconciliation');
const { startHarness, stopHarness, ACCOUNT, SPY } = require('../mocks/hookup-harness');

function activeCause(key) {
  return db.queryOne('SELECT * FROM mode_causes WHERE cause_key = ? AND cleared_at IS NULL', [key]);
}

function policyDir(detectors) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-policy-'));
  const lines = Object.entries(detectors).map(([k, v]) => `  ${k}: ${v}`).join('\n');
  fs.writeFileSync(path.join(dir, 'trading-mode-policy.yaml'), `detectors:\n${lines}\n`);
  return dir;
}

describe('H1.5 trading-mode policy', () => {
  let h;
  beforeEach(async () => {
    h = await startHarness();
    breakClassifier.clearClassifiers();
    // IBKR holds SPY, MIDAS is flat: a genuine break
    h.mock.positionsByConId.set(SPY, { contract: { conId: SPY, symbol: 'SPY' }, position: 3 });
  });
  afterEach(() => {
    policy.init(null);
    delete process.env.MIDAS_HOOKUP_H1_POLICY;
    stopHarness(h);
  });

  it('config/trading-mode-policy.yaml agrees with the triage registry', () => {
    policy.init(null);
    assert.deepStrictEqual(policy.checkAgainstRegistry(), []);
  });

  it('default policy: a genuine break puts the account in reduce_only', async () => {
    policy.init(null);
    const r = await recon.reconcileAccount(ACCOUNT, h.mock, { timeoutMs: 1000 });
    assert.strictEqual(r.breaks, 1);
    const cause = activeCause('genuine_reconciliation_break');
    assert.ok(cause, 'cause raised');
    assert.strictEqual(cause.mode, 'reduce_only');
    assert.strictEqual(cause.account_id, ACCOUNT);
  });

  it('policy set to alert: the break is recorded, no mode change', async () => {
    policy.init(policyDir({ genuine_reconciliation_break: 'alert' }));
    const r = await recon.reconcileAccount(ACCOUNT, h.mock, { timeoutMs: 1000 });
    assert.strictEqual(r.breaks, 1);
    assert.strictEqual(activeCause('genuine_reconciliation_break'), undefined);
    const ev = db.queryOne("SELECT detail FROM events WHERE type = 'policy_alert' ORDER BY id DESC LIMIT 1");
    assert.ok(ev && JSON.parse(ev.detail).detectorId === 'genuine_reconciliation_break');
  });

  it('switch off (MIDAS_HOOKUP_H1_POLICY=false): detectors raise as before, policy ignored', async () => {
    policy.init(policyDir({ genuine_reconciliation_break: 'alert' }));
    process.env.MIDAS_HOOKUP_H1_POLICY = 'false';
    await recon.reconcileAccount(ACCOUNT, h.mock, { timeoutMs: 1000 });
    assert.ok(activeCause('genuine_reconciliation_break'));
  });

  it('a policy the registry would not honour is reported', () => {
    policy.init(policyDir({ journal_ambiguity: 'reduce_only' })); // registry tier 1
    const problems = policy.checkAgainstRegistry();
    assert.strictEqual(problems.length, 1);
    assert.strictEqual(problems[0].detectorId, 'journal_ambiguity');
  });
});
