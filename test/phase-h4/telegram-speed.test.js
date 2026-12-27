'use strict';

/**
 * Telegram sends: at once when queued, bursts without 1 s per message, 429
 * respected, and a failing message neither blocks the others nor burns its
 * retries.
 */

const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/h4-db');
const clock = require('../../src/core/clock');
const db = require('../../src/core/db');
const channel = require('../../src/notifications/channel');
const outbox = require('../../src/notifications/outbox');
const telegram = require('../../src/notifications/telegram');

const wait = (ms) => new Promise(r => setTimeout(r, ms));
let calls, answer;

beforeEach(() => {
  outbox.reset(); telegram.reset(); channel.clear();
  outbox.init({ db: freshDb() });
  calls = [];
  answer = () => ({ ok: true, result: { message_id: calls.length } });
  telegram.init({ botToken: 't', chatId: 1 });
  telegram.setTransport((method, body) => { calls.push({ at: Date.now(), text: body.text }); return answer(body); });
  channel.register(telegram.createChannel());
});

after(() => { outbox.reset(); telegram.reset(); channel.clear(); clock.resetToLive(); db.closeDb(); });

const queue = (text, severity = 'info') => outbox.queue({ channel: 'telegram', text, severity, alertKey: text });

test('a message goes out at once, not at the next one-second poll', async () => {
  outbox.start();
  const t = Date.now();
  queue('fill');
  while (!calls.length && Date.now() - t < 900) await wait(2);
  assert.ok(calls.length === 1 && calls[0].at - t < 200, `took ${calls[0] && calls[0].at - t} ms`);
});

test('five messages leave as a burst, the sixth waits about a second', async () => {
  outbox.start();
  const t = Date.now();
  for (let i = 1; i <= 6; i++) queue(`m${i}`);
  while (calls.length < 6 && Date.now() - t < 4000) await wait(5);
  assert.strictEqual(calls.length, 6);
  assert.ok(calls[4].at - t < 500, `burst took ${calls[4].at - t} ms`);
  assert.ok(calls[5].at - t >= 800, 'then about one a second');
  assert.strictEqual(outbox.getPendingCount(), 0);
});

test('429: pauses as long as Telegram asks and uses no retry', async () => {
  clock.setTestTime(1e12);
  answer = () => ({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 30 } });
  queue('a'); queue('b');
  await outbox.drain();
  await outbox.drain();
  assert.strictEqual(calls.length, 1, 'paused for every message');
  assert.strictEqual(db.queryOne("SELECT retry_count FROM outbox WHERE alert_key = 'a'").retry_count, 0);
  answer = () => ({ ok: true, result: {} });
  clock.advanceTestTime(31000);
  await outbox.drain(); await outbox.drain();
  assert.strictEqual(outbox.getPendingCount(), 0);
});

test('an old message backs off from its last attempt, and others pass it', async () => {
  clock.setTestTime(1e12);
  queue('old', 'error');
  clock.advanceTestTime(45 * 60000); // e.g. the computer slept
  answer = (b) => (/old/.test(b.text) ? { ok: false, description: 'getaddrinfo ENOTFOUND' } : { ok: true, result: {} });
  queue('new', 'info');
  for (let i = 0; i < 5; i++) await outbox.drain();
  assert.strictEqual(calls.filter(c => /old/.test(c.text)).length, 1, 'no retry before the backoff');
  assert.strictEqual(calls.filter(c => /new/.test(c.text)).length, 1, 'not blocked by the failing one');
  clock.advanceTestTime(1100);
  await outbox.drain();
  assert.strictEqual(calls.filter(c => /old/.test(c.text)).length, 2);
});
