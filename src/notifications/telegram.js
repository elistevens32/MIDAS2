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

// Configuration
let config = {
  botToken: null,
  chatId: null,
  apiTimeout: 10000,
  parseMode: 'HTML',
  // Forum topics in the MIDAS group: topic name -> message_thread_id.
  // A topic without an id goes to the group's General topic.
  topics: {}
};

// Topics a message can be routed to (see resolveTopic).
const TOPICS = ['trade_log', 'daily_summary', 'system_alerts', 'general'];

// Test hook: replaces the HTTPS call. (method, body) => Promise<Bot API response>
let transport = null;

// Statistics
const stats = {
  sent: 0,
  delivered: 0,
  failed: 0,
  lastSendAt: null,
  lastError: null
};

// Rate limiting. Telegram asks for about one message a second in one chat and
// allows short bursts, so a burst goes out at once and then one per second.
const BURST = 5;
const REFILL_MS = 1000;
let tokens = BURST;
let refilledAt = null; // monotonic ms

// One connection stays open between messages. A new TLS handshake per message
// cost several hundred ms.
let agent = null;

function getAgent() {
  if (!agent) agent = new https.Agent({ keepAlive: true, keepAliveMsecs: 15000, maxSockets: 4 });
  return agent;
}

/** Drop open connections, e.g. after the computer slept and they are dead. */
function resetConnections() {
  if (agent) agent.destroy();
  agent = null;
}

/** Take a send slot; returns ms to wait first (0 inside the burst). */
function takeSlot() {
  const now = clock.monotonicMs();
  if (refilledAt === null) refilledAt = now;
  tokens = Math.min(BURST, tokens + (now - refilledAt) / REFILL_MS);
  refilledAt = now;
  tokens -= 1;
  return tokens >= 0 ? 0 : Math.ceil(-tokens * REFILL_MS);
}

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
    ...options,
    topics: normalizeTopics(options.topics)
  };
}

/**
 * Keep only topic ids that are positive integers. The General topic has no
 * id: messages for it are sent without message_thread_id.
 */
function normalizeTopics(topics) {
  const out = {};
  for (const name of TOPICS) {
    const n = Number(topics && topics[name]);
    if (Number.isInteger(n) && n > 1) out[name] = n;
  }
  return out;
}

/**
 * Which topic a message belongs in.
 *   - message.topic, when it names a known topic (trade log, daily summary)
 *   - otherwise every alert (any severity, and recoveries) -> system_alerts
 * The test script and anything else asks for 'general' explicitly.
 */
function resolveTopic(message) {
  if (message && TOPICS.includes(message.topic)) return message.topic;
  return 'system_alerts';
}

/** message_thread_id for a topic, or null for the General topic. */
function threadIdFor(topic) {
  return config.topics[topic] || null;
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

  const waitMs = takeSlot();
  if (waitMs > 0) await new Promise(resolve => setTimeout(resolve, waitMs));

  stats.sent++;

  const body = {
    chat_id: message.chatId || config.chatId,
    text: message.text,
    parse_mode: message.parseMode || config.parseMode
  };
  if (message.threadId) body.message_thread_id = message.threadId;

  let response = await callApi('sendMessage', body);

  // A deleted topic or a wrong topic id: deliver to General rather than lose
  // the message, and say where it was meant to go.
  if (!response.ok && body.message_thread_id && /thread not found|TOPIC_/i.test(response.description || '')) {
    const missing = body.message_thread_id;
    delete body.message_thread_id;
    body.text = `${body.text}\n(topic ${missing} not found; sent to General)`;
    response = await callApi('sendMessage', body);
  }

  if (response.ok) {
    stats.delivered++;
    stats.lastSendAt = clock.now();
    return { success: true, timestamp: clock.now(), messageId: response.result?.message_id };
  }
  stats.failed++;
  stats.lastError = response.description || 'Unknown error';
  const result = { success: false, timestamp: clock.now(), error: response.description || 'Unknown error' };
  // 429: Telegram says how long to wait. The outbox pauses that long.
  const retryAfter = Number(response.parameters && response.parameters.retry_after);
  if (retryAfter > 0) result.retryAfterMs = retryAfter * 1000;
  return result;
}

