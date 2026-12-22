'use strict';

/**
 * Telegram channel - send and receive via Telegram bot.
 *
 * Features:
 * - Send messages via Bot API
 * - Chat ID whitelist for security
 * - Rate limiting to avoid API throttling
 */

const https = require('https');
const clock = require('../core/clock');
const resourceRegistry = require('../core/resource-registry');

// Configuration
let config = {
  botToken: null,
  chatId: null,
  apiTimeout: 10000,
  parseMode: 'HTML'
};

// Statistics
const stats = {
  sent: 0,
  delivered: 0,
  failed: 0,
  lastSendAt: null,
  lastError: null
};

// Rate limiting
let lastSendTime = 0;
const MIN_SEND_INTERVAL_MS = 100;

/**
 * Initialize Telegram sender.
 *
 * @param {object} options - Configuration
 * @param {string} options.botToken - Bot token from BotFather
 * @param {string|number} options.chatId - Destination chat ID
 * @param {number} [options.apiTimeout] - API timeout in ms
 */
function init(options) {
  if (!options.botToken) {
    throw new Error('Telegram botToken required');
  }
  if (!options.chatId) {
    throw new Error('Telegram chatId required');
  }

  config = {
    ...config,
    ...options
  };
}

/**
 * Send a message via Telegram.
 *
 * @param {object} message - Message to send
 * @param {string} message.text - Message text
 * @param {string} [message.parseMode] - Parse mode override
 * @returns {Promise<{success: boolean, timestamp: number, error?: string}>}
 */
async function send(message) {
  if (!config.botToken) {
    return {
      success: false,
      timestamp: clock.now(),
      error: 'Telegram not initialized'
    };
  }

  // Rate limiting
  const now = clock.now();
  const elapsed = now - lastSendTime;
  if (elapsed < MIN_SEND_INTERVAL_MS) {
    await new Promise(resolve => {
      resourceRegistry.registerTimeout('telegram-rate-limit', resolve, MIN_SEND_INTERVAL_MS - elapsed);
    });
  }
  lastSendTime = clock.now();

  stats.sent++;

  const payload = JSON.stringify({
    chat_id: config.chatId,
    text: message.text,
    parse_mode: message.parseMode || config.parseMode
  });

  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${config.botToken}/sendMessage`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      },
      timeout: config.apiTimeout
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const response = JSON.parse(data);
          if (response.ok) {
            stats.delivered++;
            stats.lastSendAt = clock.now();
            resolve({
              success: true,
              timestamp: clock.now(),
              messageId: response.result?.message_id
            });
          } else {
            stats.failed++;
            stats.lastError = response.description || 'Unknown error';
            resolve({
              success: false,
              timestamp: clock.now(),
              error: response.description
            });
          }
        } catch (parseErr) {
          stats.failed++;
          stats.lastError = parseErr.message;
          resolve({
            success: false,
            timestamp: clock.now(),
            error: `Parse error: ${parseErr.message}`
          });
        }
      });
    });

    req.on('error', (err) => {
      stats.failed++;
      stats.lastError = err.message;
      resolve({
        success: false,
        timestamp: clock.now(),
        error: err.message
      });
    });

    req.on('timeout', () => {
      req.destroy();
      stats.failed++;
      stats.lastError = 'Request timeout';
      resolve({
        success: false,
        timestamp: clock.now(),
        error: 'Request timeout'
      });
    });

    req.write(payload);
    req.end();
  });
}

/**
 * Health check - verify bot token is valid.
 *
 * @returns {Promise<{healthy: boolean, latency?: number, error?: string}>}
 */
async function healthCheck() {
  if (!config.botToken) {
    return { healthy: false, error: 'Not initialized' };
  }

  const start = clock.now();

  return new Promise((resolve) => {
    const req = https.request({
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${config.botToken}/getMe`,
      method: 'GET',
      timeout: config.apiTimeout
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        const latency = clock.now() - start;
        try {
          const response = JSON.parse(data);
          resolve({
            healthy: response.ok === true,
            latency,
            botUsername: response.result?.username
          });
        } catch (err) {
          resolve({ healthy: false, latency, error: 'Invalid response' });
        }
      });
    });

    req.on('error', (err) => {
      resolve({ healthy: false, error: err.message });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ healthy: false, error: 'Timeout' });
    });

    req.end();
  });
}

/**
 * Create a channel object for the channel registry.
 *
 * @returns {object} Channel implementation
 */
function createChannel() {
  return {
    name: 'telegram',
    send: (message) => send({ ...message, text: formatAlert(message), parseMode: 'HTML' }),
    healthCheck
  };
}

const SEVERITY_ICON = { critical: '🔴', error: '🟠', warning: '🟡', info: 'ℹ️', recovery: '🟢' };

/**
 * Escape text for Telegram's HTML parse mode (alert texts contain <, >, &).
 */
function escapeHtml(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * Format an outbox message for the phone: severity icon, MIDAS tag, the text
 * (HTML-escaped) and how many repeats were suppressed.
 */
function formatAlert(message) {
  const icon = SEVERITY_ICON[message.recovery ? 'recovery' : message.severity] || '';
  const body = escapeHtml(message.text || '');
  const repeats = message.suppressedCount > 0 ? `\n<i>(${message.suppressedCount} similar suppressed)</i>` : '';
  return `${icon ? icon + ' ' : ''}<b>MIDAS</b> ${body}${repeats}`.slice(0, 4000);
}

/**
 * Get Telegram statistics.
 *
 * @returns {object}
 */
function getStats() {
  return { ...stats };
}

/**
 * Reset state (for testing).
 */
function reset() {
  config = {
    botToken: null,
    chatId: null,
    apiTimeout: 10000,
    parseMode: 'HTML'
  };
  stats.sent = 0;
  stats.delivered = 0;
  stats.failed = 0;
  stats.lastSendAt = null;
  stats.lastError = null;
  lastSendTime = 0;
}

/**
 * Check if initialized.
 *
 * @returns {boolean}
 */
function isInitialized() {
  return config.botToken !== null && config.chatId !== null;
}

module.exports = {
  init,
  send,
  healthCheck,
  createChannel,
  formatAlert,
  escapeHtml,
  getStats,
  reset,
  isInitialized
};
