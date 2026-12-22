'use strict';

/**
 * H4.1 Notifications on: the outbox drains to Telegram, or to the log when
 * Telegram is not configured; settings come from env vars; hookup.h4 switches
 * it off.
 */

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/h4-db');
const settingsLoader = require('../../src/notifications/settings');
const notifications = require('../../src/notifications');
const hookup = require('../../src/core/hookup');
const h4 = require('../../src/startup/h4-wiring');
const handlers = require('../../src/scheduler/handlers/notifications');

let db;
const NO_QUIET = { quietHours: { enabled: false } };

function settingsFor(env) {
  const s = settingsLoader.load({ env });
  s.quietHours = NO_QUIET.quietHours;
  return s;
}

beforeEach(() => {
  db = freshDb();
  delete process.env.MIDAS_HOOKUP_H4;
  hookup._reset();
  h4._reset();
  notifications.reset();
});

afterEach(() => {
  h4._reset();
  notifications.reset();
});

test('settings: nothing configured -> log only, no secrets in describe()', () => {
  const s = settingsLoader.load({ env: {} });
  assert.strictEqual(s.telegram.configured, false);
  assert.strictEqual(s.commands.enabled, false);
  assert.strictEqual(s.healthchecks.configured, false);
  const d = settingsLoader.describe(s);
  assert.match(d.telegram, /not configured/);
});

test('settings: env vars configure Telegram, commands and Healthchecks', () => {
  const env = { TELEGRAM_BOT_TOKEN: '123:SECRET', TELEGRAM_CHAT_ID: '42', HEALTHCHECKS_PING_KEY: 'pk' };
  const s = settingsLoader.load({ env });
  assert.strictEqual(s.telegram.configured, true);
  assert.deepStrictEqual(s.commands.allowedChatIds, ['42']);
  assert.strictEqual(s.commands.enabled, true);
  assert.strictEqual(s.healthchecks.urls.process, 'https://hc-ping.com/pk/midas-process');
  assert.strictEqual(s.healthchecks.urls.notifications, 'https://hc-ping.com/pk/midas-notifications');
  const text = JSON.stringify(settingsLoader.describe(s));
  assert.ok(!text.includes('SECRET') && !text.includes('pk/'), 'describe() must not leak secrets');

  const s2 = settingsLoader.load({ env: { ...env, TELEGRAM_ALLOWED_CHAT_IDS: '42, 7', TELEGRAM_COMMANDS_ENABLED: 'false', HC_BROKER_URL: 'https://example.test/b' } });
  assert.deepStrictEqual(s2.commands.allowedChatIds, ['42', '7']);
  assert.strictEqual(s2.commands.enabled, false);
  assert.strictEqual(s2.healthchecks.urls.broker, 'https://example.test/b');
});

test('without Telegram an alert is logged and marked undelivered, not retried', async () => {
  assert.strictEqual(h4.start({ settings: settingsFor({}) }), true);
  notifications.stop(); // drive the drain by hand
  const r = notifications.alert('test.alert', 'Gateway down', 'critical');
  assert.strictEqual(r.queued, true);
  const d = await notifications.drain();
  assert.strictEqual(d.failed, 1);
  const row = db.prepare('SELECT sent_at, last_error FROM outbox').get();
  assert.ok(row.sent_at < 0, 'permanently failed');
  assert.match(row.last_error, /Telegram not configured/);
});

test('with Telegram configured the outbox delivers, including plain-text rows from other modules', async () => {
  h4.start({ settings: settingsFor({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' }) });
  notifications.stop();
  assert.strictEqual(notifications.isTelegramConfigured(), true);

  const delivered = [];
  notifications.channel.register({
    name: 'telegram',
    send: async (m) => { delivered.push(m); return { success: true, timestamp: Date.now() }; }
  });

  notifications.alert('a.key', 'queued through the router', 'error');
  // kill-switch / governor / watchdog style: plain text straight into the outbox
  db.prepare('INSERT INTO outbox (channel, severity, message, alert_key, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('telegram', 'warning', 'Governor rate limit exceeded', 'governor_breach:x', Date.now());

  // The scheduler's outbox_drain task is the backstop and uses the same drain
  await handlers.outboxDrain({ timestamp: Date.now() });
  assert.deepStrictEqual(delivered.map(m => m.text).sort(), ['Governor rate limit exceeded', 'queued through the router']);
  assert.strictEqual(notifications.outbox.getPendingCount(), 0);
  await handlers.escalationCheck({ timestamp: Date.now() });
});

test('telegram formatting escapes HTML and adds severity', () => {
  const t = require('../../src/notifications/telegram');
  const text = t.formatAlert({ text: 'a < b & c', severity: 'critical', suppressedCount: 2 });
  assert.match(text, /a &lt; b &amp; c/);
  assert.match(text, /2 similar suppressed/);
});

test('hookup.h4=false leaves notifications off; alert() only logs', () => {
  process.env.MIDAS_HOOKUP_H4 = 'false';
  hookup._reset();
  assert.strictEqual(h4.start({ settings: settingsFor({}) }), false);
  assert.strictEqual(notifications.isInitialized(), false);
  assert.strictEqual(notifications.alert('k', 'x', 'warning').reason, 'not_initialized');
  delete process.env.MIDAS_HOOKUP_H4;
});
