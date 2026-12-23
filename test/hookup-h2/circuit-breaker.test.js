'use strict';

/**
 * H2.11: the Assay circuit breaker sees the instance's real positions. When
 * it trips with a position open: reduce_only (default) raises
 * circuit_breaker_trip for the instance; close_immediate also closes through
 * the order manager (stop and target cancelled, closed at market);
 * alert_only alerts. Before H2.11 the position lookup was a stub and nothing
 * happened.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');

const db = require('../../src/core/db');
const circuitBreaker = require('../../src/assay/circuit-breaker');
const { startHarness, stopHarness } = require('../mocks/hookup-harness');

function tripCause(instanceId) {
  return db.queryOne("SELECT * FROM mode_causes WHERE cause_key = 'circuit_breaker_trip' AND resource = ? AND cleared_at IS NULL", [instanceId]);
}
function trip(instanceId) {
  circuitBreaker.recordFailure(instanceId, 'test failure 1');
  circuitBreaker.recordFailure(instanceId, 'test failure 2');
  assert.strictEqual(circuitBreaker.getState(instanceId).state, 'open');
}

describe('H2.11 Assay circuit breaker', () => {
  let h;
  beforeEach(async () => {
    h = await startHarness();
    circuitBreaker.reset();
    circuitBreaker.configure({ failureThreshold: 2 });
  });
  afterEach(() => {
    delete process.env.MIDAS_HOOKUP_H2_CIRCUIT_BREAKER;
    circuitBreaker.reset();
    stopHarness(h);
  });

  it('sees the real position', () => {
    h.submitBracket({ qty: 7 });
    const p = circuitBreaker.getInstancePositions(h.instance);
    assert.strictEqual(p.length, 1);
    assert.strictEqual(p[0].quantity, 7);
    assert.strictEqual(p[0].accountId, 'DU0000003');
  });

  it('reduce_only (default): trip with a position raises circuit_breaker_trip for the instance; nothing is closed', () => {
    h.submitBracket({ qty: 7 });
    trip(h.instance);
    const c = tripCause(h.instance);
    assert.ok(c);
    assert.strictEqual(c.mode, 'reduce_only');
    assert.strictEqual(h.position(), 7);
  });

  it('close_immediate: closes through the order manager - stop and target cancelled, flat', async () => {
    circuitBreaker.configure({ openPositionPolicy: 'close_immediate' });
    h.submitBracket({ qty: 7 });
    assert.strictEqual(h.mock.workingOrders().length, 2);
    trip(h.instance);
    const [summary] = await circuitBreaker.waitForClose();
    assert.strictEqual(summary.success, true, summary.error);
    assert.strictEqual(h.position(), 0);
    assert.strictEqual(h.mock.workingOrders().length, 0);
    assert.ok(tripCause(h.instance));
    const ev = db.query("SELECT detail FROM events WHERE type LIKE 'circuit_%' OR type LIKE 'assay_circuit%'");
    assert.ok(ev.length > 0);
  });

  it('alert_only: critical alert, position left alone', () => {
    circuitBreaker.configure({ openPositionPolicy: 'alert_only' });
    h.submitBracket({ qty: 7 });
    trip(h.instance);
    const a = db.queryOne('SELECT * FROM outbox WHERE alert_key = ?', [`circuit_position:${h.instance}`]);
    assert.strictEqual(a.severity, 'critical');
    assert.strictEqual(h.position(), 7);
  });

  it('no position: trip raises no cause', () => {
    trip(h.instance);
    assert.strictEqual(tripCause(h.instance), undefined);
  });

  it('hookup switch off: position lookup is the old stub (nothing handled)', () => {
    process.env.MIDAS_HOOKUP_H2_CIRCUIT_BREAKER = 'false';
    h.submitBracket({ qty: 7 });
    trip(h.instance);
    assert.strictEqual(tripCause(h.instance), undefined);
  });
});
