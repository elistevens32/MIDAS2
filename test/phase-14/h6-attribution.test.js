'use strict';

/**
 * H6.1 attribution, end to end through the real order manager.
 *
 * Control-harness-style cycles (long, short, partial fills, a flip, a second
 * symbol) are submitted with a fake gateway; executions and IBKR commission
 * reports arrive through orderManager.handleExecDetails/handleCommissionReport.
 * Attribution must then agree, to the cent, with:
 *   - the commission recorded on the fills
 *   - the realized P&L the position tracker booked
 *   - hand-computed per-cycle P&L
 * and the strategies stats route must serve it.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');

const fx = require('../helpers/h6-harness-fixture');
const db = require('../../src/core/db');
const attribution = require('../../src/logging/attribution');

describe('H6.1 attribution from recorded fills', () => {
  const expected = []; // per closed round trip: { gross, symbol }

  before(() => {
    fx.setup();
    attribution.reset();

    // 1. long SPY 100 @ 450.12 -> 450.57 (win)
    fx.cycle({ direction: 'long', qty: 100, entry: 450.12, exit: 450.57 });
    expected.push({ symbol: 'SPY', gross: (45057 - 45012) * 100 });
    // 2. short SPY 100 @ 450.40 -> 450.95 (loss), entry filled 30 + 70
    fx.cycle({ direction: 'short', qty: 100, entry: 450.40, exit: 450.95, entryParts: [30, 70] });
    expected.push({ symbol: 'SPY', gross: (45040 - 45095) * 100 });
    // 3. long QQQ 50 @ 380.01 -> 380.02, exit filled 1 + 49
    fx.cycle({ symbol: 'QQQ', direction: 'long', qty: 50, entry: 380.01, exit: 380.02, exitParts: [1, 49] });
    expected.push({ symbol: 'QQQ', gross: 1 * 50 });
    // 4. flip: long SPY 100 @ 451.00, then SELL 200 @ 450.00 (closes long, opens short),
    //    then BUY 100 @ 449.50 (closes short)
    const b = fx.submitOrder({ action: 'BUY', quantity: 100, decisionPriceCents: 45100 });
    fx.fill(b, 100, 451.00);
    const s = fx.submitOrder({ action: 'SELL', quantity: 200, decisionPriceCents: 45000, isEntry: false });
    fx.fill(s, 200, 450.00);
    expected.push({ symbol: 'SPY', gross: (45000 - 45100) * 100 });
    const c = fx.submitOrder({ action: 'BUY', quantity: 100, decisionPriceCents: 44950, isEntry: false });
    fx.fill(c, 100, 449.50);
    expected.push({ symbol: 'SPY', gross: (45000 - 44950) * 100 });
    // 5. open IWM 10 @ 210.33, still open
    const o = fx.submitOrder({ symbol: 'IWM', action: 'BUY', quantity: 10, decisionPriceCents: 21033 });
    fx.fill(o, 10, 210.33);
  });

  after(() => fx.teardown());

  it('every fill was recorded with a commission', () => {
    const rows = db.query('SELECT * FROM fills');
    assert.strictEqual(rows.length, 12);
    assert.ok(rows.every(r => Number.isInteger(r.commission_cents)));
  });

  it('round trips and gross P&L match the hand-computed cycles', () => {
    const trades = attribution.getTrades(fx.INSTANCE);
    assert.strictEqual(trades.length, expected.length);
    // trades come out in exit order; QQQ (#3) exits before the flip
    const bySeq = trades.map(t => ({ symbol: t.symbol, gross: t.grossPnLCents }));
    assert.deepStrictEqual(bySeq, expected);
  });

  it('commission: attribution total equals the sum recorded on the fills, to the cent', () => {
    const recorded = db.queryOne('SELECT SUM(commission_cents) AS c FROM fills').c;
    const m = attribution.getForInstance(fx.INSTANCE);
    const open = m.openPositions.reduce((s, p) => s + p.commissionCents, 0);
    assert.strictEqual(m.totals.commissionCents, recorded);
    assert.strictEqual(m.commissionCents + open, recorded, 'closed + open round trips account for every cent');
    assert.strictEqual(m.totals.missingCommission, 0);
  });

  it('per round trip net = gross - commissions of exactly its fills (IBKR realizedPNL convention)', () => {
    const trades = attribution.getTrades(fx.INSTANCE);
    const commOf = (ids) => ids.reduce((s, id) =>
      s + db.queryOne('SELECT commission_cents FROM fills WHERE execution_id = ?', [id]).commission_cents, 0);
    // Cycles 1-3 have no shared fills: net must equal gross minus all of their fills' commission.
    for (const t of trades.slice(0, 3)) {
      const ids = [...new Set([...t.entryFillIds, ...t.exitFillIds])];
      assert.strictEqual(t.netPnLCents, t.grossPnLCents - commOf(ids));
    }
    // The flip fill (SELL 200) is split 100/100 between the two round trips.
    const [closeLong, closeShort] = trades.slice(3);
    assert.strictEqual(closeLong.exitFillId, closeShort.entryFillId);
    const flipComm = commOf([closeLong.exitFillId]);
    assert.strictEqual(closeLong.commissionCents + closeShort.commissionCents,
      commOf([closeLong.entryFillId]) + flipComm + commOf([closeShort.exitFillId]));
  });

  it('cross-check against IBKR realizedPNL on the closing fills (H2.3 records it)', () => {
    const t0 = attribution.getTrades(fx.INSTANCE)[0];
    assert.strictEqual(t0.ibkrRealizedPnLCents, null, 'not reported: no check');
    // IBKR reports the round trip's net on its closing execution
    db.run('UPDATE fills SET realized_pnl_cents = ? WHERE execution_id = ?', [t0.netPnLCents, t0.exitFillId]);
    let t = attribution.getTrades(fx.INSTANCE)[0];
    assert.strictEqual(t.ibkrRealizedPnLCents, t0.netPnLCents);
    assert.strictEqual(t.ibkrDeltaCents, 0);
    db.run('UPDATE fills SET realized_pnl_cents = ? WHERE execution_id = ?', [t0.netPnLCents - 1, t0.exitFillId]);
    t = attribution.getTrades(fx.INSTANCE)[0];
    assert.strictEqual(t.ibkrDeltaCents, 1, 'a one-cent difference is reported');
    db.run('UPDATE fills SET realized_pnl_cents = NULL WHERE execution_id = ?', [t0.exitFillId]);
  });

  it('realized gross equals what the position tracker booked', () => {
    const booked = db.queryOne(
      'SELECT SUM(realized_pnl_cents) AS r FROM positions WHERE instance_id = ?', [fx.INSTANCE]).r;
    const m = attribution.getForInstance(fx.INSTANCE);
    assert.strictEqual(m.totals.realizedGrossCents, booked);
    assert.strictEqual(m.grossPnLCents, booked, 'nothing realized inside the still-open IWM trade');
  });

  it('open position is reported and not counted as a trade', () => {
    const m = attribution.getForInstance(fx.INSTANCE);
    assert.strictEqual(m.tradeCount, 5);
    assert.deepStrictEqual(m.openPositions.map(p => [p.symbol, p.quantity, p.avgPriceCents]), [['IWM', 10, 21033]]);
  });

  it('drawdown for the instance-drawdown rule (cents, from the net equity peak)', () => {
    const trades = attribution.getTrades(fx.INSTANCE);
    let eq = 0; let peak = 0; let maxDd = 0;
    for (const t of trades) { eq += t.netPnLCents; peak = Math.max(peak, eq); maxDd = Math.max(maxDd, peak - eq); }
    const ra = attribution.getRuleAttribution(fx.INSTANCE);
    assert.strictEqual(ra.drawdown, peak - eq);
    assert.strictEqual(ra.maxDrawdownCents, maxDd);
    assert.strictEqual(ra.equityCents, eq);
    assert.ok(ra.maxDrawdownCents > 0, 'the losing short cycle makes a drawdown');
  });

  it('a busted fill drops out of the metrics', () => {
    const before = attribution.getForInstance(fx.INSTANCE).totals.fillCount;
    const iwm = db.queryOne("SELECT execution_id FROM fills WHERE symbol = 'IWM'");
    attribution.recordBust(iwm.execution_id, 'test');
    const m = attribution.getForInstance(fx.INSTANCE);
    assert.strictEqual(m.totals.fillCount, before - 1);
    assert.strictEqual(m.openPositions.length, 0);
  });

  it('strategies stats route serves attribution (hookup.h6 on)', async () => {
    const express = require('express');
    const app = express();
    app.use(express.json());
    app.use('/strategies', require('../../routes/strategies'));
    const server = app.listen(0);
    try {
      const port = server.address().port;
      const res = await fetch(`http://127.0.0.1:${port}/strategies/api/paper/${fx.INSTANCE}/stats`);
      const body = await res.json();
      const m = attribution.getForInstance(fx.INSTANCE);
      assert.strictEqual(body.source, 'attribution');
      assert.strictEqual(body.allTime.trades, 5);
      assert.strictEqual(body.allTime.netPnLCents, m.netPnLCents);
      assert.strictEqual(body.allTime.maxDrawdownCents, m.maxDrawdownCents);

      process.env.MIDAS_HOOKUP_H6 = 'false';
      const off = await (await fetch(`http://127.0.0.1:${port}/strategies/api/paper/${fx.INSTANCE}/stats`)).json();
      assert.strictEqual(off.source, 'fills', 'hookup.h6 off: the old fill count');
    } finally {
      delete process.env.MIDAS_HOOKUP_H6;
      server.close();
    }
  });
});
