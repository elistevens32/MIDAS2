'use strict';

/**
 * H4.3 Telegram commands through a fake Bot API: /status, /mode, /halt (with
 * /confirm), /mode normal, /flatten (kill switch, confirmed), /ack; a chat that
 * is not allowed is ignored; paper/live is never switched from Telegram; a
 * command sent while MIDAS was down is skipped.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { freshDb } = require('../helpers/h4-db');
const notifications = require('../../src/notifications');
const commands = require('../../src/notifications/commands');
const telegram = require('../../src/notifications/telegram');
const h4 = require('../../src/startup/h4-wiring');
const settingsLoader = require('../../src/notifications/settings');
const tradingModes = require('../../src/safety/trading-modes');
const controlService = require('../../src/ui/control-service');

const ALLOWED = 1001;
let fake;

function fakeBotApi(stale = []) {
  const inbox = [...stale];
  const replies = [];
  let nextId = 1 + stale.length;
  let waiter = null;
  return {
    replies,
    say(chatId, text) {
      inbox.push({ update_id: nextId++, message: { chat: { id: chatId }, from: { id: chatId }, text } });
      if (waiter) { const w = waiter; waiter = null; w(); }
    },
    async request(method, body) {
      if (method === 'sendMessage') { replies.push({ chatId: body.chat_id, text: body.text }); return { ok: true }; }
      if (method === 'getUpdates') {
        if (body.offset === -1) return { ok: true, result: inbox.slice(-1) };
        let pending = inbox.filter(u => u.update_id >= body.offset);
        if (!pending.length) {
          await new Promise(res => { waiter = res; setTimeout(res, 50); });
          pending = inbox.filter(u => u.update_id >= body.offset);
        }
        return { ok: true, result: pending };
      }
      return { ok: false };
    }
  };
}

async function send(chatId, text) {
  const n = fake.replies.length;
  fake.say(chatId, text);
  for (let i = 0; i < 100 && fake.replies.length === n; i++) await new Promise(r => setTimeout(r, 5));
  return fake.replies.slice(n);
}

let killed = null;
const realKill = controlService.triggerKillSwitch;

before(() => {
  freshDb();
  h4._reset();
  notifications.reset();
  commands.reset();
  const settings = settingsLoader.load({ env: { TELEGRAM_BOT_TOKEN: 't', TELEGRAM_CHAT_ID: String(ALLOWED) } });
  h4.start({ settings, noPolling: true });
  controlService.triggerKillSwitch = async (args) => { killed = args; return { success: true }; };
  fake = fakeBotApi([{ update_id: 1, message: { chat: { id: ALLOWED }, text: '/flatten' } }]);
  h4.startCommands({ request: fake.request, pollTimeoutSec: 0, errorDelayMs: 5 });
});

after(() => {
  controlService.triggerKillSwitch = realKill;
  h4._reset();
  notifications.reset();
  commands.reset();
});

test('a command sent while MIDAS was down is not run', async () => {
  await new Promise(r => setTimeout(r, 30));
  assert.strictEqual(killed, null);
  assert.strictEqual(fake.replies.length, 0);
});

test('/status shows mode and alerts waiting', async () => {
  const [r] = await send(ALLOWED, '/status');
  assert.match(r.text, /System Status/);
  assert.match(r.text, /Mode: normal/);
  assert.match(r.text, /Alerts waiting: \d+/);
});

test('a chat that is not allowed gets no answer and changes nothing', async () => {
  fake.say(999, '/halt');
  fake.say(999, '/confirm');
  await new Promise(r => setTimeout(r, 60));
  assert.strictEqual(fake.replies.filter(r => r.chatId === 999).length, 0);
  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
});

test('/halt needs /confirm, then reduce_only; /mode normal (confirmed) clears it', async () => {
  let [r] = await send(ALLOWED, '/halt');
  assert.match(r.text, /Reply \/confirm/);
  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
  [r] = await send(ALLOWED, '/confirm');
  assert.match(r.text, /New entries halted/);
  assert.strictEqual(tradingModes.getCurrentMode(), 'reduce_only');

  [r] = await send(ALLOWED, '/mode');
  assert.match(r.text, /reduce_only: operator_halt/);

  [r] = await send(ALLOWED, '/mode normal');
  assert.match(r.text, /Reply \/confirm/);
  [r] = await send(ALLOWED, '/confirm');
  assert.match(r.text, /Operator halt cleared/);
  assert.strictEqual(tradingModes.getCurrentMode(), 'normal');
});

test('/mode live is refused', async () => {
  const [r] = await send(ALLOWED, '/mode live');
  assert.match(r.text, /never switched from Telegram/);
});

test('/flatten runs the kill switch only after /confirm; /cancel aborts', async () => {
  let [r] = await send(ALLOWED, '/flatten');
  assert.match(r.text, /Destructive action/);
  [r] = await send(ALLOWED, '/cancel');
  assert.match(r.text, /cancelled/);
  assert.strictEqual(killed, null);

  await send(ALLOWED, '/flatten');
  [r] = await send(ALLOWED, '/confirm');
  assert.match(r.text, /KILL SWITCH ACTIVATED/);
  assert.strictEqual(killed.source, 'telegram');
  assert.match(killed.user, /chat:1001/);
});

test('/ack acknowledges open critical alerts', async () => {
  notifications.alert('gateway.down:DU1', 'down', 'critical');
  const [r] = await send(ALLOWED, '/ack');
  assert.match(r.text, /Acknowledged 1/);
  assert.strictEqual(notifications.router.getEscalationStatus('gateway.down:DU1').acknowledged, true);
});

test('unknown command gets a hint', async () => {
  const [r] = await send(ALLOWED, '/bogus');
  assert.match(r.text, /Unknown command.*\/help/);
});
