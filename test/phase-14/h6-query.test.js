'use strict';

/**
 * H6.3 query routes: strategies page (decisions, diagnostics, trades, chain)
 * and the Control diagnostics attribution check, served by the real routers.
 *
 * Decisions are written with decision-log.log the way signal-pipeline does
 * (order_ids set, chain_id not set, no-signal reason only in stages.signal).
 * control_cycles rows are filled by the real cycle verifier
 * (populateFromRecords) and must agree with attribution to the cent.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');
const express = require('express');

const fx = require('../helpers/h6-harness-fixture');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const decisionLog = require('../../src/logging/decision-log');
const cycleVerifier = require('../../src/control/cycle-verifier');

let server;
let base;
let evalSeq = 0;

function logDecision(outcome, extra = {}) {
  const evaluationId = `eval-h6-${++evalSeq}`;
  decisionLog.log({
    accountId: fx.ACCOUNT,
    evaluationId,
    instanceId: fx.INSTANCE,
    conId: fx.CON_IDS.SPY,
    symbol: 'SPY',
    barTimestamp: clock.now(),
    outcome,
    stages: extra.stages || {},
    orderIds: extra.orderIds
  });
  return evaluationId;
}

/** One harness cycle with its decision and its control_cycles row. */
function harnessCycle(n, direction, entry, exit) {
  fx.setTime(fx.getTime() + 5000); // cycles are seconds apart (verifier windows are inclusive)
  const startedAt = fx.getTime();
  const cycleId = cycleVerifier.createCycle({
    cycleNumber: n, instanceId: fx.INSTANCE, accountId: fx.ACCOUNT, direction,
    seed: 'h6', intendedHoldMs: 30000, intendedQty: 100
  });
  const fills = fx.cycle({ direction, qty: 100, entry, exit, entryParts: n === 2 ? [40, 60] : [100] });
  const entryOrder = db.queryOne(
    "SELECT client_order_id FROM orders WHERE client_order_id LIKE 'MIDAS-entry-%' ORDER BY rowid DESC LIMIT 1");
  const evaluationId = logDecision('orders_submitted', { orderIds: [entryOrder.client_order_id] });
  cycleVerifier.populateFromRecords(cycleId, { instanceId: fx.INSTANCE, startedAt, endedAt: fx.getTime() + 1 });
  return { cycleId, evaluationId, fills };
}

async function get(path) {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json() };
}

describe('H6.3 decision and attribution queries', () => {
  const cycles = [];

  before(async () => {
    fx.setup();
    fx.setTime(Date.UTC(2026, 8, 1, 17, 0));
    cycles.push(harnessCycle(1, 'long', 450.10, 450.60));
    cycles.push(harnessCycle(2, 'short', 450.60, 450.85));
    cycles.push(harnessCycle(3, 'long', 450.85, 450.86));
    for (let i = 0; i < 4; i++) logDecision('no_signal', { stages: { signal: { reason: 'cooldown' } } });
    logDecision('no_signal', { stages: { signal: { reason: 'hold_timer' } } });
    logDecision('blocked_by_risk_gate');

    const app = express();
    app.use(express.json());
    app.use('/strategies', require('../../routes/strategies'));
    app.use('/control-strategy', require('../../routes/control-strategy'));
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    if (server) server.close();
    fx.teardown();
  });

  it('decisions: bounded page for the instance', async () => {
    const { status, body } = await get(`/strategies/api/paper/${fx.INSTANCE}/decisions?limit=2`);
    assert.strictEqual(status, 200);
    assert.strictEqual(body.results.length, 2);
    assert.strictEqual(body.totalCount, 9);
    assert.strictEqual(body.truncated, true);
  });

  it('diagnostics: outcome counts and no-signal reasons from stages.signal.reason', async () => {
    const { body } = await get(`/strategies/api/paper/${fx.INSTANCE}/diagnostics`);
    assert.deepStrictEqual(body.outcomes.breakdown, { no_signal: 5, orders_submitted: 3, blocked_by_risk_gate: 1 });
    assert.deepStrictEqual(body.noSignal.breakdown, { cooldown: 4, hold_timer: 1 });
  });

  it('trades: round trips newest first with the attribution summary', async () => {
    const { body } = await get(`/strategies/api/paper/${fx.INSTANCE}/trades`);
    assert.strictEqual(body.trades.totalCount, 3);
    assert.deepStrictEqual(body.trades.results.map(t => t.grossPnLCents), [100, -2500, 5000]);
    assert.strictEqual(body.attribution.tradeCount, 3);
  });

  it('chain: decision -> its orders -> fills, by evaluation id', async () => {
    const { status, body } = await get(`/strategies/api/paper/${fx.INSTANCE}/chain/${cycles[1].evaluationId}`);
    assert.strictEqual(status, 200);
    assert.strictEqual(body.decisions.length, 1);
    assert.strictEqual(body.orders.length, 1);
    assert.strictEqual(body.fills.length, 2, 'entry filled 40 + 60');
    assert.deepStrictEqual(body.timeline.map(e => e.type).sort(), ['decision', 'fill', 'fill', 'order']);
    const ts = body.timeline.map(e => e.timestamp);
    assert.deepStrictEqual(ts, [...ts].sort((a, b) => a - b), 'timeline is in time order');
    const other = await get(`/strategies/api/paper/some-other-instance/chain/${cycles[1].evaluationId}`);
    assert.strictEqual(other.status, 404);
  });

  it('control diagnostics: every harness cycle matches attribution to the cent', async () => {
    const { status, body } = await get(`/control-strategy/api/attribution?instanceId=${fx.INSTANCE}`);
    assert.strictEqual(status, 200);
    assert.strictEqual(body.cycleCheck.checked, 3);
    assert.strictEqual(body.cycleCheck.matched, 3, JSON.stringify(body.cycleCheck.cycles, null, 1));
    const c2 = body.cycleCheck.cycles[1];
    assert.strictEqual(c2.recordedGrossCents, -2500);
    assert.strictEqual(c2.recordedCommissionCents, c2.attributionCommissionCents);
  });

  it('a wrong recorded value is reported as a mismatch', async () => {
    db.run('UPDATE control_cycles SET commission_cents = commission_cents + 1 WHERE id = ?', [cycles[2].cycleId]);
    const { body } = await get(`/control-strategy/api/attribution?instanceId=${fx.INSTANCE}`);
    assert.strictEqual(body.cycleCheck.mismatched, 1);
    assert.strictEqual(body.cycleCheck.cycles[2].status, 'mismatch');
  });

  it('pnl-delta no longer fails on the missing commission_final column', async () => {
    db.run('UPDATE control_cycles SET expected_pnl_cents = recorded_pnl_cents, outcome = ?', ['completed']);
    const { status, body } = await get('/control-strategy/api/pnl-delta');
    assert.strictEqual(status, 200);
    assert.strictEqual(body.verified, 3);
  });

  it('hookup.h6 off: query routes answer 503', async () => {
    process.env.MIDAS_HOOKUP_H6 = 'false';
    try {
      assert.strictEqual((await get(`/strategies/api/paper/${fx.INSTANCE}/trades`)).status, 503);
      assert.strictEqual((await get('/control-strategy/api/attribution')).status, 503);
    } finally {
      delete process.env.MIDAS_HOOKUP_H6;
    }
  });
});
