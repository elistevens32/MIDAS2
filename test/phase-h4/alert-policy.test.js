'use strict';

/**
 * H4.2 Alert policy: severity by market phase, alert after 3 failed reconnect
 * attempts, nothing during the restart window except an overrun, "Gateway
 * recovered" closes the alert; quiet hours delay a warning instead of losing it.
 * Integration: a fake supervisor through h4-wiring to a fake Telegram channel.
 */

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const EventEmitter = require('events');
const { AlertPolicy, PHASE, marketPhase, isWeekend } = require('../../src/notifications/alert-policy');
const rw = require('../../src/broker/restart-window');

const MIN = 60000;
const T0 = Date.UTC(2026, 11, 22, 17, 0); // Tue 10:00 Denver, 12:00 ET

function makePolicy(phase, extra = {}) {
  const sent = [];
  const acked = [];
  let now = T0;
  const policy = new AlertPolicy({
    send: (key, text, severity) => { sent.push({ key, text, severity }); return { queued: extra.queued !== false }; },
    acknowledge: (key) => acked.push(key),
    now: () => now,
    marketPhase: () => (typeof phase === 'function' ? phase(now) : phase),
    restartWindow: rw
  });
  return { policy, sent, acked, at: (t) => { now = t; return t; } };
}

beforeEach(() => rw.configure({ timeZone: 'America/Denver', dailyRestartHour: 23, dailyRestartMinute: 45, dailyWindowMinutes: 15, coldRestartHour: 7, coldRestartMinute: 5, coldWindowMinutes: 30 }));
afterEach(() => rw.configure());

test('regular hours: critical alert after the 3rd failed reconnect attempt, recovery closes it', () => {
  const { policy, sent, acked, at } = makePolicy(PHASE.REGULAR);
  policy.onDisconnected('DU1', at(T0));
  policy.onReconnecting('DU1', 1, at(T0 + 2000));
  policy.onReconnecting('DU1', 2, at(T0 + 6000));
  assert.strictEqual(sent.length, 0, 'a blip that reconnects is not alerted');
  policy.onReconnecting('DU1', 3, at(T0 + 14000));
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].severity, 'critical');
  assert.strictEqual(sent[0].key, 'gateway.down:DU1');
  policy.onReconnecting('DU1', 4, at(T0 + 30000));
  assert.strictEqual(sent.length, 1, 'one alert per outage');

  policy.onReady('DU1', at(T0 + 5 * MIN));
  assert.strictEqual(sent.length, 2);
  assert.strictEqual(sent[1].key, 'gateway.recovered:DU1');
  assert.strictEqual(sent[1].severity, 'critical');
  assert.match(sent[1].text, /recovered.*5 min/);
  assert.deepStrictEqual(acked, ['gateway.down:DU1']);
  assert.strictEqual(policy.getStatus().DU1.openAlert, null);
});

test('a quick reconnect sends nothing at all', () => {
  const { policy, sent, at } = makePolicy(PHASE.REGULAR);
  policy.onDisconnected('DU1', at(T0));
  policy.onReconnecting('DU1', 1, at(T0 + 2000));
  policy.onReady('DU1', at(T0 + 4000));
  assert.strictEqual(sent.length, 0);
});

test('after hours: warning after 30 minutes; pre-open ramp: error after 5 minutes', () => {
  let r = makePolicy(PHASE.AFTER_HOURS);
  r.policy.onDisconnected('DU1', r.at(T0));
  for (let i = 1; i <= 5; i++) r.policy.onReconnecting('DU1', i, r.at(T0 + i * MIN));
  r.policy.evaluate(r.at(T0 + 29 * MIN));
  assert.strictEqual(r.sent.length, 0);
  r.policy.evaluate(r.at(T0 + 30 * MIN));
  assert.strictEqual(r.sent.length, 1);
  assert.strictEqual(r.sent[0].severity, 'warning');

  r = makePolicy(PHASE.RAMP);
  r.policy.onDisconnected('DU1', r.at(T0));
  r.policy.evaluate(r.at(T0 + 4 * MIN));
  assert.strictEqual(r.sent.length, 0);
  r.policy.evaluate(r.at(T0 + 5 * MIN));
  assert.strictEqual(r.sent[0].severity, 'error');
});

