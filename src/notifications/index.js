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

  // Initialize Telegram if configured
  if (config.telegram?.botToken && config.telegram?.chatId) {
    telegram.init(config.telegram);
    channel.register(telegram.createChannel());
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
  outbox.reset();
  dedup.reset();
  router.reset();
  telegram.reset();
  channel.clear();
}

module.exports = {
  init,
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
