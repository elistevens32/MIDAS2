'use strict';

/**
 * Channel abstraction - unified interface for notification channels.
 *
 * Each channel implements:
 * - send(message) -> Promise<{success, timestamp, error?}>
 * - healthCheck() -> Promise<{healthy, latency?}>
 * - name: string
 */

const clock = require('../core/clock');

// Registered channels
const channels = new Map();

// Channel statistics
const stats = {
  sends: 0,
  successes: 0,
  failures: 0
};

/**
 * Register a notification channel.
 *
 * @param {object} channel - Channel implementation
 * @param {string} channel.name - Channel identifier
 * @param {Function} channel.send - Send function
 * @param {Function} [channel.healthCheck] - Health check function
 */
function register(channel) {
  if (!channel || !channel.name) {
    throw new Error('Channel must have a name');
  }
  if (typeof channel.send !== 'function') {
    throw new Error('Channel must implement send()');
  }

  channels.set(channel.name, channel);
}

/**
 * Unregister a channel.
 *
 * @param {string} name - Channel name
 */
function unregister(name) {
  channels.delete(name);
}

/**
 * Send a message to a channel.
 *
 * @param {string} name - Channel name
 * @param {object} message - Message to send
 * @returns {Promise<{success: boolean, timestamp: number, error?: string}>}
 */
async function send(name, message) {
  const channel = channels.get(name);

  if (!channel) {
    return {
      success: false,
      timestamp: clock.now(),
      error: `Channel not found: ${name}`
    };
  }

  stats.sends++;

  try {
    const result = await channel.send(message);
    if (result.success) {
      stats.successes++;
    } else {
      stats.failures++;
    }
    return result;
  } catch (err) {
    stats.failures++;
    return {
      success: false,
      timestamp: clock.now(),
      error: err.message
    };
  }
}

/**
 * Check health of a channel.
 *
 * @param {string} name - Channel name
 * @returns {Promise<{healthy: boolean, latency?: number, error?: string}>}
 */
async function healthCheck(name) {
  const channel = channels.get(name);

  if (!channel) {
    return { healthy: false, error: `Channel not found: ${name}` };
  }

  if (typeof channel.healthCheck !== 'function') {
    return { healthy: true, note: 'No health check implemented' };
  }

  try {
    return await channel.healthCheck();
  } catch (err) {
    return { healthy: false, error: err.message };
  }
}

/**
 * List all registered channels.
 *
 * @returns {string[]} Channel names
 */
function list() {
  return Array.from(channels.keys());
}

/**
 * Get a channel by name.
 *
 * @param {string} name - Channel name
 * @returns {object|undefined}
 */
function get(name) {
  return channels.get(name);
}

/**
 * Clear all channels.
 */
function clear() {
  channels.clear();
  stats.sends = 0;
  stats.successes = 0;
  stats.failures = 0;
}

/**
 * Get channel statistics.
 *
 * @returns {object}
 */
function getStats() {
  return {
    ...stats,
    channelCount: channels.size,
    channels: list()
  };
}

module.exports = {
  register,
  unregister,
  send,
  healthCheck,
  list,
  get,
  clear,
  getStats
};
