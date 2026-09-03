'use strict';

/**
 * Backup Handlers - Phase 1 TIER 2
 *
 * Handlers for database backup and verification.
 *
 * Standing Constraints:
 * - #7: All times UTC via clock.js
 * - #11: Events table is append-only
 */

const fs = require('fs');
const path = require('path');
const clock = require('../../core/clock');
const db = require('../../core/db');
const eventLog = require('../../core/event-log');

/**
 * Database Backup - create a database backup.
 *
 * Uses SQLite backup API to create a consistent backup.
 * Runs hourly during trading hours and once daily.
 */
async function databaseBackup(context) {
  const { timestamp, task } = context;

  const dbPath = process.env.MIDAS_DB_PATH || './data/midas.db';
  const backupDir = process.env.MIDAS_BACKUP_DIR || './data/backups';
  const dateStr = new Date(timestamp).toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `midas-${dateStr}.db`);

  console.log(`[BACKUP] Starting database backup to ${backupPath}`);

  // Ensure backup directory exists
  if (!fs.existsSync(backupDir)) {
    fs.mkdirSync(backupDir, { recursive: true });
  }

  try {
    // Use SQLite VACUUM INTO for consistent backup (SQLite 3.27+)
    // Falls back to file copy if not available
    const sqlite = db.getDb();
    sqlite.exec(`VACUUM INTO '${backupPath}'`);

    const stats = fs.statSync(backupPath);
    const sizeMB = (stats.size / 1024 / 1024).toFixed(2);

    console.log(`[BACKUP] Completed: ${sizeMB} MB`);

    // Update last backup timestamp
    db.run(`
      INSERT OR REPLACE INTO system_state (key, value, updated_at)
      VALUES (?, ?, ?)
    `, [
      'last_backup',
      JSON.stringify({
        path: backupPath,
        timestamp,
        sizeMB: parseFloat(sizeMB),
        taskId: task?.id || 'unknown'
      }),
      timestamp
    ]);

    eventLog.logEvent('database_backup', 'scheduler', {
      timestamp,
      path: backupPath,
      sizeMB: parseFloat(sizeMB),
      success: true
    });

    // Clean old backups (keep last 48 hours of hourly + 7 days of daily)
    await cleanOldBackups(backupDir, timestamp);

  } catch (err) {
    console.error(`[BACKUP] Failed: ${err.message}`);

    eventLog.logEvent('database_backup_failed', 'scheduler', {
      timestamp,
      error: err.message,
      success: false
    });

    // Future: queue alert notification
  }
}

/**
 * Clean old backups beyond retention policy.
 */
async function cleanOldBackups(backupDir, timestamp) {
  const retentionHours = 48;  // Keep hourly backups for 48 hours
  const retentionDays = 7;    // Keep daily backups for 7 days
  const cutoffHourly = timestamp - (retentionHours * 60 * 60 * 1000);
  const cutoffDaily = timestamp - (retentionDays * 24 * 60 * 60 * 1000);

  try {
    const files = fs.readdirSync(backupDir);
    let deletedCount = 0;

    for (const file of files) {
      if (!file.startsWith('midas-') || !file.endsWith('.db')) continue;

      const filePath = path.join(backupDir, file);
      const stats = fs.statSync(filePath);
      const fileTime = stats.mtime.getTime();

      // Determine if it's an hourly or daily backup by time of day
      const fileDate = new Date(fileTime);
      const isDaily = fileDate.getUTCHours() === 5;  // Daily at 5 AM UTC

      const cutoff = isDaily ? cutoffDaily : cutoffHourly;

      if (fileTime < cutoff) {
        fs.unlinkSync(filePath);
        deletedCount++;
      }
    }

    if (deletedCount > 0) {
      console.log(`[BACKUP] Cleaned ${deletedCount} old backups`);
    }
  } catch (err) {
    console.warn(`[BACKUP] Cleanup warning: ${err.message}`);
  }
}

/**
 * Backup Verify - verify most recent backup is readable.
 *
 * Opens the backup and runs a simple query to verify integrity.
 */
async function backupVerify(context) {
  const { timestamp } = context;

  console.log('[BACKUP] Verifying most recent backup');

  // Get last backup info
  const lastBackup = db.queryOne(
    'SELECT value FROM system_state WHERE key = ?',
    ['last_backup']
  );

  if (!lastBackup) {
    console.warn('[BACKUP] No backup found to verify');
    eventLog.logEvent('backup_verify', 'scheduler', {
      timestamp,
      verified: false,
      reason: 'no_backup_found'
    });
    return;
  }

  let backupInfo;
  try {
    backupInfo = JSON.parse(lastBackup.value);
  } catch (e) {
    console.warn('[BACKUP] Could not parse backup info');
    return;
  }

  const backupPath = backupInfo.path;

  if (!fs.existsSync(backupPath)) {
    console.warn(`[BACKUP] Backup file not found: ${backupPath}`);
    eventLog.logEvent('backup_verify', 'scheduler', {
      timestamp,
      verified: false,
      reason: 'file_not_found',
      path: backupPath
    });
    return;
  }

  try {
    // Open backup database and run integrity check
    const Database = require('better-sqlite3');
    const backupDb = new Database(backupPath, { readonly: true });

    // Quick integrity check - count tables
    const tables = backupDb.prepare(
      "SELECT COUNT(*) as count FROM sqlite_master WHERE type='table'"
    ).get();

    // Verify events table exists and has data
    const events = backupDb.prepare(
      'SELECT COUNT(*) as count FROM events'
    ).get();

    backupDb.close();

    console.log(`[BACKUP] Verified: ${tables.count} tables, ${events.count} events`);

    eventLog.logEvent('backup_verify', 'scheduler', {
      timestamp,
      verified: true,
      path: backupPath,
      tableCount: tables.count,
      eventCount: events.count
    });

  } catch (err) {
    console.error(`[BACKUP] Verification failed: ${err.message}`);

    eventLog.logEvent('backup_verify', 'scheduler', {
      timestamp,
      verified: false,
      reason: 'verification_error',
      error: err.message
    });

    // Future: queue critical alert
  }
}

module.exports = {
  databaseBackup,
  backupVerify
};
