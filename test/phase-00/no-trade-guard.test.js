'use strict';

/**
 * No-Trade Guard tests for Phase 0.2
 *
 * Tests the hard block at the adapter boundary.
 * MIDAS_NO_TRADE=true must THROW, not return silently.
 */

const assert = require('assert');

const guard = require('../../src/broker/no-trade-guard');

// Store original env value
let originalNoTrade;

function setup() {
  originalNoTrade = process.env.MIDAS_NO_TRADE;
  delete process.env.MIDAS_NO_TRADE;
}

function cleanup() {
  if (originalNoTrade !== undefined) {
    process.env.MIDAS_NO_TRADE = originalNoTrade;
  } else {
    delete process.env.MIDAS_NO_TRADE;
  }
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ===========================================================================
// isNoTradeActive
// ===========================================================================

test('isNoTradeActive returns false when MIDAS_NO_TRADE is not set', () => {
  delete process.env.MIDAS_NO_TRADE;
  assert.strictEqual(guard.isNoTradeActive(), false);
});

test('isNoTradeActive returns false when MIDAS_NO_TRADE is empty', () => {
  process.env.MIDAS_NO_TRADE = '';
  assert.strictEqual(guard.isNoTradeActive(), false);
});

test('isNoTradeActive returns false when MIDAS_NO_TRADE is false', () => {
  process.env.MIDAS_NO_TRADE = 'false';
  assert.strictEqual(guard.isNoTradeActive(), false);
});

test('isNoTradeActive returns true when MIDAS_NO_TRADE is true', () => {
  process.env.MIDAS_NO_TRADE = 'true';
  assert.strictEqual(guard.isNoTradeActive(), true);
});

test('isNoTradeActive returns true when MIDAS_NO_TRADE is TRUE (case insensitive)', () => {
  process.env.MIDAS_NO_TRADE = 'TRUE';
  assert.strictEqual(guard.isNoTradeActive(), true);
});

test('isNoTradeActive returns true when MIDAS_NO_TRADE is True (mixed case)', () => {
  process.env.MIDAS_NO_TRADE = 'True';
  assert.strictEqual(guard.isNoTradeActive(), true);
});

test('isNoTradeActive returns false for other truthy values like 1', () => {
  process.env.MIDAS_NO_TRADE = '1';
  assert.strictEqual(guard.isNoTradeActive(), false);
});

test('isNoTradeActive returns false for yes', () => {
  process.env.MIDAS_NO_TRADE = 'yes';
  assert.strictEqual(guard.isNoTradeActive(), false);
});

// ===========================================================================
// assertTradingAllowed - MUST THROW
// ===========================================================================

test('assertTradingAllowed does NOT throw when MIDAS_NO_TRADE is not set', () => {
  delete process.env.MIDAS_NO_TRADE;

  // Should not throw
  guard.assertTradingAllowed();
  guard.assertTradingAllowed({ symbol: 'AAPL' });
});

test('assertTradingAllowed does NOT throw when MIDAS_NO_TRADE is false', () => {
  process.env.MIDAS_NO_TRADE = 'false';

  // Should not throw
  guard.assertTradingAllowed();
});

test('assertTradingAllowed THROWS when MIDAS_NO_TRADE is true', () => {
  process.env.MIDAS_NO_TRADE = 'true';

  assert.throws(
    () => guard.assertTradingAllowed(),
    /MIDAS_NO_TRADE is active/
  );
});

test('assertTradingAllowed throws NoTradeError with correct code', () => {
  process.env.MIDAS_NO_TRADE = 'true';

  try {
    guard.assertTradingAllowed();
    assert.fail('Should have thrown');
  } catch (err) {
    assert.strictEqual(err.name, 'NoTradeError');
    assert.strictEqual(err.code, 'MIDAS_NO_TRADE_ACTIVE');
  }
});

test('assertTradingAllowed includes order details in error message', () => {
  process.env.MIDAS_NO_TRADE = 'true';

  try {
    guard.assertTradingAllowed({
      clientOrderId: 'ORD-123',
      symbol: 'AAPL',
      action: 'BUY'
    });
    assert.fail('Should have thrown');
  } catch (err) {
    assert.ok(err.message.includes('orderId=ORD-123'));
    assert.ok(err.message.includes('symbol=AAPL'));
    assert.ok(err.message.includes('action=BUY'));
  }
});

test('assertTradingAllowed message mentions adapter boundary', () => {
  process.env.MIDAS_NO_TRADE = 'true';

  try {
    guard.assertTradingAllowed();
    assert.fail('Should have thrown');
  } catch (err) {
    assert.ok(err.message.includes('adapter boundary'));
  }
});

// ===========================================================================
// wrapWithGuard
// ===========================================================================

test('wrapWithGuard calls original function when trading allowed', async () => {
  delete process.env.MIDAS_NO_TRADE;

  let called = false;
  let receivedOrder = null;

  const original = async (order) => {
    called = true;
    receivedOrder = order;
    return 'submitted';
  };

  const guarded = guard.wrapWithGuard(original);
  const result = await guarded({ clientOrderId: 'ORD-1', symbol: 'AAPL', action: 'BUY' });

  assert.strictEqual(called, true);
  assert.strictEqual(receivedOrder.clientOrderId, 'ORD-1');
  assert.strictEqual(result, 'submitted');
});

test('wrapWithGuard THROWS before calling original when trading blocked', async () => {
  process.env.MIDAS_NO_TRADE = 'true';

  let called = false;
  const original = async () => {
    called = true;
  };

  const guarded = guard.wrapWithGuard(original);

  await assert.rejects(
    async () => guarded({ clientOrderId: 'ORD-1', symbol: 'AAPL', action: 'BUY' }),
    /MIDAS_NO_TRADE is active/
  );

  // Critical: original function should NOT have been called
  assert.strictEqual(called, false);
});

test('wrapWithGuard passes additional arguments to original', async () => {
  delete process.env.MIDAS_NO_TRADE;

  let receivedArgs = null;

  const original = async (order, arg2, arg3) => {
    receivedArgs = [order, arg2, arg3];
  };

  const guarded = guard.wrapWithGuard(original);
  await guarded({ clientOrderId: 'ORD-1' }, 'extra1', { extra: 2 });

  assert.strictEqual(receivedArgs[1], 'extra1');
  assert.deepStrictEqual(receivedArgs[2], { extra: 2 });
});

// ===========================================================================
// getStatus
// ===========================================================================

test('getStatus returns active: false when not set', () => {
  delete process.env.MIDAS_NO_TRADE;

  const status = guard.getStatus();

  assert.strictEqual(status.active, false);
  assert.strictEqual(status.envValue, null);
  assert.ok(status.message.includes('allowed'));
});

test('getStatus returns active: true when set', () => {
  process.env.MIDAS_NO_TRADE = 'true';

  const status = guard.getStatus();

  assert.strictEqual(status.active, true);
  assert.strictEqual(status.envValue, 'true');
  assert.ok(status.message.includes('blocked'));
});

// ===========================================================================
// Dynamic behavior - reads at check time, not startup
// ===========================================================================

test('guard reads MIDAS_NO_TRADE at check time, not at module load', () => {
  // Start with no guard
  delete process.env.MIDAS_NO_TRADE;
  guard.assertTradingAllowed(); // Should not throw

  // Enable guard dynamically
  process.env.MIDAS_NO_TRADE = 'true';

  // Now it should throw - no restart needed
  assert.throws(
    () => guard.assertTradingAllowed(),
    /MIDAS_NO_TRADE is active/
  );

  // Disable again
  process.env.MIDAS_NO_TRADE = 'false';

  // Should not throw again
  guard.assertTradingAllowed();
});

// ===========================================================================
// NoTradeError class
// ===========================================================================

test('NoTradeError is an Error', () => {
  const err = new guard.NoTradeError('test message');

  assert.ok(err instanceof Error);
  assert.strictEqual(err.name, 'NoTradeError');
  assert.strictEqual(err.message, 'test message');
  assert.strictEqual(err.code, 'MIDAS_NO_TRADE_ACTIVE');
});

// ===========================================================================
// Run tests
// ===========================================================================

async function runTests() {
  console.log('\n=== No-Trade Guard Tests (Phase 0.2) ===\n');

  let passed = 0;
  let failed = 0;

  for (const { name, fn } of tests) {
    setup();
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed++;
    } catch (err) {
      console.log(`  ✗ ${name}`);
      console.log(`    ${err.message}`);
      if (err.stack) {
        console.log(`    ${err.stack.split('\n').slice(1, 3).join('\n    ')}`);
      }
      failed++;
    } finally {
      cleanup();
    }
  }

  console.log(`\nResults: ${passed} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

if (require.main === module) {
  runTests();
}

module.exports = { runTests };
