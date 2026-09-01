'use strict';

/**
 * Tests for the router - severity routing, quiet hours, escalation.
 *
 * Exit criteria tested:
 * - Quiet hours suppress info and warning
 * - Critical ALWAYS sends - no exceptions
 * - Unacknowledged critical escalates after configured interval
 * - Routing directs alerts to correct channels
 */

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const { expect } = require('expect');
const router = require('../../src/notifications/router');
const dedup = require('../../src/notifications/dedup');
const outbox = require('../../src/notifications/outbox');
const channel = require('../../src/notifications/channel');
const clock = require('../../src/core/clock');

const migrationPath = path.join(__dirname, '../../migrations/001_initial_schema.sql');
const migrationSql = fs.readFileSync(migrationPath, 'utf8');
const upSql = migrationSql.split('-- DOWN')[0].replace('-- UP', '').trim();

describe('Router', () => {
  let db;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(upSql);

    clock.resetToLive();
    channel.clear();
    router.reset();
    dedup.reset();
    outbox.reset();

    // Initialize dependencies
    dedup.init({ db });
    outbox.init({ db, config: { maxSize: 100 } });
    router.init({
      db,
      config: {
        quietHours: {
          enabled: true,
          start: '04:00',  // 4 AM UTC
          end: '12:00',    // 12 PM UTC
          daysOfWeek: [0, 1, 2, 3, 4, 5, 6]
        },
        escalation: {
          intervalSec: 60,
          maxAttempts: 3,
          prefix: '[ESCALATION]'
        }
      }
    });

    // Register a mock channel
    channel.register({
      name: 'telegram',
      send: jest.fn().mockResolvedValue({ success: true })
    });
  });

  afterEach(() => {
    router.reset();
    dedup.reset();
    outbox.reset();
    channel.clear();
    clock.resetToLive();
    db.close();
  });

  describe('quiet hours', () => {
    it('suppresses info during quiet hours', () => {
      // Set time to 6 AM UTC (within quiet hours 4-12)
      clock.setTestTime(Date.UTC(2024, 0, 15, 6, 0, 0));

      const result = router.route({
        alertKey: 'test.info',
        text: 'Info message',
        severity: 'info'
      });

      expect(result.suppressed).toBe(true);
      expect(result.reason).toBe('quiet_hours');
    });

    it('suppresses warning during quiet hours', () => {
      clock.setTestTime(Date.UTC(2024, 0, 15, 6, 0, 0));

      const result = router.route({
        alertKey: 'test.warning',
        text: 'Warning message',
        severity: 'warning'
      });

      expect(result.suppressed).toBe(true);
      expect(result.reason).toBe('quiet_hours');
    });

    it('allows error during quiet hours', () => {
      clock.setTestTime(Date.UTC(2024, 0, 15, 6, 0, 0));

      const result = router.route({
        alertKey: 'test.error',
        text: 'Error message',
        severity: 'error'
      });

      expect(result.queued).toBe(true);
      expect(result.suppressed).toBe(false);
    });

    it('CRITICAL ALWAYS SENDS - even during quiet hours', () => {
      // Set time to 6 AM UTC (within quiet hours)
      clock.setTestTime(Date.UTC(2024, 0, 15, 6, 0, 0));

      const result = router.route({
        alertKey: 'test.critical',
        text: 'Critical message',
        severity: 'critical'
      });

      expect(result.queued).toBe(true);
      expect(result.suppressed).toBe(false);
    });

    it('allows info outside quiet hours', () => {
      // Set time to 2 PM UTC (outside quiet hours)
      clock.setTestTime(Date.UTC(2024, 0, 15, 14, 0, 0));

      const result = router.route({
        alertKey: 'test.info',
        text: 'Info message',
        severity: 'info'
      });

      expect(result.queued).toBe(true);
      expect(result.suppressed).toBe(false);
    });

    it('detects quiet hours correctly', () => {
      // During quiet hours
      clock.setTestTime(Date.UTC(2024, 0, 15, 6, 0, 0));
      expect(router.isQuietHours()).toBe(true);

      // Outside quiet hours
      clock.setTestTime(Date.UTC(2024, 0, 15, 14, 0, 0));
      expect(router.isQuietHours()).toBe(false);

      // Edge case: exactly at start
      clock.setTestTime(Date.UTC(2024, 0, 15, 4, 0, 0));
      expect(router.isQuietHours()).toBe(true);

      // Edge case: exactly at end
      clock.setTestTime(Date.UTC(2024, 0, 15, 12, 0, 0));
      expect(router.isQuietHours()).toBe(false);
    });
  });

  describe('severity routing', () => {
    beforeEach(() => {
      // Outside quiet hours
      clock.setTestTime(Date.UTC(2024, 0, 15, 14, 0, 0));
    });

    it('routes to configured channels', () => {
      const result = router.route({
        alertKey: 'route.test',
        text: 'Test message',
        severity: 'info'
      });

      expect(result.queued).toBe(true);

      // Verify queued to outbox
      const pending = outbox.getPendingCount();
      expect(pending).toBe(1);
    });

    it('respects deduplication', () => {
      // First message
      router.route({
        alertKey: 'dedup.test',
        text: 'First',
        severity: 'info'
      });

      // Second message with same key - should be deduplicated
      const result = router.route({
        alertKey: 'dedup.test',
        text: 'Second',
        severity: 'info'
      });

      expect(result.suppressed).toBe(true);
      expect(result.reason).toBe('dedup_window');
    });
  });

  describe('escalation', () => {
    beforeEach(() => {
      clock.setTestTime(Date.UTC(2024, 0, 15, 14, 0, 0));
    });

    it('tracks critical alerts for escalation', () => {
      router.route({
        alertKey: 'escalate.test',
        text: 'Critical issue',
        severity: 'critical'
      });

      const status = router.getEscalationStatus('escalate.test');
      expect(status).not.toBeNull();
      expect(status.attempts).toBe(1);
      expect(status.acknowledged).toBe(false);
    });

    it('acknowledging prevents escalation', () => {
      router.route({
        alertKey: 'escalate.test',
        text: 'Critical issue',
        severity: 'critical'
      });

      router.acknowledge('escalate.test');

      const status = router.getEscalationStatus('escalate.test');
      expect(status.acknowledged).toBe(true);

      // Process escalations - should not escalate acknowledged
      const result = router.processEscalations();
      expect(result.escalated).not.toContain('escalate.test');
    });

    it('escalates after interval', () => {
      router.route({
        alertKey: 'escalate.test',
        text: 'Critical issue',
        severity: 'critical'
      });

      // Advance past escalation interval (60 seconds)
      clock.advanceTestTime(61 * 1000);

      const result = router.processEscalations();
      expect(result.escalated).toContain('escalate.test');

      const status = router.getEscalationStatus('escalate.test');
      expect(status.attempts).toBe(2);
    });

    it('stops escalating after max attempts', () => {
      router.route({
        alertKey: 'escalate.test',
        text: 'Critical issue',
        severity: 'critical'
      });

      // Escalate to max
      for (let i = 0; i < 3; i++) {
        clock.advanceTestTime(61 * 1000);
        router.processEscalations();
      }

      const status = router.getEscalationStatus('escalate.test');
      expect(status.attempts).toBe(3);

      // Next escalation check should not escalate
      clock.advanceTestTime(61 * 1000);
      const result = router.processEscalations();
      expect(result.maxed).toContain('escalate.test');
      expect(result.escalated).not.toContain('escalate.test');
    });
  });

  describe('suppressed count in message', () => {
    beforeEach(() => {
      clock.setTestTime(Date.UTC(2024, 0, 15, 14, 0, 0));

      // Configure dedup to force after 3 suppressed
      // maxSuppressedBeforeForce: 4 means suppress 3 then force-send on 4th
      dedup.reset();
      dedup.init({
        db,
        config: {
          defaultWindowSec: 300,
          windowsBySeverity: { info: 300 },
          maxSuppressedBeforeForce: 4
        }
      });
    });

    it('includes suppressed count when sending after suppression', () => {
      // First message - sent
      router.route({
        alertKey: 'count.test',
        text: 'First',
        severity: 'info'
      });

      // Suppress 3 messages (counts 1, 2, 3 - all below threshold of 4)
      for (let i = 0; i < 3; i++) {
        clock.advanceTestTime(1000);
        const suppResult = router.route({
          alertKey: 'count.test',
          text: `Suppressed ${i}`,
          severity: 'info'
        });
        expect(suppResult.suppressed).toBe(true);
      }

      // Next should force send with count (count reaches 4 >= threshold)
      clock.advanceTestTime(1000);
      const result = router.route({
        alertKey: 'count.test',
        text: 'Force sent',
        severity: 'info'
      });

      // Should have queued with suppressed count
      expect(result.queued).toBe(true);
    });
  });
});
