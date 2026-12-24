'use strict';

/**
 * Session Runner Bar Reception Tests - Phase 4
 *
 * Tests bar reception WITHOUT pipeline:
 * - Bars flow from dispatcher to session-runner
 * - metrics.barsReceived increments
 * - metrics.evaluations stays 0 (confirms pipeline is ABSENT, not silently failing)
 *
 * SAFETY: These tests do NOT submit orders. MIDAS_NO_TRADE remains active.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const path = require('path');

// Core modules
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');

// Session runner
const { SessionRunner, SessionState } = require('../../src/trading/session-runner');
const { MarketDataGate } = require('../../src/trading/market-data-gate');
const { SnapshotQuoteManager } = require('../../src/trading/snapshot-quote');

// Test database path
const TEST_DB_PATH = path.join(__dirname, '../../data/test-phase4-bars.db');

describe('Phase 4: Session Runner Bar Reception', () => {
  let runner;

  beforeEach(() => {
    // Initialize test database
    db.initDb({ path: TEST_DB_PATH });

    // Create minimal schema
    db.run(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        source TEXT NOT NULL,
        detail TEXT,
        created_at INTEGER NOT NULL
      )
    `);

    // Seed test account
    db.run(`INSERT OR IGNORE INTO accounts (id, type, enabled, created_at) VALUES ('TEST001', 'paper', 1, ?)`, [clock.now()]);

    // Create session runner with NO PIPELINE (Phase 4)
    runner = new SessionRunner({
      accountId: 'TEST001',
      symbols: [{ symbol: 'SPY', conId: 756733 }],
      barSizeSeconds: 5,
      barConfirmationTimeoutMs: 10000 // 10 second timeout for tests
    });

    runner.init({
      marketDataGate: new MarketDataGate({ accountId: 'TEST001' }),
      snapshotManager: new SnapshotQuoteManager({ accountId: 'TEST001' }),
      pipeline: null,      // Phase 4: NO PIPELINE
      orderManager: null   // Phase 4: NO ORDER MANAGER
    });
  });

  afterEach(() => {
    // Cleanup
    if (runner) {
      runner.reset();
    }
    clock.resetToLive();
    db.closeDb();

    // Remove test database
    try {
      require('fs').unlinkSync(TEST_DB_PATH);
    } catch (e) {
      // Ignore
    }
  });

  describe('Runner Initialization', () => {
    it('creates runner with pipeline: null', () => {
      assert.deepStrictEqual(runner.pipelines, []);
      assert.strictEqual(runner.orderManager, null);
    });

    it('starts in CREATED state', () => {
      assert.strictEqual(runner.state, SessionState.CREATED);
    });

    it('has zero metrics initially', () => {
      assert.strictEqual(runner.metrics.barsReceived, 0);
      assert.strictEqual(runner.metrics.evaluations, 0);
      assert.strictEqual(runner.metrics.ordersSubmitted, 0);
    });
  });

  describe('Handler Registration', () => {
    it('registers handlers on dispatcher', () => {
      runner.registerHandlers();

      const emitter = dispatcher.accountEmitters.get('TEST001');
      assert.ok(emitter, 'Account emitter should exist');
      assert.ok(emitter.listenerCount(EventType.REALTIME_BAR) > 0, 'REALTIME_BAR handler registered');
    });

    it('unregisters handlers cleanly', () => {
      runner.registerHandlers();
      runner.unregisterHandlers();

      const emitter = dispatcher.accountEmitters.get('TEST001');
      // Emitter may still exist but without our handlers
      if (emitter) {
        // Our specific handler should be removed
        assert.strictEqual(runner._handlersRegistered, false);
      }
    });
  });

  describe('Bar Reception (12 bars, 0 evaluations)', () => {
    beforeEach(() => {
      runner.registerHandlers();
      // Force state to RUNNING for testing bar reception
      runner.state = SessionState.RUNNING;
      runner._pendingBarConfirmations.clear();
    });

    afterEach(() => {
      runner.unregisterHandlers();
    });

    it('receives a single bar', () => {
      dispatcher.dispatch('TEST001', EventType.REALTIME_BAR, {
        reqId: 2000,
        time: Math.floor(clock.now() / 1000),
        open: 450.50,
        high: 451.00,
        low: 450.25,
        close: 450.75,
        volume: 1000,
        wap: 450.60,
        count: 50
      });

      // Note: reqId won't match if no subscription exists
      // For this test, we check the handler doesn't throw
    });

    it('increments barsReceived when bar matches subscription', () => {
      // Set up subscription mapping
      runner.symbolSubscriptions.set('SPY', { conId: 756733, reqId: 2000 });

      // Dispatch bar
      dispatcher.dispatch('TEST001', EventType.REALTIME_BAR, {
        reqId: 2000,
        time: Math.floor(clock.now() / 1000),
        open: 450.50,
        high: 451.00,
        low: 450.25,
        close: 450.75,
        volume: 1000,
        wap: 450.60,
        count: 50
      });

      assert.strictEqual(runner.metrics.barsReceived, 1);
    });

    it('does NOT increment evaluations when pipeline is null (CRITICAL)', () => {
      // This test confirms the pipeline is correctly ABSENT
      // Not silently failing

      runner.symbolSubscriptions.set('SPY', { conId: 756733, reqId: 2000 });

      // Dispatch bar
      dispatcher.dispatch('TEST001', EventType.REALTIME_BAR, {
        reqId: 2000,
        time: Math.floor(clock.now() / 1000),
        open: 450.50,
        high: 451.00,
        low: 450.25,
        close: 450.75,
        volume: 1000,
        wap: 450.60,
        count: 50
      });

      assert.strictEqual(runner.metrics.barsReceived, 1);
      assert.strictEqual(runner.metrics.evaluations, 0, 'CRITICAL: evaluations must be 0 with null pipeline');
    });

    it('receives 12+ bars with 0 evaluations (1-minute simulation)', () => {
      runner.symbolSubscriptions.set('SPY', { conId: 756733, reqId: 2000 });

      const baseTime = Math.floor(clock.now() / 1000);

      // Simulate 12 bars (1 minute of 5-second bars)
      for (let i = 0; i < 12; i++) {
        dispatcher.dispatch('TEST001', EventType.REALTIME_BAR, {
          reqId: 2000,
          time: baseTime + (i * 5),
          open: 450.50 + (i * 0.01),
          high: 451.00 + (i * 0.01),
          low: 450.25 + (i * 0.01),
          close: 450.75 + (i * 0.01),
          volume: 1000 + (i * 100),
          wap: 450.60 + (i * 0.01),
          count: 50 + i
        });
      }

      assert.strictEqual(runner.metrics.barsReceived, 12, 'Should receive 12 bars');
      assert.strictEqual(runner.metrics.evaluations, 0, 'CRITICAL: 0 evaluations confirms pipeline is ABSENT');
    });

    it('continues receiving bars without throwing', () => {
      runner.symbolSubscriptions.set('SPY', { conId: 756733, reqId: 2000 });

      const baseTime = Math.floor(clock.now() / 1000);

      // Dispatch 20 bars - no exceptions should occur
      for (let i = 0; i < 20; i++) {
        dispatcher.dispatch('TEST001', EventType.REALTIME_BAR, {
          reqId: 2000,
          time: baseTime + (i * 5),
          open: 450.50,
          high: 451.00,
          low: 450.25,
          close: 450.75,
          volume: 1000,
          wap: 450.60,
          count: 50
        });
      }

      assert.strictEqual(runner.metrics.barsReceived, 20);
      assert.strictEqual(runner.metrics.errors, 0, 'No errors should occur');
    });
  });

  describe('First Bar Confirmation (Phase 0.5.4 Pattern)', () => {
    beforeEach(() => {
      runner.registerHandlers();
    });

    afterEach(() => {
      runner.unregisterHandlers();
    });

    it('transitions from AWAITING_BARS to RUNNING on first bar', () => {
      // Set up state as if start() was called
      runner.state = SessionState.AWAITING_BARS;
      runner.symbolSubscriptions.set('SPY', { conId: 756733, reqId: 2000 });
      runner._pendingBarConfirmations.add('SPY');

      // Dispatch first bar
      dispatcher.dispatch('TEST001', EventType.REALTIME_BAR, {
        reqId: 2000,
        time: Math.floor(clock.now() / 1000),
        open: 450.50,
        high: 451.00,
        low: 450.25,
        close: 450.75,
        volume: 1000,
        wap: 450.60,
        count: 50
      });

      assert.strictEqual(runner._pendingBarConfirmations.size, 0, 'Pending confirmations cleared');
      assert.strictEqual(runner._confirmedSymbols.has('SPY'), true, 'SPY confirmed');
      assert.strictEqual(runner.state, SessionState.RUNNING, 'State should be RUNNING');
    });
  });

  describe('MIDAS_NO_TRADE Safety', () => {
    it('MIDAS_NO_TRADE is true', () => {
      assert.strictEqual(process.env.MIDAS_NO_TRADE, 'true',
        'MIDAS_NO_TRADE must be true during Phase 4 testing');
    });

    it('no orders submitted with null orderManager', () => {
      runner.symbolSubscriptions.set('SPY', { conId: 756733, reqId: 2000 });
      runner.state = SessionState.RUNNING;
      runner.registerHandlers();

      // Dispatch bars
      for (let i = 0; i < 5; i++) {
        dispatcher.dispatch('TEST001', EventType.REALTIME_BAR, {
          reqId: 2000,
          time: Math.floor(clock.now() / 1000) + (i * 5),
          open: 450.50,
          high: 451.00,
          low: 450.25,
          close: 450.75,
          volume: 1000,
          wap: 450.60,
          count: 50
        });
      }

      runner.unregisterHandlers();

      assert.strictEqual(runner.metrics.ordersSubmitted, 0);
      assert.strictEqual(runner.metrics.evaluations, 0);
    });
  });
});

describe('Phase 4: Session Runner Registry', () => {
  const sessionRunnerRegistry = require('../../src/trading/session-runner-registry');

  beforeEach(() => {
    // Initialize test database
    db.initDb({ path: TEST_DB_PATH });

    // Create schema
    db.run(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS watchlist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        con_id INTEGER NOT NULL,
        mode TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      )
    `);

    // Seed data
    db.run(`INSERT OR IGNORE INTO accounts (id, type, enabled, created_at) VALUES ('TEST001', 'paper', 1, ?)`, [clock.now()]);
    db.run(`INSERT INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at) VALUES ('TEST001', 'SPY', 756733, 'trade', 1, ?)`, [clock.now()]);

    sessionRunnerRegistry.reset();
  });

  afterEach(() => {
    sessionRunnerRegistry.reset();
    db.closeDb();

    try {
      require('fs').unlinkSync(TEST_DB_PATH);
    } catch (e) {
      // Ignore
    }
  });

  it('creates runners for enabled accounts', () => {
    const accounts = [{ id: 'TEST001', type: 'paper', enabled: 1 }];

    sessionRunnerRegistry.createSessionRunners(accounts, {
      pipeline: null,
      orderManager: null
    });

    const status = sessionRunnerRegistry.getStatus();
    assert.strictEqual(status.runnerCount, 1);
  });

  it('retrieves runner by account ID', () => {
    const accounts = [{ id: 'TEST001', type: 'paper', enabled: 1 }];

    sessionRunnerRegistry.createSessionRunners(accounts, {
      pipeline: null,
      orderManager: null
    });

    const runner = sessionRunnerRegistry.getRunner('TEST001');
    assert.ok(runner);
    assert.strictEqual(runner.accountId, 'TEST001');
  });

  it('creates runners with null pipeline (Phase 4)', () => {
    const accounts = [{ id: 'TEST001', type: 'paper', enabled: 1 }];

    sessionRunnerRegistry.createSessionRunners(accounts, {
      pipeline: null,
      orderManager: null
    });

    const runner = sessionRunnerRegistry.getRunner('TEST001');
    assert.deepStrictEqual(runner.pipelines, []);
    assert.strictEqual(runner.orderManager, null);
  });
});
