'use strict';

/**
 * Telegram topics (Eli, 2026-12-23): alerts -> System Alerts, fills -> Trade
 * Log, daily summary -> Daily Summary, test/unmapped -> General. Commands
 * answer in the topic they came from. The Bot API is faked: no network.
 */

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/h4-db');
const db = require('../../src/core/db');
const clock = require('../../src/core/clock');
const settingsLoader = require('../../src/notifications/settings');
const notifications = require('../../src/notifications');
const telegram = require('../../src/notifications/telegram');
const commands = require('../../src/notifications/commands');
const hookup = require('../../src/core/hookup');
const h4 = require('../../src/startup/h4-wiring');
const tradeMessages = require('../../src/notifications/trade-messages');

const ENV = {
  TELEGRAM_BOT_TOKEN: '123:SECRET',
  TELEGRAM_CHAT_ID: '-1001234567890',
  TELEGRAM_TOPIC_TRADE_LOG: '2',
  TELEGRAM_TOPIC_DAILY_SUMMARY: '3',
  TELEGRAM_TOPIC_SYSTEM_ALERTS: '4'
};

let calls;
let fakeReply;

function fakeApi(method, body) {
  calls.push({ method, body });
  return fakeReply(method, body);
}

function startWith(env, quietHours = { enabled: false }) {
  const s = settingsLoader.load({ env });
  s.quietHours = quietHours;
  h4.start({ settings: s, noPolling: true });
  notifications.stop(); // drain by hand
  telegram.setTransport(fakeApi);
}

async function drainAll() {
  for (let i = 0; i < 20; i++) {
    const r = await notifications.drain();
    if (r.processed === 0) break;
  }
}

const sent = () => calls.filter(c => c.method === 'sendMessage').map(c => c.body);

beforeEach(() => {
  freshDb();
  delete process.env.MIDAS_HOOKUP_H4;
  hookup._reset();
  h4._reset();
  notifications.reset();
  calls = [];
  fakeReply = () => ({ ok: true, result: { message_id: calls.length } });
});

afterEach(() => {
  h4._reset();
  notifications.reset();
});

test('settings: topic ids from env; bad ids ignored; TELEGRAM_ENABLED=false switches off', () => {
  const s = settingsLoader.load({ env: ENV });
  assert.deepStrictEqual(s.telegram.topics, { trade_log: 2, daily_summary: 3, system_alerts: 4 });
  assert.strictEqual(s.telegram.configured, true);
  const d = JSON.stringify(settingsLoader.describe(s));
  assert.match(d, /trade_log=2/);
  assert.ok(!d.includes('SECRET'));

  const bad = settingsLoader.load({ env: { ...ENV, TELEGRAM_TOPIC_TRADE_LOG: 'abc', TELEGRAM_TOPIC_DAILY_SUMMARY: '1' } });
  assert.strictEqual(bad.telegram.topics.trade_log, null);
  assert.strictEqual(bad.telegram.topics.daily_summary, null, '1 is General: no id');

  const off = settingsLoader.load({ env: { ...ENV, TELEGRAM_ENABLED: 'false' } });
  assert.strictEqual(off.telegram.configured, false);
  assert.match(settingsLoader.describe(off).telegram, /TELEGRAM_ENABLED=false/);

  // TELEGRAM_ENABLED unset or true: token + chat id decide (system.yaml no longer defaults it off)
  assert.strictEqual(settingsLoader.load({ env: { ...ENV, TELEGRAM_ENABLED: 'true' } }).telegram.configured, true);
});

test('alerts of every severity go to System Alerts, escaped, with the severity icon', async () => {
  startWith(ENV);
  notifications.alert('a.crit', 'Gateway <down>', 'critical');
  notifications.alert('a.info', 'Connection restored', 'info');
  // plain-text row straight into the outbox (kill switch, governor style)
  db.getDb().prepare('INSERT INTO outbox (channel, severity, message, alert_key, created_at) VALUES (?, ?, ?, ?, ?)')
    .run('telegram', 'warning', 'Governor rate limit', 'gov:x', Date.now());
  await drainAll();
  const out = sent();
  assert.strictEqual(out.length, 3);
  for (const m of out) {
    assert.strictEqual(m.message_thread_id, 4);
    assert.strictEqual(m.chat_id, '-1001234567890');
    assert.strictEqual(m.parse_mode, 'HTML');
  }
  assert.ok(out.some(m => m.text.includes('Gateway &lt;down&gt;') && m.text.startsWith('🔴')));
});

