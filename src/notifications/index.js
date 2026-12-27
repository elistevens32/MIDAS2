'use strict';

/**
 * Notifications module - the notification system entry point.
 *
 * This module coordinates:
 * - Channel abstraction (channel.js)
 * - Telegram sender (telegram.js)
 * - Durable outbox (outbox.js)
 * - Deduplication (dedup.js)
 * - Severity routing (router.js)
 *
 * Usage:
 *   const notifications = require('./notifications');
 *   notifications.init({ db, config });
 *   notifications.send('connection.lost', 'Connection to broker lost', 'critical');
 */

const channel = require('./channel');
const telegram = require('./telegram');
const outbox = require('./outbox');
const dedup = require('./dedup');
const router = require('./router');

/**
 * Initialize the notification system.
 *
 * @param {object} options - Initialization options
 * @param {object} options.db - Database connection
 * @param {object} options.config - Notification configuration
 * @param {object} options.config.telegram - Telegram config
 * @param {object} options.config.routing - Routing config
 * @param {object} options.config.dedup - Dedup config
 * @param {object} options.config.quietHours - Quiet hours config
 * @param {object} options.config.outbox - Outbox config
 * @param {object} options.config.escalation - Escalation config
 */
function init(options) {
  if (!options.db) {
    throw new Error('Database connection required');
  }

  const { db, config } = options;

  // Initialize Telegram if configured. Without a token and chat id, a
  // stand-in 'telegram' channel logs each alert and reports it undelivered
  // (permanent), so MIDAS runs normally and nothing looks sent (H4.1).
  if (config.telegram?.botToken && config.telegram?.chatId) {
    telegram.init(config.telegram);
    channel.register(telegram.createChannel());
    telegramConfigured = true;
  } else {
    channel.register(createLogOnlyChannel('telegram'));
    telegramConfigured = false;
  }

  // Initialize outbox
  outbox.init({
    db,
    config: config.outbox
  });

  // Initialize dedup
  dedup.init({
    db,
    config: config.dedup
  });

  // Initialize router
  router.init({
    db,
    config: {
      routing: config.routing,
      quietHours: config.quietHours,
      escalation: config.escalation
    }
  });

  // Load any pending messages from a previous run
  const pending = outbox.loadPending();
  if (pending > 0) {
    console.log(`Loaded ${pending} pending notifications from previous run`);
  }
  initialized = true;
}

let initialized = false;
let telegramConfigured = false;

/**
 * A channel that only logs. Used in place of Telegram when it is not
 * configured; the outbox marks the message failed at once (`permanent`).
 */
function createLogOnlyChannel(name) {
  return {
    name,
    send: async (message) => {
      console.warn(`[ALERT ${String(message.severity || 'info').toUpperCase()}] ${message.text} (not sent: Telegram not configured)`);
      return { success: false, permanent: true, timestamp: Date.now(), error: 'Telegram not configured; alert logged only' };
    },
    healthCheck: async () => ({ healthy: true, note: 'log only (Telegram not configured)' })
  };
}

function isInitialized() {
  return initialized;
}

function isTelegramConfigured() {
  return telegramConfigured;
}

/**
 * Send an alert from anywhere, never throwing. Before init (or with H4 off)
 * the alert is only logged.
 *
 * @returns {{queued: boolean, suppressed: boolean, reason: string}}
 */
function alert(alertKey, text, severity = 'warning') {
  if (!initialized) {
    console.warn(`[ALERT ${String(severity).toUpperCase()}] ${text} (notifications not started)`);
    return { queued: false, suppressed: false, reason: 'not_initialized' };
  }
  try {
    return router.route({ alertKey, text, severity });
  } catch (err) {
    console.error(`[Notifications] could not queue alert ${alertKey}: ${err.message}`);
    return { queued: false, suppressed: false, reason: 'error' };
  }
}

/**
 * Post a report message (trade log, daily summary) to a Telegram topic.
 * Never throws. Unlike alert(), it is silent before init (nothing to report
 * to) and ignores quiet hours: it says what already happened.
 *
 * @param {string} topic - trade_log | daily_summary | system_alerts | general
 * @param {string} alertKey - unique per message (dedup is per key)
 * @param {string} html - message text, already HTML-escaped where needed
 * @returns {{queued: boolean, suppressed: boolean, reason: string}}
 */
function post(topic, alertKey, html) {
  if (!initialized) return { queued: false, suppressed: false, reason: 'not_initialized' };
  try {
    return router.route({ alertKey, text: html, severity: 'info', topic, html: true, ignoreQuietHours: true });
  } catch (err) {
    console.error(`[Notifications] could not queue ${topic} message ${alertKey}: ${err.message}`);
    return { queued: false, suppressed: false, reason: 'error' };
  }
}

/**
 * Send a notification.
 *
 * @param {string} alertKey - Unique identifier for this alert type
 * @param {string} text - Message text
 * @param {string} severity - info | warning | error | critical
 * @returns {{queued: boolean, suppressed: boolean, reason: string}}
 */
function send(alertKey, text, severity) {
  return router.route({ alertKey, text, severity });
}

/**
 * Send a notification directly to a channel, bypassing routing.
 * Use sparingly - prefer send() which handles dedup and routing.
 *
 * @param {string} channelName - Channel name
 * @param {object} message - Message object
 * @returns {Promise<{success: boolean, timestamp: number, error?: string}>}
 */
async function sendDirect(channelName, message) {
  return channel.send(channelName, message);
}

/**
 * Start the notification drain loop.
 */
function start() {
  outbox.start();
}

/**
 * Stop the notification drain loop.
 */
function stop() {
  outbox.stop();
}

/**
 * Acknowledge a critical alert (prevents escalation).
 *
 * @param {string} alertKey - Alert key to acknowledge
 * @returns {boolean} Whether the alert was found
 */
function acknowledge(alertKey) {
  return router.acknowledge(alertKey);
}

/**
 * Process escalations. Should be called periodically.
 *
 * @returns {{escalated: string[], maxed: string[]}}
 */
function processEscalations() {
  return router.processEscalations();
}

/**
 * Get notification system statistics.
 *
 * @returns {object}
 */
function getStats() {
  return {
    channels: channel.getStats(),
    outbox: outbox.getStats(),
    telegram: telegram.getStats()
  };
}

/**
 * Run health checks on all channels.
 *
 * @returns {Promise<object>} Channel health status
 */
async function healthCheck() {
  const results = {};
  for (const name of channel.list()) {
    results[name] = await channel.healthCheck(name);
  }
  return results;
}

/**
 * Check if we're in quiet hours.
 *
 * @returns {boolean}
 */
function isQuietHours() {
  return router.isQuietHours();
}

/**
 * Manually drain the outbox (for testing).
 *
 * @returns {Promise<{processed: number, succeeded: number, failed: number}>}
 */
async function drain() {
  return outbox.drain();
}

/**
 * Reset all notification state (for testing).
 */
function reset() {
  initialized = false;
  telegramConfigured = false;
  outbox.reset();
  dedup.reset();
  router.reset();
  telegram.reset();
  channel.clear();
}

module.exports = {
  init,
  isInitialized,
  isTelegramConfigured,
  alert,
  post,
  send,
  sendDirect,
  start,
  stop,
  acknowledge,
  processEscalations,
  getStats,
  healthCheck,
  isQuietHours,
  drain,
  reset,

  // Export submodules for direct access
  channel,
  telegram,
  outbox,
  dedup,
  router
};