test('overnight: alert after 3 consecutive failed probes', () => {
  const { policy, sent, at } = makePolicy(PHASE.OVERNIGHT);
  policy.onDisconnected('DU1', at(T0));
  policy.onProbe('DU1', { outcome: 'unreachable' }, at(T0 + 5 * MIN));
  policy.onProbe('DU1', { outcome: 'unreachable' }, at(T0 + 10 * MIN));
  assert.strictEqual(sent.length, 0);
  policy.onProbe('DU1', { outcome: 'unreachable' }, at(T0 + 15 * MIN));
  assert.strictEqual(sent.length, 1);
  assert.strictEqual(sent[0].severity, 'warning');
});

test('weekend: no connection alert', () => {
  const { policy, sent, at } = makePolicy(PHASE.WEEKEND);
  policy.onDisconnected('DU1', at(T0));
  for (let i = 1; i < 10; i++) policy.onProbe('DU1', { outcome: 'unreachable' }, at(T0 + i * 5 * MIN));
  policy.evaluate(at(T0 + 10 * 60 * MIN));
  assert.strictEqual(sent.length, 0);
});

test('restart window: silent during, alert on overrun counted from the window end', () => {
  const start = Date.UTC(2026, 11, 23, 6, 45, 30); // 23:45:30 Denver
  const { policy, sent, at } = makePolicy(PHASE.AFTER_HOURS);
  policy.onDisconnected('DU1', at(start));
  for (let i = 1; i <= 8; i++) policy.onReconnecting('DU1', i, at(start + i * MIN));
  policy.evaluate(at(start + 14 * MIN));
  assert.strictEqual(sent.length, 0, 'inside the window');
  // window ends 00:00 Denver = 07:00 UTC; after-hours rule = 30 min after that
  policy.evaluate(at(Date.UTC(2026, 11, 23, 7, 29)));
  assert.strictEqual(sent.length, 0);
  policy.evaluate(at(Date.UTC(2026, 11, 23, 7, 30)));
  assert.strictEqual(sent.length, 1);
  assert.match(sent[0].text, /scheduled restart/);
});

test('restart that comes back inside the window: nothing sent', () => {
  const start = Date.UTC(2026, 11, 23, 6, 45, 30);
  const { policy, sent, at } = makePolicy(PHASE.REGULAR);
  policy.onDisconnected('DU1', at(start));
  for (let i = 1; i <= 6; i++) policy.onReconnecting('DU1', i, at(start + i * 20000));
  policy.onReady('DU1', at(start + 3 * MIN));
  assert.strictEqual(sent.length, 0);
});

test('2FA needed: error alert at once, closed by a healthy probe; silent in the cold restart window', () => {
  const r = makePolicy(PHASE.OVERNIGHT);
  r.policy.onProbe('DU1', { outcome: 'unauthenticated', detail: 'Gateway running, API port closed for 6 min' }, r.at(T0));
  assert.strictEqual(r.sent.length, 1);
  assert.strictEqual(r.sent[0].key, 'gateway.2fa:DU1');
  assert.strictEqual(r.sent[0].severity, 'error');
  r.policy.onProbe('DU1', { outcome: 'unauthenticated' }, r.at(T0 + 5 * MIN));
  assert.strictEqual(r.sent.length, 1);
  r.policy.onProbe('DU1', { outcome: 'healthy' }, r.at(T0 + 10 * MIN));
  assert.strictEqual(r.sent[1].key, 'gateway.recovered:DU1');
  assert.match(r.sent[1].text, /login OK/);

  const c = makePolicy(PHASE.OVERNIGHT);
  c.policy.onProbe('DU1', { outcome: 'unauthenticated' }, c.at(Date.UTC(2026, 11, 27, 14, 10))); // Sun 07:10 Denver
  assert.strictEqual(c.sent.length, 0);
});

test('an alert held back by quiet hours is tried again and not marked open', () => {
  const r = makePolicy(PHASE.AFTER_HOURS, { queued: false });
  r.policy.onDisconnected('DU1', r.at(T0));
  r.policy.evaluate(r.at(T0 + 31 * MIN));
  r.policy.evaluate(r.at(T0 + 32 * MIN));
  assert.strictEqual(r.sent.length, 2, 'retried');
  assert.strictEqual(r.policy.getStatus().DU1.openAlert, null);
});

