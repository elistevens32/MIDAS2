'use strict';

/**
 * Notification settings (Hookup Plan V2, H4.1).
 *
 * Reads the `notifications:` section of config/system.yaml directly (the full
 * config loader is not run by app.js and needs every env var to be set), with
 * ${VAR} / ${VAR:-default} replaced from the environment. Missing variables
 * become empty, never an error: MIDAS runs without Telegram or Healthchecks.io
 * and only logs its alerts.
 *
 * Environment variables (all optional, see .env.example):
 *   TELEGRAM_ENABLED          false switches Telegram off even with a token;
 *                             anything else (or unset): token + chat id decide
 *   TELEGRAM_BOT_TOKEN        bot token from @BotFather
 *   TELEGRAM_CHAT_ID          chat that receives alerts (your user id or a group id)
 *   TELEGRAM_TOPIC_TRADE_LOG, TELEGRAM_TOPIC_DAILY_SUMMARY,
 *   TELEGRAM_TOPIC_SYSTEM_ALERTS
 *                             topic (message_thread_id) for fills, the daily
 *                             summary and alerts in a group with topics;
 *                             unset = the group's General topic
 *   TELEGRAM_ALLOWED_CHAT_IDS comma-separated chats allowed to send commands
 *                             (default: TELEGRAM_CHAT_ID)
 *   TELEGRAM_COMMANDS_ENABLED false to stop reading commands (default true)
 *   HEALTHCHECKS_PING_KEY     project ping key from healthchecks.io; checks are
 *                             pinged at https://hc-ping.com/<key>/midas-<subsystem>
 *                             and created automatically on first ping
 *   HC_<SUBSYSTEM>_URL        full ping URL for one subsystem (overrides the key)
 *
 * Secrets are never logged: describe() reports only whether each is set.
 */

const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');

const SUBSYSTEMS = ['process', 'broker', 'data', 'scheduler', 'database', 'notifications'];

function substitute(text, env) {
  return text.replace(/\$\{([^}]+)\}/g, (match, expr) => {
    const [name, ...rest] = expr.split(':-');
    const value = env[name.trim()];
    if (value !== undefined && value !== '') return value;
    return rest.length > 0 ? rest.join(':-') : '';
  });
}

function readYamlSection(file, env) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const doc = yaml.load(substitute(raw, env)) || {};
    return doc.notifications || {};
  } catch (err) {
    console.warn(`[Notifications] could not read notification settings (${err.message}); using defaults`);
    return {};
  }
}

function listOf(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (value === undefined || value === null) return [];
  return String(value).replace(/[[\]\s]/g, '').split(',').filter(Boolean);
}

/** A topic id is a positive integer above 1 (1 is General); else null. */
function topicId(v) {
  const n = Number(String(v ?? '').trim());
  return Number.isInteger(n) && n > 1 ? n : null;
}

function emptyToNull(v) {
  return v === undefined || v === null || v === '' ? null : v;
}

/**
 * Load notification settings.
 *
 * @param {object} [options]
 * @param {object} [options.env] - environment (default process.env)
 * @param {string} [options.file] - YAML path (default config/system.yaml)
 * @returns {object} { telegram, routing, quietHours, dedup, outbox, escalation,
 *   commands, healthchecks, policy }
 */
function load(options = {}) {
  const env = options.env || process.env;
  const file = options.file || path.join(__dirname, '..', '..', 'config', 'system.yaml');
  const n = readYamlSection(file, env);

  // TELEGRAM_ENABLED=false is the off switch; otherwise a token and a chat id
  // turn Telegram on. (system.yaml's telegram.enabled is not used.)
  const switchedOff = String(env.TELEGRAM_ENABLED || '').trim().toLowerCase() === 'false';
  const botToken = switchedOff ? null : emptyToNull(env.TELEGRAM_BOT_TOKEN || n.telegram?.botToken);
  const chatId = switchedOff ? null : emptyToNull(env.TELEGRAM_CHAT_ID || n.telegram?.chatId);
  const topics = {
    trade_log: topicId(env.TELEGRAM_TOPIC_TRADE_LOG || n.telegram?.topics?.tradeLog),
    daily_summary: topicId(env.TELEGRAM_TOPIC_DAILY_SUMMARY || n.telegram?.topics?.dailySummary),
    system_alerts: topicId(env.TELEGRAM_TOPIC_SYSTEM_ALERTS || n.telegram?.topics?.systemAlerts)
  };
  const telegram = {
    ...(n.telegram || {}),
    botToken,
    chatId,
    topics,
    switchedOff,
    configured: Boolean(botToken && chatId)
  };
  delete telegram.enabled;

  let allowed = listOf(env.TELEGRAM_ALLOWED_CHAT_IDS || n.commands?.allowedChatIds);
  if (allowed.length === 0 && chatId) allowed = [String(chatId)];
  const commandsEnabled = String(env.TELEGRAM_COMMANDS_ENABLED || 'true').toLowerCase() !== 'false';

  const pingKey = emptyToNull(env.HEALTHCHECKS_PING_KEY);
  const hc = n.healthchecks || {};
  const urls = {};
  for (const s of SUBSYSTEMS) {
    const explicit = emptyToNull(env[`HC_${s.toUpperCase()}_URL`] || hc.urls?.[s]);
    urls[s] = explicit || (pingKey ? `https://hc-ping.com/${pingKey}/midas-${s}` : null);
  }
  const healthchecks = {
    urls,
    autoCreate: Boolean(pingKey),
    configured: Object.values(urls).some(Boolean),
    gatewayRestartWindow: hc.gatewayRestartWindow,
    credentialWindow: hc.credentialWindow
  };

  return {
    telegram,
    routing: n.routing,
    quietHours: n.quietHours,
    dedup: n.dedup,
    outbox: n.outbox,
    escalation: n.escalation,
    commands: { enabled: commandsEnabled && telegram.configured, allowedChatIds: allowed },
    healthchecks,
    policy: n.policy || {}
  };
}

/**
 * Non-secret summary for logs and the health page.
 */
function describe(settings) {
  return {
    telegram: settings.telegram.configured
      ? `configured (topics: ${['trade_log', 'daily_summary', 'system_alerts']
        .map(t => `${t}=${settings.telegram.topics?.[t] || 'General'}`).join(', ')})`
      : settings.telegram.switchedOff
        ? 'off (TELEGRAM_ENABLED=false; alerts are logged only)'
        : 'not configured (alerts are logged only)',
    commands: settings.commands.enabled ? `on (${settings.commands.allowedChatIds.length} allowed chat(s))` : 'off',
    healthchecks: settings.healthchecks.configured
      ? `configured (${Object.values(settings.healthchecks.urls).filter(Boolean).length} of ${SUBSYSTEMS.length} checks)`
      : 'not configured'
  };
}

module.exports = { load, describe, substitute, SUBSYSTEMS };
