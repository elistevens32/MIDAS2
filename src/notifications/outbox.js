'use strict';

/**
 * Outbox - durable notification queue with retry.
 *
 * Critical requirement: a message queued before a kill MUST deliver after restart.
 * This is achieved by:
 * 1. Writing to SQLite before attempting send
 * 2. Loading unsent messages on startup
 * 3. Drain loop processes pending messages
 *
 * Bounded growth protection:
 * - Maximum outbox size enforced
 * - When full, oldest non-critical messages are dropped
 * - Critical messages are NEVER dropped
 * - Drops are logged to notification_log
 *
 * Retry strategy:
 * - Exponential backoff with ceiling
 * - Per-message retry count tracked
 * - Failed messages requeued with increased delay
 */

const clock = require('../core/clock');
const resourceRegistry = require('../core/resource-registry');
const channel = require('./channel');

// Dependencies (injected)
let db = null;

// Configuration
let config = {
  maxSize: 1000,
  drainIntervalMs: 1000,
  initialRetryDelayMs: 1000,
  maxRetryDelayMs: 60000,
  backoffMultiplier: 2,
  maxRetries: 10
};

// State
let drainTimer = null;
let draining = false;
let running = false;
let bursting = false;

// Backoff from the last attempt, for this run: row id -> earliest next attempt.
// (created_at alone would let an old message use up all its retries in seconds
// after an outage.) A restart starts over, which only means an earlier try.
const nextAttemptAt = new Map();
// A channel that said "too many requests" is left alone until then.
let pausedUntil = 0;

// Stats
const stats = {
  queued: 0,
  sent: 0,
  failed: 0,
  dropped: 0,
  retries: 0
};

/**
 * Initialize the outbox.
 *
 * @param {object} options - Initialization options
 * @param {object} options.db - Database connection
 * @param {object} [options.config] - Outbox configuration
 */
function init(options) {
  if (!options.db) {
    throw new Error('Database connection required');
  }
  db = options.db;

  if (options.config) {
    config = { ...config, ...options.config };
  }
}

/**
 * Queue a message for delivery.
 * The message is persisted BEFORE any send attempt, ensuring durability.
 *
 * @param {object} message - Message to queue
 * @param {string} message.channel - Target channel name
 * @param {string} message.text - Message text
 * @param {string} message.severity - info | warning | error | critical
 * @param {string} [message.alertKey] - Alert key for deduplication tracking
 * @param {string} [message.topic] - Telegram topic (trade_log, daily_summary, system_alerts, general)
 * @param {boolean} [message.html] - text is already HTML (sent as is)
 * @returns {number} Outbox entry ID
 */
function queue(message) {
  if (!db) {
    throw new Error('Outbox not initialized');
  }

  const now = clock.now();

  // Enforce bounded size - drop oldest non-critical if at capacity
  enforceMaxSize(message.severity);

  // Insert into outbox (durable before send attempt)
  const stmt = db.prepare(`
    INSERT INTO outbox (channel, severity, message, alert_key, created_at, retry_count)
    VALUES (?, ?, ?, ?, ?, 0)
  `);

  const result = stmt.run(
    message.channel,
    message.severity,
    JSON.stringify({
      text: message.text,
      alertKey: message.alertKey,
      suppressedCount: message.suppressedCount || 0,
      // Telegram topic (trade_log, daily_summary, ...) and pre-built HTML text
      ...(message.topic ? { topic: message.topic } : {}),
      ...(message.html ? { html: true } : {})
    }),
    message.alertKey || null,
    now
  );

  stats.queued++;
  kick();

  return result.lastInsertRowid;
}

/**
 * Enforce maximum outbox size.
 * Drops oldest non-critical messages if at capacity.
 * Critical messages are NEVER dropped.
 *
 * @param {string} incomingSeverity - Severity of incoming message
 */
function enforceMaxSize(incomingSeverity) {
  const countStmt = db.prepare('SELECT COUNT(*) as count FROM outbox WHERE sent_at IS NULL');
  const { count } = countStmt.get();

  if (count >= config.maxSize) {
    // If incoming is critical, we MUST make room by dropping non-critical
    // If incoming is non-critical, we drop the oldest non-critical (including potentially this one)

    // Find oldest non-critical message to drop
    const dropStmt = db.prepare(`
      SELECT id, alert_key, severity FROM outbox
      WHERE sent_at IS NULL AND severity != 'critical'
      ORDER BY created_at ASC
      LIMIT 1
    `);

    const toDrop = dropStmt.get();

    if (toDrop) {
      // Delete from outbox
      db.prepare('DELETE FROM outbox WHERE id = ?').run(toDrop.id);

      // Log the drop
      const now = clock.now();
      db.prepare(`
        INSERT INTO notification_log (alert_key, severity, channel, created_at, suppressed_count)
        VALUES (?, ?, 'DROPPED', ?, 0)
      `).run(
        toDrop.alert_key || 'unknown',
        toDrop.severity,
        now
      );

      stats.dropped++;
    } else if (incomingSeverity !== 'critical') {
      // All messages are critical and we're at max - this shouldn't happen in normal operation
      // but if it does, we reject the non-critical incoming message
      throw new Error('Outbox full of critical messages, cannot queue non-critical');
    }
    // If all are critical and incoming is critical, we allow it to exceed max temporarily
  }
}

