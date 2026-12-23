'use strict';

/**
 * H6.1 -> H3: the rules context carries the instance's attribution, so the
 * instance-drawdown rule sees a real drawdown (cents, from the net equity
 * peak). The rule's mode (log_only / enforce) stays in config/rules/rules.yaml.
 */

const { describe, it, before, after } = require('node:test');
const assert = require('assert');

const fx = require('../helpers/h6-harness-fixture');
const rulesContext = require('../../src/rules/context');
const attribution = require('../../src/logging/attribution');
const drawdownRule = require('../../rules/instance-drawdown');

describe('H6 attribution in the rules context', () => {
  before(() => {
    fx.setup();
    fx.setTime(Date.UTC(2026, 8, 1, 15, 0));
    fx.cycle({ direction: 'long', qty: 100, entry: 450.00, exit: 452.00 }); // +200.00 gross
    fx.cycle({ direction: 'long', qty: 100, entry: 452.00, exit: 449.00 }); // -300.00 gross
  });
  after(() => fx.teardown());

  function build(params) {
    return rulesContext.build({ instanceId: fx.INSTANCE, symbol: 'SPY', params, position: { quantity: 0 } });
  }

  it('instance.attribution is getRuleAttribution (drawdown in cents)', () => {
    const ctx = build({});
    const expected = attribution.getRuleAttribution(fx.INSTANCE);
    assert.strictEqual(ctx.instance.attribution.drawdown, expected.drawdown);
    // peak after trade 1 (+200 - commissions), then -300 - commissions
    const [t1, t2] = attribution.getTrades(fx.INSTANCE);
    assert.strictEqual(ctx.instance.attribution.drawdown, -t2.netPnLCents);
    assert.ok(t1.netPnLCents > 0 && ctx.instance.attribution.drawdown > 30000);
    assert.ok(!ctx.missing.includes('attribution'));
  });

  it('the instance-drawdown rule vetoes a new entry past max_drawdown (cents) and allows it below', () => {
    const over = build({ max_drawdown: 20000 });
    const veto = drawdownRule.evaluate({ targetPosition: 100 }, over, {});
    assert.strictEqual(veto.veto, true);
    assert.strictEqual(veto.reason, 'instance_drawdown_exceeded');

    const under = build({ max_drawdown: 100000 });
    assert.strictEqual(drawdownRule.evaluate({ targetPosition: 100 }, under, {}).veto, false);
  });

  it('hookup.h6 off: no attribution, the rule fails open', () => {
    process.env.MIDAS_HOOKUP_H6 = 'false';
    try {
      const ctx = build({ max_drawdown: 20000 });
      assert.strictEqual(ctx.instance.attribution, undefined);
      assert.strictEqual(drawdownRule.evaluate({ targetPosition: 100 }, ctx, {}).veto, false);
    } finally {
      delete process.env.MIDAS_HOOKUP_H6;
    }
  });
});