test('market phase from the Bell, and the weekend', () => {
  assert.strictEqual(isWeekend(Date.UTC(2026, 11, 26, 17, 0)), true); // Sat
  assert.strictEqual(isWeekend(Date.UTC(2026, 11, 27, 22, 0)), true); // Sun 17:00 ET
  assert.strictEqual(isWeekend(Date.UTC(2026, 11, 27, 23, 30)), false); // Sun 18:30 ET
  const open = Date.UTC(2026, 11, 22, 14, 30);
  const close = Date.UTC(2026, 11, 22, 21, 0);
  const bell = {
    hasProvider: () => true,
    getPhase: (s, ts) => {
      if (ts < open) return { phase: 'preOpen', msToNextPhase: open - ts, session: { open, close } };
      if (ts >= close) return { phase: 'afterHours', session: { open, close } };
      return { phase: 'midday', session: { open, close } };
    }
  };
  assert.strictEqual(marketPhase(open + 60 * MIN, bell), PHASE.REGULAR);
  assert.strictEqual(marketPhase(open - 20 * MIN, bell), PHASE.PREMARKET);
  assert.strictEqual(marketPhase(open - 45 * MIN, bell), PHASE.RAMP);
  assert.strictEqual(marketPhase(open - 3 * 60 * MIN, bell), PHASE.OVERNIGHT);
  assert.strictEqual(marketPhase(close + 60 * MIN, bell), PHASE.AFTER_HOURS);
  assert.strictEqual(marketPhase(close + 5 * 60 * MIN, bell), PHASE.OVERNIGHT);
  assert.strictEqual(marketPhase(open, { hasProvider: () => false }), PHASE.UNKNOWN);
});

// ─── integration: fake supervisor -> h4-wiring -> outbox -> fake Telegram ───

test('integration: forced disconnect alerts the phone channel and clears on recovery', async () => {
  const { freshDb } = require('../helpers/h4-db');
  const db = freshDb();
  const notifications = require('../../src/notifications');
  const h4 = require('../../src/startup/h4-wiring');
  const settingsLoader = require('../../src/notifications/settings');
  const connectionAlerts = require('../../src/broker/connection-alerts');
  const clock = require('../../src/core/clock');
  h4._reset();
  notifications.reset();

  const settings = settingsLoader.load({ env: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '1' } });
  settings.quietHours = { enabled: false };
  h4.start({ settings });
  notifications.stop();
  const phone = [];
  notifications.channel.register({ name: 'telegram', send: async (m) => { phone.push(m); return { success: true, timestamp: Date.now() }; } });
  connectionAlerts.init({ marketPhase: () => PHASE.REGULAR });

  const sup = new EventEmitter();
  sup.isReady = () => true;
  clock.setTestTime(T0);
  h4.attachSupervisors([{ accountId: 'DUR448597', adapter: { supervisor: sup } }]);

  sup.emit('disconnected', {});
  const status = JSON.parse(db.prepare("SELECT value FROM system_state WHERE key='connection_status'").get().value);
  assert.strictEqual(status.status, 'disconnected');
  for (let i = 1; i <= 3; i++) { clock.setTestTime(T0 + i * 5000); sup.emit('reconnecting', { attempt: i }); }
  await notifications.drain();
  assert.strictEqual(phone.length, 1);
  assert.strictEqual(phone[0].severity, 'critical');
  assert.match(phone[0].text, /DUR\*+|DU\S*597|down/);
  assert.ok(!phone[0].text.includes('DUR448597'), 'account id is masked');

  clock.setTestTime(T0 + 2 * MIN);
  sup.emit('ready', {});
  await notifications.drain();
  assert.strictEqual(phone.length, 2);
  assert.match(phone[1].text, /recovered/);
  assert.strictEqual(notifications.router.getEscalationStatus('gateway.down:DUR448597'), null, 'escalation cleared');
  assert.strictEqual(JSON.parse(db.prepare("SELECT value FROM system_state WHERE key='connection_status'").get().value).status, 'ready');
  const disc = JSON.parse(db.prepare("SELECT value FROM system_state WHERE key='gateway_disconnect_status'").get().value);
  assert.strictEqual(disc.status, 'connected');

  clock.resetToLive();
  h4._reset();
  notifications.reset();
});