test('post() sends pre-built HTML to its topic and ignores quiet hours', async () => {
  // quiet all day: info alerts are held back, reports are not
  startWith(ENV, { enabled: true, start: '00:00', end: '23:59', daysOfWeek: [0, 1, 2, 3, 4, 5, 6] });
  assert.strictEqual(notifications.alert('i', 'held back', 'info').reason, 'quiet_hours');
  assert.strictEqual(notifications.post('trade_log', 'fill:1', '<b>BUY 1 SPY</b>').queued, true);
  assert.strictEqual(notifications.post('daily_summary', 'daily_summary:2026-12-23', '<b>Summary</b>').queued, true);
  await drainAll();
  const out = sent();
  assert.deepStrictEqual(out.map(m => [m.message_thread_id, m.text]).sort(),
    [[2, '<b>BUY 1 SPY</b>'], [3, '<b>Summary</b>']]);
});

test('a topic without an id goes to General (no message_thread_id)', async () => {
  startWith({ TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: '-1005' });
  notifications.post('trade_log', 'fill:2', 'x');
  notifications.alert('k', 'y', 'error');
  await drainAll();
  for (const m of sent()) assert.strictEqual(m.message_thread_id, undefined);
});

test('a missing topic falls back to General once instead of failing', async () => {
  startWith(ENV);
  fakeReply = (method, body) => body.message_thread_id
    ? { ok: false, description: 'Bad Request: message thread not found' }
    : { ok: true, result: { message_id: 9 } };
  notifications.alert('k', 'lost topic', 'error');
  await drainAll();
  const out = sent();
  assert.strictEqual(out.length, 2);
  assert.strictEqual(out[1].message_thread_id, undefined);
  assert.match(out[1].text, /topic 4 not found; sent to General/);
  assert.strictEqual(notifications.outbox.getPendingCount(), 0);
});

test('commands: /status@Bot works in a group, /id names the topic, replies go to the topic', async () => {
  assert.deepStrictEqual(commands.parseCommand('/status@MidasBot now'), { command: 'status', args: ['now'] });

  commands.init({ allowedChatIds: ['-100777'] });
  const r = await commands.process({ chatId: -100777, text: '/id@MidasBot' }, { threadId: 4 });
  assert.match(r.response, /Chat id: -100777/);
  assert.match(r.response, /Topic id: 4/);

  telegram.init({ botToken: 't', chatId: '-100777' });
  const replies = [];
  let served = false;
  const request = async (method, body) => {
    if (method === 'sendMessage') { replies.push(body); return { ok: true }; }
    if (body.offset === -1) return { ok: true, result: [] };
    if (served) { await new Promise(res => setTimeout(res, 5)); return { ok: true, result: [] }; }
    served = true;
    return {
      ok: true,
      result: [{ update_id: 1, message: { chat: { id: -100777 }, is_topic_message: true, message_thread_id: 4, text: '/id' } }]
    };
  };
  const p = telegram.startPolling({ request, onMessage: async ({ chatId, text, threadId }) => {
    const res = await commands.process({ chatId, text }, { threadId });
    return res.response;
  } });
  for (let i = 0; i < 50 && replies.length === 0; i++) await new Promise(res => setTimeout(res, 5));
  telegram.stopPolling();
  await p.done;
  assert.strictEqual(replies.length, 1);
  assert.strictEqual(replies[0].message_thread_id, 4);
  assert.match(replies[0].text, /Topic id: 4/);
});

// ─── Trade Log and Daily Summary from the database ─────────────────────────

const ACCOUNT = 'DUR448597';
const INSTANCE = 'control-spy';