/**
 * Start the drain loop.
 * The drain loop continuously processes pending messages.
 */
function start() {
  if (running) {
    return;
  }
  running = true;
  scheduleDrain();
}

/**
 * Stop the drain loop.
 */
function stop() {
  running = false;
  if (drainTimer) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }
}

/**
 * Schedule the next drain.
 */
function scheduleDrain() {
  if (!running) return;

  drainTimer = resourceRegistry.registerTimeout('outbox-drain', async () => {
    await drainAll();
    scheduleDrain();
  }, config.drainIntervalMs);
}

/**
 * Send a just-queued message now instead of at the next poll. The poll stays
 * for retries and for modules that insert into the outbox directly.
 */
function kick() {
  if (!running || bursting) return;
  setImmediate(() => { drainAll().catch(err => console.error(`[Outbox] ${err.message}`)); });
}

/** Drain until nothing is ready or a send fails (then the poll retries). */
async function drainAll() {
  if (bursting) return;
  bursting = true;
  try {
    for (;;) {
      const r = await drain();
      if (!running || r.processed === 0 || r.failed > 0) return;
    }
  } finally {
    bursting = false;
  }
}

/**
 * Drain pending messages from the outbox.
 * Processes one message at a time to avoid overwhelming channels.
 *
 * @returns {Promise<{processed: number, succeeded: number, failed: number}>}
 */
async function drain() {
  if (!db || draining) {
    return { processed: 0, succeeded: 0, failed: 0 };
  }

  draining = true;
  const result = { processed: 0, succeeded: 0, failed: 0 };

  try {
    // Get next message ready to send
    // A message is ready if: not sent, and either never tried or retry delay elapsed
    const now = clock.now();
    if (now < pausedUntil) return result;

    const stmt = db.prepare(`
      SELECT id, channel, severity, message, alert_key, retry_count, last_error
      FROM outbox
      WHERE sent_at IS NULL
        AND (
          retry_count = 0
          OR (created_at + ? * POWER(?, retry_count)) <= ?
        )
      ORDER BY
        CASE severity WHEN 'critical' THEN 0 WHEN 'error' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END,
        created_at ASC, id ASC
      LIMIT 50
    `);

    const row = stmt.all(config.initialRetryDelayMs, config.backoffMultiplier, now)
      .find(r => (nextAttemptAt.get(r.id) || 0) <= now);

    if (!row) {
      return result;
    }

    result.processed++;

    // Parse the message. queue() stores JSON {text, alertKey}; many modules
    // (kill switch, governor, watchdog, ...) INSERT INTO outbox directly with
    // the plain text as the message. Both are delivered (H4.1).
    const messageData = parseMessage(row.message);
    if (!messageData) {
      markFailed(row.id, 'Corrupt message data');
      result.failed++;
      return result;
    }

    // Attempt to send
    const sendResult = await channel.send(row.channel, {
      text: messageData.text,
      severity: row.severity,
      alertKey: row.alert_key,
      suppressedCount: messageData.suppressedCount,
      topic: messageData.topic,
      html: messageData.html === true
    });

    if (sendResult.success) {
      nextAttemptAt.delete(row.id);
      // Mark as sent
      markSent(row.id, sendResult.timestamp || clock.now(), sendResult.messageId);
      result.succeeded++;
      stats.sent++;

      // Log successful delivery
      logDelivery(row.alert_key, row.severity, row.channel, sendResult.timestamp || clock.now());
    } else if (sendResult.retryAfterMs > 0) {
      // Rate limited: wait as told. Not this message's fault, so no retry used.
      pausedUntil = clock.now() + sendResult.retryAfterMs;
      result.failed++;
    } else {
      // Handle failure
      const newRetryCount = row.retry_count + 1;

      // A channel that can never deliver (e.g. Telegram not configured) says
      // so with `permanent`; retrying would only delay the log line.
      if (sendResult.permanent || newRetryCount >= config.maxRetries) {
        // Max retries exceeded - mark as failed
        nextAttemptAt.delete(row.id);
        markFailed(row.id, sendResult.error || 'Max retries exceeded');
        result.failed++;
        stats.failed++;

        // Log the failure
        logFailure(row.alert_key, row.severity, row.channel, sendResult.error);
      } else {
        // Increment retry count
        db.prepare(`
          UPDATE outbox
          SET retry_count = ?, last_error = ?
          WHERE id = ?
        `).run(newRetryCount, sendResult.error || 'Unknown error', row.id);

        nextAttemptAt.set(row.id, clock.now() + calculateRetryDelay(newRetryCount - 1));
        stats.retries++;
        result.failed++;
      }
    }
  } finally {
    draining = false;
  }

  return result;
}

