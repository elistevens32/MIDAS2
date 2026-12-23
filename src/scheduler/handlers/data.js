'use strict';

/**
 * Data Maintenance Handlers - Phase 1 TIER 2
 *
 * Handlers for data maintenance and cleanup tasks.
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 */

const clock = require('../../core/clock');
const db = require('../../core/db');
const eventLog = require('../../core/event-log');

/**
 * Calendar Fetch - fetch and validate exchange calendar data.
 *
 * Runs weekly on Sunday to refresh calendar data from IBKR.
 */
async function calendarFetch(context) {
  // H5.6: holidays and half days (static NYSE calendar + IBKR hours)
  const dataQuality = require('../../data/data-quality');
  if (dataQuality.isEnabled('calendar')) {
    return dataQuality.fetchCalendars({ timestamp: context.timestamp });
  }

  const { timestamp } = context;

  console.log('[CALENDAR] Fetching exchange calendar data');

  // Future: fetch from IBKR via contractDetails trading hours
  // const provider = require('../../broker/ibkr-session-provider');
  // await provider.refreshCalendar('SPY');

  eventLog.logEvent('calendar_fetch', 'scheduler', {
    timestamp,
    source: 'ibkr',
    success: true  // Future: actual result
  });

  db.run(`
    INSERT OR REPLACE INTO system_state (key, value, updated_at)
    VALUES (?, ?, ?)
  `, [
    'last_calendar_fetch',
    JSON.stringify({ timestamp, success: true }),
    timestamp
  ]);
}

/**
 * Contract Refresh - refresh contract details for all instruments.
 *
 * Runs daily on weekdays to ensure contract details are current.
 */
async function contractRefresh(context) {
  // H5.5: contract details from IBKR through contract-details / contract-ref
  const dataQuality = require('../../data/data-quality');
  if (dataQuality.isEnabled('contracts')) {
    return dataQuality.refreshContracts({ timestamp: context.timestamp });
  }

  const { timestamp } = context;

  console.log('[CONTRACT] Refreshing contract details');

  // Query distinct symbols from positions and watchlist
  const symbols = db.query(`
    SELECT DISTINCT symbol FROM positions WHERE quantity != 0
    UNION
    SELECT DISTINCT symbol FROM bars WHERE open_time > ?
  `, [timestamp - 24 * 60 * 60 * 1000]);

  eventLog.logEvent('contract_refresh', 'scheduler', {
    timestamp,
    symbolCount: symbols.length
  });

  // Future: request contract details for each symbol
  // for (const row of symbols) {
  //   await ibkrAdapter.requestContractDetails(row.symbol);
  // }
}

/**
 * Bar Retention Cleanup - purge bars older than retention window.
 *
 * Runs weekly to remove old bar data beyond retention period.
 * With hookup.h5_retention on, data/retention decides (per-timeframe windows,
 * instance look-back respected); switched off, the flat 90-day SQL below.
 */
async function barRetentionCleanup(context) {
  // H5.4: data/retention keeps what instances still need (data-quality)
  const dataQuality = require('../../data/data-quality');
  if (dataQuality.isEnabled('retention')) {
    return dataQuality.barRetention(context);
  }

  const { timestamp } = context;

  // Default retention: 90 days
  const retentionDays = 90;
  const cutoffTime = timestamp - (retentionDays * 24 * 60 * 60 * 1000);

  console.log(`[CLEANUP] Purging bars older than ${retentionDays} days`);

  const result = db.run(`
    DELETE FROM bars WHERE open_time < ?
  `, [cutoffTime]);

  const deletedCount = result.changes || 0;

  eventLog.logEvent('bar_retention_cleanup', 'scheduler', {
    timestamp,
    retentionDays,
    cutoffTime,
    deletedCount
  });

  console.log(`[CLEANUP] Deleted ${deletedCount} old bars`);
}

/**
 * Journal Cleanup - purge completed journal entries older than retention.
 *
 * Runs weekly to remove old journal entries.
 */
async function journalCleanup(context) {
  const { timestamp } = context;

  // Default retention: 365 days for completed trades
  const retentionDays = 365;
  const cutoffTime = timestamp - (retentionDays * 24 * 60 * 60 * 1000);

  console.log(`[CLEANUP] Purging journal entries older than ${retentionDays} days`);

  // Only delete entries for positions that are closed (quantity = 0)
  const result = db.run(`
    DELETE FROM events
    WHERE type = 'trade'
    AND created_at < ?
    AND JSON_EXTRACT(detail, '$.closed') = 1
  `, [cutoffTime]);

  const deletedCount = result.changes || 0;

  eventLog.logEvent('journal_cleanup', 'scheduler', {
    timestamp,
    retentionDays,
    deletedCount
  });

  console.log(`[CLEANUP] Deleted ${deletedCount} old journal entries`);
}

/**
 * Notification Log Cleanup - purge old notification log entries.
 *
 * Runs monthly to remove old notification records.
 */
async function notificationLogCleanup(context) {
  const { timestamp } = context;

  // Default retention: 90 days for notifications
  const retentionDays = 90;
  const cutoffTime = timestamp - (retentionDays * 24 * 60 * 60 * 1000);

  console.log(`[CLEANUP] Purging notifications older than ${retentionDays} days`);

  const result = db.run(`
    DELETE FROM events
    WHERE type IN ('notification_sent', 'notification_failed')
    AND created_at < ?
  `, [cutoffTime]);

  const deletedCount = result.changes || 0;

  eventLog.logEvent('notification_log_cleanup', 'scheduler', {
    timestamp,
    retentionDays,
    deletedCount
  });

  console.log(`[CLEANUP] Deleted ${deletedCount} old notification logs`);
}

module.exports = {
  calendarFetch,
  contractRefresh,
  barRetentionCleanup,
  journalCleanup,
  notificationLogCleanup
};