function seedRoundTrip(t0) {
  const d = db.getDb();
  d.exec('PRAGMA foreign_keys = OFF');
  d.prepare(`INSERT INTO strategy_instances (id, strategy_name, category, account_id, symbols, timeframes, params, enabled, created_at)
             VALUES (?, 'control', 'dayTrade', ?, '["SPY"]', '["5s"]', '{}', 1, 0)`).run(INSTANCE, ACCOUNT);
  // As the order manager does: orders.id is the client order id.
  const order = d.prepare(`INSERT INTO orders (id, account_id, client_order_id, instance_id, symbol, con_id, action, quantity, order_type, tif, status, filled_quantity, last_updated)
                           VALUES (?, ?, ?, ?, 'SPY', 756733, ?, 10, 'MKT', 'DAY', 'filled', 10, ?)`);
  const fill = d.prepare(`INSERT INTO fills (account_id, order_id, execution_id, instance_id, symbol, con_id, quantity, price_cents, filled_at, side)
                          VALUES (?, ?, ?, ?, 'SPY', 756733, 10, ?, ?, ?)`);
  order.run('MIDAS-b1', ACCOUNT, 'MIDAS-b1', INSTANCE, 'BUY', t0);
  fill.run(ACCOUNT, 'MIDAS-b1', 'exec-b1', INSTANCE, 59800, t0, 'BOT');
  order.run('MIDAS-s1', ACCOUNT, 'MIDAS-s1', INSTANCE, 'SELL', t0 + 60000);
  fill.run(ACCOUNT, 'MIDAS-s1', 'exec-s1', INSTANCE, 59900, t0 + 60000, 'SLD');
  d.exec('PRAGMA foreign_keys = ON');
}

test('a commission report queues one Trade Log message per execution, with P&L on the close', async () => {
  const t0 = Date.UTC(2026, 11, 23, 15, 0); // 10:00 AM ET
  seedRoundTrip(t0);
  startWith(ENV);
  const orderManager = require('../../src/orders/order-manager');
  orderManager.handleCommissionReport(ACCOUNT, { execId: 'exec-b1', commission: 1.0, realizedPNL: 1.7976931348623157e308, currency: 'USD' });
  orderManager.handleCommissionReport(ACCOUNT, { execId: 'exec-s1', commission: 1.0, realizedPNL: 8.0, currency: 'USD' });
  orderManager.handleCommissionReport(ACCOUNT, { execId: 'exec-s1', commission: 1.0, realizedPNL: 8.0, currency: 'USD' }); // duplicate
  await drainAll();
  const out = sent();
  assert.strictEqual(out.length, 2);
  for (const m of out) assert.strictEqual(m.message_thread_id, 2);
  assert.match(out[0].text, /BUY 10 SPY @ \$598\.00/);
  assert.match(out[0].text, /Strategy: control \(control-spy\)/);
  assert.match(out[0].text, /10:00:00 AM ET/);
  assert.ok(!/Closed P&amp;L/.test(out[0].text), 'no P&L on the opening fill');
  assert.match(out[1].text, /SELL 10 SPY @ \$599\.00/);
  assert.match(out[1].text, /Closed P&amp;L: <b>\+\$8\.00<\/b>/);
});

test('daily summary: per strategy net P&L after commissions, trades and open positions', async () => {
  const t0 = Date.UTC(2026, 11, 23, 15, 0);
  seedRoundTrip(t0);
  db.run('UPDATE fills SET commission_cents = 100');
  const summary = tradeMessages.buildDailySummary(Date.UTC(2026, 11, 23, 21, 30));
  assert.strictEqual(summary.date, '2026-12-23');
  assert.strictEqual(summary.instances.length, 1);
  const s = summary.instances[0];
  assert.strictEqual(s.trades, 1);
  assert.strictEqual(s.fills, 2);
  assert.strictEqual(s.netPnLCents, 800); // +$10 gross - $2 commissions
  const text = tradeMessages.formatDailySummary(summary);
  assert.match(text, /Net P&amp;L: <b>\+\$8\.00<\/b>/);
  assert.match(text, /Open: flat/);
  assert.match(text, /Total net P&amp;L: \+\$8\.00/);

  // yesterday's fills are not today's
  assert.strictEqual(tradeMessages.buildDailySummary(Date.UTC(2026, 11, 24, 21, 30)).instances.length, 0);
  assert.match(tradeMessages.formatDailySummary({ date: 'x', instances: [] }), /No fills today/);

  // the scheduled task posts it to the Daily Summary topic
  startWith(ENV);
  await require('../../src/scheduler/handlers/reporting').dailySummary({ timestamp: Date.UTC(2026, 11, 23, 21, 30) });
  await drainAll();
  const out = sent();
  assert.strictEqual(out.length, 1);
  assert.strictEqual(out[0].message_thread_id, 3);
  assert.match(out[0].text, /daily summary, 2026-12-23/);
});

test('trade messages are silent when notifications are not started', () => {
  assert.strictEqual(tradeMessages.notifyFill('nope').reason, 'not_initialized');
  assert.strictEqual(tradeMessages.notifyDailySummary(Date.now()).reason, 'not_initialized');
  assert.strictEqual(notifications.post('trade_log', 'k', 'x').reason, 'not_initialized');
});