/**
 * One Bot API call. Resolves the parsed response ({ok, result, description});
 * never rejects.
 */
function callApi(method, body, timeoutMs, isRetry = false) {
  if (transport) {
    return Promise.resolve()
      .then(() => transport(method, body))
      .catch(err => ({ ok: false, description: err.message }));
  }
  return new Promise((resolve) => {
    const payload = JSON.stringify(body || {});
    const req = https.request({
      hostname: 'api.telegram.org',
      port: 443,
      path: `/bot${config.botToken}/${method}`,
      method: 'POST',
      agent: getAgent(),
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      },
      timeout: timeoutMs || config.apiTimeout
    }, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(data));
        } catch (parseErr) {
          resolve({ ok: false, description: `Parse error: ${parseErr.message}` });
        }
      });
    });
    req.on('error', (err) => {
      // Telegram closed the idle connection just as it was reused: the request
      // was never read, so try once on a new connection.
      if (req.reusedSocket && err.code === 'ECONNRESET' && !isRetry) {
        resolve(callApi(method, body, timeoutMs, true));
        return;
      }
      resolve({ ok: false, description: err.message });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, description: 'Request timeout' }); });
    req.write(payload);
    req.end();
  });
}

/** Test hook: route Bot API calls to fn(method, body) instead of HTTPS. */
function setTransport(fn) {
  transport = fn || null;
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
  const response = await callApi('getMe', {});
  const latency = clock.now() - start;
  if (response.ok) return { healthy: true, latency, botUsername: response.result?.username };
  return { healthy: false, latency, error: response.description || 'Invalid response' };
}

// ─── Incoming commands (H4.3): long-poll getUpdates ─────────────────────────

let poller = null;

/**
 * Call a Bot API method. Resolves {ok, result, description}; never rejects.
 */
function apiCall(method, body, timeoutMs) {
  return callApi(method, body, timeoutMs);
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
          const threadId = msg.is_topic_message && msg.message_thread_id ? msg.message_thread_id : null;
          const reply = await options.onMessage({ chatId: msg.chat.id, text: msg.text.trim(), from: msg.from && msg.from.id, threadId });
          if (reply) {
            // Answer in the topic the command came from.
            const out = { chat_id: msg.chat.id, text: String(reply).slice(0, 4000) };
            if (threadId) out.message_thread_id = threadId;
            await request('sendMessage', out);
          }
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
    send: (message) => {
      const topic = resolveTopic(message);
      // Trade log and daily summary texts are built as HTML already.
      const text = message.html ? String(message.text || '').slice(0, 4000) : formatAlert(message);
      return send({ text, parseMode: 'HTML', threadId: threadIdFor(topic) });
    },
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
    parseMode: 'HTML',
    topics: {}
  };
  transport = null;
  resetConnections();
  tokens = BURST;
  refilledAt = null;
  stats.sent = 0;
  stats.delivered = 0;
  stats.failed = 0;
  stats.lastSendAt = null;
  stats.lastError = null;
}

/**
 * Check if initialized.
 *
 * @returns {boolean}
 */
function isInitialized() {
  return config.botToken !== null && config.chatId !== null;
}

/** Non-secret view of where each topic goes (for /status and the test script). */
function describeTopics() {
  const out = {};
  for (const t of TOPICS) out[t] = t === 'general' ? 'General' : (config.topics[t] ? `topic ${config.topics[t]}` : 'General (no topic id set)');
  return out;
}

module.exports = {
  TOPICS,
  init,
  send,
  callApi,
  setTransport,
  resetConnections,
  resolveTopic,
  threadIdFor,
  describeTopics,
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
