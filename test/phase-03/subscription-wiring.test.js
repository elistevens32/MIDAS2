'use strict';

/**
 * Subscription Wiring Tests - Phase 3
 *
 * Tests the subscription flow:
 * - session_open subscribes to watchlist symbols
 * - Bars flow from dispatcher to subscription-manager
 * - Per ASYNC_READINESS_REFERENCE.md: confirmation requires FIRST BAR, not request
 *
 * SAFETY: These tests do NOT submit orders. MIDAS_NO_TRADE remains active.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const path = require('path');

// Test utilities
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const subscriptionManager = require('../../src/data/subscription-manager');
const { dispatcher, EventType } = require('../../src/broker/event-dispatcher');
const { wireMarketDataHandlers, unwireMarketDataHandlers, reset: resetWiring } = require('../../src/startup/wire-event-handlers');

// Test database path
const TEST_DB_PATH = path.join(__dirname, '../../data/test-phase3.db');

describe('Phase 3: Subscription Wiring', () => {
  beforeEach(() => {
    // Initialize test database
    db.initDb({ path: TEST_DB_PATH });

    // Create minimal schema
    db.run(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        display_name TEXT,
        accent_colour TEXT,
        created_at INTEGER NOT NULL
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS watchlist (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL REFERENCES accounts(id),
        symbol TEXT NOT NULL,
        con_id INTEGER NOT NULL,
        mode TEXT NOT NULL CHECK (mode IN ('watch', 'trade')),
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        UNIQUE(account_id, con_id)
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

    db.run(`
      CREATE TABLE IF NOT EXISTS bars (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol TEXT NOT NULL,
        con_id INTEGER NOT NULL,
        timeframe TEXT NOT NULL,
        open_time INTEGER NOT NULL,
        open_cents INTEGER NOT NULL,
        high_cents INTEGER NOT NULL,
        low_cents INTEGER NOT NULL,
        close_cents INTEGER NOT NULL,
        volume INTEGER NOT NULL,
        vwap_cents INTEGER,
        bar_count INTEGER,
        source TEXT NOT NULL,
        consumed_at INTEGER,
        created_at INTEGER NOT NULL,
        UNIQUE(symbol, timeframe, open_time)
      )
    `);

    // Seed test data
    db.run(`INSERT OR IGNORE INTO accounts (id, type, enabled, created_at) VALUES ('TEST001', 'paper', 1, ?)`,[clock.now()]);
    db.run(`INSERT OR IGNORE INTO watchlist (account_id, symbol, con_id, mode, enabled, created_at) VALUES ('TEST001', 'SPY', 756733, 'trade', 1, ?)`,[clock.now()]);

    // Reset subscription manager
    subscriptionManager.reset();
    resetWiring();
  });

  afterEach(() => {
    // Cleanup
    resetWiring();
    subscriptionManager.reset();
    clock.resetToLive();
    db.closeDb();

    // Remove test database
    try {
      require('fs').unlinkSync(TEST_DB_PATH);
    } catch (e) {
      // Ignore
    }
  });

  describe('Watchlist Query', () => {
    it('queries watchlist entries for an account', () => {
      const watchlist = db.query(`
        SELECT symbol, con_id FROM watchlist
        WHERE account_id = ? AND enabled = 1
      `, ['TEST001']);

      assert.strictEqual(watchlist.length, 1);
      assert.strictEqual(watchlist[0].symbol, 'SPY');
      assert.strictEqual(watchlist[0].con_id, 756733);
    });

    it('returns empty for disabled entries', () => {
      db.run(`UPDATE watchlist SET enabled = 0 WHERE account_id = 'TEST001'`);

      const watchlist = db.query(`
        SELECT symbol, con_id FROM watchlist
        WHERE account_id = ? AND enabled = 1
      `, ['TEST001']);

      assert.strictEqual(watchlist.length, 0);
    });
  });

  describe('Subscription Manager Init', () => {
    it('accepts requestHistoricalData callback', () => {
      let requestCalled = false;
      subscriptionManager.init({
        requestHistoricalData: () => { requestCalled = true; },
        cancelHistoricalData: () => {}
      });

      // Subscribe to trigger the callback
      subscriptionManager.subscribe({
        symbol: 'SPY',
        conId: 756733,
        instanceId: 'test-instance',
        lookbackDays: 1
      });

      assert.strictEqual(requestCalled, true);
    });
  });

  describe('Event Dispatcher Wiring', () => {
    it('wires market data handlers for an account', () => {
      wireMarketDataHandlers('TEST001');

      // Verify handlers are registered
      const emitter = dispatcher.accountEmitters.get('TEST001');
      assert.ok(emitter, 'Account emitter should exist');
      assert.ok(emitter.listenerCount(EventType.HISTORICAL_DATA) > 0, 'HISTORICAL_DATA handler should be registered');
      assert.ok(emitter.listenerCount(EventType.HISTORICAL_DATA_END) > 0, 'HISTORICAL_DATA_END handler should be registered');
    });

    it('routes HISTORICAL_DATA events to subscription-manager', () => {
      // Initialize subscription manager with mock callback
      subscriptionManager.init({
        requestHistoricalData: () => {},
        cancelHistoricalData: () => {}
      });

      // Subscribe to get a reqId
      const result = subscriptionManager.subscribe({
        symbol: 'SPY',
        conId: 756733,
        instanceId: 'test-instance',
        lookbackDays: 1
      });
      const reqId = result.requestId;

      // Wire handlers
      wireMarketDataHandlers('TEST001');

      // Dispatch a bar event
      dispatcher.dispatch('TEST001', EventType.HISTORICAL_DATA, {
        reqId,
        bar: {
          time: Math.floor(clock.now() / 1000),
          open: 450.50,
          high: 451.00,
          low: 450.25,
          close: 450.75,
          volume: 1000,
          wap: 450.60,
          count: 50
        }
      });

      // Check subscription received the bar
      const status = subscriptionManager.getSubscriptionStatus('SPY');
      assert.ok(status, 'Subscription should exist');
      assert.strictEqual(status.barsReceived, 1, 'Should have received 1 bar');
    });

    it('transitions to STREAMING on historicalDataEnd', () => {
      // Initialize subscription manager
      subscriptionManager.init({
        requestHistoricalData: () => {},
        cancelHistoricalData: () => {}
      });

      // Subscribe
      const result = subscriptionManager.subscribe({
        symbol: 'SPY',
        conId: 756733,
        instanceId: 'test-instance'
      });
      const reqId = result.requestId;

      // Wire handlers
      wireMarketDataHandlers('TEST001');

      // Dispatch historicalDataEnd event
      dispatcher.dispatch('TEST001', EventType.HISTORICAL_DATA_END, {
        reqId
      });

      // Check status transitioned to streaming
      const status = subscriptionManager.getSubscriptionStatus('SPY');
      assert.strictEqual(status.state, subscriptionManager.SUBSCRIPTION_STATE.STREAMING);
    });
  });

  describe('First Bar Confirmation (ASYNC_READINESS_REFERENCE)', () => {
    it('subscription REQUESTED is not subscription STREAMING', () => {
      // Initialize subscription manager
      subscriptionManager.init({
        requestHistoricalData: () => {},
        cancelHistoricalData: () => {}
      });

      // Subscribe
      const result = subscriptionManager.subscribe({
        symbol: 'SPY',
        conId: 756733,
        instanceId: 'test-instance'
      });

      // Immediately after subscribe, state should NOT be STREAMING
      const status = subscriptionManager.getSubscriptionStatus('SPY');
      assert.notStrictEqual(status.state, subscriptionManager.SUBSCRIPTION_STATE.STREAMING,
        'State should NOT be STREAMING immediately after subscribe');
    });

    it('first bar marks subscription as confirmed', () => {
      // Initialize subscription manager
      subscriptionManager.init({
        requestHistoricalData: () => {},
        cancelHistoricalData: () => {}
      });

      // Subscribe
      const result = subscriptionManager.subscribe({
        symbol: 'SPY',
        conId: 756733,
        instanceId: 'test-instance'
      });
      const reqId = result.requestId;

      // Dispatch a recent bar (within 3 minutes of now)
      const recentTime = Math.floor(clock.now() / 1000);
      subscriptionManager.handleBar({
        reqId,
        bar: {
          time: recentTime,
          open: 450.50,
          high: 451.00,
          low: 450.25,
          close: 450.75,
          volume: 1000
        }
      });

      // After receiving a recent bar, state should be STREAMING
      const status = subscriptionManager.getSubscriptionStatus('SPY');
      assert.strictEqual(status.state, subscriptionManager.SUBSCRIPTION_STATE.STREAMING,
        'State should be STREAMING after receiving recent bar');
    });
  });

  describe('MIDAS_NO_TRADE Active', () => {
    it('MIDAS_NO_TRADE is true', () => {
      // Verify safety constraint
      assert.strictEqual(process.env.MIDAS_NO_TRADE, 'true',
        'MIDAS_NO_TRADE must be true during Phase 3 testing');
    });
  });
});
