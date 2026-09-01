'use strict';

/**
 * Test Adapter Tests - Phase 2 Multi-Account
 *
 * Tests for the in-process test adapter used in isolation testing.
 */

const assert = require('assert');
const { TestAdapter, FailureMode } = require('../../src/broker/test-adapter');

let adapter;

function setup() {
  adapter = new TestAdapter({
    id: 'TEST001',
    type: 'test'
  });
}

function teardown() {
  if (adapter) {
    adapter.reset();
    adapter.removeAllListeners();
  }
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ============================================================================
// CONNECTION TESTS
// ============================================================================

test('connect: succeeds and emits events', async () => {
  let connectedFired = false;
  let readyFired = false;

  adapter.on('connected', () => { connectedFired = true; });
  adapter.on('ready', () => { readyFired = true; });

  await adapter.connect();

  assert.strictEqual(adapter.isConnected(), true);
  assert.strictEqual(connectedFired, true);
  assert.strictEqual(readyFired, true);
});

test('disconnect: updates state and emits event', async () => {
  await adapter.connect();

  let disconnectedFired = false;
  adapter.on('disconnected', () => { disconnectedFired = true; });

  adapter.disconnect();

  assert.strictEqual(adapter.isConnected(), false);
  assert.strictEqual(disconnectedFired, true);
});

test('connect with DISCONNECT failure mode: rejects', async () => {
  adapter.setFailureMode(FailureMode.DISCONNECT);

  await assert.rejects(
    () => adapter.connect(),
    /Simulated connection failure/
  );

  assert.strictEqual(adapter.isConnected(), false);
});

test('connect with DELAY failure mode: delays connection', async () => {
  adapter.setFailureMode(FailureMode.DELAY, { delayMs: 100 });

  const start = Date.now();
  await adapter.connect();
  const elapsed = Date.now() - start;

  assert.ok(elapsed >= 100, `Expected delay of at least 100ms, got ${elapsed}ms`);
  assert.strictEqual(adapter.isConnected(), true);
});

// ============================================================================
// POSITION TESTS
// ============================================================================

test('addPosition: adds position to state', () => {
  adapter.addPosition({
    symbol: 'SPY',
    quantity: 100,
    avgCost: 450 * 100
  });

  const positions = adapter.getPositions();
  assert.strictEqual(positions.length, 1);
  assert.strictEqual(positions[0].position, 100);
});

test('reqPositions: emits position events', async () => {
  await adapter.connect();

  adapter.addPosition({ symbol: 'SPY', quantity: 100 });
  adapter.addPosition({ symbol: 'QQQ', quantity: 50 });

  const emittedPositions = [];
  let positionEndFired = false;

  adapter.on('position', (data) => emittedPositions.push(data));
  adapter.on('positionEnd', () => { positionEndFired = true; });

  adapter.reqPositions();

  assert.strictEqual(emittedPositions.length, 2);
  assert.strictEqual(positionEndFired, true);
});

test('reqPositions: emits error when not connected', () => {
  let errorFired = false;

  adapter.on('error', () => { errorFired = true; });
  adapter.reqPositions();

  assert.strictEqual(errorFired, true);
});

// ============================================================================
// ORDER TESTS
// ============================================================================

test('placeOrder: returns order ID and emits events', async () => {
  await adapter.connect();

  const events = { openOrder: false, orderStatus: false };

  adapter.on('openOrder', () => { events.openOrder = true; });
  adapter.on('orderStatus', () => { events.orderStatus = true; });

  const orderId = adapter.placeOrder(
    { symbol: 'SPY', conId: 123, secType: 'STK' },
    { action: 'BUY', totalQuantity: 100, orderType: 'MKT' }
  );

  assert.ok(orderId > 0);
  assert.strictEqual(events.openOrder, true);
  assert.strictEqual(events.orderStatus, true);
});

test('placeOrder: auto-fills and updates position', async () => {
  await adapter.connect();

  let fillReceived = false;
  adapter.on('execDetails', () => { fillReceived = true; });

  adapter.placeOrder(
    { symbol: 'AAPL', conId: 456 },
    { action: 'BUY', totalQuantity: 50, orderType: 'MKT' }
  );

  // Wait for auto-fill
  await new Promise(resolve => setTimeout(resolve, 200));

  assert.strictEqual(fillReceived, true);

  const positions = adapter.getPositions();
  const applePos = positions.find(p => p.contract.symbol === 'AAPL');
  assert.ok(applePos);
  assert.strictEqual(applePos.position, 50);
});

test('placeOrder with REJECT_ORDER failure mode: rejects order', async () => {
  await adapter.connect();

  adapter.setFailureMode(FailureMode.REJECT_ORDER, { rejectReason: 'Test rejection' });

  let rejectedStatus = null;
  adapter.on('orderStatus', (data) => { rejectedStatus = data; });

  adapter.placeOrder(
    { symbol: 'SPY' },
    { action: 'BUY', totalQuantity: 100 }
  );

  assert.ok(rejectedStatus);
  assert.strictEqual(rejectedStatus.status, 'Rejected');
});

test('placeOrder with PARTIAL_FILL failure mode: partially fills', async () => {
  await adapter.connect();

  adapter.setFailureMode(FailureMode.PARTIAL_FILL, { fillRatio: 0.5 });

  let statusEvent = null;
  adapter.on('orderStatus', (data) => { statusEvent = data; });

  adapter.placeOrder(
    { symbol: 'SPY' },
    { action: 'BUY', totalQuantity: 100 }
  );

  // Wait for partial fill
  await new Promise(resolve => setTimeout(resolve, 50));

  assert.ok(statusEvent);
  assert.strictEqual(statusEvent.status, 'PartiallyFilled');
  assert.strictEqual(statusEvent.filled, 50);
  assert.strictEqual(statusEvent.remaining, 50);
});

test('cancelOrder: cancels open order', async () => {
  await adapter.connect();

  adapter.setFailureMode(FailureMode.TIMEOUT); // Prevent auto-fill

  const orderId = adapter.placeOrder(
    { symbol: 'SPY' },
    { action: 'BUY', totalQuantity: 100 }
  );

  let cancelledStatus = null;
  adapter.on('orderStatus', (data) => {
    if (data.status === 'Cancelled') {
      cancelledStatus = data;
    }
  });

  adapter.cancelOrder(orderId);

  assert.ok(cancelledStatus);
  assert.strictEqual(cancelledStatus.orderId, orderId);
  assert.strictEqual(cancelledStatus.status, 'Cancelled');
});

test('reqAllOpenOrders: emits only THIS account orders', async () => {
  await adapter.connect();

  adapter.setFailureMode(FailureMode.TIMEOUT); // Prevent auto-fill

  adapter.placeOrder({ symbol: 'SPY' }, { action: 'BUY', totalQuantity: 100 });
  adapter.placeOrder({ symbol: 'QQQ' }, { action: 'SELL', totalQuantity: 50 });

  const orders = [];
  adapter.on('openOrder', (data) => orders.push(data));

  adapter.reqAllOpenOrders();

  assert.strictEqual(orders.length, 2);
  assert.ok(orders.every(o => o.accountId === 'TEST001'));
});

// ============================================================================
// ACCOUNT DATA TESTS
// ============================================================================

test('setAccountValues: updates account values', () => {
  adapter.setAccountValues({
    netLiquidation: 200000,
    buyingPower: 800000
  });

  const status = adapter.getStatus();
  assert.ok(status);
});

test('reqAccountSummary: emits account values', async () => {
  await adapter.connect();

  const tags = [];
  adapter.on('accountSummary', (data) => tags.push(data.tag));

  adapter.reqAccountSummary();

  assert.ok(tags.includes('NetLiquidation'));
  assert.ok(tags.includes('BuyingPower'));
});

test('reqAccountSummary with MISMATCH failure mode: returns mismatched values', async () => {
  await adapter.connect();

  adapter.setAccountValues({ netLiquidation: 100000 });
  adapter.setFailureMode(FailureMode.MISMATCH);

  let nlValue = null;
  adapter.on('accountSummary', (data) => {
    if (data.tag === 'NetLiquidation') {
      nlValue = parseFloat(data.value);
    }
  });

  adapter.reqAccountSummary();

  // Mismatch mode returns 80% of actual value
  assert.strictEqual(nlValue, 80000);
});

// ============================================================================
// FAILURE INJECTION TESTS
// ============================================================================

test('simulateDisconnect: disconnects and emits event', async () => {
  await adapter.connect();

  let disconnectFired = false;
  adapter.on('disconnected', () => { disconnectFired = true; });

  adapter.simulateDisconnect();

  assert.strictEqual(adapter.isConnected(), false);
  assert.strictEqual(disconnectFired, true);
});

test('simulateReconnect: reconnects', async () => {
  await adapter.connect();
  adapter.simulateDisconnect();

  let connectedFired = false;
  adapter.on('connected', () => { connectedFired = true; });

  adapter.simulateReconnect();

  assert.strictEqual(adapter.isConnected(), true);
  assert.strictEqual(connectedFired, true);
});

test('clearFailureMode: clears failure mode', () => {
  adapter.setFailureMode(FailureMode.REJECT_ORDER);
  assert.strictEqual(adapter.failureMode, FailureMode.REJECT_ORDER);

  adapter.clearFailureMode();
  assert.strictEqual(adapter.failureMode, FailureMode.NONE);
});

// ============================================================================
// RESET TESTS
// ============================================================================

test('reset: clears all state', async () => {
  await adapter.connect();

  adapter.addPosition({ symbol: 'SPY', quantity: 100 });
  adapter.placeOrder({ symbol: 'QQQ' }, { action: 'BUY', totalQuantity: 50 });
  adapter.setFailureMode(FailureMode.MISMATCH);

  adapter.reset();

  assert.strictEqual(adapter.getPositions().length, 0);
  assert.strictEqual(adapter.apiCallCount, 0);
  assert.strictEqual(adapter.failureMode, FailureMode.NONE);
});

// ============================================================================
// NETWORK ISOLATION TEST
// ============================================================================

test('getApi: returns null (no network access)', () => {
  const api = adapter.getApi();
  assert.strictEqual(api, null);
});

async function runTests() {
  console.log('\n=== Test Adapter Tests ===\n');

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
      failed++;
    } finally {
      teardown();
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
