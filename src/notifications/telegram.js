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
    chat_id: message.chatId || config.chatId,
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

// ─── Incoming commands (H4.3): long-poll getUpdates ─────────────────────────

let poller = null;

/**
 * Call a Bot API method. Resolves {ok, result, description}; never rejects.
 * @param {Function} [deps.request] - test override: (method, body) => Promise
 */
function apiCall(method, body, timeoutMs) {
  return new Promise((resolve) => {
    const payload = JSON.stringify(body || {});
    const req = https.request({
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${config.botToken}/${method}`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
      timeout: timeoutMs || config.apiTimeout
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { resolve({ ok: false, description: 'parse error' }); }
      });
    });
    req.on('error', (err) => resolve({ ok: false, description: err.message }));
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, description: 'timeout' }); });
    req.write(payload);
    req.end();
  });
}

/**
 * Start reading commands sent to the bot. Each text message is passed to
 * onMessage({chatId, text, from}); its returned string (if any) is sent back
 * to that chat. Unauthorized chats are filtered by the caller (commands.js).
 *
 * @param {object} options
 * @param {Function} options.onMessage - async ({chatId, text}) => string|null
 * @param {Function} [options.request] - test override for apiCall
 * @param {number} [options.pollTimeoutSec] - long-poll timeout (default 25)
 * @param {number} [options.errorDelayMs] - wait after a failed poll (default 5000)
 */
function startPolling(options) {
  if (poller) return poller;
  const request = options.request || apiCall;
  const pollTimeoutSec = options.pollTimeoutSec ?? 25;
  const errorDelayMs = options.errorDelayMs ?? 5000;
  const state = { running: true, offset: 0, polls: 0, lastError: null };

  async function loop() {
    // Skip anything sent while MIDAS was down: a stale /flatten must not run.
    const first = await request('getUpdates', { offset: -1, timeout: 0 }, 10000);
    if (first.ok && first.result && first.result.length) state.offset = first.result[first.result.length - 1].update_id + 1;

    while (state.running) {
      const r = await request('getUpdates', { offset: state.offset, timeout: pollTimeoutSec, allowed_updates: ['message'] },
        (pollTimeoutSec + 10) * 1000);
      state.polls++;
      if (!state.running) break;
      if (!r.ok) {
        state.lastError = r.description || 'error';
        await new Promise(res => { const t = setTimeout(res, errorDelayMs); if (t.unref) t.unref(); });
        continue;
      }
      for (const update of r.result || []) {
        state.offset = update.update_id + 1;
        const msg = update.message;
        if (!msg || typeof msg.text !== 'string' || !msg.chat) continue;
        try {
          const reply = await options.onMessage({ chatId: msg.chat.id, text: msg.text.trim(), from: msg.from && msg.from.id });
          if (reply) await request('sendMessage', { chat_id: msg.chat.id, text: String(reply).slice(0, 4000) });
        } catch (err) {
          state.lastError = err.message;
        }
      }
    }
  }

  poller = { state, done: loop().catch(err => { state.lastError = err.message; }) };
  return poller;
}

function stopPolling() {
  if (poller) poller.state.running = false;
  poller = null;
}

function getPollerStatus() {
  return poller ? { running: poller.state.running, polls: poller.state.polls, lastError: poller.state.lastError } : { running: false };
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
  stopPolling();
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
  startPolling,
  stopPolling,
  getPollerStatus,
  formatAlert,
  escapeHtml,
  getStats,
  reset,
  isInitialized
};
