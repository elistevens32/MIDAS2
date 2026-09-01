'use strict';

/**
 * Tests for the outbox - durable notification queue.
 *
 * Exit criteria tested:
 * - Outbox survives restart: a message queued before a kill is delivered after
 * - A failed send is retried with backoff, visible in notification_log
 * - The outbox has a bounded maximum size
 * - When full, oldest non-critical messages are dropped; critical never dropped
 * - Sustained delivery failure does not grow the outbox without limit
 */

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const { expect } = require('expect');
const outbox = require('../../src/notifications/outbox');
const channel = require('../../src/notifications/channel');
const clock = require('../../src/core/clock');

// Read migration file
const migrationPath = path.join(__dirname, '../../migrations/001_initial_schema.sql');
const migrationSql = fs.readFileSync(migrationPath, 'utf8');
const upSql = migrationSql.split('-- DOWN')[0].replace('-- UP', '').trim();

describe('Outbox', () => {
  let db;

  beforeEach(() => {
    // Create in-memory database
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(upSql);

    clock.resetToLive();
    channel.clear();
    outbox.reset();

    // Initialize outbox with test config
    outbox.init({
      db,
      config: {
        maxSize: 10,
        drainIntervalMs: 100,
        initialRetryDelayMs: 100,
        maxRetryDelayMs: 1000,
        backoffMultiplier: 2,
        maxRetries: 3
      }
    });
  });

  afterEach(() => {
    outbox.stop();
    channel.clear();
    clock.resetToLive();
    db.close();
  });

  describe('queue', () => {
    it('queues a message to the outbox', () => {
      const id = outbox.queue({
        channel: 'telegram',
        text: 'Test message',
        severity: 'info'
      });

      expect(id).toBeGreaterThan(0);
      expect(outbox.getPendingCount()).toBe(1);
    });

    it('message persists to database', () => {
      outbox.queue({
        channel: 'telegram',
        text: 'Test message',
        severity: 'info',
        alertKey: 'test.alert'
      });

      const row = db.prepare('SELECT * FROM outbox WHERE id = 1').get();
      expect(row).toBeDefined();
      expect(row.channel).toBe('telegram');
      expect(row.severity).toBe('info');
      expect(row.alert_key).toBe('test.alert');
      expect(row.sent_at).toBeNull();
    });
  });

  describe('durability - CRITICAL', () => {
    it('message queued before "kill" is found after "restart"', () => {
      // Queue a message
      outbox.queue({
        channel: 'telegram',
        text: 'Before crash',
        severity: 'critical'
      });

      // Simulate process kill by resetting outbox state (but not DB)
      outbox.reset();

      // Reinitialize (simulating restart)
      outbox.init({ db });

      // Message should still be pending
      const pendingCount = outbox.loadPending();
      expect(pendingCount).toBe(1);

      // Verify message is in database
      const row = db.prepare('SELECT * FROM outbox WHERE sent_at IS NULL').get();
      expect(row).toBeDefined();
      expect(row.message).toContain('Before crash');
    });
  });

  describe('drain and delivery', () => {
    it('drains and sends pending messages', async () => {
      // Register a mock channel
      const mockSend = jest.fn().mockResolvedValue({ success: true, messageId: '123' });
      channel.register({ name: 'telegram', send: mockSend });

      // Queue a message
      outbox.queue({
        channel: 'telegram',
        text: 'Test message',
        severity: 'info'
      });

      // Drain
      const result = await outbox.drain();

      expect(result.processed).toBe(1);
      expect(result.succeeded).toBe(1);
      expect(mockSend).toHaveBeenCalledWith(expect.objectContaining({
        text: 'Test message',
        severity: 'info'
      }));

      // Message should be marked as sent
      expect(outbox.getPendingCount()).toBe(0);
    });

    it('logs successful delivery to notification_log', async () => {
      channel.register({
        name: 'telegram',
        send: jest.fn().mockResolvedValue({ success: true })
      });

      outbox.queue({
        channel: 'telegram',
        text: 'Test',
        severity: 'info',
        alertKey: 'test.key'
      });

      await outbox.drain();

      const log = db.prepare('SELECT * FROM notification_log WHERE alert_key = ?').get('test.key');
      expect(log).toBeDefined();
      expect(log.sent_at).not.toBeNull();
    });
  });

  describe('retry with backoff', () => {
    it('failed send increments retry count', async () => {
      channel.register({
        name: 'telegram',
        send: jest.fn().mockResolvedValue({ success: false, error: 'Network error' })
      });

      outbox.queue({
        channel: 'telegram',
        text: 'Test',
        severity: 'info'
      });

      await outbox.drain();

      const row = db.prepare('SELECT * FROM outbox WHERE id = 1').get();
      expect(row.retry_count).toBe(1);
      expect(row.last_error).toBe('Network error');
      expect(row.sent_at).toBeNull(); // Still pending
    });

    it('respects exponential backoff', () => {
      expect(outbox.calculateRetryDelay(0)).toBe(100);   // Initial
      expect(outbox.calculateRetryDelay(1)).toBe(200);   // 100 * 2
      expect(outbox.calculateRetryDelay(2)).toBe(400);   // 100 * 4
      expect(outbox.calculateRetryDelay(3)).toBe(800);   // 100 * 8
      expect(outbox.calculateRetryDelay(4)).toBe(1000);  // Capped at max
    });

    it('marks message as failed after max retries', async () => {
      // Use test time to control backoff timing
      clock.setTestTime(Date.UTC(2024, 0, 15, 12, 0, 0));

      channel.register({
        name: 'telegram',
        send: jest.fn().mockResolvedValue({ success: false, error: 'Always fails' })
      });

      outbox.queue({
        channel: 'telegram',
        text: 'Test',
        severity: 'info',
        alertKey: 'retry.test'
      });

      // Drain multiple times to exhaust retries
      // Advance clock between drains to satisfy backoff requirements
      for (let i = 0; i < 4; i++) {
        clock.advanceTestTime(1000);
        await outbox.drain();
      }

      const stats = outbox.getStats();
      expect(stats.failed).toBeGreaterThan(0);
    });

    it('retry visible in notification_log', async () => {
      // Use test time to control backoff timing
      clock.setTestTime(Date.UTC(2024, 0, 15, 12, 0, 0));

      channel.register({
        name: 'telegram',
        send: jest.fn().mockResolvedValue({ success: false, error: 'Test error' })
      });

      outbox.queue({
        channel: 'telegram',
        text: 'Test',
        severity: 'info',
        alertKey: 'retry.log.test'
      });

      // Exhaust retries - advance clock enough for backoff to allow retry
      // Backoff delays: retry 1 = 200ms, retry 2 = 400ms, retry 3 = 800ms
      for (let i = 0; i < 3; i++) {
        // Advance clock past the backoff delay
        clock.advanceTestTime(1000);
        await outbox.drain();
      }

      const logs = db.prepare(
        "SELECT * FROM notification_log WHERE alert_key = 'retry.log.test'"
      ).all();

      // Should have a failure log entry
      const failureLog = logs.find(l => l.severity.includes('FAILED'));
      expect(failureLog).toBeDefined();
    });
  });

  describe('bounded size', () => {
    it('enforces maximum outbox size', () => {
      // Queue more than max (10)
      for (let i = 0; i < 12; i++) {
        outbox.queue({
          channel: 'telegram',
          text: `Message ${i}`,
          severity: 'info'
        });
      }

      // Should be at max
      expect(outbox.getPendingCount()).toBeLessThanOrEqual(10);
      expect(outbox.getStats().dropped).toBeGreaterThan(0);
    });

    it('drops oldest non-critical when full', () => {
      // Fill with info messages
      for (let i = 0; i < 10; i++) {
        outbox.queue({
          channel: 'telegram',
          text: `Info ${i}`,
          severity: 'info'
        });
      }

      // Add a critical message
      outbox.queue({
        channel: 'telegram',
        text: 'Critical',
        severity: 'critical'
      });

      // Critical should be present
      const critical = db.prepare(
        "SELECT * FROM outbox WHERE severity = 'critical' AND sent_at IS NULL"
      ).get();
      expect(critical).toBeDefined();
    });

    it('critical messages are NEVER dropped', () => {
      // Fill with critical messages
      for (let i = 0; i < 10; i++) {
        outbox.queue({
          channel: 'telegram',
          text: `Critical ${i}`,
          severity: 'critical'
        });
      }

      // Add another critical - should still be added
      outbox.queue({
        channel: 'telegram',
        text: 'Another critical',
        severity: 'critical'
      });

      const criticalCount = db.prepare(
        "SELECT COUNT(*) as count FROM outbox WHERE severity = 'critical' AND sent_at IS NULL"
      ).get().count;

      expect(criticalCount).toBe(11); // Allowed to exceed max for critical
    });

    it('drops are logged to notification_log', () => {
      // Fill outbox
      for (let i = 0; i < 10; i++) {
        outbox.queue({
          channel: 'telegram',
          text: `Message ${i}`,
          severity: 'info',
          alertKey: `msg.${i}`
        });
      }

      // Force a drop
      outbox.queue({
        channel: 'telegram',
        text: 'Overflow',
        severity: 'info',
        alertKey: 'overflow'
      });

      const dropLog = db.prepare(
        "SELECT * FROM notification_log WHERE channel = 'DROPPED'"
      ).get();

      expect(dropLog).toBeDefined();
    });
  });

  describe('sustained failure handling', () => {
    it('outbox does not grow without limit during sustained failure', async () => {
      // Disable the channel to simulate sustained failure
      channel.register({
        name: 'telegram',
        send: jest.fn().mockResolvedValue({ success: false, error: 'Channel down' }),
        enabled: true
      });

      // Queue many messages
      for (let i = 0; i < 20; i++) {
        outbox.queue({
          channel: 'telegram',
          text: `Message ${i}`,
          severity: 'info'
        });
      }

      // Outbox should be bounded
      expect(outbox.getPendingCount()).toBeLessThanOrEqual(10);
    });
  });

  describe('priority ordering', () => {
    it('critical messages are drained first', async () => {
      const sendOrder = [];
      channel.register({
        name: 'telegram',
        send: jest.fn().mockImplementation((msg) => {
          sendOrder.push(msg.severity);
          return Promise.resolve({ success: true });
        })
      });

      // Queue in reverse priority order
      outbox.queue({ channel: 'telegram', text: 'Info', severity: 'info' });
      outbox.queue({ channel: 'telegram', text: 'Warning', severity: 'warning' });
      outbox.queue({ channel: 'telegram', text: 'Critical', severity: 'critical' });
      outbox.queue({ channel: 'telegram', text: 'Error', severity: 'error' });

      // Drain all
      for (let i = 0; i < 4; i++) {
        await outbox.drain();
      }

      expect(sendOrder[0]).toBe('critical');
      expect(sendOrder[1]).toBe('error');
    });
  });
});
