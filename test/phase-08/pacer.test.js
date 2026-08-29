'use strict';

/**
 * Pacer tests for Phase 8.
 *
 * Tests rate limiting and exit order priority.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const assert = require('assert');

const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const migrations = require('../../src/core/migrations');
const pacer = require('../../src/orders/pacer');

const migrationsDir = path.join(__dirname, '../../migrations');

let testDbPath;
let testDbDir;

function setup() {
  testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'midas-test-'));
  testDbPath = path.join(testDbDir, 'test.db');

  db.resetDb();
  db.initDb({ path: testDbPath, walMode: true });
  migrations.migrateUp(migrationsDir);
  clock.setTestTime(1700000000000);
  pacer.reset();
}

function cleanup() {
  db.closeDb();
  clock.resetToLive();
  pacer.reset();
  // Clean up MIDAS_NO_TRADE env var
  delete process.env.MIDAS_NO_TRADE;
  if (testDbDir && fs.existsSync(testDbDir)) {
    fs.rmSync(testDbDir, { recursive: true, force: true });
  }
}

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

// ===========================================================================
// Basic Queue Operations
// ===========================================================================

test('enqueue adds order to queue', () => {
  const result = pacer.enqueue({
    clientOrderId: 'order-001',
    intent: { action: 'BUY', quantity: 100 }
  });

  assert.strictEqual(result.enqueued, true);
  assert.strictEqual(pacer.getQueueDepth(), 1);
});

test('enqueue prevents duplicate orders', () => {
  pacer.enqueue({ clientOrderId: 'dup-001', intent: {} });

  const result = pacer.enqueue({ clientOrderId: 'dup-001', intent: {} });

  assert.strictEqual(result.enqueued, false);
  assert.strictEqual(result.reason, 'already_queued');
  assert.strictEqual(pacer.getQueueDepth(), 1);
});

test('enqueue requires clientOrderId', () => {
  assert.throws(() => {
    pacer.enqueue({ intent: {} });
  }, /clientOrderId is required/);
});

test('dequeue returns null when empty', () => {
  const item = pacer.dequeue();
  assert.strictEqual(item, null);
});

test('dequeue returns orders in FIFO order', () => {
  pacer.enqueue({ clientOrderId: 'fifo-1', intent: {} });
  pacer.enqueue({ clientOrderId: 'fifo-2', intent: {} });
  pacer.enqueue({ clientOrderId: 'fifo-3', intent: {} });

  const first = pacer.dequeue();
  assert.strictEqual(first.clientOrderId, 'fifo-1');
});

// ===========================================================================
// EXIT ORDERS JUMP THE QUEUE - Critical Test
// ===========================================================================

test('exit orders jump ahead of entry orders', () => {
  // Queue several entry orders first
  pacer.enqueue({ clientOrderId: 'entry-1', intent: {}, isExit: false });
  pacer.enqueue({ clientOrderId: 'entry-2', intent: {}, isExit: false });
  pacer.enqueue({ clientOrderId: 'entry-3', intent: {}, isExit: false });

  // Now add an exit order
  pacer.enqueue({ clientOrderId: 'exit-1', intent: {}, isExit: true });

  // The exit order should be dequeued FIRST
  const first = pacer.dequeue({ skipRateLimit: true });
  assert.strictEqual(first.clientOrderId, 'exit-1');

  // Then the entries
  const second = pacer.dequeue({ skipRateLimit: true });
  assert.strictEqual(second.clientOrderId, 'entry-1');
});

test('multiple exit orders maintain order among themselves', () => {
  pacer.enqueue({ clientOrderId: 'entry-1', intent: {}, isExit: false });
  pacer.enqueue({ clientOrderId: 'exit-1', intent: {}, isExit: true });
  pacer.enqueue({ clientOrderId: 'exit-2', intent: {}, isExit: true });

  const first = pacer.dequeue({ skipRateLimit: true });
  const second = pacer.dequeue({ skipRateLimit: true });

  assert.strictEqual(first.clientOrderId, 'exit-1');
  assert.strictEqual(second.clientOrderId, 'exit-2');
});

test('exit order added after entries goes to front', () => {
  // Three entries queued
  pacer.enqueue({ clientOrderId: 'e1', intent: {} });
  pacer.enqueue({ clientOrderId: 'e2', intent: {} });
  pacer.enqueue({ clientOrderId: 'e3', intent: {} });

  // Add exit
  const result = pacer.enqueue({ clientOrderId: 'x1', intent: {}, isExit: true });

  // Exit should be at position 0
  assert.strictEqual(result.position, 0);
});

test('protective orders have middle priority', () => {
  pacer.enqueue({ clientOrderId: 'entry-1', intent: {} });
  pacer.enqueue({ clientOrderId: 'stop-1', intent: {}, isProtective: true });
  pacer.enqueue({ clientOrderId: 'exit-1', intent: {}, isExit: true });

  const first = pacer.dequeue({ skipRateLimit: true });
  const second = pacer.dequeue({ skipRateLimit: true });
  const third = pacer.dequeue({ skipRateLimit: true });

  // Order: exit -> protective -> entry
  assert.strictEqual(first.clientOrderId, 'exit-1');
  assert.strictEqual(second.clientOrderId, 'stop-1');
  assert.strictEqual(third.clientOrderId, 'entry-1');
});

// ===========================================================================
// Rate Limiting
// ===========================================================================

test('dequeue respects rate limit', () => {
  pacer.init({ rateLimit: 10 }); // 100ms between orders

  pacer.enqueue({ clientOrderId: 'rate-1', intent: {} });
  pacer.enqueue({ clientOrderId: 'rate-2', intent: {} });

  // First dequeue should succeed
  const first = pacer.dequeue();
  assert.ok(first);
  assert.strictEqual(first.clientOrderId, 'rate-1');

  // Immediate second dequeue should be rate limited
  const second = pacer.dequeue();
  assert.strictEqual(second, null);

  // After waiting past the minimum interval, should succeed
  clock.advanceTestTime(150);
  const third = pacer.dequeue();
  assert.ok(third);
  assert.strictEqual(third.clientOrderId, 'rate-2');
});

// ===========================================================================
// Queue Depth Limit
// ===========================================================================

test('queue depth exceeded raises alert', () => {
  pacer.init({ maxQueueDepth: 5 });

  for (let i = 0; i < 6; i++) {
    pacer.enqueue({ clientOrderId: `depth-${i}`, intent: {} });
  }

  // Check alert was raised
  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'pacer:queue_depth_exceeded'
  `);

  assert.ok(alert);
  assert.strictEqual(alert.severity, 'warning');
});

test('queue depth alert includes what to do', () => {
  pacer.init({ maxQueueDepth: 3 });

  for (let i = 0; i < 4; i++) {
    pacer.enqueue({ clientOrderId: `alert-${i}`, intent: {} });
  }

  const alert = db.queryOne(`
    SELECT * FROM outbox WHERE alert_key = 'pacer:queue_depth_exceeded'
  `);

  assert.ok(alert.message.includes('WHAT HAPPENED'));
  assert.ok(alert.message.includes('WHAT TO DO'));
  assert.ok(alert.message.includes('RUNBOOK'));
});

// ===========================================================================
// Order State Management
// ===========================================================================

test('markSubmitted updates order state', () => {
  pacer.enqueue({ clientOrderId: 'submit-1', intent: {} });
  pacer.dequeue();
  pacer.markSubmitted('submit-1');

  const status = pacer.getStatus();
  assert.strictEqual(status.submitted, 1);
  assert.strictEqual(status.queued, 0);
});

test('markFailed updates order state', () => {
  pacer.enqueue({ clientOrderId: 'fail-1', intent: {} });
  pacer.dequeue();
  pacer.markFailed('fail-1', 'broker_error');

  const status = pacer.getStatus();
  assert.strictEqual(status.failed, 1);
});

test('cancel removes order from queue', () => {
  pacer.enqueue({ clientOrderId: 'cancel-1', intent: {} });

  const cancelled = pacer.cancel('cancel-1');

  assert.strictEqual(cancelled, true);
  assert.strictEqual(pacer.getQueueDepth(), 0);
});

test('cancel returns false for non-existent order', () => {
  const cancelled = pacer.cancel('no-such-order');
  assert.strictEqual(cancelled, false);
});

test('cancel returns false for already processing order', () => {
  pacer.enqueue({ clientOrderId: 'proc-1', intent: {} });
  pacer.dequeue(); // Now processing

  const cancelled = pacer.cancel('proc-1');
  assert.strictEqual(cancelled, false);
});

// ===========================================================================
// Cleanup
// ===========================================================================

test('cleanup removes completed orders', () => {
  pacer.enqueue({ clientOrderId: 'clean-1', intent: {} });
  pacer.enqueue({ clientOrderId: 'clean-2', intent: {} });
  pacer.enqueue({ clientOrderId: 'clean-3', intent: {} });

  pacer.dequeue();
  pacer.markSubmitted('clean-1');
  pacer.cancel('clean-2');

  pacer.cleanup();

  assert.strictEqual(pacer.getTotalSize(), 1);
  assert.strictEqual(pacer.getQueueDepth(), 1);
});

// ===========================================================================
// Status
// ===========================================================================

test('getStatus returns comprehensive status', () => {
  pacer.init({ maxQueueDepth: 50, rateLimit: 20 });

  pacer.enqueue({ clientOrderId: 'stat-1', intent: {} });
  pacer.enqueue({ clientOrderId: 'stat-2', intent: {} });
  pacer.dequeue();

  const status = pacer.getStatus();

  assert.strictEqual(status.queued, 1);
  assert.strictEqual(status.processing, 1);
  assert.strictEqual(status.maxDepth, 50);
  assert.strictEqual(status.rateLimit, 20);
});

test('getQueued returns ordered queue items', () => {
  pacer.enqueue({ clientOrderId: 'q-1', intent: {} });
  pacer.enqueue({ clientOrderId: 'q-2', intent: {} });

  const queued = pacer.getQueued();

  assert.strictEqual(queued.length, 2);
  assert.strictEqual(queued[0].clientOrderId, 'q-1');
  assert.strictEqual(queued[1].clientOrderId, 'q-2');
});

// ===========================================================================
// Priority Calculation
// ===========================================================================

test('getPriority returns EXIT for exit orders', () => {
  assert.strictEqual(pacer.getPriority({ isExit: true }), pacer.PRIORITIES.EXIT);
  assert.strictEqual(pacer.getPriority({ type: 'exit' }), pacer.PRIORITIES.EXIT);
  assert.strictEqual(pacer.getPriority({ intent: 'close' }), pacer.PRIORITIES.EXIT);
});

test('getPriority returns PROTECTIVE for stop orders', () => {
  assert.strictEqual(pacer.getPriority({ isProtective: true }), pacer.PRIORITIES.PROTECTIVE);
  assert.strictEqual(pacer.getPriority({ orderType: 'STP' }), pacer.PRIORITIES.PROTECTIVE);
  assert.strictEqual(pacer.getPriority({ orderType: 'STP LMT' }), pacer.PRIORITIES.PROTECTIVE);
});

test('getPriority returns ENTRY for regular orders', () => {
  assert.strictEqual(pacer.getPriority({}), pacer.PRIORITIES.ENTRY);
  assert.strictEqual(pacer.getPriority({ action: 'BUY' }), pacer.PRIORITIES.ENTRY);
});

// ===========================================================================
// Process with Callbacks
// ===========================================================================

test('process calls onSubmit callback', async () => {
  let submitted = null;

  pacer.init({
    onSubmit: async (order) => {
      submitted = order;
    }
  });

  pacer.enqueue({ clientOrderId: 'cb-1', intent: { test: true } });

  const result = await pacer.process();

  assert.strictEqual(result.processed, true);
  assert.strictEqual(result.result, 'submitted');
  assert.ok(submitted);
  assert.strictEqual(submitted.clientOrderId, 'cb-1');
});

test('process handles submit error', async () => {
  pacer.init({
    onSubmit: async () => {
      throw new Error('Broker connection lost');
    }
  });

  pacer.enqueue({ clientOrderId: 'err-1', intent: {} });

  const result = await pacer.process();

  assert.strictEqual(result.processed, true);
  assert.strictEqual(result.result, 'submit_error');
  assert.ok(result.error.includes('connection'));
});

test('process calls onValidate before submit', async () => {
  let validated = false;

  pacer.init({
    onValidate: async () => {
      validated = true;
      return true;
    },
    onSubmit: async () => {}
  });

  pacer.enqueue({ clientOrderId: 'val-1', intent: {} });

  await pacer.process();

  assert.strictEqual(validated, true);
});

test('process skips submit if validation fails', async () => {
  let submitted = false;

  pacer.init({
    onValidate: async () => false,
    onSubmit: async () => { submitted = true; }
  });

  pacer.enqueue({ clientOrderId: 'valfail-1', intent: {} });

  const result = await pacer.process();

  assert.strictEqual(result.result, 'validation_failed');
  assert.strictEqual(submitted, false);
});

// ===========================================================================
// MIDAS_NO_TRADE Guard Integration (Phase 0.2)
// ===========================================================================

test('process blocks orders when MIDAS_NO_TRADE is active', async () => {
  process.env.MIDAS_NO_TRADE = 'true';

  let submitted = false;
  pacer.init({
    onSubmit: async () => { submitted = true; }
  });

  pacer.enqueue({ clientOrderId: 'blocked-1', symbol: 'AAPL', action: 'BUY' });

  const result = await pacer.process();

  assert.strictEqual(result.result, 'blocked_no_trade');
  assert.ok(result.error.includes('MIDAS_NO_TRADE'));
  assert.strictEqual(submitted, false); // Critical: submitCallback NOT called
});

test('process allows orders when MIDAS_NO_TRADE is not active', async () => {
  delete process.env.MIDAS_NO_TRADE;

  let submitted = false;
  pacer.init({
    onSubmit: async () => { submitted = true; }
  });

  pacer.enqueue({ clientOrderId: 'allowed-1', symbol: 'AAPL', action: 'BUY' });

  const result = await pacer.process();

  assert.strictEqual(result.result, 'submitted');
  assert.strictEqual(submitted, true);
});

test('process marks order as failed when blocked by no-trade guard', async () => {
  process.env.MIDAS_NO_TRADE = 'true';

  pacer.enqueue({ clientOrderId: 'fail-blocked-1', symbol: 'AAPL', action: 'BUY' });

  await pacer.process();

  const status = pacer.getStatus();
  assert.strictEqual(status.failed, 1);
});

// ===========================================================================
// Run tests
// ===========================================================================

async function runTests() {
  console.log('\n=== Pacer Tests (Phase 8) ===\n');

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
