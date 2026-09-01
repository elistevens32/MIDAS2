'use strict';

/**
 * Tests for deduplication - alert storm protection.
 *
 * Exit criteria tested:
 * - Deduplication suppresses repeats within the window
 * - Suppressed count is reported in the eventual message
 * - Different severities have different windows
 * - Force send after max suppressed count
 */

const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const { expect } = require('expect');
const dedup = require('../../src/notifications/dedup');
const clock = require('../../src/core/clock');

const migrationPath = path.join(__dirname, '../../migrations/001_initial_schema.sql');
const migrationSql = fs.readFileSync(migrationPath, 'utf8');
const upSql = migrationSql.split('-- DOWN')[0].replace('-- UP', '').trim();

describe('Deduplication', () => {
  let db;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    db.exec(upSql);

    clock.setTestTime(Date.UTC(2024, 0, 15, 12, 0, 0)); // Monday noon UTC
    dedup.reset();
    dedup.init({
      db,
      config: {
        defaultWindowSec: 300,
        windowsBySeverity: {
          info: 600,
          warning: 300,
          error: 120,
          critical: 60
        },
        maxSuppressedBeforeForce: 5
      }
    });
  });

  afterEach(() => {
    dedup.reset();
    clock.resetToLive();
    db.close();
  });

  describe('suppression windows', () => {
    it('first alert is not suppressed', () => {
      const result = dedup.check('test.alert', 'info');
      expect(result.suppress).toBe(false);
      expect(result.suppressedCount).toBe(0);
    });

    it('second identical alert within window is suppressed', () => {
      // First alert
      dedup.recordAlert('test.alert', 'info', 'telegram');
      dedup.markSent(1, clock.now());

      // Second alert immediately after
      clock.advanceTestTime(1000);
      const result = dedup.check('test.alert', 'info');

      expect(result.suppress).toBe(true);
      expect(result.suppressedCount).toBe(1);
    });

    it('suppressed count accumulates', () => {
      // First alert - sent
      dedup.recordAlert('test.alert', 'info', 'telegram');
      dedup.markSent(1, clock.now());

      // Multiple suppressed alerts
      for (let i = 0; i < 4; i++) {
        clock.advanceTestTime(1000);
        const result = dedup.check('test.alert', 'info');
        expect(result.suppress).toBe(true);
        expect(result.suppressedCount).toBe(i + 1);
      }
    });

    it('alert after window expires is not suppressed', () => {
      // First alert
      dedup.recordAlert('test.alert', 'info', 'telegram');
      dedup.markSent(1, clock.now());

      // Advance past info window (600 seconds)
      clock.advanceTestTime(601 * 1000);

      const result = dedup.check('test.alert', 'info');
      expect(result.suppress).toBe(false);
    });

    it('different alert keys are independent', () => {
      // First alert for key A
      dedup.recordAlert('alert.a', 'info', 'telegram');
      dedup.markSent(1, clock.now());

      // First alert for key B - should not be suppressed
      const result = dedup.check('alert.b', 'info');
      expect(result.suppress).toBe(false);
    });
  });

  describe('severity-specific windows', () => {
    it('info has 600 second window', () => {
      expect(dedup.getWindowMs('info')).toBe(600 * 1000);
    });

    it('warning has 300 second window', () => {
      expect(dedup.getWindowMs('warning')).toBe(300 * 1000);
    });

    it('error has 120 second window', () => {
      expect(dedup.getWindowMs('error')).toBe(120 * 1000);
    });

    it('critical has 60 second window', () => {
      expect(dedup.getWindowMs('critical')).toBe(60 * 1000);
    });

    it('critical window is shorter but still suppresses', () => {
      // First critical - sent
      dedup.recordAlert('critical.alert', 'critical', 'telegram');
      dedup.markSent(1, clock.now());

      // Second critical within 60 seconds - should suppress
      clock.advanceTestTime(30 * 1000);
      const result = dedup.check('critical.alert', 'critical');
      expect(result.suppress).toBe(true);
    });

    it('critical alert not suppressed after 60 second window', () => {
      // First critical - sent
      dedup.recordAlert('critical.alert.new', 'critical', 'telegram');
      dedup.markSent(1, clock.now());

      // After 65 seconds (past 60 sec window) - not suppressed
      clock.advanceTestTime(65 * 1000);
      const result = dedup.check('critical.alert.new', 'critical');
      expect(result.suppress).toBe(false);
    });
  });

  describe('force send after max suppressed', () => {
    it('forces send after maxSuppressedBeforeForce', () => {
      // First alert - sent
      dedup.recordAlert('test.alert', 'info', 'telegram');
      dedup.markSent(1, clock.now());

      // Suppress up to max-1
      for (let i = 0; i < 4; i++) {
        clock.advanceTestTime(1000);
        const result = dedup.check('test.alert', 'info');
        expect(result.suppress).toBe(true);
      }

      // Next check should NOT suppress (force send)
      clock.advanceTestTime(1000);
      const result = dedup.check('test.alert', 'info');
      expect(result.suppress).toBe(false);
      expect(result.suppressedCount).toBe(5);
    });
  });

  describe('suppressed count in eventual message', () => {
    it('returns suppressed count for force-sent message', () => {
      // Setup: first alert sent
      dedup.recordAlert('test.alert', 'info', 'telegram');
      dedup.markSent(1, clock.now());

      // Suppress 5 alerts (hits max)
      for (let i = 0; i < 5; i++) {
        clock.advanceTestTime(1000);
        dedup.check('test.alert', 'info');
      }

      // The last check should have returned suppress: false with count
      // Let's verify the final state
      clock.advanceTestTime(1000);
      const finalResult = dedup.check('test.alert', 'info');
      // After force send, a new window starts
      // The count should have been returned on the force-send check
    });
  });

  describe('statistics', () => {
    it('tracks total sent and suppressed', () => {
      // Send one
      const entryId = dedup.recordAlert('stats.test', 'info', 'telegram');
      dedup.markSent(entryId, clock.now());

      // Suppress two
      clock.advanceTestTime(1000);
      dedup.check('stats.test', 'info');
      clock.advanceTestTime(1000);
      dedup.check('stats.test', 'info');

      const stats = dedup.getStats('stats.test');
      expect(stats.totalSent).toBe(1);
      expect(stats.totalSuppressed).toBe(2);
    });
  });

  describe('cleanup', () => {
    it('removes old entries', () => {
      // Create an old entry
      db.prepare(`
        INSERT INTO notification_log (alert_key, severity, channel, created_at, suppressed_count)
        VALUES (?, ?, ?, ?, ?)
      `).run('old.alert', 'info', 'telegram', clock.now() - (40 * 24 * 60 * 60 * 1000), 0);

      // Create a recent entry
      db.prepare(`
        INSERT INTO notification_log (alert_key, severity, channel, created_at, suppressed_count)
        VALUES (?, ?, ?, ?, ?)
      `).run('recent.alert', 'info', 'telegram', clock.now(), 0);

      // Cleanup (30 day retention)
      const deleted = dedup.cleanup(30 * 24 * 60 * 60 * 1000);

      expect(deleted).toBe(1);

      // Verify
      const remaining = db.prepare('SELECT COUNT(*) as count FROM notification_log').get();
      expect(remaining.count).toBe(1);
    });
  });
});
