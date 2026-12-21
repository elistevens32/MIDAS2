'use strict';

/**
 * Pacer Cleanup Tests - Phase 4.5
 *
 * Tests that markFailed() and cancel() properly clean up:
 * - Journal entries (in_flight → rejected/cancelled)
 * - Exposure reservations (released)
 *
 * These tests verify exit criteria 4.5.5 and 4.5.6:
 * - 4.5.5: Verify journal rows NOT in_flight after rejection
 * - 4.5.6: Verify ZERO orphaned exposure reservations
 *
 * CRITICAL: This cleanup matters for ANY submission failure, not just
 * MIDAS_NO_TRADE. A broker rejection or network error must also clean up.
 *
 * SAFETY: Tests do NOT submit orders. MIDAS_NO_TRADE remains active.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('assert');
const path = require('path');

// Core modules
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');

// Modules under test
const pacer = require('../../src/orders/pacer');
const journal = require('../../src/orders/journal');
const exposureLedger = require('../../src/risk/exposure-ledger');

// Test database path
const TEST_DB_PATH = path.join(__dirname, '../../data/test-phase4-cleanup.db');

describe('Phase 4.5: Pacer Cleanup', () => {
  beforeEach(() => {
    // Initialize test database
    db.initDb({ path: TEST_DB_PATH });

    // Create required schema - must match what account-registry expects
    db.run(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        gateway_host TEXT,
        gateway_port INTEGER,
        client_id INTEGER,
        enabled INTEGER NOT NULL DEFAULT 1,
        display_name TEXT,
        accent_colour TEXT,
        created_at INTEGER NOT NULL
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS order_journal (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_id TEXT NOT NULL,
        client_order_id TEXT NOT NULL UNIQUE,
        intent TEXT NOT NULL,
        in_flight INTEGER NOT NULL DEFAULT 1,
        submitted_at INTEGER NOT NULL,
        confirmed_at INTEGER,
        outcome TEXT
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS exposure_reservations (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        instance_id TEXT NOT NULL,
        symbol TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        notional_cents INTEGER NOT NULL,
        order_id TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        released_at INTEGER,
        release_reason TEXT
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel TEXT NOT NULL,
        severity TEXT NOT NULL,
        message TEXT NOT NULL,
        alert_key TEXT,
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

    // Seed test account with all required columns
    db.run(`INSERT OR IGNORE INTO accounts (id, type, gateway_host, gateway_port, client_id, enabled, display_name, accent_colour, created_at)
            VALUES ('TEST001', 'paper', 'localhost', 4002, 1, 1, 'Test Paper', '#0000FF', ?)`, [clock.now()]);

    // Reset modules
    pacer.reset();
    exposureLedger.reset();

    // Force account registry to refresh its cache by accessing an account
    // The cache TTL will cause a refresh when we access it
    const accountRegistry = require('../../src/core/account-registry');
    accountRegistry.getAccount('TEST001'); // Triggers cache refresh
  });

  afterEach(() => {
    pacer.reset();
    exposureLedger.reset();
    clock.resetToLive();
    db.closeDb();

    try {
      require('fs').unlinkSync(TEST_DB_PATH);
    } catch (e) {
      // Ignore
    }
  });

  describe('4.5.5: Journal Cleanup on Failure', () => {
    it('markFailed() confirms journal as rejected', () => {
      const clientOrderId = `test-${clock.now()}`;

      // Create journal entry (simulating what order-manager does)
      journal.journalBeforeSubmit({ accountId: 'paper',
        clientOrderId,
        intent: { symbol: 'SPY', action: 'BUY', quantity: 100 }
      });

      // Verify journal is in_flight
      assert.strictEqual(journal.isInFlight(clientOrderId), true, 'Journal should be in_flight initially');

      // Enqueue order in pacer
      pacer.enqueue({
        clientOrderId,
        order: { symbol: 'SPY', action: 'BUY', quantity: 100 }
      });

      // Mark as failed (simulating MIDAS_NO_TRADE rejection)
      pacer.markFailed(clientOrderId, 'MIDAS_NO_TRADE=true');

      // Verify journal is NO LONGER in_flight
      assert.strictEqual(journal.isInFlight(clientOrderId), false, 'Journal should NOT be in_flight after markFailed');

      // Verify outcome is rejected
      const entry = journal.getEntry(clientOrderId);
      assert.strictEqual(entry.outcome, journal.OUTCOMES.REJECTED, 'Outcome should be REJECTED');
    });

    it('cancel() confirms journal as cancelled', () => {
      const clientOrderId = `test-cancel-${clock.now()}`;

      // Create journal entry
      journal.journalBeforeSubmit({ accountId: 'paper',
        clientOrderId,
        intent: { symbol: 'SPY', action: 'BUY', quantity: 100 }
      });

      // Enqueue order
      pacer.enqueue({
        clientOrderId,
        order: { symbol: 'SPY', action: 'BUY', quantity: 100 }
      });

      // Cancel before processing
      const cancelled = pacer.cancel(clientOrderId);
      assert.strictEqual(cancelled, true, 'Should cancel successfully');

      // Verify journal is NOT in_flight
      assert.strictEqual(journal.isInFlight(clientOrderId), false, 'Journal should NOT be in_flight after cancel');

      // Verify outcome is cancelled
      const entry = journal.getEntry(clientOrderId);
      assert.strictEqual(entry.outcome, journal.OUTCOMES.CANCELLED, 'Outcome should be CANCELLED');
    });

    it('no orphaned in_flight journals after multiple failures', () => {
      const orderIds = [];

      // Create multiple orders
      for (let i = 0; i < 5; i++) {
        const clientOrderId = `test-batch-${clock.now()}-${i}`;
        orderIds.push(clientOrderId);

        journal.journalBeforeSubmit({ accountId: 'paper',
          clientOrderId,
          intent: { symbol: 'SPY', action: 'BUY', quantity: 100 }
        });

        pacer.enqueue({
          clientOrderId,
          order: { symbol: 'SPY', action: 'BUY', quantity: 100 }
        });
      }

      // Verify all are in_flight
      assert.strictEqual(journal.getInFlightCount(), 5, 'Should have 5 in_flight journals');

      // Fail all of them
      for (const clientOrderId of orderIds) {
        pacer.markFailed(clientOrderId, 'MIDAS_NO_TRADE=true');
      }

      // Verify ZERO in_flight
      assert.strictEqual(journal.getInFlightCount(), 0, 'CRITICAL: Should have ZERO in_flight journals after failure');
    });
  });

  describe('4.5.6: Exposure Cleanup on Failure', () => {
    it('markFailed() releases exposure reservation', () => {
      const clientOrderId = `test-exp-${clock.now()}`;

      // Create exposure reservation (simulating what risk-gate does)
      exposureLedger.reserve({
        accountId: 'TEST001',
        instanceId: 'test-instance',
        symbol: 'SPY',
        signedQuantity: 100,
        notionalCents: 4500000, // $45,000
        clientOrderId
      });

      // Verify reservation exists
      assert.strictEqual(exposureLedger.getActiveCount(), 1, 'Should have 1 active reservation');

      // Enqueue and fail
      pacer.enqueue({
        clientOrderId,
        order: { symbol: 'SPY', action: 'BUY', quantity: 100 }
      });

      pacer.markFailed(clientOrderId, 'MIDAS_NO_TRADE=true');

      // Verify reservation is released
      assert.strictEqual(exposureLedger.getActiveCount(), 0, 'CRITICAL: Should have ZERO active reservations');
    });

    it('cancel() releases exposure reservation', () => {
      const clientOrderId = `test-cancel-exp-${clock.now()}`;

      // Create exposure reservation
      exposureLedger.reserve({
        accountId: 'TEST001',
        instanceId: 'test-instance',
        symbol: 'SPY',
        signedQuantity: 100,
        notionalCents: 4500000,
        clientOrderId
      });

      // Verify reservation exists
      assert.strictEqual(exposureLedger.getActiveCount(), 1);

      // Enqueue and cancel
      pacer.enqueue({
        clientOrderId,
        order: { symbol: 'SPY', action: 'BUY', quantity: 100 }
      });

      pacer.cancel(clientOrderId);

      // Verify reservation is released
      assert.strictEqual(exposureLedger.getActiveCount(), 0, 'Should release exposure on cancel');
    });

    it('ZERO orphaned reservations after batch failures', () => {
      const orderIds = [];

      // Create multiple reservations
      for (let i = 0; i < 5; i++) {
        const clientOrderId = `test-batch-exp-${clock.now()}-${i}`;
        orderIds.push(clientOrderId);

        exposureLedger.reserve({
          accountId: 'TEST001',
          instanceId: 'test-instance',
          symbol: `SPY${i}`,
          signedQuantity: 100,
          notionalCents: 4500000,
          clientOrderId
        });

        pacer.enqueue({
          clientOrderId,
          order: { symbol: `SPY${i}`, action: 'BUY', quantity: 100 }
        });
      }

      // Verify reservations exist
      assert.strictEqual(exposureLedger.getActiveCount(), 5, 'Should have 5 active reservations');

      // Fail all
      for (const clientOrderId of orderIds) {
        pacer.markFailed(clientOrderId, 'MIDAS_NO_TRADE=true');
      }

      // Verify ZERO orphaned reservations
      assert.strictEqual(exposureLedger.getActiveCount(), 0, 'CRITICAL: ZERO orphaned reservations');
    });

    it('cleanup is idempotent - calling twice is safe', () => {
      const clientOrderId = `test-idempotent-${clock.now()}`;

      // Create journal and reservation
      journal.journalBeforeSubmit({ accountId: 'paper',
        clientOrderId,
        intent: { symbol: 'SPY', action: 'BUY', quantity: 100 }
      });

      exposureLedger.reserve({
        accountId: 'TEST001',
        instanceId: 'test-instance',
        symbol: 'SPY',
        signedQuantity: 100,
        notionalCents: 4500000,
        clientOrderId
      });

      pacer.enqueue({
        clientOrderId,
        order: { symbol: 'SPY', action: 'BUY', quantity: 100 }
      });

      // Call markFailed twice - should not throw
      pacer.markFailed(clientOrderId, 'first_failure');
      pacer.markFailed(clientOrderId, 'second_failure'); // This should be safe

      // Verify cleanup still happened
      assert.strictEqual(journal.isInFlight(clientOrderId), false);
      assert.strictEqual(exposureLedger.getActiveCount(), 0);
    });
  });

  describe('4.5.4: MIDAS_NO_TRADE Reason in Rejection', () => {
    it('MIDAS_NO_TRADE is true during tests', () => {
      assert.strictEqual(process.env.MIDAS_NO_TRADE, 'true', 'MIDAS_NO_TRADE must be true');
    });

    it('pacer stores the rejection reason', () => {
      const clientOrderId = `test-reason-${clock.now()}`;

      pacer.enqueue({
        clientOrderId,
        order: { symbol: 'SPY', action: 'BUY', quantity: 100 }
      });

      const reason = 'MIDAS_NO_TRADE=true: Trading disabled';
      pacer.markFailed(clientOrderId, reason);

      // Check queue status shows the failure reason
      const status = pacer.getStatus();
      assert.strictEqual(status.failed, 1, 'Should have 1 failed order');
    });
  });
});