/**
 * Parse a stored message: JSON {text, ...} from queue(), or plain text from
 * modules that insert into the outbox directly.
 *
 * @param {string} raw
 * @returns {object|null} { text, ... } or null if empty
 */
function parseMessage(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string') return parsed;
    return { text: typeof parsed === 'string' ? parsed : String(raw) };
  } catch {
    return { text: String(raw) };
  }
}

/**
 * Mark a message as sent.
 *
 * @param {number} id - Outbox entry ID
 * @param {number} timestamp - Send timestamp
 * @param {string} [messageId] - Channel message ID
 */
function markSent(id, timestamp, messageId) {
  db.prepare(`
    UPDATE outbox
    SET sent_at = ?, delivered_at = ?
    WHERE id = ?
  `).run(timestamp, timestamp, id);
}

/**
 * Mark a message as permanently failed.
 *
 * @param {number} id - Outbox entry ID
 * @param {string} error - Error message
 */
function markFailed(id, error) {
  const now = clock.now();
  // Mark with a negative sent_at to indicate permanent failure
  db.prepare(`
    UPDATE outbox
    SET sent_at = ?, last_error = ?
    WHERE id = ?
  `).run(-now, error, id);
}

/**
 * Log a successful delivery to notification_log.
 *
 * @param {string} alertKey - Alert key
 * @param {string} severity - Severity
 * @param {string} channelName - Channel name
 * @param {number} timestamp - Delivery timestamp
 */
function logDelivery(alertKey, severity, channelName, timestamp) {
  db.prepare(`
    INSERT INTO notification_log (alert_key, severity, channel, sent_at, delivered_at, created_at, suppressed_count)
    VALUES (?, ?, ?, ?, ?, ?, 0)
  `).run(
    alertKey || 'unknown',
    severity,
    channelName,
    timestamp,
    timestamp,
    timestamp
  );
}

/**
 * Log a failed delivery to notification_log.
 *
 * @param {string} alertKey - Alert key
 * @param {string} severity - Severity
 * @param {string} channelName - Channel name
 * @param {string} error - Error message
 */
function logFailure(alertKey, severity, channelName, error) {
  const now = clock.now();
  db.prepare(`
    INSERT INTO notification_log (alert_key, severity, channel, created_at, suppressed_count)
    VALUES (?, ?, ?, ?, 0)
  `).run(
    alertKey || 'unknown',
    `${severity}:FAILED:${error || 'unknown'}`,
    channelName,
    now
  );
}

/**
 * Get count of pending messages.
 *
 * @returns {number}
 */
function getPendingCount() {
  if (!db) return 0;
  const stmt = db.prepare('SELECT COUNT(*) as count FROM outbox WHERE sent_at IS NULL');
  return stmt.get().count;
}

/**
 * Get outbox statistics.
 *
 * @returns {object}
 */
function getStats() {
  return {
    ...stats,
    pending: getPendingCount(),
    maxSize: config.maxSize
  };
}

/**
 * Load pending messages from database on startup.
 * Called during initialization to recover from a crash.
 *
 * @returns {number} Number of pending messages found
 */
function loadPending() {
  if (!db) return 0;

  const stmt = db.prepare(`
    SELECT COUNT(*) as count FROM outbox
    WHERE sent_at IS NULL
  `);

  const { count } = stmt.get();
  return count;
}

/**
 * Reset state (for testing).
 */
function reset() {
  stop();
  nextAttemptAt.clear();
  pausedUntil = 0;
  db = null;
  config = {
    maxSize: 1000,
    drainIntervalMs: 1000,
    initialRetryDelayMs: 1000,
    maxRetryDelayMs: 60000,
    backoffMultiplier: 2,
    maxRetries: 10
  };
  stats.queued = 0;
  stats.sent = 0;
  stats.failed = 0;
  stats.dropped = 0;
  stats.retries = 0;
}

/**
 * Calculate retry delay for a given retry count.
 *
 * @param {number} retryCount - Current retry count
 * @returns {number} Delay in milliseconds
 */
function calculateRetryDelay(retryCount) {
  const delay = config.initialRetryDelayMs * Math.pow(config.backoffMultiplier, retryCount);
  return Math.min(delay, config.maxRetryDelayMs);
}

module.exports = {
  init,
  queue,
  start,
  stop,
  drain,
  getPendingCount,
  getStats,
  loadPending,
  calculateRetryDelay,
  parseMessage,
  reset
};
